import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapAgentJobStatus,
  normalizeAgentJobStatus,
  looksLikeExecutorJobId,
  resolveJobLaneHint,
} from '../persistence/job-status-facade.js';

test('finished maps to succeeded with terminal stopPolling and percent 100', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'composer-1',
    status: 'finished',
    progress: { phase: 'completed', progress: 1, message: 'Composer job completed.', pollIntervalMs: 5000 },
    pollIntervalMs: 5000,
    task: { taskId: 'composer-1', status: 'completed' },
  }, 'composer');

  assert.equal(mapAgentJobStatus('finished'), 'succeeded');
  assert.equal(normalized.status, 'succeeded');
  assert.equal(normalized.percent, 100);
  assert.equal(normalized.terminal, true);
  assert.equal(normalized.stopPolling, true);
  assert.equal(normalized.phase, 'completed');
  assert.equal(normalized.message, 'Composer job completed.');
  assert.equal(normalized.lane, 'composer');
  assert.equal(normalized.pollIntervalMs, 5000);
  assert.equal(normalized.progressEstimated, false);
  // original nested progress preserved
  assert.equal(normalized.progress?.progress, 1);
});

test('missing maps to not_found terminal without success-looking percent', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'missing-job',
    status: 'missing',
    progress: { phase: 'failed', progress: 1, message: 'Job not found.' },
  }, 'composer');

  assert.equal(mapAgentJobStatus('missing'), 'not_found');
  assert.equal(normalized.status, 'not_found');
  assert.equal(normalized.terminal, true);
  assert.equal(normalized.stopPolling, true);
  assert.equal(normalized.percent, null);
  assert.equal(normalized.progressEstimated, false);
});

test('running percent comes from progress ratio and marks estimated without workUnits', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'exec-1',
    status: 'running',
    progress: { phase: 'in_process', progress: 0.42, message: 'Job running; progress estimated from elapsed time.', pollIntervalMs: 8000 },
    pollIntervalMs: 8000,
  }, 'executor');

  assert.equal(normalized.status, 'running');
  assert.equal(normalized.percent, 42);
  assert.equal(normalized.terminal, false);
  assert.equal(normalized.stopPolling, false);
  assert.equal(normalized.lane, 'executor');
  assert.equal(normalized.phase, 'in_process');
  assert.equal(normalized.progressEstimated, true);
});

test('running with workUnits is measured not estimated', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'composer-wu',
    status: 'running',
    progress: {
      phase: 'in_process',
      progress: 0.35,
      message: 'Composer job running; heartbeat active.',
      workUnits: { completed: 1, total: 3, currentLabel: 'role_execution' },
    },
  }, 'composer');

  assert.equal(normalized.percent, 35);
  assert.equal(normalized.progressEstimated, false);
});

test('running without numeric progress yields null percent', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'composer-2',
    status: 'running',
    progress: { phase: 'in_process', message: 'Working.' },
  }, 'composer');

  assert.equal(normalized.percent, null);
  assert.equal(normalized.terminal, false);
  assert.equal(normalized.progressEstimated, false);
});

test('auto lane prefers executor for exec-/executor ids', () => {
  assert.equal(looksLikeExecutorJobId('exec-123'), true);
  assert.equal(looksLikeExecutorJobId('executor-abc'), true);
  assert.equal(looksLikeExecutorJobId('composer-123'), false);
  assert.equal(resolveJobLaneHint('exec-9', 'auto'), 'executor');
  assert.equal(resolveJobLaneHint('composer-9', 'auto'), 'auto');
  assert.equal(resolveJobLaneHint('exec-9', 'composer'), 'composer');
});

test('mergeAndSortJobs normalizes lanes and prefers newer timestamps', async () => {
  const { mergeAndSortJobs } = await import('../persistence/job-status-facade.js');
  const merged = mergeAndSortJobs(
    [{ jobId: 'c1', status: 'finished', updatedAt: '2026-08-01T00:00:00.000Z', progress: { progress: 1 } }],
    [{ jobId: 'exec-1', status: 'running', updatedAt: '2026-08-06T00:00:00.000Z', progress: { progress: 0.5 } }],
    10,
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].jobId, 'exec-1');
  assert.equal(merged[0].lane, 'executor');
  assert.equal(merged[0].status, 'running');
  assert.equal(merged[1].status, 'succeeded');
  assert.equal(merged[1].lane, 'composer');
  assert.equal(merged[1].stopPolling, true);
});
