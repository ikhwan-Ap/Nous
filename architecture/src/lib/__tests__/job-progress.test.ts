import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichJobProgress, taskStatusFromJob } from '../persistence/job-progress.js';

test('job progress maps queued job to working task', () => {
  const job = enrichJobProgress({
    jobId: 'exec-test',
    status: 'queued',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }, Date.parse('2026-01-01T00:00:01.000Z'));

  assert.equal(job.progress.phase, 'queued');
  assert.equal(job.progress.progress, 0);
  assert.equal(job.progress.elapsedMs, 1000);
  assert.equal(job.task.taskId, 'exec-test');
  assert.equal(job.task.status, 'working');
  assert.equal(job.pollIntervalMs, 5000);
});

test('job progress maps terminal statuses to MCP task statuses', () => {
  assert.equal(taskStatusFromJob('running'), 'working');
  assert.equal(taskStatusFromJob('finished'), 'completed');
  assert.equal(taskStatusFromJob('failed'), 'failed');
  assert.equal(taskStatusFromJob('missing'), 'failed');
});

test('job progress preserves explicit progress message and phase', () => {
  const job = enrichJobProgress({
    jobId: 'composer-test',
    status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:02.000Z',
    updatedAt: '2026-01-01T00:00:03.000Z',
    progress: {
      phase: 'external_worker',
      progress: 0.75,
      message: 'Worker editing files.',
      pollIntervalMs: 12000,
    },
  }, Date.parse('2026-01-01T00:00:05.000Z'));

  assert.equal(job.progress.phase, 'external_worker');
  assert.equal(job.progress.progress, 0.75);
  assert.equal(job.progress.message, 'Worker editing files.');
  assert.equal(job.progress.elapsedMs, 3000);
  assert.equal(job.pollIntervalMs, 12000);
  assert.equal(job.task.statusMessage, 'Worker editing files.');
});

test('job progress estimates running composer progress from elapsed time', () => {
  const job = enrichJobProgress({
    jobId: 'composer-test',
    status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    progress: {
      phase: 'in_process',
      message: 'Composer job running; progress estimated from elapsed time.',
    },
  }, Date.parse('2026-01-01T00:01:00.000Z'));

  assert.ok(job.progress.progress > 0.2);
  assert.ok(job.progress.progress < 0.9);
  assert.match(job.progress.message, /estimated/);
});
