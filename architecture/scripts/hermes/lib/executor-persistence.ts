/**
 * Executor pool + artifact registry persistence — dedicated module.
 *
 * Schema is managed by formal SQL migration (not lazy-create).
 * Lifecycle: queued → running → finished | failed
 * Artifacts: generated → promoted → expired → archived
 *
 * Errors surfaced to console.error (NOT silent).
 * Functions return `ok: false` on failure — caller decides whether to abort or continue.
 */

import { randomUUID } from 'crypto';

export type ExecutorJobStatus = 'queued' | 'running' | 'finished' | 'failed';
export type ArtifactLifecycleState = 'generated' | 'promoted' | 'expired' | 'archived';
export type ArtifactEventType = 'generated' | 'promoted' | 'expired' | 'archived' | 'reviewed';

export type PersistResult = { ok: true } | { ok: false; error: string };

export type PersistedExecutorJobSummary = {
  id: string;
  status: string;
  projectSlug: string;
  taskPreview: string;
  pmApproved: boolean;
  approvalScope: string | null;
  artifactCount: number;
  workerJudgeVerdict: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type PersistedExecutorJobDetail = PersistedExecutorJobSummary & {
  task: string;
  allowedFiles: string[];
  workerJudge: unknown;
  result: unknown;
  artifacts: Array<{
    id: string;
    artifactType: string;
    lifecycleState: string;
    path: string;
    digest: string | null;
    createdAt: string;
  }>;
};

type Pool = { connect(): Promise<any>; end(): Promise<void> };
let _pool: Pool | null = null;
let _poolPromise: Promise<Pool | null> | null = null;

async function getPool(): Promise<Pool | null> {
  const databaseUrl = process.env.HERMES_DATABASE_URL || '';
  if (!databaseUrl) return null;
  if (_pool) return _pool;
  if (_poolPromise) return _poolPromise;
  _poolPromise = import('pg').then(({ Pool }) => {
    _pool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 }) as unknown as Pool;
    return _pool;
  }).catch((err) => {
    console.error('[executor-persistence] pg import failed:', err);
    _poolPromise = null;
    return null;
  });
  return _poolPromise;
}

async function withClient<T>(fn: (client: any) => Promise<T>): Promise<PersistResult> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    await fn(client);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] DB error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

async function resolveProjectId(client: any, projectSlug: string): Promise<string | null> {
  const found = await client.query(
    'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
    [projectSlug],
  );
  if (found.rows[0]?.id) return found.rows[0].id;
  const created = await client.query(
    'INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ($1, $1, $2, $3) RETURNING id',
    [projectSlug, 'hermes_v2', 'runtime_assistant'],
  );
  return created.rows[0]?.id ?? null;
}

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
        opts.task.slice(0, 4000),
        opts.pmApproved,
        opts.approvalScope ?? null,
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
 * Also registers artifact paths + generated events.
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
    await client.query('BEGIN');

    await client.query(
      `UPDATE executor_jobs SET status='finished', result=$2::jsonb, worker_judge=$3::jsonb, updated_at=now(), finished_at=now() WHERE id=$1`,
      [
        jobId,
        JSON.stringify(result),
        JSON.stringify(result.workerJudge ?? result.judge ?? {}),
      ],
    );

    // Register artifacts + generated events
    for (const artPath of result.artifacts ?? []) {
      const artifactId = `art_${randomUUID()}`;
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, metadata)
         VALUES ($1, $2, $3, $4, 'executor', 'generated', $5, $6::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, artPath, JSON.stringify({ source: 'executor_pool' })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'generated', $4::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify({ path: artPath })],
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
      `UPDATE executor_jobs SET status='failed', updated_at=now(), finished_at=now() WHERE id=$1`,
      [jobId],
    );
    console.error(`[executor-persistence] job ${jobId} failed: ${reason.slice(0, 200)}`);
  });
}

// ── Artifact lifecycle ──────────────────────────────────────────

/**
 * Promote artifact from 'generated' → 'promoted'. Call when artifact is accepted to evidence/knowledge.
 */
export async function promoteArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='promoted', updated_at=now() WHERE id=$1`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'promoted', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

/**
 * Expire artifact from 'generated'/'promoted' → 'expired'. Call when artifact is stale or cleaned up.
 */
export async function expireArtifact(artifactId: string, jobId: string, metadata?: Record<string, unknown>): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
      [artifactId],
    );
    await client.query(
      `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
      [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify(metadata ?? {})],
    );
  });
}

// ── Query helpers ──────────────────────────────────────────────

function toIso(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function extractJudgeVerdict(workerJudge: unknown): string | null {
  if (!workerJudge || typeof workerJudge !== 'object') return null;
  return (workerJudge as Record<string, unknown>)?.verdict as string ?? null;
}

export async function listPersistedExecutorJobs(limit = 50): Promise<PersistedExecutorJobSummary[]> {
  const pool = await getPool();
  if (!pool) return [];
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `SELECT j.*, COUNT(a.id)::int AS artifact_count
       FROM executor_jobs j
       LEFT JOIN artifact_registry a ON a.job_id = j.id
       GROUP BY j.id
       ORDER BY j.created_at DESC
       LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
    return rows.map((row: any) => ({
      id: row.id,
      status: row.status,
      projectSlug: row.project_slug,
      taskPreview: String(row.task || '').slice(0, 160),
      pmApproved: Boolean(row.pm_approved),
      approvalScope: row.approval_scope ?? null,
      artifactCount: Number(row.artifact_count || 0),
      workerJudgeVerdict: extractJudgeVerdict(row.worker_judge),
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
      finishedAt: toIso(row.finished_at),
    }));
  } finally {
    client.release();
  }
}

export async function getPersistedExecutorJob(id: string): Promise<PersistedExecutorJobDetail | null> {
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const job = await client.query(
      `SELECT j.*, COUNT(a.id)::int AS artifact_count
       FROM executor_jobs j
       LEFT JOIN artifact_registry a ON a.job_id = j.id
       WHERE j.id = $1
       GROUP BY j.id`,
      [id],
    );
    if (!job.rows[0]) return null;

    const artifacts = await client.query(
      `SELECT id, artifact_type, lifecycle_state, path, digest, created_at
       FROM artifact_registry WHERE job_id = $1 ORDER BY created_at ASC`,
      [id],
    );

    const row = job.rows[0];
    return {
      id: row.id,
      status: row.status,
      projectSlug: row.project_slug,
      taskPreview: String(row.task || '').slice(0, 160),
      pmApproved: Boolean(row.pm_approved),
      approvalScope: row.approval_scope ?? null,
      artifactCount: Number(row.artifact_count || 0),
      workerJudgeVerdict: extractJudgeVerdict(row.worker_judge),
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
      finishedAt: toIso(row.finished_at),
      task: String(row.task || ''),
      allowedFiles: Array.isArray(row.allowed_files) ? row.allowed_files : [],
      workerJudge: row.worker_judge ?? {},
      result: row.result ?? {},
      artifacts: artifacts.rows.map((a: any) => ({
        id: a.id,
        artifactType: a.artifact_type,
        lifecycleState: a.lifecycle_state,
        path: a.path,
        digest: a.digest ?? null,
        createdAt: toIso(a.created_at) || '',
      })),
    };
  } finally {
    client.release();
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

/**
 * Close the connection pool (for graceful shutdown / tests).
 */
export async function closeExecutorPersistencePool(): Promise<void> {
  if (_pool) {
    await (_pool as any).end().catch(() => undefined);
    _pool = null;
    _poolPromise = null;
  }
}
