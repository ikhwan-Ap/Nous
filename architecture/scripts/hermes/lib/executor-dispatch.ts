import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { runExecutorPool, type ExecutorPoolInput, type ExecutorPoolResult } from './executor-pool.js';

type ExecutorDispatchInput = ExecutorPoolInput & { hermesRoot: string };

type StoredJob = {
  jobId: string;
  status: 'queued' | 'running' | 'finished' | 'failed';
  createdAt: string;
  updatedAt: string;
  result?: ExecutorPoolResult;
  error?: string;
};

function jobsDir(hermesRoot: string): string {
  const dir = join(hermesRoot, '.hermes', 'executor-jobs');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function jobPath(hermesRoot: string, jobId: string): string {
  return join(jobsDir(hermesRoot), `${jobId}.json`);
}

function save(hermesRoot: string, job: StoredJob): void {
  writeFileSync(jobPath(hermesRoot, job.jobId), JSON.stringify(job, null, 2), 'utf8');
}

export async function dispatchExecutorJob(input: ExecutorDispatchInput): Promise<{ jobId: string; status: StoredJob['status'] }> {
  const jobId = `exec-${Date.now()}`;
  const started: StoredJob = { jobId, status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  save(input.hermesRoot, started);
  try {
    const result = await runExecutorPool(input);
    const status: StoredJob['status'] = result.status === 'executed' ? 'finished' : 'failed';
    save(input.hermesRoot, { ...started, status, updatedAt: new Date().toISOString(), result });
    return { jobId, status };
  } catch (err) {
    save(input.hermesRoot, { ...started, status: 'failed', updatedAt: new Date().toISOString(), error: err instanceof Error ? err.message : String(err) });
    return { jobId, status: 'failed' };
  }
}

export function getExecutorJobStatus(jobId: string, hermesRoot: string): StoredJob | { jobId: string; status: 'missing' } {
  const path = jobPath(hermesRoot, jobId);
  if (!existsSync(path)) return { jobId, status: 'missing' };
  return JSON.parse(readFileSync(path, 'utf8')) as StoredJob;
}

export function listExecutorJobs(hermesRoot: string, limit = 20): StoredJob[] {
  const dir = jobsDir(hermesRoot);
  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as StoredJob)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}
