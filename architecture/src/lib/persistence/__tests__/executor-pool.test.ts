import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getExecutorJobStatus, listExecutorJobs } from '../executor-dispatch.js';

test('executor status reads missing jobs as missing without executing', () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-executor-status-missing-'));
  const status = getExecutorJobStatus('exec-missing', nousRoot, 'demo');
  assert.equal(status.status, 'missing');
  assert.equal(listExecutorJobs(nousRoot, 'demo', 5).length, 0);
});

test('executor status list returns bounded filesystem snapshots only', () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-executor-status-list-'));
  const dir = join(nousRoot, 'projects', 'demo', 'runtime', 'evidence', 'executor-jobs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'exec-1.json'), JSON.stringify({
    jobId: 'exec-1',
    status: 'queued',
    createdAt: '2026-08-19T00:00:00.000Z',
    resultPath: '/tmp/hidden.json',
    pmApproved: true,
  }));
  const listed = listExecutorJobs(nousRoot, 'demo', 5);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].jobId, 'exec-1');
  assert.equal(listed[0].status, 'queued');
  assert.equal('resultPath' in listed[0], false);
  assert.equal('pmApproved' in listed[0], false);
});
