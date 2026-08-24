/**
 * Controlled-launch-only CDP contract (RED first).
 *
 * connectBrowser owns the browser: disposable temp profile, server-chosen
 * loopback debug port, launchPersistentContext, exactly one page target.
 * No caller marker/host/port/wsEndpoint anywhere in the public surface.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import {
  connectBrowser,
  disconnectBrowser,
  browserStatus,
  getSessionTargets,
  cancelSession,
  resetEngineSessions,
} from '../engine.js';
import { routeBrowser } from '../../../routes/browser-routes.js';

const CHROMIUM_AVAILABLE = existsSync(chromium.executablePath());
const PROFILE_PREFIX = 'nous-cdp-';

/**
 * Point the engine's temp root at a directory this test owns.
 *
 * `connectBrowser` allocates its profile under `os.tmpdir()`, which is shared
 * with every other process on the machine. Scanning that shared root makes any
 * concurrent `nous-cdp-*` profile — another worktree, a parallel test process,
 * a stale orphan — look like this session's leaked profile. Owning the root
 * keeps the cleanup assertion bounded to the profile this session created.
 */
function createOwnedTmp(): { root: string; restore: () => void } {
  const original = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  const root = mkdtempSync(join(tmpdir(), 'nous-launch-owned-'));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = root;
  return {
    root,
    restore: () => {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    },
  };
}

function profileDirs(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith(PROFILE_PREFIX))
    .map(d => join(root, d.name));
}

// ── Public API shape: no caller provenance ──

test('connectBrowser rejects legacy attach arguments', async () => {
  for (const legacy of [{ host: '127.0.0.1' }, { port: 9222 }, { wsEndpoint: 'http://127.0.0.1:9222' }, { controlledMarker: 'marker-1234' }]) {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous', ...legacy } as never);
    assert.equal(result.ok, false, `must reject legacy arg ${Object.keys(legacy)[0]}`);
    if (!result.ok) assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
  }
});

test('connectBrowser requires server-owned nousRoot', async () => {
  const result = await connectBrowser({} as never);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
});

test('POST /api/browser/disconnect requires sessionId and uses host project scope', async () => {
  const ctx = { allowedOrigins: [], databaseUrl: '', nousRoot: process.cwd(), projectSlug: 'project-a', maxBodyBytes: 4096 };
  const { Readable } = await import('node:stream');

  const missingChunks: string[] = [];
  let missingStatus = 0;
  const missingRes = {
    writeHead(code: number) { missingStatus = code; },
    end(body?: string) { if (body) missingChunks.push(body); },
  };
  const missingRaw = JSON.stringify({ projectSlug: 'project-b' });
  const missingReq = new Readable({ read() { this.push(Buffer.from(missingRaw)); this.push(null); } });
  Object.assign(missingReq, {
    method: 'POST',
    url: '/api/browser/disconnect',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(missingRaw)) },
  });
  const missingHandled = await routeBrowser(missingReq as never, missingRes as never, ctx);
  assert.equal(missingHandled, true);
  assert.equal(missingStatus, 400);
  assert.match(missingChunks.join(''), /SESSION_INVALID_ARGUMENT/);

  const chunks: string[] = [];
  let statusCode = 0;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(body?: string) { if (body) chunks.push(body); },
  };
  const raw = JSON.stringify({ sessionId: 'sess-missing', projectSlug: 'project-b' });
  const req = new Readable({ read() { this.push(Buffer.from(raw)); this.push(null); } });
  Object.assign(req, {
    method: 'POST',
    url: '/api/browser/disconnect',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) },
  });
  const handled = await routeBrowser(req as never, res as never, ctx);
  assert.equal(handled, true);
  assert.ok(statusCode === 404 || statusCode === 400 || statusCode === 503);
  assert.match(chunks.join(''), /SESSION_NOT_FOUND/);
});

test('POST /api/browser/connect rejects legacy attach body', async () => {
  const ctx = { allowedOrigins: [], databaseUrl: '', nousRoot: process.cwd(), projectSlug: 'nous', maxBodyBytes: 4096 };
  const chunks: string[] = [];
  let statusCode = 0;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(body?: string) { if (body) chunks.push(body); },
  };
  const raw = JSON.stringify({ wsEndpoint: 'http://127.0.0.1:9222', controlledMarker: 'marker-1234' });
  const { Readable } = await import('node:stream');
  const req = new Readable({ read() { this.push(Buffer.from(raw)); this.push(null); } });
  Object.assign(req, {
    method: 'POST',
    url: '/api/browser/connect',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) },
  });

  const handled = await routeBrowser(req as never, res as never, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 400);
  assert.match(chunks.join(''), /BROWSER_INVALID_ARGUMENT/);
});

// ── Real controlled launch ──

test('connectBrowser launches one owned target and disconnect cleans up', { skip: !CHROMIUM_AVAILABLE }, async () => {
  const owned = createOwnedTmp();
  try {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous' });
    assert.equal(result.ok, true, `launch must succeed: ${result.ok ? '' : result.error.message}`);
    if (!result.ok) return;

    try {
      assert.equal(result.targets.length, 1, 'exactly one page target');
      assert.match(result.targets[0]!.targetId, /^[0-9A-F]{16,}$/i, 'targetId must be the real CDP target id');
      const listed = browserStatus('nous').sessions.find(s => s.sessionId === result.sessionId);
      assert.ok(listed, 'session must be listed while connected');
      assert.equal(profileDirs(owned.root).length, 1, 'exactly one disposable profile while connected');
    } finally {
      const dc = await disconnectBrowser({ sessionId: result.sessionId, projectSlug: 'nous' });
      assert.equal(dc.ok, true);
    }

    assert.equal(getSessionTargets(result.sessionId, 'nous'), null, 'session removed after disconnect');
    assert.deepEqual(profileDirs(owned.root), [], 'disposable profile deleted after disconnect');
  } finally {
    resetEngineSessions();
    owned.restore();
  }
});

test('cancelSession removes session and locks synchronously, then closes the browser', { skip: !CHROMIUM_AVAILABLE }, async () => {
  const owned = createOwnedTmp();
  try {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous' });
    assert.equal(result.ok, true);
    if (!result.ok) return;

    cancelSession(result.sessionId);
    assert.equal(getSessionTargets(result.sessionId, 'nous'), null, 'session gone immediately after cancel returns');
    assert.equal(browserStatus('nous').sessions.some(s => s.sessionId === result.sessionId), false);

    // cancelSession tears down asynchronously, so the profile disappears after
    // the call returns rather than during it.
    for (let i = 0; i < 40 && profileDirs(owned.root).length > 0; i++) {
      await new Promise(r => setTimeout(r, 250));
    }
    assert.deepEqual(profileDirs(owned.root), [], 'cancel must close the context and delete the profile');
  } finally {
    resetEngineSessions();
    owned.restore();
  }
});
