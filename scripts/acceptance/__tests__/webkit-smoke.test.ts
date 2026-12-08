// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectWebkitSmokeEnvironment,
  parseWebkitSmokeArgs,
  parseWebkitSmokeResult,
  validateWebkitSmokeResult,
  WEBKIT_SMOKE_STDOUT_PREFIX,
  type WebkitSmokeProbeResult,
} from '../webkit-smoke.js';

test('parseWebkitSmokeArgs handles defaults, --help, flags, and rejects unknown options', () => {
  assert.deepEqual(parseWebkitSmokeArgs([]), {
    ok: true,
    help: false,
    binaryPath: undefined,
    localAppData: undefined,
    requireWorkspace: true,
  });
  assert.equal(parseWebkitSmokeArgs(['--help']).ok, true);
  assert.deepEqual(parseWebkitSmokeArgs(['--binary', 'target/debug/nous-host', '--allow-no-workspace']), {
    ok: true,
    help: false,
    binaryPath: 'target/debug/nous-host',
    localAppData: undefined,
    requireWorkspace: false,
  });
  assert.equal(parseWebkitSmokeArgs(['--binary']).ok, false);
  assert.equal(parseWebkitSmokeArgs(['--unknown']).ok, false);
});

test('detectWebkitSmokeEnvironment self-skips clearly when non-Linux, xvfb-run, or WebKitGTK are absent', () => {
  const nonLinux = detectWebkitSmokeEnvironment({ platform: 'darwin' });
  assert.equal(nonLinux.available, false);
  assert.equal(nonLinux.reason, 'non_linux_platform');
  assert.match(nonLinux.message, /SKIP:/);

  const noXvfb = detectWebkitSmokeEnvironment({
    platform: 'linux',
    whichBinary: () => null,
    checkWebkitGtk: () => 'webkit2gtk-4.1 2.54.3',
  });
  assert.equal(noXvfb.available, false);
  assert.equal(noXvfb.reason, 'missing_xvfb_run');
  assert.match(noXvfb.message, /xvfb-run/i);

  const noWebkit = detectWebkitSmokeEnvironment({
    platform: 'linux',
    whichBinary: () => '/usr/bin/xvfb-run',
    checkWebkitGtk: () => null,
  });
  assert.equal(noWebkit.available, false);
  assert.equal(noWebkit.reason, 'missing_webkitgtk');
  assert.match(noWebkit.message, /WebKitGTK/i);

  const ready = detectWebkitSmokeEnvironment({
    platform: 'linux',
    whichBinary: () => '/usr/bin/xvfb-run',
    checkWebkitGtk: () => 'webkit2gtk-4.1 2.54.3',
  });
  assert.equal(ready.available, true);
  assert.equal(ready.xvfbBin, '/usr/bin/xvfb-run');
});

test('parseWebkitSmokeResult extracts probe JSON and ignores noise or malformed payloads', () => {
  const payload: WebkitSmokeProbeResult = {
    mounted: true,
    rootChildren: 1,
    prototypeFrozen: true,
    route: '/',
    workspaceReady: true,
    agentDeskMounted: true,
    serviceUnavailable: false,
    errorBoundaryTriggered: false,
    errorCount: 0,
    errors: [],
    elapsedMs: 520,
  };
  const parsed = parseWebkitSmokeResult(`boot noise\n${WEBKIT_SMOKE_STDOUT_PREFIX}${JSON.stringify(payload)}\ntrailing`);
  assert.deepEqual(parsed, payload);
  assert.equal(parseWebkitSmokeResult('no marker'), null);
  assert.equal(parseWebkitSmokeResult(`${WEBKIT_SMOKE_STDOUT_PREFIX}{bad json`), null);
  assert.equal(parseWebkitSmokeResult(`${WEBKIT_SMOKE_STDOUT_PREFIX}{"mounted":true}`), null);
});

test('validateWebkitSmokeResult passes clean mount and fails on JS exceptions, blank root, or unfrozen prototype', () => {
  const clean: WebkitSmokeProbeResult = {
    mounted: true,
    rootChildren: 1,
    prototypeFrozen: true,
    route: '/',
    workspaceReady: true,
    agentDeskMounted: true,
    serviceUnavailable: false,
    errorBoundaryTriggered: false,
    errorCount: 0,
    errors: [],
    elapsedMs: 600,
  };
  assert.doesNotThrow(() => validateWebkitSmokeResult(clean, { requireWorkspace: true }));

  assert.throws(
    () => validateWebkitSmokeResult({
      ...clean,
      mounted: false,
      rootChildren: 0,
      errorCount: 1,
      errors: [{ kind: 'TypeError', message: 'Attempted to assign to readonly property' }],
    }),
    /1 JS exception\(s\).*Attempted to assign to readonly property/,
  );

  assert.throws(
    () => validateWebkitSmokeResult({ ...clean, mounted: false, rootChildren: 0 }),
    /#root did not mount/,
  );

  assert.throws(
    () => validateWebkitSmokeResult({ ...clean, prototypeFrozen: false }),
    /freezePrototype/,
  );

  assert.throws(
    () => validateWebkitSmokeResult({ ...clean, errorBoundaryTriggered: true }),
    /ErrorBoundary/,
  );

  assert.throws(
    () => validateWebkitSmokeResult({ ...clean, workspaceReady: false, serviceUnavailable: true }, { requireWorkspace: true }),
    /workspace shell did not settle/,
  );
});
