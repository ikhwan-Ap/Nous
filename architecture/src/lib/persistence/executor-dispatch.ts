import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { enrichJobProgress, type NousJobProgress, type ProgressJobLike } from './job-progress.js';

type PublicJob = ProgressJobLike & {
  projectSlug?: string;
  taskDigest?: string;
};

function isSafeJobId(jobId: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,160}$/.test(jobId);
}

function isSafeProjectSlug(projectSlug: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(projectSlug);
}

function projectJobsDir(nousRoot: string, projectSlug: string): string | null {
  if (!isSafeProjectSlug(projectSlug)) return null;
  return join(nousRoot, 'projects', projectSlug, 'runtime', 'evidence', 'executor-jobs');
}

function publicProgress(raw: unknown): Partial<NousJobProgress> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const progress = raw as Record<string, unknown>;
  const out: Partial<NousJobProgress> = {};
  if (typeof progress.phase === 'string') out.phase = progress.phase as NousJobProgress['phase'];
  if (typeof progress.progress === 'number') out.progress = progress.progress;
  if (typeof progress.message === 'string') out.message = progress.message;
  if (typeof progress.pollIntervalMs === 'number') out.pollIntervalMs = progress.pollIntervalMs;
  if (typeof progress.elapsedMs === 'number') out.elapsedMs = progress.elapsedMs;
  if (typeof progress.total === 'number') out.total = progress.total;
  if (progress.workUnits && typeof progress.workUnits === 'object') {
    out.workUnits = progress.workUnits as NousJobProgress['workUnits'];
  }
  return out;
}

function publicJob(raw: unknown, fallbackId: string): PublicJob {
  const job = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const status = job.status;
  return {
    jobId: typeof job.jobId === 'string' ? job.jobId : fallbackId,
    status: status === 'queued' || status === 'running' || status === 'finished' || status === 'failed' || status === 'cancelled' || status === 'missing'
      ? status
      : 'missing',
    projectSlug: typeof job.projectSlug === 'string' ? job.projectSlug : undefined,
    taskDigest: typeof job.taskDigest === 'string' ? job.taskDigest : undefined,
    createdAt: typeof job.createdAt === 'string' ? job.createdAt : undefined,
    updatedAt: typeof job.updatedAt === 'string' ? job.updatedAt : undefined,
    startedAt: typeof job.startedAt === 'string' ? job.startedAt : undefined,
    finishedAt: typeof job.finishedAt === 'string' ? job.finishedAt : undefined,
    progress: publicProgress(job.progress),
  };
}

function readPublicJob(path: string, jobId: string): PublicJob | null {
  try {
    return publicJob(JSON.parse(readFileSync(path, 'utf8')), jobId);
  } catch {
    return null;
  }
}

export function getExecutorJobStatus(jobId: string, nousRoot: string, projectSlug: string): ReturnType<typeof enrichJobProgress> {
  if (!isSafeJobId(jobId)) return enrichJobProgress({ jobId, status: 'missing' });
  const dir = projectJobsDir(nousRoot, projectSlug);
  if (!dir) return enrichJobProgress({ jobId, status: 'missing' });
  const path = join(dir, `${jobId}.json`);
  const job = existsSync(path) ? readPublicJob(path, jobId) : null;
  return job ? enrichJobProgress(job) : enrichJobProgress({ jobId, status: 'missing' });
}

export function listExecutorJobs(nousRoot: string, projectSlug: string, limit = 20): Array<ReturnType<typeof enrichJobProgress>> {
  const dir = projectJobsDir(nousRoot, projectSlug);
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.input.json') && !f.endsWith('.result.json'))
    .map((f) => readPublicJob(join(dir, f), f.replace(/\.json$/, '')))
    .filter((job): job is PublicJob => job !== null)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, limit)
    .map((job) => enrichJobProgress(job));
}
