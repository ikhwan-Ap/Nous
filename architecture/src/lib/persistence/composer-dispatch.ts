import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_JOB_POLL_INTERVAL_MS, enrichJobProgress, type HermesJobProgress } from './job-progress.js';
import { getPersistedAdvisorJob, listPersistedAdvisorJobs, persistJobQueued, persistJobRunning, persistJobFinished, persistJobFailed } from './advisor-persistence.js';

export type ComposerJobStatus = 'queued' | 'running' | 'finished' | 'failed';

export type ComposerJob = {
  jobId: string;
  status: ComposerJobStatus;
  projectSlug: string;
  mode: string;
  question: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: string;
  progress?: Partial<HermesJobProgress>;
  caseId?: string;
};

function safeSlug(projectSlug: string): string {
  return (projectSlug || '_hermes').replace(/[^a-z0-9_-]/gi, '_');
}

function jobsDir(hermesRoot: string, projectSlug: string): string {
  const dir = join(hermesRoot, 'projects', safeSlug(projectSlug), 'runtime', 'evidence', 'composer-jobs');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function jobPath(hermesRoot: string, projectSlug: string, jobId: string): string {
  return join(jobsDir(hermesRoot, projectSlug), `${jobId}.json`);
}

function saveJob(hermesRoot: string, job: ComposerJob): void {
  writeFileSync(jobPath(hermesRoot, job.projectSlug, job.jobId), JSON.stringify(job, null, 2), 'utf8');
}

function projectDirs(hermesRoot: string): string[] {
  const dir = join(hermesRoot, 'projects');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

export function dispatchComposerJob(input: {
  hermesRoot: string;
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
    question: input.question.slice(0, 4000),
    createdAt: now,
    updatedAt: now,
    caseId: input.caseId,
    progress: { phase: 'queued', progress: 0, message: 'Composer job queued.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
  };
  saveJob(input.hermesRoot, job);

  // Also persist to DB for unified source of truth
  void persistJobQueued({
    jobId,
    projectSlug,
    question: input.question.slice(0, 4000),
    pipeline: [{ role: 'composer' as const, timeoutMs: 60000, required: true, fallback: 'escalate' as const }],
    pmApproved: false,
    runMode: 'parallel',
    caseId: input.caseId,
  }).catch(() => { /* non-blocking */ });

  setTimeout(async () => {
    const startedAt = new Date().toISOString();
    saveJob(input.hermesRoot, { ...job, status: 'running', startedAt, updatedAt: startedAt, progress: { phase: 'in_process', message: 'Composer job running; progress estimated from elapsed time.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
    void persistJobRunning(jobId).catch(() => { /* non-blocking */ });
    try {
      const result = await input.run();
      const finishedAt = new Date().toISOString();
      saveJob(input.hermesRoot, { ...job, status: 'finished', startedAt, finishedAt, updatedAt: finishedAt, result, progress: { phase: 'completed', progress: 1, message: 'Composer job completed.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
      // Extract verdict from result for DB
      const verdict = (result && typeof result === 'object' && 'aggregated' in result)
        ? ((result as any).aggregated?.verdict || 'UNKNOWN')
        : 'UNKNOWN';
      void persistJobFinished(jobId, { verdict, reason: 'dispatch_complete', stages: [], blockedByMission: false } as any).catch(() => { /* non-blocking */ });
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const error = err instanceof Error ? err.message : String(err);
      saveJob(input.hermesRoot, { ...job, status: 'failed', startedAt, finishedAt, updatedAt: finishedAt, error, progress: { phase: 'failed', progress: 1, message: `Composer job failed: ${error}`, pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
      void persistJobFailed(jobId, error).catch(() => { /* non-blocking */ });
    }
  }, 0).unref?.();

  const enriched = enrichJobProgress(job);
  return { jobId, status: 'queued', statusTool: 'parallel_composer_status', pollIntervalMs: enriched.pollIntervalMs, task: enriched.task };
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

export async function getComposerJobStatus(hermesRoot: string, jobId: string, opts: { verbose?: boolean } = {}): Promise<ReturnType<typeof enrichJobProgress> & { resultSummary?: unknown }> {
  // 1. Check filesystem (local dispatch jobs)
  for (const projectSlug of projectDirs(hermesRoot)) {
    const path = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs', `${jobId}.json`);
    if (existsSync(path)) {
      const enriched = enrichJobProgress(JSON.parse(readFileSync(path, 'utf8')) as ComposerJob);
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
      question: dbJob.question,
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

export async function listComposerJobs(hermesRoot: string, limit = 20): Promise<Array<ReturnType<typeof enrichJobProgress>>> {
  // 1. Filesystem jobs
  const fileJobs = projectDirs(hermesRoot)
    .flatMap((projectSlug) => {
      const dir = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs');
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as ComposerJob);
    });
  // 2. DB jobs
  const dbJobs = await listPersistedAdvisorJobs(limit);
  const dbMapped: ComposerJob[] = dbJobs.map((j) => ({
    jobId: j.id,
    status: j.status,
    projectSlug: j.project_slug,
    mode: 'advisor',
    question: j.question,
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
