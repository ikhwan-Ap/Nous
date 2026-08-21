import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobStatusHandler } from '../../../mcp/facades/job-status.js';
import type { McpHandlerContext } from '../../../mcp/handler-context.js';

const here = dirname(fileURLToPath(import.meta.url));
const dispatchSrcPath = join(here, '..', 'executor-dispatch.ts');
const poolSrcPath = join(here, '..', 'executor-pool.ts');
const persistSrcPath = join(here, '..', 'executor-job-persistence.ts');
const runnerSrcPath = join(here, '..', '..', '..', 'executor-runner.ts');

test('dormant executor execution and detached dispatch are not reachable', async () => {
  const dispatch = await import('../executor-dispatch.js');
  const pool = await import('../executor-pool.js');
  const persist = await import('../executor-persistence.js');

  assert.equal('dispatchExecutorJob' in dispatch, false, 'dispatchExecutorJob must not be exported');
  assert.equal('writeExecutorJobStatus' in dispatch, false, 'writeExecutorJobStatus must not be exported');
  assert.equal('runExecutorPool' in pool, false, 'runExecutorPool must not be exported');
  assert.equal(existsSync(runnerSrcPath), false, 'executor-runner.ts must not exist');
  assert.equal(existsSync(persistSrcPath), false, 'executor-job-persistence.ts must not exist');
  assert.equal('persistExecutorJobQueued' in persist, false);
  assert.equal('persistExecutorJobRunning' in persist, false);
  assert.equal('persistExecutorJobFinished' in persist, false);
  assert.equal('persistExecutorJobFailed' in persist, false);
  assert.equal('persistExecutorPoolRun' in persist, false);
  assert.equal('getExecutorJobStatus' in dispatch, true);
  assert.equal('listExecutorJobs' in dispatch, true);
});

test('source does not treat caller pmApproved as execution authority', () => {
  const dispatchSrc = readFileSync(dispatchSrcPath, 'utf8');
  const poolSrc = readFileSync(poolSrcPath, 'utf8');

  assert.equal(existsSync(persistSrcPath), false);
  assert.doesNotMatch(dispatchSrc, /export async function dispatchExecutorJob/);
  assert.doesNotMatch(dispatchSrc, /spawn\(process\.execPath/);
  assert.doesNotMatch(dispatchSrc, /executor-runner\.ts/);
  assert.doesNotMatch(poolSrc, /export async function runExecutorPool/);
  assert.doesNotMatch(poolSrc, /if\s*\(!pmApproved\)/);
  assert.doesNotMatch(dispatchSrc, /pmApproved/);
  assert.doesNotMatch(poolSrc, /pmApproved/);
  assert.doesNotMatch(dispatchSrc, /\.nous/);
  assert.doesNotMatch(dispatchSrc, /legacyJobsDir/);
  assert.doesNotMatch(dispatchSrc, /projectDirs\(/);
  assert.match(dispatchSrc, /function isSafeProjectSlug/);
  assert.match(dispatchSrc, /projects', projectSlug, 'runtime', 'evidence', 'executor-jobs'/);
});

function writeJob(root: string, dir: string, jobId: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${jobId}.json`), JSON.stringify({
    jobId,
    status: 'finished',
    createdAt: '2026-08-19T00:00:00.000Z',
    ...extra,
  }));
}

test('active project cannot list or get another project or global legacy executor metadata', async () => {
  const { getExecutorJobStatus, listExecutorJobs } = await import('../executor-dispatch.js');
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-isolation-'));
  try {
    writeJob(root, join(root, 'projects', 'demo', 'runtime', 'evidence', 'executor-jobs'), 'exec-demo', { projectSlug: 'demo' });
    writeJob(root, join(root, 'projects', 'other', 'runtime', 'evidence', 'executor-jobs'), 'exec-other', {
      projectSlug: 'other',
      resultPath: 'C:\\other\\job.result.json',
    });
    writeJob(root, join(root, '.nous', 'executor-jobs'), 'exec-legacy', { projectSlug: 'legacy' });

    const listed = listExecutorJobs(root, 'demo', 20);
    assert.deepEqual(listed.map((job) => job.jobId), ['exec-demo']);
    assert.equal(listed.some((job) => job.jobId === 'exec-other' || job.jobId === 'exec-legacy'), false);

    const own = getExecutorJobStatus('exec-demo', root, 'demo');
    assert.equal(own.status, 'finished');
    assert.equal(own.jobId, 'exec-demo');

    const other = getExecutorJobStatus('exec-other', root, 'demo') as Record<string, unknown>;
    assert.equal(other.status, 'missing');
    assert.equal('resultPath' in other, false);

    const legacy = getExecutorJobStatus('exec-legacy', root, 'demo');
    assert.equal(legacy.status, 'missing');

    assert.equal(getExecutorJobStatus('exec-demo', root, '../other').status, 'missing');
    assert.equal(getExecutorJobStatus('exec-demo', root, '').status, 'missing');
    assert.equal(listExecutorJobs(root, '../other', 20).length, 0);
    assert.equal(listExecutorJobs(root, '.nous', 20).length, 0);

    const handler = createJobStatusHandler({
      nousRoot: root,
      monorepoRoot: root,
      projectSlug: 'demo',
      artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
    });
    const mcpList = await handler({ mode: 'list' }) as { jobs: Array<{ jobId: string }> };
    assert.deepEqual(mcpList.jobs.map((job) => job.jobId), ['exec-demo']);
    const mcpOther = await handler({ jobId: 'exec-other' }) as Record<string, unknown>;
    assert.equal(mcpOther.status, 'not_found');
    const mcpLegacy = await handler({ jobId: 'exec-legacy' }) as Record<string, unknown>;
    assert.equal(mcpLegacy.status, 'not_found');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('job status reads keep the poll contract without raw paths or caller approval', async () => {
  const { getExecutorJobStatus, listExecutorJobs } = await import('../executor-dispatch.js');
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-status-read-'));
  try {
    const dir = join(root, 'projects', 'demo', 'runtime', 'evidence', 'executor-jobs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'exec-1.json'), JSON.stringify({
      jobId: 'exec-1',
      status: 'finished',
      projectSlug: 'demo',
      createdAt: '2026-08-19T00:00:00.000Z',
      updatedAt: '2026-08-19T00:00:01.000Z',
      resultPath: 'C:\\secrets\\job.result.json',
      pmApproved: true,
      allowedFiles: ['src/secret.ts'],
      result: { status: 'executed', artifacts: ['C:\\secrets\\out.json'] },
      progress: {
        phase: 'completed',
        progress: 1,
        message: 'done',
        lastArtifact: 'C:\\secrets\\artifact.json',
        filesChanged: ['src/secret.ts'],
        stdoutTail: 'raw stdout',
      },
    }));

    const status = getExecutorJobStatus('exec-1', root, 'demo') as Record<string, unknown>;
    assert.equal(status.jobId, 'exec-1');
    assert.equal(status.status, 'finished');
    assert.equal('resultPath' in status, false);
    assert.equal('pmApproved' in status, false);
    assert.equal('allowedFiles' in status, false);
    assert.equal('result' in status, false);
    const progress = status.progress as Record<string, unknown>;
    assert.equal('lastArtifact' in progress, false);
    assert.equal('filesChanged' in progress, false);
    assert.equal('stdoutTail' in progress, false);

    const listed = listExecutorJobs(root, 'demo', 5)[0] as Record<string, unknown>;
    assert.equal(listed.jobId, 'exec-1');
    assert.equal('resultPath' in listed, false);
    assert.equal('pmApproved' in listed, false);

    const handler = createJobStatusHandler({
      nousRoot: root,
      monorepoRoot: root,
      projectSlug: 'demo',
      artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
    });
    const mcp = await handler({ jobId: 'exec-1' }) as Record<string, unknown>;
    assert.equal(mcp.statusTool, 'job_status');
    assert.equal(mcp.lane, 'executor');
    assert.equal('resultPath' in mcp, false);
    assert.equal('pmApproved' in mcp, false);
    assert.equal('allowedFiles' in mcp, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
