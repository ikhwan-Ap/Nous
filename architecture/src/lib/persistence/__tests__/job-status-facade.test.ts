import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapAgentJobStatus,
  normalizeAgentJobStatus,
} from '../job-status-facade.js';
import { maybeJobTarget } from '../../../mcp/job-notifications.js';

test('finished executor maps to succeeded with terminal stopPolling and percent 100', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'exec-1',
    status: 'finished',
    progress: { phase: 'completed', progress: 1, message: 'Executor job completed.', pollIntervalMs: 5000 },
    pollIntervalMs: 5000,
    task: { taskId: 'exec-1', status: 'completed' },
  });

  assert.equal(mapAgentJobStatus('finished'), 'succeeded');
  assert.equal(normalized.status, 'succeeded');
  assert.equal(normalized.percent, 100);
  assert.equal(normalized.terminal, true);
  assert.equal(normalized.stopPolling, true);
  assert.equal(normalized.phase, 'completed');
  assert.equal(normalized.message, 'Executor job completed.');
  assert.equal(normalized.lane, 'executor');
  assert.equal(normalized.pollIntervalMs, 5000);
  assert.equal(normalized.progressEstimated, false);
  assert.equal(normalized.progress?.progress, 1);
  assert.equal(normalized.jobId, 'exec-1');
  assert.equal(normalized.statusTool, 'job_status');
  assert.equal(maybeJobTarget(normalized)?.jobId, 'exec-1');
});

test('missing executor maps to not_found terminal without success-looking percent', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'missing-job',
    status: 'missing',
    progress: { phase: 'failed', progress: 1, message: 'Job not found.' },
  });

  assert.equal(mapAgentJobStatus('missing'), 'not_found');
  assert.equal(normalized.status, 'not_found');
  assert.equal(normalized.terminal, true);
  assert.equal(normalized.stopPolling, true);
  assert.equal(normalized.percent, null);
  assert.equal(normalized.progressEstimated, false);
  assert.equal(normalized.lane, 'executor');
});

test('running executor percent is estimated only without measured work units', () => {
  const estimated = normalizeAgentJobStatus({
    jobId: 'exec-2',
    status: 'running',
    progress: { phase: 'in_process', progress: 0.42, message: 'Job running.', pollIntervalMs: 8000 },
  });
  const measured = normalizeAgentJobStatus({
    jobId: 'exec-3',
    status: 'running',
    progress: {
      phase: 'in_process',
      progress: 0.35,
      message: 'Job running.',
      workUnits: { completed: 1, total: 3, currentLabel: 'execution' },
    },
  });

  assert.equal(estimated.percent, 42);
  assert.equal(estimated.terminal, false);
  assert.equal(estimated.stopPolling, false);
  assert.equal(estimated.progressEstimated, true);
  assert.equal(measured.percent, 35);
  assert.equal(measured.progressEstimated, false);
});

test('running executor without numeric progress yields null percent', () => {
  const normalized = normalizeAgentJobStatus({
    jobId: 'exec-4',
    status: 'running',
    progress: { phase: 'in_process', message: 'Working.' },
  });

  assert.equal(normalized.percent, null);
  assert.equal(normalized.terminal, false);
  assert.equal(normalized.progressEstimated, false);
});
