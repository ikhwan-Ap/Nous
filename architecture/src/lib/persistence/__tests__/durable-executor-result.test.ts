import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { findForbiddenPayloadKey } from '../../lifecycle/contracts.js';
import {
  projectDurableExecutorResult,
  projectDurableExternalWorkerEvidence,
  taskDigestLabel,
} from '../durable-executor-result.js';

const SECRET = 'sk-ant-SYNTHETIC0000TESTONLY000000';

test('durable executor projection keeps bounded command facts without raw output or source bodies', () => {
  const durable = projectDurableExecutorResult({
    status: 'executed',
    patchesApplied: [{
      path: 'src/a.ts',
      applied: true,
      originalChars: 100,
      newChars: 101,
      backupPath: 'scratch/a.bak',
      backupDigest: 'a'.repeat(64),
      reason: `raw failure ${SECRET}`,
    }],
    commandsRun: [{
      command: 'node --check src/a.ts',
      exitCode: 1,
      stdout: `normal\nFAIL ${SECRET}`,
      stderr: `Error: ${SECRET}`,
      stderrTail: `tail ${SECRET}`,
      durationMs: 12,
      allowed: true,
    }],
    judge: {
      verdict: 'clean',
      conflicts: [],
      clean: true,
      summary: `raw summary ${SECRET}`,
      appliedPatches: [],
      rejectedPatches: [],
      commands: [{ stdout: SECRET }],
    },
    workerJudge: {
      verdict: 'clean',
      conflicts: [],
      clean: true,
      summary: `raw summary ${SECRET}`,
      appliedPatches: [],
      rejectedPatches: [],
      commands: [{ stderr: SECRET }],
    },
    gate: { verdict: 'allow', input: `prompt ${SECRET}` },
    reason: `raw reason ${SECRET}`,
    artifacts: ['safe/artifact.json'],
    workers: [{ prompt: SECRET, patch: { oldString: SECRET, newString: 'x' } }],
  });

  const serialized = JSON.stringify(durable);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(serialized.includes('node --check src/a.ts'), false);
  assert.equal(findForbiddenPayloadKey(durable), null);
  assert.equal(durable.commandsRun[0]?.exitCode, 1);
  assert.equal(durable.commandsRun[0]?.stdoutBytes, Buffer.byteLength(`normal\nFAIL ${SECRET}`));
  assert.equal(durable.commandsRun[0]?.stderrBytes, Buffer.byteLength(`Error: ${SECRET}`));
  assert.equal(durable.commandsRun[0]?.signalCount, 2);
  assert.match(durable.commandsRun[0]?.commandDigest ?? '', /^[a-f0-9]{64}$/);
  assert.match(durable.commandsRun[0]?.signalDigest ?? '', /^[a-f0-9]{64}$/);
  assert.equal(durable.patchesApplied[0]?.backupDigest, 'a'.repeat(64));
  assert.equal('backupPath' in (durable.patchesApplied[0] ?? {}), false);
  assert.equal(durable.workerJudge?.verdict, 'clean');
});

test('durable external-worker projection parses in memory but persists metadata only', () => {
  const durable = projectDurableExternalWorkerEvidence({
    batch: {
      id: 'executor-1',
      role: 'executor',
      tool: 'opencode',
      model: 'model-id',
      batchIndex: 0,
      source: 'primary',
    },
    command: 'opencode',
    args: ['run', '--dir', 'repo', `prompt ${SECRET}`],
    exitCode: 1,
    durationMs: 25,
    stdoutTail: `{"patches":[{"oldString":"${SECRET}"}]}`,
    stderrTail: `fatal ${SECRET}`,
    parsed: {
      ok: true,
      contract: {
        verdict: 'PASS',
        confidence: 0.9,
        patches: [{ path: 'a.ts', oldString: SECRET, newString: 'x' }],
      },
    },
  });

  const serialized = JSON.stringify(durable);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(findForbiddenPayloadKey(durable), null);
  assert.equal(durable.batchId, 'executor-1');
  assert.equal(durable.exitCode, 1);
  assert.equal(durable.parseStatus, 'ok');
  assert.match(durable.outputDigest, /^[a-f0-9]{64}$/);
});

test('task digest label is deterministic and never stores task text', () => {
  const label = taskDigestLabel(`implement ${SECRET}`);
  assert.match(label, /^sha256:[a-f0-9]{64}$/);
  assert.equal(label.includes(SECRET), false);
});

test('runner and PostgreSQL writer both project before durable serialization', () => {
  const runner = readFileSync(new URL('../../../executor-runner.ts', import.meta.url), 'utf8');
  const persistence = readFileSync(new URL('../executor-job-persistence.ts', import.meta.url), 'utf8');
  assert.match(runner, /projectDurableExecutorResult\(result\)/);
  assert.match(persistence, /projectDurableExecutorResult\(result\)/);
  assert.doesNotMatch(persistence, /JSON\.stringify\(result\)/);
  assert.match(persistence, /digestLabel\(opts\.approvalScope\)/);
  assert.doesNotMatch(persistence, /opts\.approvalScope \?\? null/);
});

test('executor artifacts project external-worker evidence before serialization', () => {
  const pool = readFileSync(new URL('../executor-pool.ts', import.meta.url), 'utf8');
  assert.match(pool, /projectDurableExternalWorkerEvidence\(editResult\.evidence\)/);
});

test('executor status and lifecycle events publish task digests, never task text', () => {
  const runner = readFileSync(new URL('../../../executor-runner.ts', import.meta.url), 'utf8');
  const dispatch = readFileSync(new URL('../executor-dispatch.ts', import.meta.url), 'utf8');
  const pool = readFileSync(new URL('../executor-pool.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(runner, /task:\s*\(input\.task \?\? ''\)\.slice/);
  assert.doesNotMatch(dispatch, /payload:\s*\{[\s\S]{0,180}task:\s*\(input\.task/);
  assert.doesNotMatch(pool, /emitExecutorEvent\([^\n]+\{\s*task:/);
  assert.match(runner, /taskDigest:\s*taskDigestLabel/);
  assert.match(dispatch, /taskDigest:\s*taskDigestLabel/);
  assert.match(dispatch, /approvalScopeDigest:\s*digestLabel/);
  assert.doesNotMatch(dispatch, /payload:[\s\S]{0,300}approvalScope:\s*input\.approvalScope/);
  assert.match(pool, /taskDigest:\s*taskDigestLabel/);
  assert.doesNotMatch(pool, /emitExecutorEvent\('executor:failed'[\s\S]{0,180}\breason:/);
  assert.match(pool, /errorCode:\s*'executor_failed'/);
  assert.match(pool, /errorDigest:\s*digestLabel/);
});

test('raw executor dispatch input lives in OS-temp attempt scratch, not runtime evidence', () => {
  const dispatch = readFileSync(new URL('../executor-dispatch.ts', import.meta.url), 'utf8');
  const runner = readFileSync(new URL('../../../executor-runner.ts', import.meta.url), 'utf8');
  assert.match(dispatch, /mkdtempSync\(join\(tmpdir\(\), 'nous-executor-/);
  assert.doesNotMatch(dispatch, /const inputPath = join\(dir, `\$\{jobId\}\.input\.json`\)/);
  assert.match(runner, /unlinkSync\(inputPath\)/);
  assert.match(runner, /rmdirSync\(dirname\(inputPath\)\)/);
});
