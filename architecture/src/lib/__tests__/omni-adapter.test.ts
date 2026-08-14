import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import {
  classifyOmniTerminalState,
  compareOmniSignals,
  runOmniExperiment,
  type OmniRunner,
} from '../integrations/omni.js';
import { validateOmniExperimentRecord } from '../lifecycle/contracts.js';

function runner(output = 'FAIL test_a\nwarning: retained'): { run: OmniRunner; calls: Array<{ env: NodeJS.ProcessEnv; input: string }> } {
  const calls: Array<{ env: NodeJS.ProcessEnv; input: string }> = [];
  return {
    calls,
    run: (_command, _args, options) => {
      calls.push({ env: options.env, input: options.input });
      return { status: 0, stdout: output, stderr: '' };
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
  assert.equal(existsSync(join(tempRoot, 'omni-run-1')), false);
  assert.equal(existsSync(tempRoot), true);
});

test('produces a valid fixed-boundary experiment record', () => {
  const tempRoot = createTempRoot();
  const result = runOmniExperiment(input(runner().run, tempRoot));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(validateOmniExperimentRecord(result.record), { ok: true });
  assert.equal(result.record.schemaVersion, '1');
  assert.equal(result.record.storage, 'ephemeral_sqlite');
  assert.equal(result.record.durablePersistence, 'validated_postgres_metadata');
  assert.equal(result.record.rawRetention, 'delete_after_gate');
  assert.equal(result.record.exitCode, 1);
  assert.equal(result.record.terminalState, 'failed');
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
  });
  assert.match(result.rawDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(marker, 'utf8'), 'outside-experiment');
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
