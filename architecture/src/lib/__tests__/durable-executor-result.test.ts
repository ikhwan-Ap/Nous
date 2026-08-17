import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { findForbiddenPayloadKey } from '../lifecycle/contracts.js';
import {
  projectDurableAdvisorStage,
  projectDurableComposerResult,
  projectDurableExecutorResult,
  projectDurableExternalWorkerEvidence,
  taskDigestLabel,
} from '../persistence/durable-executor-result.js';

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

test('durable advisor-stage projection strips answer, errors, attempts, and executor output', () => {
  const durable = projectDurableAdvisorStage({
    status: 'success',
    role: 'reviewer',
    model: 'model-id',
    answer: `raw answer ${SECRET}`,
    durationMs: 44,
    parseError: `parse ${SECRET}`,
    artifactPath: 'safe/advisor.json',
    executorResults: [{ command: 'npm test', stdout: SECRET, stderr: SECRET, exitCode: 1, allowed: true }],
    patchResults: [{ path: 'src/a.ts', applied: false, reason: SECRET, backupPath: SECRET }],
    attempts: [{ model: 'model-id', status: 'error', durationMs: 4, reason: SECRET }],
  });

  const serialized = JSON.stringify(durable);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(findForbiddenPayloadKey(durable), null);
  assert.match(durable.answerDigest ?? '', /^[a-f0-9]{64}$/);
  assert.equal(durable.parseStatus, 'error');
  assert.equal(durable.commandCount, 1);
  assert.equal(durable.patchCount, 1);
  assert.equal(durable.attemptCount, 1);
});

test('durable composer projection keeps aggregate facts without answers, findings, or source excerpts', () => {
  const durable = projectDurableComposerResult({
    mode: 'batch_audit',
    projectSlug: 'hermes',
    filesMatched: 2,
    roles: ['reviewer'],
    severityCounts: { high: 1 },
    finalJudge: { verdict: 'needs_review', score: 55, reasons: [SECRET], judges: [{ summary: SECRET }] },
    findings: [{ file: 'src/a.ts', summary: SECRET }],
    pipelineNotes: [{ message: SECRET }],
    batches: [{ results: [{ summary: SECRET }] }],
    artifactPath: 'safe/batch.json',
  });

  const serialized = JSON.stringify(durable);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(findForbiddenPayloadKey(durable), null);
  assert.equal(durable.filesMatched, 2);
  assert.equal(durable.findingCount, 1);
  assert.equal(durable.finalVerdict, 'needs_review');
});

test('runner and PostgreSQL writer both project before durable serialization', () => {
  const runner = readFileSync(new URL('../../executor-runner.ts', import.meta.url), 'utf8');
  const persistence = readFileSync(new URL('../persistence/executor-job-persistence.ts', import.meta.url), 'utf8');
  const advisorPersistence = readFileSync(new URL('../persistence/advisor-persistence.ts', import.meta.url), 'utf8');
  assert.match(runner, /projectDurableExecutorResult\(result\)/);
  assert.match(persistence, /projectDurableExecutorResult\(result\)/);
  assert.doesNotMatch(persistence, /JSON\.stringify\(result\)/);
  assert.match(persistence, /digestLabel\(opts\.approvalScope\)/);
  assert.doesNotMatch(persistence, /opts\.approvalScope \?\? null/);
  assert.match(advisorPersistence, /projectDurableAdvisorStage\(outcome\)/);
  assert.doesNotMatch(advisorPersistence, /opts\.question\.slice/);
  assert.doesNotMatch(advisorPersistence, /result\.reason[^\n]*\.slice/);
  assert.doesNotMatch(advisorPersistence, /reason\.slice/);
  assert.doesNotMatch(advisorPersistence, /\.answer\s*\?\?\s*''\)\.slice/);
  assert.doesNotMatch(advisorPersistence, /JSON\.stringify\([^\n]*\.executorResults\)/);
});

test('durable artifact writers never serialize raw worker evidence or answer bodies', () => {
  const pool = readFileSync(new URL('../persistence/executor-pool.ts', import.meta.url), 'utf8');
  const advisor = readFileSync(new URL('../persistence/advisor-loop.ts', import.meta.url), 'utf8');
  assert.match(pool, /projectDurableExternalWorkerEvidence\(editResult\.evidence\)/);
  assert.match(advisor, /projectDurableExternalWorkerEvidence\(evidence\)/);
  assert.doesNotMatch(advisor, /raw:\s*result\.answer/);
  assert.doesNotMatch(advisor, /\{\s*status:\s*'external-worker',\s*evidence,\s*patchResults,\s*executorResults\s*\}/);
});

test('executor status and lifecycle events publish task digests, never task text', () => {
  const runner = readFileSync(new URL('../../executor-runner.ts', import.meta.url), 'utf8');
  const dispatch = readFileSync(new URL('../persistence/executor-dispatch.ts', import.meta.url), 'utf8');
  const pool = readFileSync(new URL('../persistence/executor-pool.ts', import.meta.url), 'utf8');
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

test('composer durable writers project results and never write raw judge inputs', () => {
  const dispatch = readFileSync(new URL('../persistence/composer-dispatch.ts', import.meta.url), 'utf8');
  const forensics = readFileSync(new URL('../analysis/project-forensics.ts', import.meta.url), 'utf8');
  assert.match(dispatch, /questionDigest:\s*digestLabel\(input\.question\)/);
  assert.match(dispatch, /projectDurableComposerResult\(result\)/);
  assert.doesNotMatch(dispatch, /question:\s*input\.question\.slice/);
  assert.doesNotMatch(dispatch, /progress:[^\n]*message:\s*`Composer job failed: \$\{error\}`/);
  assert.match(forensics, /projectDurableComposerResult\(result\)/);
  assert.doesNotMatch(forensics, /judge-inputs/);
  assert.doesNotMatch(forensics, /JSON\.stringify\(result, null, 2\)/);
});

test('task-swarm canonical artifact and job row retain metadata only', () => {
  const swarm = readFileSync(new URL('../tools/task-swarm.ts', import.meta.url), 'utf8');
  assert.match(swarm, /questionDigest:\s*digestLabel\(result\.question\)/);
  assert.doesNotMatch(swarm, /writeFileSync\(file, JSON\.stringify\(result/);
  assert.doesNotMatch(swarm, /opts\.question\.slice/);
  assert.doesNotMatch(swarm, /metadata[^\n]*aggregate:\s*result\.aggregate/);
  assert.match(swarm, /conflictCount:\s*result\.aggregate\.conflicts\.length/);
});

test('raw executor dispatch input lives in OS-temp attempt scratch, not runtime evidence', () => {
  const dispatch = readFileSync(new URL('../persistence/executor-dispatch.ts', import.meta.url), 'utf8');
  const runner = readFileSync(new URL('../../executor-runner.ts', import.meta.url), 'utf8');
  assert.match(dispatch, /mkdtempSync\(join\(tmpdir\(\), 'nous-executor-/);
  assert.doesNotMatch(dispatch, /const inputPath = join\(dir, `\$\{jobId\}\.input\.json`\)/);
  assert.match(runner, /unlinkSync\(inputPath\)/);
  assert.match(runner, /rmdirSync\(dirname\(inputPath\)\)/);
});
