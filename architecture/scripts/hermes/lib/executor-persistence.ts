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

import { randomUUID, createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';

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
      const digest = computeFileDigest(artPath);
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, digest, metadata)
         VALUES ($1, $2, $3, $4, 'executor', 'generated', $5, $6, $7::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, artPath, digest, JSON.stringify({ source: 'executor_pool' })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'executor_jobs', 'generated', $4::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify({ path: artPath, digest })],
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

// ── Digest helper ─────────────────────────────────────────────

/**
 * Compute sha256 digest of a file. Returns null if file doesn't exist.
 */
export function computeFileDigest(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath, 'utf8');
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

// ── Artifact registration helpers (Gap 1 + Gap 2) ────────────

/**
 * Register patch backup files into artifact_registry.
 * Called after applyWorkerPatches() succeeds — each PatchApplyResult with
 * `applied: true` has a `reason` field like `backup:/path/to/backup`.
 *
 * Returns count of registered backups.
 */
export async function registerPatchBackups(
  jobId: string,
  projectSlug: string,
  patchResults: Array<{ path: string; applied: boolean; reason?: string }>,
  jobTable: 'executor_jobs' | 'advisor_jobs' = 'executor_jobs',
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;
    for (const pr of patchResults) {
      if (!pr.applied || !pr.reason?.startsWith('backup:')) continue;
      const backupPath = pr.reason.slice('backup:'.length);
      const artifactId = `art_${randomUUID()}`;
      const digest = computeFileDigest(backupPath);
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, artifact_type, lifecycle_state, path, digest, metadata)
         VALUES ($1, $2, $3, $4, 'patch_backup', 'generated', $5, $6, $7::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, backupPath, digest, JSON.stringify({ source_file: pr.path, job_table: jobTable })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'generated', $4::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, JSON.stringify({ path: backupPath, source_file: pr.path, digest })],
      );
      count++;
    }
    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} patch backups for job ${jobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] registerPatchBackups error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/**
 * Register advisor stage artifacts into artifact_registry.
 * Each stage with a non-null artifactPath gets an 'advisor' type entry.
 *
 * Note: artifact_registry.job_id currently FK references executor_jobs.
 * For advisor jobs, we store job_id as the advisor job id string and set
 * artifact_type='advisor'. The FK constraint is on executor_jobs(id),
 * so we store with a nullable approach — if advisor job id doesn't exist
 * in executor_jobs, we skip the FK-referenced insert and use a metadata-only approach.
 *
 * Migration will need to either:
 *   (a) Make job_id nullable / add advisor_job_id column, or
 *   (b) Use a separate artifact_registry that doesn't FK to executor_jobs.
 *
 * For now: we insert with job_id = advisorJobId into metadata field and
 * use a placeholder job_id for the FK. A follow-up migration should fix this.
 */
export async function registerAdvisorArtifacts(
  advisorJobId: string,
  projectSlug: string,
  stages: Array<{ role: string; artifactPath: string | null; patchResults?: unknown[] }>,
): Promise<PersistResult & { count?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    let count = 0;

    // Check if this advisor job also has an executor_jobs row (executor_pool stages)
    const executorJob = await client.query('SELECT id FROM executor_jobs WHERE id = $1', [advisorJobId]);
    const hasExecutorJob = Boolean(executorJob.rows[0]);

    for (const stage of stages) {
      if (!stage.artifactPath) continue;
      const artifactId = `art_${randomUUID()}`;
      const digest = computeFileDigest(stage.artifactPath);

      const jobType = hasExecutorJob ? 'executor_jobs' : 'advisor_jobs';
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, metadata)
         VALUES ($1, $2, $3, $4, $8, 'advisor', 'generated', $5, $6, $7::jsonb)`,
        [artifactId, projectId, projectSlug, advisorJobId, stage.artifactPath, digest, JSON.stringify({ role: stage.role, advisor_job_id: advisorJobId }), jobType],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, advisorJobId, jobType, JSON.stringify({ path: stage.artifactPath, digest, role: stage.role })],
      );
      count++;
    }

    // Also register any patch backups from advisor stages
    for (const stage of stages) {
      if (!stage.patchResults || !Array.isArray(stage.patchResults)) continue;
      for (const pr of stage.patchResults) {
        if (!pr || typeof pr !== 'object') continue;
        const p = pr as { path?: string; applied?: boolean; reason?: string };
        if (!p.applied || !p.reason?.startsWith('backup:')) continue;
        const backupPath = p.reason.slice('backup:'.length);
        const backupId = `art_${randomUUID()}`;
        const backupDigest = computeFileDigest(backupPath);
        await client.query(
          `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, metadata)
           VALUES ($1, $2, $3, $4, 'advisor_jobs', 'patch_backup', 'generated', $5, $6, $7::jsonb)`,
          [backupId, projectId, projectSlug, advisorJobId, backupPath, backupDigest, JSON.stringify({ source_file: p.path, role: stage.role, advisor_job_id: advisorJobId })],
        );
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'advisor_jobs', 'generated', $4::jsonb)`,
          [`artevt_${randomUUID()}`, backupId, advisorJobId, JSON.stringify({ path: backupPath, source_file: p.path, digest: backupDigest })],
        );
        count++;
      }
    }

    if (count > 0) {
      console.info(`[executor-persistence] registered ${count} advisor artifacts for job ${advisorJobId}`);
    }
    return { ok: true, count };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] registerAdvisorArtifacts error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

// ── Retention / Cleanup (Gap 4) ───────────────────────────────

/**
 * Expire artifacts older than retentionDays that are still in 'generated' state.
 * Optionally deletes filesystem payloads for expired artifacts.
 *
 * Retains artifacts in 'promoted' or 'archived' state.
 * Returns count of expired artifacts.
 */
export async function expireStaleArtifacts(opts: {
  retentionDays?: number;
  deleteFiles?: boolean;
  artifactTypes?: string[];
}): Promise<PersistResult & { expired?: number; deleted?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const retentionDays = opts.retentionDays ?? 14;
    const types = opts.artifactTypes ?? ['executor', 'advisor', 'patch_backup'];
    const typePlaceholders = types.map((_, i) => `$${i + 1}`).join(', ');

    // Find stale generated artifacts
    const stale = await client.query(
      `SELECT id, path, artifact_type FROM artifact_registry
       WHERE lifecycle_state = 'generated'
         AND artifact_type IN (${typePlaceholders})
         AND created_at < now() - make_interval(days => $${types.length + 1})`,
      [...types, retentionDays],
    );

    if (stale.rows.length === 0) {
      console.info('[executor-persistence] no stale artifacts to expire');
      return { ok: true, expired: 0, deleted: 0 };
    }

    let expired = 0;
    let deleted = 0;

    for (const row of stale.rows) {
      // Transition to expired
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
        [row.id],
      );
      // Log event (use artifact's own job_id — we need to find it)
      const jobInfo = await client.query('SELECT job_id FROM artifact_registry WHERE id=$1', [row.id]);
      const jobId = jobInfo.rows[0]?.job_id;
      if (jobId) {
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
          [`artevt_${randomUUID()}`, row.id, jobId, JSON.stringify({ reason: 'retention_cleanup', retention_days: retentionDays })],
        );
      }
      expired++;

      // Delete filesystem payload if requested
      if (opts.deleteFiles && row.path) {
        try {
          const { unlinkSync } = await import('fs');
          if (existsSync(row.path)) {
            unlinkSync(row.path);
            deleted++;
          }
        } catch {
          // File already gone or permission denied — not fatal
        }
      }
    }

    console.info(`[executor-persistence] expired ${expired} artifacts (deleted ${deleted} files)`);
    return { ok: true, expired, deleted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] expireStaleArtifacts error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/**
 * Clean up orphaned patch_backup artifacts whose parent job is finished.
 * Expires backups for jobs that finished more than retentionDays ago.
 */
export async function expireOrphanedPatchBackups(opts: {
  retentionDays?: number;
  deleteFiles?: boolean;
}): Promise<PersistResult & { expired?: number; deleted?: number }> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const retentionDays = opts.retentionDays ?? 7;

    const orphaned = await client.query(
      `SELECT a.id, a.path, a.job_id
       FROM artifact_registry a
       JOIN executor_jobs j ON j.id = a.job_id
       WHERE a.artifact_type = 'patch_backup'
         AND a.lifecycle_state = 'generated'
         AND j.status IN ('finished', 'failed')
         AND j.finished_at < now() - make_interval(days => $1)`,
      [retentionDays],
    );

    if (orphaned.rows.length === 0) {
      return { ok: true, expired: 0, deleted: 0 };
    }

    let expired = 0;
    let deleted = 0;

    for (const row of orphaned.rows) {
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state='expired', updated_at=now() WHERE id=$1`,
        [row.id],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
        [`artevt_${randomUUID()}`, row.id, row.job_id, JSON.stringify({ reason: 'orphaned_patch_backup_cleanup' })],
      );
      expired++;

      if (opts.deleteFiles && row.path) {
        try {
          const { unlinkSync } = await import('fs');
          if (existsSync(row.path)) {
            unlinkSync(row.path);
            deleted++;
          }
        } catch { /* */ }
      }
    }

    console.info(`[executor-persistence] expired ${expired} orphaned patch backups (deleted ${deleted} files)`);
    return { ok: true, expired, deleted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] expireOrphanedPatchBackups error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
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
