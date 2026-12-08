import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { findForbiddenPayloadKey } from '../../lifecycle/contracts.js';
import {
  projectDurableExecutorResult,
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

test('task digest label is deterministic and never stores task text', () => {
  const label = taskDigestLabel(`implement ${SECRET}`);
  assert.match(label, /^sha256:[a-f0-9]{64}$/);
  assert.equal(label.includes(SECRET), false);
});

test('quarantined executor execution sources do not serialize raw results or task text', () => {
  const dispatch = readFileSync(new URL('../executor-dispatch.ts', import.meta.url), 'utf8');
  const poolUrl = new URL('../executor-pool.ts', import.meta.url);
  assert.doesNotMatch(dispatch, /payload:\s*\{[\s\S]{0,180}task:\s*\(input\.task/);
  assert.doesNotMatch(dispatch, /approvalScope:\s*input\.approvalScope/);
  if (existsSync(poolUrl)) {
    const pool = readFileSync(poolUrl, 'utf8');
    assert.doesNotMatch(pool, /projectDurableExternalWorkerEvidence/);
    assert.doesNotMatch(pool, /emitExecutorEvent\([^\n]+\{\s*task:/);
  }
});
