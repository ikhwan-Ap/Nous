/**
 * Advisor job persistence — dedicated module.
 *
 * State machine: queued → running → finished | failed
 * Each stage persisted independently with stage_index for ordering.
 *
 * Errors are surfaced to console.error (NOT silent) so audit/dashboard
 * can detect DB failures. Functions return `ok: false` on failure
 * instead of throwing — caller decides whether to abort or continue.
 */

import type { AdvisorRunResult, AdvisorStageOutcome, AdvisorStageConfig } from './advisor-loop.js';

export type JobStatus = 'queued' | 'running' | 'finished' | 'failed';

export type PersistResult = { ok: true } | { ok: false; error: string };

export type PersistedAdvisorJobSummary = {
  id: string;
  status: string;
  mode: string;
  roles: string[];
  parallel: boolean;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  projectSlug: string;
  source: string;
  pmApproved: boolean;
  approvalScope: string | null;
  applyPatches: boolean;
  safeExecutor: boolean;
  stageCount: number;
  inputPreview: string;
  verdict: string | null;
  reason: string | null;
};

export type PersistedAdvisorJobDetail = PersistedAdvisorJobSummary & {
  input: string;
  pipeline: unknown;
  blockedByMission: boolean;
  totalDurationMs: number;
  stages: Array<{
    id: string;
    stageIndex: number;
    role: string;
    model: string;
    status: string;
    durationMs: number;
    reason: string | null;
    parseError: string | null;
    answerSummary: string | null;
    artifactPath: string | null;
    attempts: unknown;
    executorResults: unknown;
    patchResults: unknown;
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
  // lazy-import pg to avoid hard dependency
  _poolPromise = import('pg').then(({ Pool }) => {
    _pool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 }) as unknown as Pool;
    return _pool;
  }).catch((err) => {
    console.error('[advisor-persistence] pg import failed:', err);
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
    console.error('[advisor-persistence] DB error:', msg);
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
    'INSERT INTO projects (slug, name, type) VALUES ($1, $1, $2) RETURNING id',
    [projectSlug, 'hermes_v2'],
  );
  return created.rows[0]?.id ?? null;
}

// ── Lifecycle hooks ──────────────────────────────────────────

/**
 * Create job row with status='queued'. Call BEFORE pipeline starts.
 */
export async function persistJobQueued(opts: {
  jobId: string;
  projectSlug: string;
  question: string;
  pipeline: AdvisorStageConfig[];
  pmApproved: boolean;
  runMode: 'sequential' | 'parallel';
}): Promise<PersistResult> {
  return withClient(async (client) => {
    const projectId = await resolveProjectId(client, opts.projectSlug);
    await client.query(
      `INSERT INTO advisor_jobs (id, project_id, project_slug, question, pipeline, status, pm_approved, run_mode)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'queued', $6, $7)
       ON CONFLICT (id) DO UPDATE SET status='queued', question=EXCLUDED.question`,
      [
        opts.jobId,
        projectId,
        opts.projectSlug,
        opts.question.slice(0, 4000),
        JSON.stringify(opts.pipeline.map(s => ({ role: s.role, timeoutMs: s.timeoutMs, required: s.required }))),
        opts.pmApproved,
        opts.runMode,
      ],
    );
    console.info(`[advisor-persistence] job ${opts.jobId} queued (project=${opts.projectSlug})`);
  });
}

/**
 * Transition job to status='running'. Call AFTER first stage starts.
 */
export async function persistJobRunning(jobId: string): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE advisor_jobs SET status='running', started_at=now() WHERE id=$1`,
      [jobId],
    );
  });
}

/**
 * Transition job to status='finished' with final verdict. Call AFTER pipeline completes.
 */
export async function persistJobFinished(jobId: string, result: AdvisorRunResult): Promise<PersistResult> {
  const totalDuration = result.stages.reduce((sum, s) => sum + (s.status === 'skipped' ? 0 : s.durationMs), 0);
  return withClient(async (client) => {
    await client.query(
      `UPDATE advisor_jobs SET status='finished', verdict=$2, reason=$3, blocked_by_mission=$4,
       total_duration_ms=$5, finished_at=now() WHERE id=$1`,
      [jobId, result.verdict, (result.reason ?? '').slice(0, 1000), result.blockedByMission, totalDuration],
    );
    console.info(`[advisor-persistence] job ${jobId} finished verdict=${result.verdict}`);
  });
}

/**
 * Transition job to status='failed'. Call on unhandled exceptions.
 */
export async function persistJobFailed(jobId: string, reason: string): Promise<PersistResult> {
  return withClient(async (client) => {
    await client.query(
      `UPDATE advisor_jobs SET status='failed', reason=$2, finished_at=now() WHERE id=$1`,
      [jobId, reason.slice(0, 1000)],
    );
    console.error(`[advisor-persistence] job ${jobId} failed: ${reason.slice(0, 200)}`);
  });
}

// ── Stage persistence ────────────────────────────────────────

/**
 * Persist a single stage outcome with its position in the pipeline.
 */
export async function persistStage(opts: {
  jobId: string;
  projectSlug: string;
  stageIndex: number;
  outcome: AdvisorStageOutcome;
}): Promise<PersistResult> {
  return withClient(async (client) => {
    const projectId = await resolveProjectId(client, opts.projectSlug);
    const { outcome } = opts;
    const stageId = `stg_${opts.jobId}_${opts.stageIndex}_${outcome.role}`;
    const durationMs = outcome.status === 'skipped' ? 0 : (outcome as Extract<AdvisorStageOutcome, { status: 'success' | 'timeout' | 'error' }>).durationMs;
    const answerSummary = outcome.status === 'success'
      ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).answer ?? '').slice(0, 2000)
      : null;
    const reason = outcome.status === 'error'
      ? ((outcome as Extract<AdvisorStageOutcome, { status: 'error' }>).reason ?? '').slice(0, 500) || null
      : null;
    const parseError = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).parseError
      ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).parseError ?? '').slice(0, 500)
      : null;
    const artifactPath = outcome.status !== 'skipped'
      ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' | 'timeout' | 'error' }>).artifactPath ?? null)
      : null;
    const executorResults = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).executorResults
      ? JSON.stringify((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).executorResults)
      : null;
    const patchResults = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).patchResults
      ? JSON.stringify((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).patchResults)
      : null;
    await client.query(
      `INSERT INTO advisor_stages (id, job_id, project_id, stage_index, role, model, status, duration_ms, reason, parse_error, answer_summary, artifact_path, attempts, executor_results, patch_results)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [
        stageId, opts.jobId, projectId, opts.stageIndex, outcome.role, outcome.model, outcome.status,
        durationMs, reason, parseError, answerSummary, artifactPath,
        JSON.stringify(outcome.attempts || []), executorResults, patchResults,
      ],
    );
  });
}

/**
 * Persist all stages from a completed run (batch, used by legacy wrapper).
 */
export async function persistAllStages(jobId: string, projectSlug: string, stages: AdvisorStageOutcome[]): Promise<PersistResult> {
  const pool = await getPool();
  if (!pool) return { ok: false, error: 'no_database_url' };
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const projectId = await resolveProjectId(client, projectSlug);
    for (let i = 0; i < stages.length; i++) {
      const outcome = stages[i];
      const stageId = `stg_${jobId}_${i}_${outcome.role}`;
      const durationMs = outcome.status === 'skipped' ? 0 : (outcome as Extract<AdvisorStageOutcome, { status: 'success' | 'timeout' | 'error' }>).durationMs;
      const answerSummary = outcome.status === 'success'
        ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).answer ?? '').slice(0, 2000)
        : null;
      const reason = outcome.status === 'error'
        ? ((outcome as Extract<AdvisorStageOutcome, { status: 'error' }>).reason ?? '').slice(0, 500) || null
        : null;
      const parseError = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).parseError
        ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).parseError ?? '').slice(0, 500)
        : null;
      const artifactPath = outcome.status !== 'skipped'
        ? ((outcome as Extract<AdvisorStageOutcome, { status: 'success' | 'timeout' | 'error' }>).artifactPath ?? null)
        : null;
      const executorResults = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).executorResults
        ? JSON.stringify((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).executorResults)
        : null;
      const patchResults = outcome.status === 'success' && (outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).patchResults
        ? JSON.stringify((outcome as Extract<AdvisorStageOutcome, { status: 'success' }>).patchResults)
        : null;
      await client.query(
        `INSERT INTO advisor_stages (id, job_id, project_id, stage_index, role, model, status, duration_ms, reason, parse_error, answer_summary, artifact_path, attempts, executor_results, patch_results)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          stageId, jobId, projectId, i, outcome.role, outcome.model, outcome.status,
          durationMs, reason, parseError, answerSummary, artifactPath,
          JSON.stringify(outcome.attempts || []), executorResults, patchResults,
        ],
      );
    }
    const artifactStages = stages
      .filter((outcome) => outcome.status !== 'skipped')
      .map((outcome) => ({
        role: outcome.role,
        artifactPath: 'artifactPath' in outcome ? outcome.artifactPath ?? null : null,
        patchResults: outcome.status === 'success' ? outcome.patchResults : undefined,
      }));
    if (artifactStages.some((stage) => stage.artifactPath || Array.isArray(stage.patchResults))) {
      const { registerAdvisorArtifacts } = await import('./executor-persistence.js');
      const registered = await registerAdvisorArtifacts(jobId, projectSlug, artifactStages);
      if (!registered.ok) console.warn('[advisor-persistence] registerAdvisorArtifacts failed:', registered.error);
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[advisor-persistence] persistAllStages error:', msg);
    return { ok: false, error: msg };
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

/**
 * Close the connection pool (for graceful shutdown / tests).
 */
export async function closePersistencePool(): Promise<void> {
  if (_pool) {
    await (_pool as any).end().catch(() => undefined);
    _pool = null;
    _poolPromise = null;
  }
}

function mapJobStatus(status: string): string {
  if (status === 'queued') return 'accepted';
  if (status === 'finished') return 'complete';
  if (status === 'failed') return 'error';
  return status;
}

function jsonArrayRoles(pipeline: unknown): string[] {
  if (!Array.isArray(pipeline)) return [];
  return pipeline.map((stage) => typeof stage === 'object' && stage && 'role' in stage ? String((stage as { role?: unknown }).role || '') : '').filter(Boolean);
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapJobSummary(row: any): PersistedAdvisorJobSummary {
  const pipeline = row.pipeline ?? [];
  const roles = jsonArrayRoles(pipeline);
  const createdAt = toIso(row.created_at) || '';
  const finishedAt = toIso(row.finished_at);
  return {
    id: row.id,
    status: mapJobStatus(String(row.status || 'queued')),
    mode: String(row.mode || 'advisor'),
    roles,
    parallel: row.run_mode === 'parallel',
    createdAt,
    updatedAt: finishedAt || toIso(row.started_at) || createdAt,
    startedAt: toIso(row.started_at),
    finishedAt,
    projectSlug: row.project_slug,
    source: String(row.source || 'db'),
    pmApproved: Boolean(row.pm_approved),
    approvalScope: row.approval_scope ?? null,
    applyPatches: Boolean(row.apply_patches),
    safeExecutor: Boolean(row.safe_executor),
    stageCount: Number(row.stage_count || 0),
    inputPreview: String(row.question || '').slice(0, 160),
    verdict: row.verdict ?? null,
    reason: row.reason ?? null,
  };
}

export async function listPersistedAdvisorJobs(limit = 50): Promise<PersistedAdvisorJobSummary[]> {
  const pool = await getPool();
  if (!pool) return [];
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `SELECT j.*, COUNT(s.id)::int AS stage_count
       FROM advisor_jobs j
       LEFT JOIN advisor_stages s ON s.job_id = j.id
       GROUP BY j.id
       ORDER BY j.created_at DESC
       LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
    return rows.map(mapJobSummary);
  } finally {
    client.release();
  }
}

export async function getPersistedAdvisorJob(id: string): Promise<PersistedAdvisorJobDetail | null> {
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const job = await client.query(
      `SELECT j.*, COUNT(s.id)::int AS stage_count
       FROM advisor_jobs j
       LEFT JOIN advisor_stages s ON s.job_id = j.id
       WHERE j.id = $1
       GROUP BY j.id`,
      [id],
    );
    if (!job.rows[0]) return null;
    const stages = await client.query(
      `SELECT * FROM advisor_stages WHERE job_id = $1 ORDER BY stage_index ASC, created_at ASC`,
      [id],
    );
    const summary = mapJobSummary(job.rows[0]);
    return {
      ...summary,
      input: String(job.rows[0].question || ''),
      pipeline: job.rows[0].pipeline ?? [],
      blockedByMission: Boolean(job.rows[0].blocked_by_mission),
      totalDurationMs: Number(job.rows[0].total_duration_ms || 0),
      stages: stages.rows.map((stage: any) => ({
        id: stage.id,
        stageIndex: Number(stage.stage_index || 0),
        role: stage.role,
        model: stage.model,
        status: stage.status,
        durationMs: Number(stage.duration_ms || 0),
        reason: stage.reason ?? null,
        parseError: stage.parse_error ?? null,
        answerSummary: stage.answer_summary ?? null,
        artifactPath: stage.artifact_path ?? null,
        attempts: stage.attempts ?? [],
        executorResults: stage.executor_results ?? null,
        patchResults: stage.patch_results ?? null,
        createdAt: toIso(stage.created_at) || '',
      })),
    };
  } finally {
    client.release();
  }
}
