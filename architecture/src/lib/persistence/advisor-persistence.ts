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
  caseId?: string;
}): Promise<PersistResult> {
  return withClient(async (client) => {
    const projectId = await resolveProjectId(client, opts.projectSlug);
    await client.query(
      `INSERT INTO advisor_jobs (id, project_id, project_slug, question, pipeline, status, pm_approved, run_mode, case_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'queued', $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET status='queued', question=EXCLUDED.question, case_id=EXCLUDED.case_id`,
      [
        opts.jobId,
        projectId,
        opts.projectSlug,
        opts.question.slice(0, 4000),
        JSON.stringify(opts.pipeline.map(s => ({ role: s.role, timeoutMs: s.timeoutMs, required: s.required }))),
        opts.pmApproved,
        opts.runMode,
        opts.caseId || null,
      ],
    );
    console.info(`[advisor-persistence] job ${opts.jobId} queued (project=${opts.projectSlug}${opts.caseId ? ` case=${opts.caseId}` : ''})`);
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
  }
}

export async function getPersistedAdvisorJob(jobId: string): Promise<any | null> {
  const pool = await getPool();
  if (!pool) return null;
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const job = await client.query('SELECT * FROM advisor_jobs WHERE id=$1 LIMIT 1', [jobId]);
    const stages = await client.query('SELECT * FROM advisor_stages WHERE job_id=$1 ORDER BY stage_index ASC', [jobId]);
    return job.rows[0] ? { ...job.rows[0], stages: stages.rows } : null;
  } catch (err) {
    if (process.env.HERMES_DEBUG) console.warn('[advisor-persistence] get job failed:', err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}

export async function listPersistedAdvisorJobs(limit = 20): Promise<any[]> {
  const pool = await getPool();
  if (!pool) return [];
  let client: any = null;
  try {
    client = await (pool as any).connect();
    const rows = await client.query('SELECT * FROM advisor_jobs ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows.rows;
  } catch (err) {
    if (process.env.HERMES_DEBUG) console.warn('[advisor-persistence] list jobs failed:', err instanceof Error ? err.message : String(err));
    return [];
  } finally {
    if (client) try { client.release(); } catch { /* */ }
  }
}