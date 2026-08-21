import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JOB_STATUS_TOOL,
  createJobStatusHandler,
} from '../facades/job-status.js';
import type { McpHandlerContext } from '../handler-context.js';
import { maybeJobTarget } from '../job-notifications.js';

function fixture(): { root: string; ctx: McpHandlerContext } {
  const root = mkdtempSync(join(tmpdir(), 'nous-job-status-'));
  const executorDir = join(root, 'projects', 'demo', 'runtime', 'evidence', 'executor-jobs');
  const otherDir = join(root, 'projects', 'other', 'runtime', 'evidence', 'executor-jobs');
  const legacyDir = join(root, '.nous', 'executor-jobs');
  const composerDir = join(root, 'composer-jobs');
  mkdirSync(executorDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(composerDir, { recursive: true });
  writeFileSync(join(executorDir, 'exec-live.json'), JSON.stringify({
    jobId: 'exec-live',
    status: 'running',
    createdAt: '2026-08-19T00:00:00.000Z',
    progress: { progress: 0.5, phase: 'execute', message: 'Running' },
  }));
  writeFileSync(join(otherDir, 'exec-other.json'), JSON.stringify({
    jobId: 'exec-other',
    status: 'finished',
    createdAt: '2026-08-19T00:00:02.000Z',
  }));
  writeFileSync(join(legacyDir, 'exec-legacy.json'), JSON.stringify({
    jobId: 'exec-legacy',
    status: 'finished',
    createdAt: '2026-08-19T00:00:03.000Z',
  }));
  writeFileSync(join(composerDir, 'composer-old.json'), JSON.stringify({
    jobId: 'composer-old',
    status: 'running',
    createdAt: '2026-08-19T00:00:01.000Z',
  }));
  return {
    root,
    ctx: {
      nousRoot: root,
      monorepoRoot: root,
      projectSlug: 'demo',
      artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
    },
  };
}

test('job_status exposes executor status and list only', async () => {
  const { root, ctx } = fixture();
  try {
    const handler = createJobStatusHandler(ctx);
    const status = await handler({ jobId: 'exec-live' }) as Record<string, unknown>;
    assert.equal(status.status, 'running');
    assert.equal(status.lane, 'executor');
    assert.equal(status.percent, 50);
    assert.equal(status.statusTool, 'job_status');
    assert.equal(maybeJobTarget(status)?.jobId, 'exec-live');

    const list = await handler({ mode: 'list' }) as { jobs: Array<{ jobId: string }> };
    assert.deepEqual(list.jobs.map((job) => job.jobId), ['exec-live']);
    assert.equal(maybeJobTarget(list), null);
    const other = await handler({ jobId: 'exec-other' }) as Record<string, unknown>;
    assert.equal(other.status, 'not_found');
    const legacy = await handler({ jobId: 'exec-legacy' }) as Record<string, unknown>;
    assert.equal(legacy.status, 'not_found');
    assert.throws(
      () => handler({ mode: 'cancel', jobId: 'exec-live' }),
      /mode must be one of status, list/,
    );

    const properties = JOB_STATUS_TOOL.inputSchema.properties as Record<string, unknown>;
    assert.deepEqual(Object.keys(properties), [
      'jobId', 'mode', 'limit', 'includeNotifications',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
