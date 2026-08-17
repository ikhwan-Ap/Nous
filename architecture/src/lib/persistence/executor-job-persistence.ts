/**
 * Executor job lifecycle persistence.
 * Covers: queued → running → finished | failed + legacy persistExecutorPoolRun.
 */

import { randomUUID } from 'crypto';
import { digestLabel, projectDurableExecutorResult, taskDigestLabel } from './durable-executor-result.js';
import {
  getPool,
  withClient,
  resolveProjectId,
  computeFileDigest,
  getFileSizeBytes,
  computeRetentionUntil,
  closePool,
  type PersistResult,
  type PersistedExecutorJobSummary,
  type PersistedExecutorJobDetail,
} from './executor-persistence-internal.js';

// ── Executor job lifecycle ─────────────────────────────────────

/**
 * Create executor job row with status='queued'. Call BEFORE execution starts.
 */
export async function persistExecutorJobQueued(opts: {
  jobId: string;
  projectSlug: string;
  task: string;
  pmApproved: boolean;
  approvalScope?: string;
  allowedFiles: string[];
}): Promise<PersistResult> {
  return withClient(async (client) => {
    const projectId = await resolveProjectId(client, opts.projectSlug);
    await client.query(
      `INSERT INTO executor_jobs (id, project_id, project_slug, task, status, pm_approved, approval_scope, allowed_files)
       VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7::jsonb)
       ON CONFLICT (id) DO UPDATE SET status='queued', task=EXCLUDED.task, updated_at=now()`,
      [
        opts.jobId,
        projectId,
        opts.projectSlug,
        taskDigestLabel(opts.task),
        opts.pmApproved,
        opts.approvalScope ? digestLabel(opts.approvalScope) : null,
        JSON.stringify(opts.allowedFiles),
      ],
    );
    console.info(`[executor-persistence] job ${opts.jobId} queued (project=${opts.projectSlug})`);
  });
}

/**
 * Transition executor job to status='running'. Call AFTER execution starts.
 */
export async function persistExecutorJobRunning(jobId: string): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE executor_jobs SET status='running', updated_at=now() WHERE id=$1`,
      [jobId],
    );
  });
}

/**
 * Transition executor job to status='finished' with result. Call AFTER execution completes.
 * Also registers artifact paths + generated events with digest, size_bytes, retention_until.
 */
export async function persistExecutorJobFinished(
  jobId: string,
  projectSlug: string,
  result: { status: string; artifacts?: string[]; workerJudge?: unknown; judge?: unknown } & Record<string, unknown>,
): Promise<PersistResult> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    const durableResult = projectDurableExecutorResult(result);
    await client.query('BEGIN');

    await client.query(
      `UPDATE executor_jobs SET status='finished', result=$2::jsonb, worker_judge=$3::jsonb, updated_at=now(), finished_at=now() WHERE id=$1`,
      [
        jobId,
        JSON.stringify(durableResult),
        JSON.stringify(durableResult.workerJudge ?? durableResult.judge),
      ],
    );

    // Register artifacts + generated events
    for (const artPath of result.artifacts ?? []) {
      const artifactId = `art_${randomUUID()}`;
      const digest = computeFileDigest(artPath);
      const sizeBytes = getFileSizeBytes(artPath);
      const retentionUntil = computeRetentionUntil('executor');
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, 'executor', 'generated', $5, $6, $7, $8, $9::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, artPath, digest, sizeBytes, retentionUntil, JSON.stringify({ source: 'executor_pool' })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'executor_jobs', 'generated', $4::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify({ path: artPath, digest, size_bytes: sizeBytes })],
      );
    }

    await client.query('COMMIT');
    console.info(`[executor-persistence] job ${jobId} finished (${(result.artifacts ?? []).length} artifacts)`);
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] persistExecutorJobFinished error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/**
 * Transition executor job to status='failed'. Call on unhandled exceptions.
 */
export async function persistExecutorJobFailed(jobId: string, reason: string): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE executor_jobs SET status='failed', result=$2::jsonb, updated_at=now(), finished_at=now() WHERE id=$1`,
      [jobId, JSON.stringify({ schemaVersion: '1', status: 'failed', errorCode: 'executor_failed', errorDigest: taskDigestLabel(reason) })],
    );
    console.error(`[executor-persistence] job ${jobId} failed errorCode=executor_failed`);
  });
}

// ── Job queries ────────────────────────────────────────────────

export async function listPersistedExecutorJobs(limit = 50): Promise<PersistedExecutorJobSummary[]> {
  const pool = await getPool();
  if (!pool) return [];
  try {
    const client = await (pool as any).connect();
    try {
      const res = await client.query(
        `SELECT id, status, project_slug, LEFT(task, 80) AS task_preview, pm_approved, approval_scope,
                (SELECT COUNT(*) FROM artifact_registry WHERE job_id = executor_jobs.id) AS artifact_count,
                worker_judge->>'verdict' AS worker_judge_verdict,
                created_at, updated_at, finished_at
         FROM executor_jobs ORDER BY created_at DESC LIMIT $1`,
        [limit],
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        status: r.status,
        projectSlug: r.project_slug,
        taskPreview: r.task_preview,
        pmApproved: r.pm_approved,
        approvalScope: r.approval_scope,
        artifactCount: Number(r.artifact_count),
        workerJudgeVerdict: r.worker_judge_verdict ?? null,
        createdAt: r.created_at?.toISOString?.() ?? r.created_at,
        updatedAt: r.updated_at?.toISOString?.() ?? r.updated_at,
        finishedAt: r.finished_at?.toISOString?.() ?? r.finished_at ?? null,
      }));
    } finally {
      client.release();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] listPersistedExecutorJobs error:', msg);
    return [];
  }
}

export async function getPersistedExecutorJob(id: string): Promise<PersistedExecutorJobDetail | null> {
  const pool = await getPool();
  if (!pool) return null;
  try {
    const client = await (pool as any).connect();
    try {
      const jobRes = await client.query(
        `SELECT id, status, project_slug, task, pm_approved, approval_scope, allowed_files,
                worker_judge, result, created_at, updated_at, finished_at
         FROM executor_jobs WHERE id=$1`,
        [id],
      );
      if (!jobRes.rows[0]) return null;
      const row = jobRes.rows[0];

      const artRes = await client.query(
        `SELECT id, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, created_at
         FROM artifact_registry WHERE job_id=$1 ORDER BY created_at`,
        [id],
      );

      return {
        id: row.id,
        status: row.status,
        projectSlug: row.project_slug,
        taskPreview: (row.task ?? '').slice(0, 80),
        pmApproved: row.pm_approved,
        approvalScope: row.approval_scope,
        artifactCount: artRes.rows.length,
        workerJudgeVerdict: row.worker_judge?.verdict ?? null,
        task: row.task,
        allowedFiles: Array.isArray(row.allowed_files) ? row.allowed_files : JSON.parse(row.allowed_files ?? '[]'),
        workerJudge: row.worker_judge,
        result: row.result,
        artifacts: artRes.rows.map((a: any) => ({
          id: a.id,
          artifactType: a.artifact_type,
          lifecycleState: a.lifecycle_state,
          path: a.path,
          digest: a.digest ?? null,
          sizeBytes: a.size_bytes != null ? Number(a.size_bytes) : null,
          retentionUntil: a.retention_until?.toISOString?.() ?? a.retention_until ?? null,
          createdAt: a.created_at?.toISOString?.() ?? a.created_at,
        })),
        createdAt: row.created_at?.toISOString?.() ?? row.created_at,
        updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
        finishedAt: row.finished_at?.toISOString?.() ?? row.finished_at ?? null,
      };
    } finally {
      client.release();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] getPersistedExecutorJob error:', msg);
    return null;
  }
}

// ── Legacy compatibility ────────────────────────────────────────

/**
 * Legacy entry point — persists a completed executor pool run.
 * Now delegates to lifecycle hooks: queued → running → finished (in one batch).
 * Kept for backward compatibility with existing callers.
 */
export async function persistExecutorPoolRun(input: {
  databaseUrl: string;
  jobId: string;
  projectSlug: string;
  task: string;
  pmApproved: boolean;
  approvalScope?: string;
  allowedFiles: string[];
  result: { status: string; artifacts?: string[]; workerJudge?: unknown; judge?: unknown } & Record<string, unknown>;
}): Promise<{ persisted: boolean; reason?: string }> {
  // If caller passes explicit databaseUrl, set it temporarily
  const prevUrl = process.env.HERMES_DATABASE_URL;
  if (input.databaseUrl && !prevUrl) {
    process.env.HERMES_DATABASE_URL = input.databaseUrl;
  }

  const queued = await persistExecutorJobQueued({
    jobId: input.jobId,
    projectSlug: input.projectSlug,
    task: input.task,
    pmApproved: input.pmApproved,
    approvalScope: input.approvalScope,
    allowedFiles: input.allowedFiles,
  });
  if (!queued.ok) {
    if (prevUrl === undefined && input.databaseUrl) process.env.HERMES_DATABASE_URL = prevUrl ?? '';
    return { persisted: false, reason: queued.error };
  }

  const running = await persistExecutorJobRunning(input.jobId);
  if (!running.ok) {
    if (prevUrl === undefined && input.databaseUrl) process.env.HERMES_DATABASE_URL = prevUrl ?? '';
    return { persisted: false, reason: running.error };
  }

  const res = await persistExecutorJobFinished(input.jobId, input.projectSlug, input.result);
  if (prevUrl === undefined && input.databaseUrl) {
    process.env.HERMES_DATABASE_URL = prevUrl ?? '';
  }

  return res.ok
    ? { persisted: true }
    : { persisted: false, reason: res.error };
}

/** Close the shared connection pool. */
export async function closeExecutorPersistencePool(): Promise<void> {
  return closePool();
}