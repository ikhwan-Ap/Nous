import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_JOB_POLL_INTERVAL_MS, enrichJobProgress, type NousJobProgress } from './job-progress.js';
import { getPersistedAdvisorJob, listPersistedAdvisorJobs, persistJobQueued, persistJobRunning, persistJobFinished, persistJobFailed } from './advisor-persistence.js';
import { digestLabel, projectDurableComposerResult } from './durable-executor-result.js';

export type ComposerJobStatus = 'queued' | 'running' | 'finished' | 'failed' | 'cancelled';

export type ComposerJob = {
  jobId: string;
  status: ComposerJobStatus;
  projectSlug: string;
  mode: string;
  questionDigest: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: string;
  progress?: Partial<NousJobProgress>;
  caseId?: string;
};

const cancellationSignals = new Map<string, AbortController>();

// jobId is interpolated into a filesystem path; anything outside this charset
// (separators, `..`, NUL) could escape the jobs directory.
function isSafeJobId(jobId: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,160}$/.test(jobId);
}

export function cancelComposerJob(nousRoot: string, jobId: string): { ok: boolean; status: ComposerJobStatus | 'missing'; message: string } {
  if (!isSafeJobId(jobId)) return { ok: false, status: 'missing', message: 'Job not found' };
  for (const projectSlug of projectDirs(nousRoot)) {
    const path = jobPath(nousRoot, projectSlug, jobId);
    if (existsSync(path)) {
      const job = JSON.parse(readFileSync(path, 'utf8')) as ComposerJob;
      if (job.status === 'finished' || job.status === 'failed' || job.status === 'cancelled') {
        return { ok: false, status: job.status, message: `Job already ${job.status}` };
      }
      const ctrl = cancellationSignals.get(jobId);
      if (ctrl) ctrl.abort();
      const now = new Date().toISOString();
      const cancelled: ComposerJob = { ...job, status: 'cancelled', finishedAt: now, updatedAt: now, error: 'Cancelled by request', progress: { phase: 'failed', progress: 1, message: 'Composer job cancelled.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } };
      saveJob(nousRoot, cancelled);
      void persistJobFailed(jobId, 'cancelled by request').catch(() => { /* non-blocking */ });
      return { ok: true, status: 'cancelled', message: 'Composer job cancellation requested.' };
    }
  }
  return { ok: false, status: 'missing', message: 'Job not found' };
}

export function registerComposerAbortController(jobId: string): AbortController {
  const ctrl = new AbortController();
  cancellationSignals.set(jobId, ctrl);
  return ctrl;
}

export function unregisterComposerAbortController(jobId: string): void {
  cancellationSignals.delete(jobId);
}

function safeSlug(projectSlug: string): string {
  return (projectSlug || '_nous').replace(/[^a-z0-9_-]/gi, '_');
}

function jobsDir(nousRoot: string, projectSlug: string): string {
  const dir = join(nousRoot, 'projects', safeSlug(projectSlug), 'runtime', 'evidence', 'composer-jobs');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function jobPath(nousRoot: string, projectSlug: string, jobId: string): string {
  return join(jobsDir(nousRoot, projectSlug), `${jobId}.json`);
}

function saveJob(nousRoot: string, job: ComposerJob): void {
  writeFileSync(jobPath(nousRoot, job.projectSlug, job.jobId), JSON.stringify(job, null, 2), 'utf8');
}

function reconcileStaleJob(nousRoot: string, job: ComposerJob): ComposerJob {
  if (job.status !== 'running') return job;
  const staleMs = Math.max(30_000, Number(process.env.NOUS_COMPOSER_STALE_MS) || 60_000);
  if (Date.now() - Date.parse(job.updatedAt) <= staleMs) return job;
  const finishedAt = new Date().toISOString();
  const reconciled: ComposerJob = {
    ...job,
    status: 'failed',
    finishedAt,
    updatedAt: finishedAt,
    error: `Composer heartbeat stale for more than ${staleMs}ms`,
    progress: { phase: 'failed', progress: 1, message: 'Composer job orphaned; stale heartbeat reconciled.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
  };
  saveJob(nousRoot, reconciled);
  void persistJobFailed(job.jobId, reconciled.error || 'stale heartbeat').catch(() => { /* non-blocking */ });
  return reconciled;
}

function projectDirs(nousRoot: string): string[] {
  const dir = join(nousRoot, 'projects');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

export function dispatchComposerJob(input: {
  nousRoot: string;
  projectSlug: string;
  mode: string;
  question: string;
  caseId?: string;
  run: () => Promise<unknown>;
}): { jobId: string; status: ComposerJobStatus; statusTool: string; pollIntervalMs: number; task: ReturnType<typeof enrichJobProgress>['task'] } {
  const projectSlug = safeSlug(input.projectSlug);
  const jobId = `composer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  const job: ComposerJob = {
    jobId,
    status: 'queued',
    projectSlug,
    mode: input.mode,
    questionDigest: digestLabel(input.question),
    createdAt: now,
    updatedAt: now,
    caseId: input.caseId,
    progress: { phase: 'queued', progress: 0, message: 'Composer job queued.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
  };
  saveJob(input.nousRoot, job);

  // Also persist to DB for unified source of truth
  void persistJobQueued({
    jobId,
    projectSlug,
    question: input.question,
    pipeline: [{ role: 'composer' as const, timeoutMs: 60000, required: true, fallback: 'escalate' as const }],
    pmApproved: false,
    runMode: 'parallel',
    caseId: input.caseId,
  }).catch(() => { /* non-blocking */ });

  setTimeout(async () => {
    const startedAt = new Date().toISOString();
    const runningJob: ComposerJob = { ...job, status: 'running', startedAt, updatedAt: startedAt, progress: { phase: 'in_process', progress: 0.1, message: 'Composer job running.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS, workUnits: { completed: 0, total: 3, currentLabel: 'context_build' } } };
    saveJob(input.nousRoot, runningJob);
    let heartbeatUnits = 0;
    const heartbeat = setInterval(() => {
      const updatedAt = new Date().toISOString();
      heartbeatUnits = Math.min(2, heartbeatUnits + 1);
      const labels = ['context_build', 'role_execution', 'judge_synthesis'];
      saveJob(input.nousRoot, { ...runningJob, updatedAt, progress: { ...runningJob.progress, progress: 0.1 + (heartbeatUnits * 0.25), message: 'Composer job running; heartbeat active.', workUnits: { completed: heartbeatUnits, total: 3, currentLabel: labels[heartbeatUnits] } } });
    }, 5_000);
    heartbeat.unref?.();
    void persistJobRunning(jobId).catch(() => { /* non-blocking */ });
    try {
      const result = await input.run();
      const finishedAt = new Date().toISOString();
      saveJob(input.nousRoot, { ...job, status: 'finished', startedAt, finishedAt, updatedAt: finishedAt, result: projectDurableComposerResult(result), progress: { phase: 'completed', progress: 1, message: 'Composer job completed.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
      // Extract verdict from result for DB
      const verdict = (result && typeof result === 'object' && 'aggregated' in result)
        ? ((result as any).aggregated?.verdict || 'UNKNOWN')
        : 'UNKNOWN';
      void persistJobFinished(jobId, { verdict, reason: 'dispatch_complete', stages: [], blockedByMission: false } as any).catch(() => { /* non-blocking */ });
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const error = err instanceof Error ? err.message : String(err);
      saveJob(input.nousRoot, { ...job, status: 'failed', startedAt, finishedAt, updatedAt: finishedAt, error: digestLabel(error), progress: { phase: 'failed', progress: 1, message: 'Composer job failed.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
      void persistJobFailed(jobId, error).catch(() => { /* non-blocking */ });
    } finally {
      clearInterval(heartbeat);
    }
  }, 0).unref?.();

  const enriched = enrichJobProgress(job);
  return { jobId, status: 'queued', statusTool: 'job_status', pollIntervalMs: enriched.pollIntervalMs, task: enriched.task };
}

function compactComposerResult(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const r = result as Record<string, unknown>;
  if (r.mode === 'batch_audit') {
    return {
      mode: r.mode,
      projectSlug: r.projectSlug,
      filesMatched: r.filesMatched,
      roles: r.roles,
      severityCounts: r.severityCounts,
      finalJudge: r.finalJudge,
      artifactPath: r.artifactPath,
      topFindings: Array.isArray(r.findings) ? r.findings.slice(0, 10) : undefined,
      pipelineFailures: Array.isArray(r.pipelineNotes) ? r.pipelineNotes.slice(0, 10) : undefined,
      modelStats: r.modelStats,
    };
  }
  if (Array.isArray(r.tasks)) return { mode: r.mode, tasks: r.tasks.length, artifactPath: r.artifactPath, executorReady: r.executorReady, executorResult: r.executorResult };
  return r;
}

export async function getComposerJobStatus(nousRoot: string, jobId: string, opts: { verbose?: boolean } = {}): Promise<ReturnType<typeof enrichJobProgress> & { resultSummary?: unknown }> {
  if (!isSafeJobId(jobId)) return enrichJobProgress({ jobId, status: 'missing' });
  // 1. Check filesystem (local dispatch jobs)
  for (const projectSlug of projectDirs(nousRoot)) {
    const path = join(nousRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs', `${jobId}.json`);
    if (existsSync(path)) {
      const storedJob = JSON.parse(readFileSync(path, 'utf8')) as ComposerJob;
      const enriched = enrichJobProgress(reconcileStaleJob(nousRoot, storedJob));
      if (opts.verbose) return enriched;
      const { result, ...rest } = enriched as ReturnType<typeof enrichJobProgress> & { result?: unknown };
      return { ...rest, resultSummary: compactComposerResult(result) };
    }
  }
  // 2. Check DB (v2 advisor jobs)
  const dbJob = await getPersistedAdvisorJob(jobId);
  if (dbJob) {
    const mapped: ComposerJob = {
      jobId: dbJob.id,
      status: dbJob.status,
      projectSlug: dbJob.project_slug,
      mode: 'advisor',
      questionDigest: dbJob.question,
      createdAt: dbJob.created_at?.toISOString?.() ?? new Date().toISOString(),
      updatedAt: dbJob.finished_at?.toISOString?.() ?? dbJob.started_at?.toISOString?.() ?? dbJob.created_at?.toISOString?.() ?? new Date().toISOString(),
      startedAt: dbJob.started_at?.toISOString?.(),
      finishedAt: dbJob.finished_at?.toISOString?.(),
      result: { verdict: dbJob.verdict, reason: dbJob.reason, stages: dbJob.stages },
    };
    const enriched = enrichJobProgress(mapped);
    if (opts.verbose) return enriched;
    const { result, ...rest } = enriched as ReturnType<typeof enrichJobProgress> & { result?: unknown };
    return { ...rest, resultSummary: compactComposerResult(result) };
  }
  return enrichJobProgress({ jobId, status: 'missing' });
}

export async function listComposerJobs(nousRoot: string, limit = 20): Promise<Array<ReturnType<typeof enrichJobProgress>>> {
  // 1. Filesystem jobs
  const fileJobs = projectDirs(nousRoot)
    .flatMap((projectSlug) => {
      const dir = join(nousRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs');
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => reconcileStaleJob(nousRoot, JSON.parse(readFileSync(join(dir, file), 'utf8')) as ComposerJob));
    });
  // 2. DB jobs
  const dbJobs = await listPersistedAdvisorJobs(limit);
  const dbMapped: ComposerJob[] = dbJobs.map((j) => ({
    jobId: j.id,
    status: j.status,
    projectSlug: j.project_slug,
    mode: 'advisor',
    questionDigest: j.question,
    createdAt: j.created_at?.toISOString?.() ?? new Date().toISOString(),
    updatedAt: j.finished_at?.toISOString?.() ?? j.started_at?.toISOString?.() ?? j.created_at?.toISOString?.() ?? new Date().toISOString(),
    startedAt: j.started_at?.toISOString?.(),
    finishedAt: j.finished_at?.toISOString?.(),
    result: { verdict: j.verdict, reason: j.reason },
  }));
  // 3. Merge, dedupe by jobId, sort by createdAt desc
  const all = [...fileJobs, ...dbMapped];
  const seen = new Set<string>();
  return all
    .filter((j) => { if (seen.has(j.jobId)) return false; seen.add(j.jobId); return true; })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map((job) => enrichJobProgress(job));
}
