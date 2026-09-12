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
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import {
  connectBrowser,
  disconnectBrowser,
  browserStatus,
  getSessionTargets,
  cancelSession,
  resetEngineSessions,
  clearTeardownRecords,
  readTeardownRecords,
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

/**
 * Ephemeral failure diagnostics for the intermittent profile-cleanup failure.
 *
 * This test has failed under full-suite load and never in isolation, so the
 * failing run has to carry its own cause. Emitted to stderr / the test reporter
 * only — never written to a file, evidence, or durable lifecycle state. Entry
 * names are Chromium's own fixed profile entries inside a disposable
 * server-created directory, and only basenames are printed.
 */
function reportCleanupDiagnostics(label: string, root: string, waitedMs: number): void {
  const leftover = profileDirs(root);
  const records = readTeardownRecords();
  console.error(`[${label}] profile cleanup diagnostics`, {
    // Did the test's polling window actually outlast teardown's retry budget?
    testWaitedMs: waitedMs,
    leftoverProfiles: leftover.map(p => basename(p)),
    leftoverCount: leftover.length,
    // If this is empty on a failure, teardown never ran to completion at all —
    // which would refute the "gave up at ~1.5s" story rather than confirm it.
    teardownRecordCount: records.length,
    teardowns: records.map(r => ({
      profile: r.profile,
      result: r.result,
      closeMs: Math.round(r.closeMs),
      closeErrors: r.closeErrors,
      totalMs: Math.round(r.totalMs),
      attempts: r.attempts.map(a => ({ n: a.attempt, atMs: Math.round(a.startedAtMs), code: a.code ?? 'ok', errno: a.errno, syscall: a.syscall })),
      residual: r.residual,
      residualTruncated: r.residualTruncated,
      residualError: r.residualError,
    })),
  });
  for (const dir of leftover) {
    try {
      const entries = readdirSync(dir, { withFileTypes: true }).slice(0, 24)
        .map(d => `${d.name}${d.isDirectory() ? '/' : ''}`);
      console.error(`[${label}] leftover profile contents`, { entries });
    } catch (e) {
      console.error(`[${label}] leftover profile unreadable`, { code: (e as NodeJS.ErrnoException).code });
    }
  }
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
  clearTeardownRecords();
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
    // Same observability as the cancel path; the assertion below is unchanged.
    // disconnectBrowser awaits teardown, so it does not poll — waited 0ms by design.
    if (profileDirs(owned.root).length > 0) reportCleanupDiagnostics('disconnect', owned.root, 0);
    assert.deepEqual(profileDirs(owned.root), [], 'disposable profile deleted after disconnect');
  } finally {
    resetEngineSessions();
    owned.restore();
  }
});

test('cancelSession removes session and locks synchronously, then closes the browser', { skip: !CHROMIUM_AVAILABLE }, async () => {
  const owned = createOwnedTmp();
  clearTeardownRecords();
  try {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous' });
    assert.equal(result.ok, true);
    if (!result.ok) return;

    cancelSession(result.sessionId);
    assert.equal(getSessionTargets(result.sessionId, 'nous'), null, 'session gone immediately after cancel returns');
    assert.equal(browserStatus('nous').sessions.some(s => s.sessionId === result.sessionId), false);

    // cancelSession tears down asynchronously, so the profile disappears after
    // the call returns rather than during it.
    const pollStart = Date.now();
    for (let i = 0; i < 40 && profileDirs(owned.root).length > 0; i++) {
      await new Promise(r => setTimeout(r, 250));
    }
    const waitedMs = Date.now() - pollStart;

    // Observability only: this test is intermittently red under full-suite load
    // and has never failed in isolation, so the failing run must explain itself.
    // The assertion below is unchanged and still decides pass/fail.
    if (profileDirs(owned.root).length > 0) {
      reportCleanupDiagnostics('cancelSession', owned.root, waitedMs);
    }
    assert.deepEqual(profileDirs(owned.root), [], 'cancel must close the context and delete the profile');
  } finally {
    resetEngineSessions();
    owned.restore();
  }
});

// ── Deliberate reproduction of the give-up path ──

/**
 * DELIBERATE REPRODUCTION — not a contract test, and not the flaky test.
 *
 * This does NOT reproduce the real flake. It reproduces only the *give-up
 * branch* of `teardown`, by making the profile directory genuinely undeletable
 * (a live child process holds it as its cwd, which is what actually blocks
 * `rmdir` on Windows — a merely-open file handle does not). That proves the
 * instrumentation emits a usable record when the branch is taken, so an absent
 * record on a real failure means teardown never reached give-up at all.
 *
 * It asserts on the diagnostics, never on browser behaviour, and it holds the
 * real engine path: no mock, stub, or injected success anywhere.
 */
test('DELIBERATE REPRO: teardown give-up path emits a usable record', { skip: !CHROMIUM_AVAILABLE }, async () => {
  const owned = createOwnedTmp();
  clearTeardownRecords();
  let blocker: ReturnType<typeof spawn> | undefined;
  try {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous' });
    assert.equal(result.ok, true);
    if (!result.ok) return;

    const profile = profileDirs(owned.root)[0];
    assert.ok(profile, 'profile must exist while connected');

    // Pin the profile directory as a live process cwd so `rm` cannot remove it.
    //
    // The child must be PROVEN to hold the directory before teardown starts. A
    // fixed sleep is a race: under full-suite load the process can still be
    // starting when `cancelSession` fires, `rm` then succeeds, and this test
    // reports 'deleted' — a failure caused by its own setup rather than by the
    // branch it exists to exercise. So the child announces itself on stdout
    // AFTER its cwd is established, and we wait for that line.
    blocker = spawn(
      process.execPath,
      ['-e', 'process.stdout.write("pinned\\n"); setTimeout(() => {}, 30000)'],
      { cwd: profile, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the blocking child never reported that it had pinned the profile')), 10_000);
      blocker!.stdout!.once('data', () => { clearTimeout(timer); resolve(); });
      blocker!.once('exit', () => { clearTimeout(timer); reject(new Error('the blocking child exited before it could pin the profile')); });
    });

    // And confirm the pin actually blocks deletion, so a platform where a cwd
    // does NOT hold a directory fails here — honestly, as an unmet
    // precondition — rather than further down as a wrong verdict about teardown.
    await assert.rejects(
      () => rm(profile, { recursive: true, force: true }),
      'the pinned profile must be undeletable, or this reproduction proves nothing',
    );

    const startedAt = Date.now();
    cancelSession(result.sessionId);

    for (let i = 0; i < 40 && readTeardownRecords().length === 0; i++) {
      await new Promise(r => setTimeout(r, 250));
    }
    const observedMs = Date.now() - startedAt;

    const records = readTeardownRecords();
    assert.equal(records.length, 1, 'teardown must have produced exactly one record');
    const rec = records[0]!;
    reportCleanupDiagnostics('DELIBERATE-REPRO', owned.root, observedMs);

    assert.equal(rec.result, 'gave-up', 'a pinned profile directory must drive teardown to its give-up path');
    assert.equal(rec.attempts.length, 6, 'give-up must be reached after exactly the existing 6-attempt budget');
    assert.ok(rec.attempts.every(a => a.outcome === 'error'), 'every attempt must have failed');
    assert.ok(rec.attempts.every(a => typeof a.code === 'string' && a.code.length > 0), 'every failed attempt must carry an errno code');
    assert.ok(rec.residual && rec.residual.length > 0, 'give-up must capture what was still present');

    // Confirms the "gave up at ~1.5s while the test waited 10s" shape: five
    // 250ms sleeps between six attempts, measured from the first attempt.
    const firstAt = rec.attempts[0]!.startedAtMs;
    const lastAt = rec.attempts[5]!.startedAtMs;
    assert.ok(lastAt - firstAt >= 1000, `retry window must span the real budget, spanned ${Math.round(lastAt - firstAt)}ms`);
  } finally {
    blocker?.kill();
    await new Promise(r => setTimeout(r, 750));
    resetEngineSessions();
    clearTeardownRecords();
    owned.restore();
  }
});
