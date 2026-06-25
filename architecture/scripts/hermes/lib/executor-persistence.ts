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
import { existsSync, readFileSync, statSync } from 'fs';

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
    sizeBytes: number | null;
    retentionUntil: string | null;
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

// ── Digest & file helpers ─────────────────────────────────────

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

/**
 * Get file size in bytes. Returns null if file doesn't exist.
 */
export function getFileSizeBytes(filePath: string): number | null {
  try {
    if (!existsSync(filePath)) return null;
    const stat = statSync(filePath);
    return stat.size;
  } catch {
    return null;
  }
}

/**
 * Calculate retention timestamp based on artifact type.
 * patch_backup → 7 days; executor / advisor → 14 days; default → 14 days.
 */
function computeRetentionUntil(artifactType: string): string {
  const days = artifactType === 'patch_backup' ? 7 : 14;
  const retentionDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return retentionDate.toISOString();
}

// ── Artifact registration helpers (Gap 1 + Gap 2) ────────────

/**
 * Register patch backup files into artifact_registry.
 * Called after applyWorkerPatches() succeeds — each PatchApplyResult with
 * `applied: true` has a `reason` field like `backup:/path/to/backup`.
 *
 * Now writes size_bytes + retention_until columns.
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
      const sizeBytes = getFileSizeBytes(backupPath);
      const retentionUntil = computeRetentionUntil('patch_backup');
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $5, 'patch_backup', 'generated', $6, $7, $8, $9, $10::jsonb)`,
        [artifactId, projectId, projectSlug, jobId, jobTable, backupPath, digest, sizeBytes, retentionUntil, JSON.stringify({ source_file: pr.path, job_table: jobTable })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, jobId, jobTable, JSON.stringify({ path: backupPath, source_file: pr.path, digest, size_bytes: sizeBytes })],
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
 * Now writes size_bytes + retention_until.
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
      const sizeBytes = getFileSizeBytes(stage.artifactPath);
      const retentionUntil = computeRetentionUntil('advisor');

      const jobType = hasExecutorJob ? 'executor_jobs' : 'advisor_jobs';
      await client.query(
        `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
         VALUES ($1, $2, $3, $4, $9, 'advisor', 'generated', $5, $6, $7, $8, $10::jsonb)`,
        [artifactId, projectId, projectSlug, advisorJobId, stage.artifactPath, digest, sizeBytes, retentionUntil, jobType, JSON.stringify({ role: stage.role, advisor_job_id: advisorJobId })],
      );
      await client.query(
        `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, $4, 'generated', $5::jsonb)`,
        [`artevt_${randomUUID()}`, artifactId, advisorJobId, jobType, JSON.stringify({ path: stage.artifactPath, digest, size_bytes: sizeBytes, role: stage.role })],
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
        const backupSizeBytes = getFileSizeBytes(backupPath);
        const backupRetentionUntil = computeRetentionUntil('patch_backup');
        await client.query(
          `INSERT INTO artifact_registry (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata)
           VALUES ($1, $2, $3, $4, 'advisor_jobs', 'patch_backup', 'generated', $5, $6, $7, $8, $9::jsonb)`,
          [backupId, projectId, projectSlug, advisorJobId, backupPath, backupDigest, backupSizeBytes, backupRetentionUntil, JSON.stringify({ source_file: p.path, role: stage.role, advisor_job_id: advisorJobId })],
        );
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata) VALUES ($1, $2, $3, 'advisor_jobs', 'generated', $4::jsonb)`,
          [`artevt_${randomUUID()}`, backupId, advisorJobId, JSON.stringify({ path: backupPath, source_file: p.path, digest: backupDigest, size_bytes: backupSizeBytes })],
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

// ── Retention / Cleanup (Gap 4 + Batch A) ────────────────────

/**
 * Expire artifacts past retention_until that are still in 'generated' state.
 * Falls back to created_at + retentionDays if retention_until is NULL.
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

    // Prefer retention_until column, fallback to created_at + days for pre-Batch-A rows
    const stale = await client.query(
      `SELECT id, path, artifact_type, job_id FROM artifact_registry
       WHERE lifecycle_state = 'generated'
         AND artifact_type IN (${typePlaceholders})
         AND (
           (retention_until IS NOT NULL AND retention_until < now())
           OR (retention_until IS NULL AND created_at < now() - make_interval(days => $${types.length + 1}))
         )`,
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
      // Log event — job_id comes directly from stale query (no N+1)
      if (row.job_id) {
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'expired', $4::jsonb)`,
          [`artevt_${randomUUID()}`, row.id, row.job_id, JSON.stringify({ reason: 'retention_cleanup', retention_days: retentionDays })],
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
 * Handles BOTH executor_jobs AND advisor_jobs via UNION ALL.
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

    // UNION ALL: executor_jobs patch_backups + advisor_jobs patch_backups
    const orphaned = await client.query(
      `SELECT a.id, a.path, a.job_id FROM artifact_registry a
       JOIN executor_jobs j ON j.id = a.job_id AND a.job_type = 'executor_jobs'
       WHERE a.artifact_type = 'patch_backup'
         AND a.lifecycle_state = 'generated'
         AND j.status IN ('finished', 'failed')
         AND j.finished_at < now() - make_interval(days => $1)
       UNION ALL
       SELECT a.id, a.path, a.job_id FROM artifact_registry a
       JOIN advisor_jobs adv ON adv.id = a.job_id AND a.job_type = 'advisor_jobs'
       WHERE a.artifact_type = 'patch_backup'
         AND a.lifecycle_state = 'generated'
         AND adv.status IN ('finished', 'failed')
         AND adv.finished_at < now() - make_interval(days => $1)`,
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
      `SELECT id, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, created_at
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
        sizeBytes: a.size_bytes ?? null,
        retentionUntil: a.retention_until ? toIso(a.retention_until) : null,
        createdAt: toIso(a.created_at) || '',
      })),
    };
  } finally {
    client.release();
  }
}

// ── Artifact Query API (Batch B) ──────────────────────────────

export type ArtifactListItem = {
  id: string;
  projectSlug: string | null;
  jobId: string | null;
  jobType: string | null;
  artifactType: string;
  lifecycleState: string;
  path: string | null;
  digest: string | null;
  sizeBytes: number | null;
  retentionUntil: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactDetail = ArtifactListItem & {
  url: string | null;
  sourceCommit: string | null;
  sourceBranch: string | null;
  generatedBy: string | null;
  metadata: Record<string, unknown>;
  promotedAt: string | null;
  events: Array<{
    id: string;
    eventType: string;
    fromState: string | null;
    toState: string | null;
    actor: string | null;
    reason: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
};

/**
 * List artifacts with optional filters. Newest first.
 */
export async function listArtifacts(opts: {
  projectSlug?: string;
  type?: string;
  state?: string;
  jobId?: string;
  limit?: number;
}): Promise<ArtifactListItem[]> {
  const pool = await getPool();
  if (!pool) return [];
  const client = await (pool as any).connect();
  try {
    const conditions: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if (opts.projectSlug) {
      conditions.push(`project_slug = $${idx}`);
      params.push(opts.projectSlug);
      idx++;
    }
    if (opts.type) {
      conditions.push(`artifact_type = $${idx}`);
      params.push(opts.type);
      idx++;
    }
    if (opts.state) {
      conditions.push(`lifecycle_state = $${idx}`);
      params.push(opts.state);
      idx++;
    }
    if (opts.jobId) {
      conditions.push(`job_id = $${idx}`);
      params.push(opts.jobId);
      idx++;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
    params.push(limit);

    const { rows } = await client.query(
      `SELECT id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, created_at, updated_at
       FROM artifact_registry ${where}
       ORDER BY created_at DESC
       LIMIT $${idx}`,
      params,
    );

    return rows.map((row: any) => ({
      id: row.id,
      projectSlug: row.project_slug ?? null,
      jobId: row.job_id ?? null,
      jobType: row.job_type ?? null,
      artifactType: row.artifact_type,
      lifecycleState: row.lifecycle_state,
      path: row.path ?? null,
      digest: row.digest ?? null,
      sizeBytes: row.size_bytes ?? null,
      retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
    }));
  } finally {
    client.release();
  }
}

/**
 * Get single artifact detail with lifecycle events.
 */
export async function getArtifactDetail(id: string): Promise<ArtifactDetail | null> {
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `SELECT * FROM artifact_registry WHERE id = $1`,
      [id],
    );
    if (!rows[0]) return null;

    const events = await client.query(
      `SELECT id, event_type, from_state, to_state, actor, reason, metadata, created_at
       FROM artifact_events WHERE artifact_id = $1 ORDER BY created_at ASC`,
      [id],
    );

    const row = rows[0];
    return {
      id: row.id,
      projectSlug: row.project_slug ?? null,
      jobId: row.job_id ?? null,
      jobType: row.job_type ?? null,
      artifactType: row.artifact_type,
      lifecycleState: row.lifecycle_state,
      path: row.path ?? null,
      digest: row.digest ?? null,
      sizeBytes: row.size_bytes ?? null,
      retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
      url: row.url ?? null,
      sourceCommit: row.source_commit ?? null,
      sourceBranch: row.source_branch ?? null,
      generatedBy: row.generated_by ?? null,
      metadata: row.metadata ?? {},
      promotedAt: row.promoted_at ? toIso(row.promoted_at) : null,
      events: events.rows.map((e: any) => ({
        id: e.id,
        eventType: e.event_type,
        fromState: e.from_state ?? null,
        toState: e.to_state ?? null,
        actor: e.actor ?? null,
        reason: e.reason ?? null,
        metadata: e.metadata ?? {},
        createdAt: toIso(e.created_at) || '',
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

// ── Knowledge Bridge (Batch C) ─────────────────────────────────

/** Promote artifact → assistant_knowledge. Expiry + state gate. */
export async function promoteToKnowledge(
  artifactId: string,
  projectId: string,
): Promise<{ ok: boolean; knowledgeId?: string; reason?: string }> {
  const pool = await getPool();
  if (!pool) return { ok: false, reason: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    // 1. Fetch artifact
    const { rows } = await client.query(
      `SELECT id, job_id, project_slug, path, digest, lifecycle_state, metadata, created_at, retention_until
         FROM artifact_registry WHERE id = $1`, [artifactId]
    );
    if (!rows.length) return { ok: false, reason: 'artifact_not_found' };
    const art = rows[0];
    // 2. Expiry gate
    if (art.retention_until && new Date(art.retention_until) < new Date()) {
      return { ok: false, reason: 'artifact_expired' };
    }
    // 3. State gate
    const promotable = ['verified', 'active', 'unverified', 'generated', 'promoted'];
    if (!promotable.includes(art.lifecycle_state)) {
      return { ok: false, reason: `state_${art.lifecycle_state}_not_promotable` };
    }
    // 4. Build knowledge payload from artifact metadata
    const meta = art.metadata ?? {};
    const question = meta.question || meta.task || `Artifact ${art.path || art.id}`;
    const answer = meta.result || meta.answer || meta.output || (art.digest ? `digest:${art.digest}` : 'artifact_ref');
    if (!answer && !meta.result && !meta.answer && !meta.output) {
      return { ok: false, reason: 'no_answer_content' };
    }
    const fingerprint = `afp:${art.id}:${art.digest || 'nohash'}`;
    const topic = meta.topic || meta.domain || 'artifact_promotion';
    const domain = meta.domain ?? null;
    const confidence = typeof meta.confidence === 'number' ? meta.confidence : 0.50;
    const trustLabel = 'promoted_artifact';
    const evidence = Array.isArray(meta.evidence) ? meta.evidence : [];
    const sources = Array.isArray(meta.sources) ? meta.sources : [];
    const llmModel = typeof meta.llm_model === 'string' ? meta.llm_model : null;
    // 5. Upsert assistant_knowledge (ignore no table — advisor schema may not be loaded)
    try {
      const upsert = await client.query(
        `INSERT INTO assistant_knowledge (project_id, topic, domain, question, question_fingerprint, answer, evidence, sources, confidence, trust_label, llm_model, llm_iterations, reused_count, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,'active')
         ON CONFLICT (project_id, question_fingerprint) DO UPDATE SET
           answer = EXCLUDED.answer, confidence = EXCLUDED.confidence, trust_label = EXCLUDED.trust_label,
           evidence = EXCLUDED.evidence, sources = EXCLUDED.sources, status = 'active', updated_at = now()
         RETURNING id`,
        [projectId, topic, domain, question, fingerprint, answer,
         JSON.stringify(evidence), JSON.stringify(sources), confidence, trustLabel, llmModel]
      );
      const knowledgeId = upsert.rows[0]?.id;
      // 6. Update artifact state → promoted + event
      await client.query(
        `UPDATE artifact_registry SET lifecycle_state = 'promoted', metadata = metadata || $1::jsonb, updated_at = now() WHERE id = $2`,
        [JSON.stringify({ promoted_to_knowledge: true, knowledge_id: knowledgeId }), art.id]
      );
      if (art.job_id) {
        await client.query(
          `INSERT INTO artifact_events (id, artifact_id, job_id, event_type, metadata) VALUES ($1, $2, $3, 'promoted', $4::jsonb)`,
          [`artevt_${randomUUID()}`, art.id, art.job_id, JSON.stringify({ knowledge_id: knowledgeId, via: 'knowledge_bridge' })]
        );
      }
      console.info(`[executor-persistence] artifact ${art.id} → knowledge ${knowledgeId}`);
      return { ok: true, knowledgeId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('assistant_knowledge') && (msg.includes('does not exist') || msg.includes('undefined table') || msg.includes('relation "assistant_knowledge" does not exist'))) {
        return { ok: false, reason: 'assistant_knowledge_table_missing' };
      }
      console.error('[executor-persistence] promoteToKnowledge upsert failed:', msg);
      return { ok: false, reason: `insert_failed: ${msg.slice(0, 200)}` };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[executor-persistence] promoteToKnowledge error:', msg);
    return { ok: false, reason: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/** Read-only gate — check if artifact can be promoted. */
export async function canPromoteToKnowledge(
  artifactId: string,
): Promise<{ promotable: boolean; reason?: string; state?: string; expiresAt?: string }> {
  const pool = await getPool();
  if (!pool) return { promotable: false, reason: 'no_database_url' };
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `SELECT id, lifecycle_state, retention_until FROM artifact_registry WHERE id = $1`, [artifactId]
    );
    if (!rows.length) return { promotable: false, reason: 'artifact_not_found' };
    const art = rows[0];
    if (art.retention_until && new Date(art.retention_until) < new Date()) {
      return { promotable: false, reason: 'artifact_expired', state: art.lifecycle_state, expiresAt: art.retention_until };
    }
    const promotable = ['verified', 'active', 'unverified', 'generated', 'promoted'];
    if (!promotable.includes(art.lifecycle_state)) {
      return { promotable: false, reason: `state_${art.lifecycle_state}_not_promotable`, state: art.lifecycle_state };
    }
    return { promotable: true, state: art.lifecycle_state, expiresAt: art.retention_until };
  } finally {
    client.release();
  }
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
