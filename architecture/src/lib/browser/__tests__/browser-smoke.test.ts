/**
 * Production smoke: call the real connectBrowser, then disconnect.
 * Owns a disposable profile and one CDP page target.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { connectBrowser, disconnectBrowser, getSessionTargets, resetEngineSessions } from '../engine.js';

const CHROMIUM_AVAILABLE = existsSync(chromium.executablePath());

test('disposable browser smoke: connectBrowser, one target, disconnect, profile gone', { skip: !CHROMIUM_AVAILABLE }, async () => {
  const originalTmp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  const ownedTmp = mkdtempSync(join(tmpdir(), 'nous-browser-smoke-'));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = ownedTmp;

  let sessionId: string | undefined;
  try {
    const result = await connectBrowser({ nousRoot: process.cwd(), projectSlug: 'nous' });
    assert.equal(result.ok, true, result.ok ? '' : result.error.message);
    if (!result.ok) return;
    sessionId = result.sessionId;

    const profileDirs = readdirSync(ownedTmp).filter(name => name.startsWith('nous-cdp-'));
    assert.equal(profileDirs.length, 1, `expected one owned profile, found: ${JSON.stringify(profileDirs)}`);
    const profilePath = join(ownedTmp, profileDirs[0]!);

    assert.equal(result.targets.length, 1);
    const listed = getSessionTargets(result.sessionId, 'nous');
    assert.ok(listed && listed.length === 1);

    const disconnected = await disconnectBrowser({ sessionId: result.sessionId, projectSlug: 'nous' });
    sessionId = undefined;
    assert.equal(disconnected.ok, true);
    assert.equal(getSessionTargets(result.sessionId, 'nous'), null);
    assert.equal(existsSync(profilePath), false, `disposable profile ${profileDirs[0]} must be deleted`);
  } finally {
    if (sessionId) await disconnectBrowser({ sessionId, projectSlug: 'nous' });
    resetEngineSessions();
    for (const [key, value] of Object.entries(originalTmp)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(ownedTmp, { recursive: true, force: true });
  }
});
