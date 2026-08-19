import test from 'node:test';
import assert from 'node:assert/strict';
import { isTerminalTaskStatus, jobNotifications, maybeJobTarget } from '../job-notifications.js';

test('job notifications builds MCP task/progress envelopes', () => {
  const target = {
    jobId: 'exec-1',
    statusTool: 'job_status' as const,
    pollIntervalMs: 5000,
    task: {
      taskId: 'exec-1',
      status: 'working',
      statusMessage: 'Executor worker running.',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUpdatedAt: '2026-01-01T00:00:01.000Z',
      pollInterval: 5000,
    },
    progress: {
      phase: 'external_worker',
      progress: 0.25,
      total: 1,
      message: 'Executor worker running.',
    },
  };

  const messages = jobNotifications(target);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].method, 'notifications/tasks/status');
  assert.equal(messages[0].params.taskId, 'exec-1');
  assert.equal(messages[0].params.status, 'working');
  assert.equal(messages[1].method, 'notifications/progress');
  assert.equal(messages[1].params.progressToken, 'exec-1');
  assert.equal(messages[1].params.progress, 0.25);
});

test('job notification target detection accepts only the public job_status contract', () => {
  assert.equal(maybeJobTarget({ jobId: 'a', statusTool: 'job_status' })?.jobId, 'a');
  assert.equal(maybeJobTarget({ jobId: 'b', statusTool: 'executor_status' }), null);
  assert.equal(maybeJobTarget({ jobId: 'c', statusTool: 'parallel_composer_status' }), null);
  assert.equal(maybeJobTarget({ jobId: 'd', statusTool: 'unknown' }), null);
  assert.equal(maybeJobTarget({ statusTool: 'job_status' }), null);
});

test('terminal task status helper matches MCP terminal states', () => {
  assert.equal(isTerminalTaskStatus('completed'), true);
  assert.equal(isTerminalTaskStatus('failed'), true);
  assert.equal(isTerminalTaskStatus('cancelled'), true);
  assert.equal(isTerminalTaskStatus('working'), false);
});
