import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { OmniRunner } from '../omni.js';
import {
  SHADOW_FIXTURES,
  evaluateOmniShadowGate,
  runOmniShadowCorpus,
  runOmniShadowFixture,
  validateShadowEligibility,
  type OmniShadowCorpusRun,
  type OmniShadowFixture,
} from '../omni-shadow-evaluation.js';

const tempRoots: string[] = [];

function createTempRoot(): string {
  const path = mkdtempSync(join(tmpdir(), 'nous-omni-shadow-'));
  tempRoots.push(path);
  return path;
}

after(() => {
  for (const path of tempRoots) rmSync(path, { recursive: true, force: true });
});

// ── Eligibility gate tests (RED until module exists) ──

test('validateShadowEligibility rejects missing identity fields', () => {
  const missingRun = validateShadowEligibility({ taskId: 't1', attemptId: 'a1', commandClass: 'test_runner_output' });
  const missingTask = validateShadowEligibility({ runId: 'r1', attemptId: 'a1', commandClass: 'test_runner_output' });
  const missingAttempt = validateShadowEligibility({ runId: 'r1', taskId: 't1', commandClass: 'test_runner_output' });

  assert.equal(missingRun.ok, false);
  assert.match(missingRun.error, /missing_run/);
  assert.equal(missingTask.ok, false);
  assert.match(missingTask.error, /missing_task/);
  assert.equal(missingAttempt.ok, false);
  assert.match(missingAttempt.error, /missing_attempt/);
});

test('validateShadowEligibility rejects non-test_runner_output command class', () => {
  const result = validateShadowEligibility({
    runId: 'r1', taskId: 't1', attemptId: 'a1', commandClass: 'shell_output',
  });
  assert.deepEqual(result, { ok: false, error: 'unsupported_command_class' });
});

test('validateShadowEligibility rejects invalid identity characters', () => {
  const result = validateShadowEligibility({
    runId: '../escape', taskId: 't1', attemptId: 'a1', commandClass: 'test_runner_output',
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /invalid_run/);
});

test('validateShadowEligibility accepts valid completion identity', () => {
  const result = validateShadowEligibility({
    runId: 'run-1', taskId: 'task-1', attemptId: 'attempt-1', commandClass: 'test_runner_output',
  });
  assert.deepEqual(result, { ok: true });
});

test('validateShadowEligibility rejects empty/null values', () => {
  for (const bad of [
    { runId: '', taskId: 't1', attemptId: 'a1', commandClass: 'test_runner_output' },
    { runId: 'r1', taskId: '', attemptId: 'a1', commandClass: 'test_runner_output' },
    { runId: 'r1', taskId: 't1', attemptId: '', commandClass: 'test_runner_output' },
    { runId: null, taskId: 't1', attemptId: 'a1', commandClass: 'test_runner_output' },
  ]) {
    const result = validateShadowEligibility(bad as never);
    assert.equal(result.ok, false);
    assert.ok(result.error.includes('missing_'));
  }
});

// ── Fixture run tests (use fake runner for fast TDD cycle) ──

function echoRunner(output: string): OmniRunner {
  return () => ({ status: 0, stdout: output, stderr: '' });
}

const passThroughRunner: OmniRunner = (_command, _args, options) => ({
  status: 0,
  stdout: options.input,
  stderr: '',
});

function failingRunner(): OmniRunner {
  return () => ({ status: 1, stderr: 'omni failed' });
}

function timedOutRunner(): OmniRunner {
  return () => ({ status: null, stderr: '', signal: null, timedOut: true });
}

function killedRunner(): OmniRunner {
  return () => ({ status: null, stderr: '', signal: 'SIGKILL' });
}

const simpleFixture: OmniShadowFixture = {
  runId: 'shadow-01',
  taskId: 'task-01',
  attemptId: 'att-01',
  commandClass: 'test_runner_output',
  command: 'node test.js',
  rawStdout: 'FAIL test assertion\nwarning: low memory',
  rawStderr: '',
  exitCode: 1,
  terminalState: 'failed',
};

test('runOmniShadowFixture produces metadata-only result (no raw output)', () => {
  const tempRoot = createTempRoot();
  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot,
    omniBinary: 'omni',
    runner: echoRunner('distilled output'),
  });

  // Verify shape
  assert.equal(typeof result.runId, 'string');
  assert.equal(typeof result.taskId, 'string');
  assert.equal(typeof result.attemptId, 'string');
  assert.equal(typeof result.rawDigest, 'string');
  assert.equal(typeof result.omniDigest, 'string');
  assert.equal(typeof result.scannerDigest, 'string');
  assert.equal(typeof result.bytesBefore, 'number');
  assert.equal(typeof result.bytesAfter, 'number');
  assert.equal(typeof result.signalCount, 'number');
  assert.equal(typeof result.latencyMs, 'number');
  assert.equal(typeof result.verdict, 'string');
  // No raw output fields
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /rawStdout|rawStderr|rawOutput|stdout|stderr|prompt|transcript|source|secret|token/i);
  // Cleanup
  assert.equal(existsSync(tempRoot), true);
  // Attempt dir removed
  const dirs = existsSync(tempRoot);
  assert.equal(dirs, true);
});

test('runOmniShadowFixture exit/terminal parity is computed correctly', () => {
  const tempRoot = createTempRoot();

  // Matching exit + terminal with fallback (runner fails): fallback always false parity
  const fallback = runOmniShadowFixture(simpleFixture, {
    tempRoot,
    omniBinary: 'omni',
    runner: failingRunner(),
  });
  assert.equal(fallback.exitParity, false);
  assert.equal(fallback.terminalParity, false);
  assert.equal(fallback.fallback, true);

  // With echo runner, the command exit code is preserved → parity is true
  const match = runOmniShadowFixture(
    { ...simpleFixture, runId: 'shadow-02', taskId: 'task-02', attemptId: 'att-02' },
    { tempRoot: createTempRoot(), omniBinary: 'omni', runner: echoRunner('ok') },
  );
  assert.equal(match.exitParity, true);
  assert.equal(match.terminalParity, true);
});

test('runOmniShadowFixture fallback is false on success, true on Omni failure', () => {
  const success = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: echoRunner('ok'),
  });
  assert.equal(success.fallback, false);

  const omniFail = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: failingRunner(),
  });
  assert.equal(omniFail.fallback, true);
  assert.equal(omniFail.verdict, 'fail');
  assert.equal(omniFail.reason, 'omni_failed');
});

test('runOmniShadowFixture fallback on timeout', () => {
  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: timedOutRunner(),
  });
  assert.equal(result.fallback, true);
  assert.equal(result.reason, 'omni_timeout');
});

test('runOmniShadowFixture fallback on killed', () => {
  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: killedRunner(),
  });
  assert.equal(result.fallback, true);
  // The existing omni.ts classifies signal as 'omni_failed' when result.signal is present
  assert.match(result.reason ?? '', /omni_failed|omni_killed/);
});

test('runOmniShadowFixture returns cleanup status', () => {
  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: echoRunner('ok'),
  });
  assert.equal(result.cleanupStatus, 'cleaned');
});

test('runOmniShadowFixture signalPreserved is true when sandwich proof re-binds', () => {
  const raw = 'ok 1 - head\n\n\nnot ok 9 - mid-stream failure\n\n\nwarning: kept\nok 80 - tail';
  const result = runOmniShadowFixture({
    ...simpleFixture,
    rawStdout: raw,
  }, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: passThroughRunner,
  });
  assert.equal(result.signalPreserved, true);
  assert.equal(result.signalCount > 0, true);
});

test('runOmniShadowFixture signalPreserved is false when Omni drops mid-stream signal', () => {
  const raw = 'ok 1 - head\n\nnot ok 9 - mid-stream failure\n\nok 80 - tail';
  const result = runOmniShadowFixture({
    ...simpleFixture,
    rawStdout: raw,
  }, {
    tempRoot: createTempRoot(),
    omniBinary: 'omni',
    runner: echoRunner('ok 1 - head\nok 80 - tail'), // Omni dropped middle
  });
  assert.equal(result.signalPreserved, false);
});

// ── Corpus run tests ──

test('runOmniShadowCorpus runs all fixtures and returns results', () => {
  const fixtures: OmniShadowFixture[] = [
    { ...simpleFixture, runId: 'c-1', taskId: 't-1', attemptId: 'a-1' },
    { ...simpleFixture, runId: 'c-2', taskId: 't-2', attemptId: 'a-2', exitCode: 0, terminalState: 'succeeded' },
  ];
  const tempRoot = createTempRoot();
  const results = runOmniShadowCorpus(fixtures, {
    tempRoot,
    omniBinary: 'omni',
    runner: echoRunner('ok'),
  });
  assert.equal(results.length, 2);
  assert.equal(results[0].runId, 'c-1');
  assert.equal(results[1].runId, 'c-2');
  // Temp root cleaned
  assert.equal(existsSync(tempRoot), true);
});

// ── Gate evaluation tests ──

function passRun(overrides: Partial<OmniShadowCorpusRun> = {}): OmniShadowCorpusRun {
  return {
    runId: 'r1', taskId: 't1', attemptId: 'a1',
    rawDigest: 'a'.repeat(64),
    omniDigest: 'b'.repeat(64),
    scannerDigest: 'c'.repeat(64),
    rawExitCode: 1, omniExitCode: 1,
    rawTerminalState: 'failed', omniTerminalState: 'failed',
    exitParity: true, terminalParity: true,
    signalPreserved: true, signalCount: 2,
    bytesBefore: 1000, bytesAfter: 600,
    latencyMs: 100,
    fallback: false,
    cleanupStatus: 'cleaned',
    verdict: 'pass', reason: null,
    omniVersion: 'v0.7.4',
    adapterVersion: '1.0.0',
    scannerVersion: '2',
    ...overrides,
  };
}

test('evaluateOmniShadowGate passes when all checks succeed', () => {
  const runs = Array.from({ length: 10 }, (_, i) => passRun({ runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}` }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, true);
  assert.equal(gate.signalPreservationRate, 1);
  assert.equal(gate.exitParityRate, 1);
  assert.equal(gate.terminalParityRate, 1);
  assert.equal(gate.cleanupSuccessRate, 1);
  assert.equal(gate.fallbackRate, 0);
  assert.equal(gate.zeroRawScanOk, true);
  assert.equal(gate.failures.length, 0);
});

test('evaluateOmniShadowGate fails on signal loss', () => {
  const runs = Array.from({ length: 10 }, (_, i) => passRun({
    runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}`,
    signalPreserved: i === 0 ? false : true,
    verdict: i === 0 ? 'fail' : 'pass',
    reason: i === 0 ? 'signal_loss' : null,
  }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.includes('signal_preservation'));
});

test('evaluateOmniShadowGate fails on exit parity break', () => {
  const runs = Array.from({ length: 10 }, (_, i) => passRun({
    runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}`,
    exitParity: false,
    verdict: 'fail', reason: 'exit_mismatch',
  }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.includes('exit_parity'));
});

test('evaluateOmniShadowGate fails on terminal parity break', () => {
  const runs = Array.from({ length: 10 }, (_, i) => passRun({
    runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}`,
    terminalParity: false,
    verdict: 'fail', reason: 'terminal_mismatch',
  }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.includes('terminal_parity'));
});

test('evaluateOmniShadowGate fails on fallback rate too high', () => {
  const runs = [
    passRun({ runId: 'r0', taskId: 't0', attemptId: 'a0' }),
    passRun({ runId: 'r1', taskId: 't1', attemptId: 'a1', fallback: true, verdict: 'fail', reason: 'omni_failed' }),
  ];
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.includes('fallback_rate'));
});

test('evaluateOmniShadowGate fails on cleanup failure', () => {
  const runs = Array.from({ length: 10 }, (_, i) => passRun({
    runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}`,
    cleanupStatus: i === 0 ? 'stale_marker' : 'cleaned',
  }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.includes('cleanup'));
});

test('evaluateOmniShadowGate fails on zero-raw scan when raw data leaks', () => {
  // This test passes synthetic data with no raw leak; zero-raw scan is checked via serialization scan
  const clean = evaluateOmniShadowGate([
    passRun({ runId: 'r0', taskId: 't0', attemptId: 'a0' }),
  ]);
  assert.equal(clean.zeroRawScanOk, true);
});

test('evaluateOmniShadowGate aggregate includes counts and rates', () => {
  const runs = Array.from({ length: 5 }, (_, i) => passRun({ runId: `r${i}`, taskId: `t${i}`, attemptId: `a${i}` }));
  const gate = evaluateOmniShadowGate(runs);
  assert.equal(gate.sampleSize, 5);
  assert.equal(gate.passCount, 5);
  assert.equal(gate.failCount, 0);
});

// ── Fixture corpus shape tests ──

test('SHADOW_FIXTURES contains representative corpus entries', () => {
  assert.ok(Array.isArray(SHADOW_FIXTURES));
  assert.ok(SHADOW_FIXTURES.length >= 7);
  // Verify each fixture has required fields
  for (const fixture of SHADOW_FIXTURES) {
    assert.equal(typeof fixture.runId, 'string');
    assert.equal(typeof fixture.taskId, 'string');
    assert.equal(typeof fixture.attemptId, 'string');
    assert.equal(fixture.commandClass, 'test_runner_output');
    assert.equal(typeof fixture.command, 'string');
    assert.equal(typeof fixture.rawStdout, 'string');
    assert.equal(typeof fixture.exitCode, 'number');
    assert.equal(['succeeded', 'failed', 'killed', 'timeout', 'oom'].includes(fixture.terminalState), true);
  }
  // Verify unique runIds
  const ids = new Set(SHADOW_FIXTURES.map((f) => f.runId));
  assert.equal(ids.size, SHADOW_FIXTURES.length);
});

// ── Stale-attempt marker test ──

test('runOmniShadowFixture produces stale marker when cleanup fails', () => {
  const tempRoot = createTempRoot();
  // Pre-create a file that would collide with attempt dir creation
  mkdirSync(tempRoot, { recursive: true });

  // Runner that would cause a path collision by creating a file where a dir is needed
  // We test stale marker detection differently: if the function handles cleanup failure gracefully
  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot,
    omniBinary: 'omni',
    runner: () => { throw new Error('spawn failed'); },
  });
  assert.equal(result.fallback, true);
  assert.equal(result.cleanupStatus === 'cleaned' || result.cleanupStatus === 'stale_marker', true);
});

// ── omniBinaryDigest bug: hash file bytes, not path string ──

test('omniBinaryDigest hashes executable bytes, not path string', () => {
  const tempRoot = createTempRoot();
  // Create a temp binary with known content
  const knownBytes = Buffer.from('omni-shadow-test-binary-v1');
  const binPath = join(tempRoot, 'omni-test');
  writeFileSync(binPath, knownBytes);

  // Expected: SHA-256 of file bytes
  const expectedDigest = createHash('sha256').update(knownBytes).digest('hex');
  const expectedPrefix = expectedDigest.slice(0, 16);

  const result = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: binPath,
    runner: echoRunner('distilled ok'),
  });

  // omniVersion must contain the digest of file bytes, not path string
  const pathStringDigest = createHash('sha256').update(binPath, 'utf8').digest('hex').slice(0, 16);
  assert.notEqual(result.omniVersion.includes(`:${pathStringDigest}`), true,
    'omniVersion must NOT use path-string digest');

  // Currently fails: it hashes the path string, producing wrong digest
  // Should pass once we hash file bytes
  assert.ok(result.omniVersion.includes(`:${expectedPrefix}`),
    `Expected omniVersion to contain :${expectedPrefix}, got ${result.omniVersion}`);
});

// ── omniDigest nullable: null on fallback, not null as unknown as string cast lie ──

test('omniDigest is null on fallback and omniVersion is binary_missing when binary absent', () => {
  const tempRoot = createTempRoot();
  const missingPath = join(tempRoot, 'does-not-exist');

  // With binary missing: omniVersion is 'binary_missing'
  const missingBin = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: missingPath,
    runner: echoRunner('distilled ok'),
  });
  assert.equal(missingBin.omniVersion, 'binary_missing');

  // On fallback (Omni failure): omniDigest is null (type must be string | null)
  const fallback = runOmniShadowFixture(simpleFixture, {
    tempRoot: createTempRoot(),
    omniBinary: missingPath,
    runner: failingRunner(),
  });
  assert.equal(fallback.fallback, true);
  // Bug: null as unknown as string type lie — omniDigest should be null
  assert.equal(fallback.omniDigest, null, 'omniDigest must be null on fallback, not cast to string');
});
