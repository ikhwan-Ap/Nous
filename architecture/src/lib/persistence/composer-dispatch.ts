import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_JOB_POLL_INTERVAL_MS, RUNNING_PROGRESS, enrichJobProgress, type HermesJobProgress } from './job-progress.js';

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
    progress: { phase: 'queued', progress: 0, message: 'Composer job queued.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
  };
  saveJob(input.hermesRoot, job);

  setTimeout(async () => {
    const startedAt = new Date().toISOString();
    saveJob(input.hermesRoot, { ...job, status: 'running', startedAt, updatedAt: startedAt, progress: { phase: 'in_process', progress: RUNNING_PROGRESS, message: 'Composer job running.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
    try {
      const result = await input.run();
      const finishedAt = new Date().toISOString();
      saveJob(input.hermesRoot, { ...job, status: 'finished', startedAt, finishedAt, updatedAt: finishedAt, result, progress: { phase: 'completed', progress: 1, message: 'Composer job completed.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const error = err instanceof Error ? err.message : String(err);
      saveJob(input.hermesRoot, { ...job, status: 'failed', startedAt, finishedAt, updatedAt: finishedAt, error, progress: { phase: 'failed', progress: 1, message: `Composer job failed: ${error}`, pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS } });
    }
  }, 0).unref?.();

  const enriched = enrichJobProgress(job);
  return { jobId, status: 'queued', statusTool: 'parallel_composer_status', pollIntervalMs: enriched.pollIntervalMs, task: enriched.task };
}

export function getComposerJobStatus(hermesRoot: string, jobId: string): ReturnType<typeof enrichJobProgress> {
  for (const projectSlug of projectDirs(hermesRoot)) {
    const path = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs', `${jobId}.json`);
    if (existsSync(path)) return enrichJobProgress(JSON.parse(readFileSync(path, 'utf8')) as ComposerJob);
  }
  return enrichJobProgress({ jobId, status: 'missing' });
}

export function listComposerJobs(hermesRoot: string, limit = 20): Array<ReturnType<typeof enrichJobProgress>> {
  return projectDirs(hermesRoot)
    .flatMap((projectSlug) => {
      const dir = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'composer-jobs');
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as ComposerJob);
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map((job) => enrichJobProgress(job));
}
