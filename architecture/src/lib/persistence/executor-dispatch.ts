import { spawn } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { type ExecutorPoolInput, type ExecutorPoolResult } from './executor-pool.js';
import { persistExecutorJobQueued } from './executor-persistence.js';
import { emitHermesEvent } from '../events/index.js';
import { DEFAULT_JOB_POLL_INTERVAL_MS, enrichJobProgress, type HermesJobProgress } from './job-progress.js';
import { digestLabel, taskDigestLabel } from './durable-executor-result.js';

type ExecutorDispatchInput = ExecutorPoolInput & { hermesRoot: string };

type StoredJob = {
  jobId: string;
  status: 'queued' | 'running' | 'finished' | 'failed';
  projectSlug: string;
  taskDigest: string;
  allowedFiles: string[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: ExecutorPoolResult;
  error?: string;
  resultPath?: string;
  progress?: Partial<HermesJobProgress>;
};

function safeSlug(projectSlug: string): string {
  return (projectSlug || '_hermes').replace(/[^a-z0-9_-]/gi, '_');
}

// jobId is interpolated into a filesystem path; anything outside this charset
// (separators, `..`, NUL) could escape the jobs directory.
function isSafeJobId(jobId: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,160}$/.test(jobId);
}

function jobsDir(hermesRoot: string, projectSlug: string): string {
  const dir = join(hermesRoot, 'projects', safeSlug(projectSlug), 'runtime', 'evidence', 'executor-jobs');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function legacyJobsDir(hermesRoot: string): string {
  return join(hermesRoot, '.hermes', 'executor-jobs');
}

function projectDirs(hermesRoot: string): string[] {
  const dir = join(hermesRoot, 'projects');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function jobPath(hermesRoot: string, projectSlug: string, jobId: string): string {
  return join(jobsDir(hermesRoot, projectSlug), `${jobId}.json`);
}

export function writeExecutorJobStatus(
  path: string,
  payload: Record<string, unknown>,
): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(payload, null, 2), 'utf8');
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temporary, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt >= 9 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) {
          throw error;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
  } finally {
    try { unlinkSync(temporary); } catch { /* already published or never written */ }
  }
}

function save(hermesRoot: string, job: StoredJob): void {
  writeExecutorJobStatus(
    jobPath(hermesRoot, job.projectSlug, job.jobId),
    job,
  );
}

function codeRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
}

export async function dispatchExecutorJob(input: ExecutorDispatchInput): Promise<{ jobId: string; status: StoredJob['status']; statusTool: string; pollIntervalMs: number; task: ReturnType<typeof enrichJobProgress>['task'] }> {
  const projectSlug = safeSlug(input.projectSlug || 'hermes');
  const jobId = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  const dir = jobsDir(input.hermesRoot, projectSlug);
  const statusPath = join(dir, `${jobId}.json`);
  const inputPath = join(mkdtempSync(join(tmpdir(), 'nous-executor-')), 'input.json');
  const resultPath = join(dir, `${jobId}.result.json`);
  const job: StoredJob = {
    jobId,
    status: 'queued',
    projectSlug,
    taskDigest: taskDigestLabel(input.task || ''),
    allowedFiles: input.allowedFiles,
    createdAt: now,
    updatedAt: now,
    resultPath,
    progress: { phase: 'queued', progress: 0, message: 'Executor job queued.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
  };
  save(input.hermesRoot, job);
  persistExecutorJobQueued({
    jobId,
    projectSlug,
    task: input.task || '',
    pmApproved: input.pmApproved,
    approvalScope: input.approvalScope,
    allowedFiles: input.allowedFiles,
  }).catch(() => undefined);

  void emitHermesEvent({
    eventType: 'executor:queued',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: jobId,
    payload: {
      jobId,
      taskDigest: taskDigestLabel(input.task || ''),
      projectSlug,
      allowedFilesCount: input.allowedFiles.length,
      pmApproved: input.pmApproved,
      approvalScopeDigest: digestLabel(input.approvalScope),
      externalWorkers: input.externalWorkers === true,
    },
  }, { ensureSchema: true }).catch((err) => {
    if (process.env.HERMES_DEBUG) console.error('executor:queued emit failed', err);
  });

  writeFileSync(inputPath, JSON.stringify({ ...input, projectSlug, runId: input.runId || jobId, statusPath, resultPath, createdAt: now }, null, 2), 'utf8');

  const root = codeRoot();
  const runner = join(root, 'architecture', 'src', 'executor-runner.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', runner, jobId, inputPath], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, HERMES_ROOT: input.hermesRoot },
    windowsHide: true,
  });
  child.unref();

  const enriched = enrichJobProgress(job);
  return { jobId, status: 'queued', statusTool: 'job_status', pollIntervalMs: enriched.pollIntervalMs, task: enriched.task };
}

export function getExecutorJobStatus(jobId: string, hermesRoot: string): ReturnType<typeof enrichJobProgress> {
  if (!isSafeJobId(jobId)) return enrichJobProgress({ jobId, status: 'missing' });
  for (const projectSlug of projectDirs(hermesRoot)) {
    const path = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'executor-jobs', `${jobId}.json`);
    if (existsSync(path)) return enrichJobProgress(JSON.parse(readFileSync(path, 'utf8')) as StoredJob);
  }
  const legacy = join(legacyJobsDir(hermesRoot), `${jobId}.json`);
  if (existsSync(legacy)) return enrichJobProgress(JSON.parse(readFileSync(legacy, 'utf8')) as StoredJob);
  return enrichJobProgress({ jobId, status: 'missing' });
}

export function listExecutorJobs(hermesRoot: string, limit = 20): Array<ReturnType<typeof enrichJobProgress>> {
  const runtimeJobs = projectDirs(hermesRoot).flatMap((projectSlug) => {
    const dir = join(hermesRoot, 'projects', projectSlug, 'runtime', 'evidence', 'executor-jobs');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.input.json') && !f.endsWith('.result.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as StoredJob);
  });
  const legacyDir = legacyJobsDir(hermesRoot);
  const legacyJobs = existsSync(legacyDir)
    ? readdirSync(legacyDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(legacyDir, f), 'utf8')) as StoredJob)
    : [];
  return [...runtimeJobs, ...legacyJobs]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map((job) => enrichJobProgress(job));
}
