import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import {
  classifyOmniTerminalState,
  compareOmniSignals,
  evaluateOmniExperimentGate,
  runOmniExperiment,
  spawnOmni,
  verifyRawRecoveryAtGate,
  type OmniExperimentOutcome,
  type OmniRunner,
} from '../integrations/omni.js';
import {
  OMNI_REAL_SAMPLE_SPECS,
  OMNI_V074_EXE_SHA256,
  runOmniSample,
  runOmniSampleWithCleanup,
  validateOmniSampleSpecs,
  verifyPinnedOmniBinary,
} from '../../cli/omni-experiment-run.js';
import {
  validateOmniExperimentRecord,
  type OmniExperimentRecord,
} from '../lifecycle/contracts.js';

type RunnerCall = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  input: string;
};

function runner(
  output = 'FAIL test_a\nwarning: retained',
  retrieveStatus = 0,
): { run: OmniRunner; calls: RunnerCall[] } {
  const calls: RunnerCall[] = [];
  return {
    calls,
    run: (command, args, options) => {
      calls.push({
        command,
        args,
        cwd: options.cwd,
        env: options.env,
        input: options.input,
      });
      return {
        status: args[0] === 'retrieve' ? retrieveStatus : 0,
        stdout: args[0] === 'retrieve' ? 'recovered raw output' : output,
        stderr: '',
      };
    },
  };
}

const tempRoots: string[] = [];

function createTempRoot(): string {
  const path = mkdtempSync(join(tmpdir(), 'nous-omni-'));
  tempRoots.push(path);
  return path;
}

after(() => {
  for (const path of tempRoots) rmSync(path, { recursive: true, force: true });
});

function input(run: OmniRunner, tempRoot: string) {
  return {
    runId: 'run-1',
    commandClass: 'test_runner_output' as const,
    command: 'npm test',
    rawStdout: 'FAIL test_a\nwarning: retained\nnoise '.repeat(20),
    rawStderr: 'TOKEN=abcdefghijklmnop',
    exitCode: 1,
    terminalState: 'failed' as const,
    rawDurationMs: 1000,
    cwd: tempRoot,
    tempRoot,
    runner: run,
    now: () => 1250,
  };
}

test('isolates Omni home and database inside the experiment directory', () => {
  const tempRoot = createTempRoot();
  const fake = runner();
  const result = runOmniExperiment(input(fake.run, tempRoot));
  assert.equal(result.ok, true);
  assert.equal(fake.calls.length, 1);
  const home = fake.calls[0].env.OMNI_HOME;
  const db = fake.calls[0].env.OMNI_DB_PATH;
  assert.equal(typeof home, 'string');
  assert.equal(db, join(String(home), 'omni.db'));
  assert.ok(String(home).startsWith(tempRoot));
  assert.equal(fake.calls[0].cwd, join(tempRoot, 'omni-run-1'));
  assert.equal(existsSync(join(tempRoot, 'omni-run-1')), false);
  assert.equal(existsSync(tempRoot), true);
});

test('uses real Omni pipe mode with isolated roots and a redacted command label', () => {
  const tempRoot = createTempRoot();
  const fake = runner();
  const result = runOmniExperiment({
    ...input(fake.run, tempRoot),
    command: 'npm test TOKEN=abcdefghijklmnop',
  });

  assert.equal(result.ok, true);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.calls[0].args, []);
  assert.equal(fake.calls[0].command, 'omni');
  assert.doesNotMatch(String(fake.calls[0].env.OMNI_CMD), /abcdefghijklmnop/);
  for (const key of [
    'OMNI_HOME',
    'OMNI_DB_PATH',
    'OMNI_CONFIG_HOME',
    'OMNI_DATA_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
  ]) {
    assert.ok(String(fake.calls[0].env[key]).startsWith(tempRoot), key);
  }
});

test('passes only allowlisted operating-system variables to Omni', () => {
  const tempRoot = createTempRoot();
  const fake = runner();
  const result = runOmniExperiment({
    ...input(fake.run, tempRoot),
    env: {
      PATH: 'safe-path',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
      ANTHROPIC_AUTH_TOKEN: 'secret-token',
      HERMES_9ROUTER_LOCAL_KEY: 'secret-key',
      USERPROFILE: 'C:\\Users\\Shared',
      HOME: '/shared-home',
      ARBITRARY_VALUE: 'must-not-cross',
    },
  });

  assert.equal(result.ok, true);
  assert.equal(fake.calls[0].env.PATH, 'safe-path');
  assert.equal(fake.calls[0].env.SystemRoot, 'C:\\Windows');
  assert.equal(fake.calls[0].env.TEMP, 'C:\\Temp');
  for (const key of [
    'ANTHROPIC_AUTH_TOKEN',
    'HERMES_9ROUTER_LOCAL_KEY',
    'USERPROFILE',
    'HOME',
    'ARBITRARY_VALUE',
  ]) {
    assert.equal(fake.calls[0].env[key], undefined, key);
  }
});

test('produces a valid fixed-boundary experiment record without requiring rewind', () => {
  const tempRoot = createTempRoot();
  const fake = runner('FAIL test_a\nwarning: retained');
  const result = runOmniExperiment(input(fake.run, tempRoot));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(validateOmniExperimentRecord(result.record), { ok: true });
  assert.equal(result.record.schemaVersion, '1');
  assert.equal(result.record.storage, 'ephemeral_sqlite');
  assert.equal(result.record.durablePersistence, 'validated_postgres_metadata');
  assert.equal(result.record.rawRetention, 'delete_after_gate');
  assert.equal(result.record.exitCode, 1);
  assert.equal(result.record.terminalState, 'failed');
  assert.equal(result.record.rewindPointer, null);
  assert.equal(result.rewindResolved, null);
  assert.equal(fake.calls.length, 1);
});

test('parses and resolves every emitted Omni retrieve handle', () => {
  const tempRoot = createTempRoot();
  const fake = runner(
    'FAIL test_a\n[OMNI: 12 lines already shown, omni retrieve a1b2c3d4e5f60718]',
  );
  const result = runOmniExperiment(input(fake.run, tempRoot));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rewindResolved, true);
  assert.equal(result.record.rewindPointer?.uri,
    'omni-rewind://run-1/a1b2c3d4e5f60718');
  assert.equal(result.record.rewindPointer?.durable, false);
  assert.equal(result.record.rewindPointer?.freshness, 'missing');
  assert.deepEqual(fake.calls.map((call) => call.args), [
    [],
    ['retrieve', 'a1b2c3d4e5f60718'],
  ]);
});

test('reports an emitted Omni handle that does not resolve', () => {
  const tempRoot = createTempRoot();
  const fake = runner('omni retrieve a1b2c3d4e5f60718', 1);
  const result = runOmniExperiment(input(fake.run, tempRoot));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rewindResolved, false);
  assert.equal(result.record.rewindPointer?.uri,
    'omni-rewind://run-1/a1b2c3d4e5f60718');
});

test('redacts before passing output to Omni or retaining failure excerpt', () => {
  const tempRoot = createTempRoot();
  const fake = runner();
  const result = runOmniExperiment(input(fake.run, tempRoot));
  assert.equal(result.ok, true);
  assert.doesNotMatch(fake.calls[0].input, /abcdefghijklmnop/);
  if (!result.ok) return;
  assert.doesNotMatch(result.distilledOutput, /abcdefghijklmnop/);
});

test('preserves command exit and terminal state independently of Omni result', () => {
  const tempRoot = createTempRoot();
  const fake = runner('short failure');
  const result = runOmniExperiment({ ...input(fake.run, tempRoot), exitCode: 137, terminalState: 'oom' });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.record.exitCode, 137);
  assert.equal(result.record.terminalState, 'oom');
});

test('classifies explicit worker terminal facts without guessing from text', () => {
  assert.equal(classifyOmniTerminalState(0, null, false), 'succeeded');
  assert.equal(classifyOmniTerminalState(1, null, false), 'failed');
  assert.equal(classifyOmniTerminalState(null, 'SIGKILL', false), 'killed');
  assert.equal(classifyOmniTerminalState(null, null, true), 'timeout');
});

test('detects required test and security signal loss', () => {
  assert.equal(compareOmniSignals('FAIL test_a\nwarning: x', 'FAIL test_a\nwarning: x'), true);
  assert.equal(compareOmniSignals('FAIL test_a\nwarning: x', 'all clear'), false);
  assert.equal(compareOmniSignals('Killed\nOOM', 'Killed\nOOM'), true);
  assert.equal(compareOmniSignals('Killed\nOOM', 'summary'), false);
  assert.equal(compareOmniSignals(
    'FAIL test_a\nFAIL test_b\nwarning: retained',
    'FAIL test_a\nwarning: retained',
  ), false);
  assert.equal(compareOmniSignals('SIGSEGV\npanic: aborted', 'summary'), false);
});

test('runner failure returns recovery metadata and still cleans temporary state', () => {
  const tempRoot = createTempRoot();
  const marker = join(tempRoot, 'marker.txt');
  writeFileSync(marker, 'outside-experiment', 'utf8');
  const result = runOmniExperiment(input(() => { throw new Error('binary_missing'); }, tempRoot));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result, {
    ok: false,
    error: 'binary_missing',
    rawDigest: result.rawDigest,
    exitCode: 1,
    terminalState: 'failed',
    rawRecoveryAvailable: true,
  });
  assert.match(result.rawDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(marker, 'utf8'), 'outside-experiment');
});

test('runner exception is redacted before crossing the adapter boundary', () => {
  const tempRoot = createTempRoot();
  const result = runOmniExperiment(input(() => {
    throw new Error('spawn failed TOKEN=abcdefghijklmnop');
  }, tempRoot));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.doesNotMatch(result.error, /abcdefghijklmnop/);
  assert.equal(result.rawRecoveryAvailable, true);
});

test('safe subprocess runner returns binary-not-found as a result', () => {
  const result = spawnOmni(
    'nous-omni-missing-binary-xyz',
    [],
    {
      cwd: process.cwd(),
      env: process.env,
      timeout: 1000,
      shell: false,
      input: '',
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(String(result.stderr), /ENOENT|not found/i);
});

test('directory setup failure returns recovery metadata instead of throwing', () => {
  const tempRoot = createTempRoot();
  writeFileSync(join(tempRoot, 'omni-run-1'), 'blocks directory creation', 'utf8');

  const result = runOmniExperiment(input(runner().run, tempRoot));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /EEXIST|ENOTDIR/);
  assert.match(result.rawDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(result.exitCode, 1);
  assert.equal(result.terminalState, 'failed');
  assert.equal(existsSync(join(tempRoot, 'omni-run-1')), false);
});

test('rejects unsupported command classes and unsafe run ids before invoking runner', () => {
  const tempRoot = createTempRoot();
  let calls = 0;
  const run: OmniRunner = () => { calls++; return { status: 0, stdout: '', stderr: '' }; };
  const unsupported = runOmniExperiment({ ...input(run, tempRoot), commandClass: 'shell_output' as never });
  const unsafe = runOmniExperiment({ ...input(run, tempRoot), runId: '../escape' });
  assert.deepEqual(unsupported, { ok: false, error: 'unsupported_command_class' });
  assert.deepEqual(unsafe, { ok: false, error: 'invalid_run_id' });
  assert.equal(calls, 0);
});

type SuccessfulOmniOutcome = Extract<OmniExperimentOutcome, { ok: true }>;

function record(overrides: Partial<OmniExperimentRecord> = {}): OmniExperimentRecord {
  return {
    schemaVersion: '1',
    runId: 'run-1',
    commandClass: 'test_runner_output',
    commandDigest: 'a'.repeat(64),
    rawDigest: 'b'.repeat(64),
    exitCode: 1,
    terminalState: 'failed',
    bytesBefore: 1000,
    bytesAfter: 600,
    tokensBeforeEstimate: 250,
    tokensAfterEstimate: 150,
    latencyMs: 100,
    signalPreserved: true,
    storage: 'ephemeral_sqlite',
    durablePersistence: 'validated_postgres_metadata',
    rawRetention: 'delete_after_gate',
    rewindPointer: {
      uri: 'omni-rewind://run-1/0',
      trust: 'ephemeral',
      freshness: 'current',
      durable: false,
      maySupportCurrentState: false,
    },
    ...overrides,
  };
}

function outcome(overrides: Partial<Omit<SuccessfulOmniOutcome, 'ok' | 'record'>> & {
  record?: OmniExperimentRecord;
} = {}): SuccessfulOmniOutcome {
  return {
    ok: true,
    record: overrides.record ?? record(),
    rawExitCode: overrides.rawExitCode ?? 1,
    rawTerminalState: overrides.rawTerminalState ?? 'failed',
    rawDurationMs: overrides.rawDurationMs ?? 1000,
    rewindResolved: overrides.rewindResolved === undefined
      ? (overrides.record?.rewindPointer === null ? null : true)
      : overrides.rewindResolved,
  };
}

test('evaluates the complete synthetic Omni experiment gate without claiming a real run', () => {
  const outcomes = Array.from({ length: 20 }, (_, index) => outcome({
    record: record({ runId: `run-${index + 1}` }),
  }));
  const result = evaluateOmniExperimentGate(outcomes, { publicMcpToolsAdded: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.sampleSize, 20);
  assert.equal(result.meanTokenReduction, 0.4);
  assert.deepEqual(result.failures, []);
});

test('Omni experiment gate requires resolution only when a handle was emitted', () => {
  const noHandles = Array.from({ length: 20 }, () => outcome({
    record: record({ rewindPointer: null }),
    rewindResolved: true,
  }));
  assert.equal(
    evaluateOmniExperimentGate(noHandles, { publicMcpToolsAdded: 0 }).ok,
    true,
  );

  const unresolved = Array.from({ length: 20 }, () => outcome({
    rewindResolved: false,
  }));
  assert.deepEqual(
    evaluateOmniExperimentGate(unresolved, { publicMcpToolsAdded: 0 }).failures,
    ['rewind_unresolved'],
  );
});

test('Omni experiment gate rejects every contractual failure mode', () => {
  const cases: Array<[string, OmniExperimentOutcome[], { publicMcpToolsAdded: number }]> = [
    ['sample_size', [outcome()], { publicMcpToolsAdded: 0 }],
    ['token_reduction', Array.from({ length: 20 }, () => outcome({ record: { ...record(), tokensAfterEstimate: 225 } })), { publicMcpToolsAdded: 0 }],
    ['signal_loss', Array.from({ length: 20 }, () => outcome({ record: { ...record(), signalPreserved: false } })), { publicMcpToolsAdded: 0 }],
    ['exit_mismatch', Array.from({ length: 20 }, () => outcome({ rawExitCode: 2 })), { publicMcpToolsAdded: 0 }],
    ['terminal_mismatch', Array.from({ length: 20 }, () => outcome({ rawTerminalState: 'killed' })), { publicMcpToolsAdded: 0 }],
    ['rewind_unresolved', Array.from({ length: 20 }, () => outcome({ rewindResolved: false })), { publicMcpToolsAdded: 0 }],
    ['latency', Array.from({ length: 20 }, () => outcome({ record: { ...record(), latencyMs: 600 } })), { publicMcpToolsAdded: 0 }],
    ['failure_rate', Array.from({ length: 20 }, (_, index) => index === 0 ? { ok: false as const, error: 'omni_failed', rawRecoveryAvailable: true } : outcome()), { publicMcpToolsAdded: 0 }],
    ['public_mcp_added', Array.from({ length: 20 }, () => outcome()), { publicMcpToolsAdded: 1 }],
  ];
  for (const [failure, outcomes, options] of cases) {
    const result = evaluateOmniExperimentGate(outcomes, options);
    assert.equal(result.ok, false, failure);
    assert.deepEqual(result.failures, [failure]);
  }
});

test('Omni experiment gate isolates failed-call raw recovery from failure rate', () => {
  const successes = Array.from({ length: 20 }, () => outcome());
  const unavailable = evaluateOmniExperimentGate([
    ...successes,
    { ok: false, error: 'omni_failed' },
  ], { publicMcpToolsAdded: 0 });
  assert.deepEqual(unavailable.failures, ['raw_recovery_unavailable']);
  assert.equal(unavailable.failureRate, 0.047619);

  const available = evaluateOmniExperimentGate([
    ...successes,
    { ok: false, error: 'omni_failed', rawRecoveryAvailable: true },
  ], { publicMcpToolsAdded: 0 });
  assert.equal(available.ok, true);
  assert.deepEqual(available.failures, []);
});

test('real Omni sample manifest contains exactly 20 allowlisted test files', () => {
  assert.equal(OMNI_REAL_SAMPLE_SPECS.length, 20);
  assert.deepEqual(validateOmniSampleSpecs(OMNI_REAL_SAMPLE_SPECS), {
    ok: true,
  });
  assert.equal(
    new Set(OMNI_REAL_SAMPLE_SPECS.map((spec) => spec.testFile)).size,
    20,
  );
  assert.deepEqual(
    OMNI_REAL_SAMPLE_SPECS.filter((spec) => [
      'architecture/src/lib/__tests__/compression-cache.test.ts',
      'architecture/src/lib/__tests__/context-budget.test.ts',
    ].includes(spec.testFile)),
    [],
  );
});

test('Omni sample validator rejects files outside the fixed manifest', () => {
  assert.deepEqual(validateOmniSampleSpecs([{
    runId: 'real-01',
    testFile: 'architecture/src/lib/__tests__/compression-cache.test.ts',
  }]), {
    ok: false,
    error: 'test_file_not_allowlisted:architecture/src/lib/__tests__/compression-cache.test.ts',
  });
});

test('pinned Omni verifier rejects a substituted binary', () => {
  const root = createTempRoot();
  const binary = join(root, 'omni.exe');
  writeFileSync(binary, 'substituted binary', 'utf8');
  assert.equal(OMNI_V074_EXE_SHA256, '9ffc2985e761479db893dd451d0deb681cd182b01414d2fb3b854938a2f03537');
  assert.deepEqual(verifyPinnedOmniBinary(binary), {
    ok: false,
    error: 'pinned_omni_digest_mismatch',
  });
});

test('Omni sample report excludes passthrough raw command output', () => {
  const rawSecret = 'RAW_SENTINEL_SHOULD_NOT_PERSIST';
  const rawRunner = () => ({
    status: 1,
    stdout: `FAIL expected assertion ${rawSecret}`,
    stderr: 'warning: retained',
    durationMs: 1000,
    terminalState: 'failed' as const,
  });
  const report = runOmniSample({
    specs: OMNI_REAL_SAMPLE_SPECS.slice(0, 1),
    hermesRoot: process.cwd(),
    omniBinary: 'omni',
    tempRoot: createTempRoot(),
    rawRunner,
    omniRunner: (_command, args, options) => ({
      status: 0,
      stdout: args[0] === 'retrieve' ? '' : options.input,
      stderr: '',
    }),
  });

  assert.doesNotMatch(JSON.stringify(report), new RegExp(rawSecret));
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].rawExitCode, 1);
  assert.equal(report.runs[0].ok, true);
  assert.equal(report.durablePersistenceObserved, false);
  if (!report.runs[0].ok) return;
  assert.equal(report.runs[0].record.signalPreserved, true);
  assert.equal(report.runs[0].distilledOutputRetained, false);
  assert.equal(report.runs[0].distilledOutput, null);
});

test('raw recovery verification compares the in-memory redacted bytes to the adapter digest', () => {
  const tempRoot = createTempRoot();
  const rawStdout = 'FAIL expected assertion';
  const rawStderr = 'warning: retained';
  const result = runOmniExperiment({
    ...input(() => ({ status: 1, stderr: 'omni failed' }), tempRoot),
    rawStdout,
    rawStderr,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(
    verifyRawRecoveryAtGate(rawStdout, rawStderr, result.rawDigest),
    true,
  );
  assert.equal(
    verifyRawRecoveryAtGate(rawStdout, rawStderr, '0'.repeat(64)),
    false,
  );
});

test('Omni sample cleanup removes its run root on success and failure', () => {
  for (const fail of [false, true]) {
    const tempRoot = join(createTempRoot(), `sample-${String(fail)}`);
    const run = () => runOmniSampleWithCleanup(tempRoot, () => {
      writeFileSync(join(tempRoot, 'ephemeral.txt'), 'raw', 'utf8');
      if (fail) throw new Error('sample failed');
      return 'done';
    });
    if (fail) assert.throws(run, /sample failed/);
    else assert.equal(run(), 'done');
    assert.equal(existsSync(tempRoot), false);
  }
});

test('Omni sample records adapter failure with raw recovery instead of crashing', () => {
  const report = runOmniSample({
    specs: OMNI_REAL_SAMPLE_SPECS.slice(0, 1),
    hermesRoot: process.cwd(),
    omniBinary: 'omni',
    tempRoot: createTempRoot(),
    rawRunner: () => ({
      status: 0,
      stdout: 'ok',
      stderr: '',
      durationMs: 1000,
      terminalState: 'succeeded',
    }),
    omniRunner: () => ({ status: 1, stderr: 'omni failed' }),
  });

  assert.equal(report.runs[0].ok, false);
  if (report.runs[0].ok) return;
  assert.equal(report.runs[0].rawRecoveryVerifiedAtGate, true);
  assert.equal(report.runs[0].rawRecoveryAvailableAfterGate, false);
  assert.equal(report.gate.failures.includes('failure_rate'), true);
});
