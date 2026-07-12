export type HermesJobStatus = 'queued' | 'running' | 'finished' | 'failed' | 'cancelled' | 'missing';

export type HermesJobPhase =
  | 'queued'
  | 'preflight'
  | 'external_worker'
  | 'in_process'
  | 'applying_patches'
  | 'validating'
  | 'completed'
  | 'failed';

export type HermesJobProgress = {
  phase: HermesJobPhase;
  progress: number;
  total?: number;
  message: string;
  elapsedMs: number;
  pollIntervalMs: number;
  currentWorker?: string;
  model?: string;
  lastArtifact?: string;
  stdoutTail?: string;
  stderrTail?: string;
  filesChanged?: string[];
  workUnits?: { completed: number; total: number; currentLabel?: string };
};

export type HermesTaskStatus = 'working' | 'completed' | 'failed' | 'cancelled' | 'input_required';

export type HermesTaskView = {
  taskId: string;
  status: HermesTaskStatus;
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  pollInterval: number;
};

export type ProgressJobLike = {
  jobId: string;
  status: HermesJobStatus;
  createdAt?: string;
  updatedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  progress?: Partial<HermesJobProgress>;
};

export const DEFAULT_JOB_POLL_INTERVAL_MS = 5_000;
export const RUNNING_PROGRESS = 0.5;
export const EXTERNAL_WORKER_PROGRESS = 0.25;
export const IN_PROCESS_PROGRESS = 0.2;

export function elapsedMs(job: ProgressJobLike, now = Date.now()): number {
  const start = Date.parse(job.startedAt || job.createdAt || '');
  if (!Number.isFinite(start)) return 0;
  const end = Date.parse(job.finishedAt || '');
  return Math.max(0, (Number.isFinite(end) ? end : now) - start);
}

function estimatedRunningProgress(job: ProgressJobLike, now = Date.now()): number {
  const elapsed = elapsedMs(job, now);
  if (elapsed <= 0) return IN_PROCESS_PROGRESS;
  if (job.progress?.workUnits && job.progress.workUnits.total > 0) {
    const ratio = job.progress.workUnits.completed / job.progress.workUnits.total;
    return clampProgress(Math.max(0.05, Math.min(0.95, ratio)));
  }
  return Math.min(0.9, Math.max(IN_PROCESS_PROGRESS, elapsed / (elapsed + 60_000)));
}

export function defaultProgressForStatus(job: ProgressJobLike, now = Date.now()): HermesJobProgress {
  const base = {
    elapsedMs: elapsedMs(job, now),
    pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS,
  };

  if (job.status === 'queued') {
    return { ...base, phase: 'queued', progress: 0, message: 'Job queued.' };
  }

  if (job.status === 'running') {
    return { ...base, phase: 'in_process', progress: estimatedRunningProgress(job, now), message: 'Job running; progress estimated from elapsed time.' };
  }

  if (job.status === 'finished') {
    return { ...base, phase: 'completed', progress: 1, message: 'Job completed.' };
  }

  if (job.status === 'failed') {
    return { ...base, phase: 'failed', progress: 1, message: job.error ? `Job failed: ${job.error}` : 'Job failed.' };
  }

  if (job.status === 'cancelled') {
    return { ...base, phase: 'failed', progress: 1, message: 'Job cancelled.' };
  }

  return { ...base, phase: 'failed', progress: 1, message: 'Job not found.' };
}

export function normalizeProgress(job: ProgressJobLike, now = Date.now()): HermesJobProgress {
  const fallback = defaultProgressForStatus(job, now);
  const progress = job.progress || {};
  return {
    ...fallback,
    ...progress,
    progress: clampProgress(typeof progress.progress === 'number' ? progress.progress : fallback.progress),
    elapsedMs: elapsedMs(job, now),
    pollIntervalMs: typeof progress.pollIntervalMs === 'number' ? Math.max(1_000, progress.pollIntervalMs) : fallback.pollIntervalMs,
    message: typeof progress.message === 'string' && progress.message.trim() ? progress.message : fallback.message,
    phase: progress.phase || fallback.phase,
  };
}

export function taskStatusFromJob(status: HermesJobStatus): HermesTaskStatus {
  if (status === 'finished') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed' || status === 'missing') return 'failed';
  return 'working';
}

export function taskViewForJob(job: ProgressJobLike, progress = normalizeProgress(job)): HermesTaskView {
  const createdAt = job.createdAt || new Date().toISOString();
  const lastUpdatedAt = job.updatedAt || job.finishedAt || job.startedAt || createdAt;
  return {
    taskId: job.jobId,
    status: taskStatusFromJob(job.status),
    statusMessage: progress.message,
    createdAt,
    lastUpdatedAt,
    pollInterval: progress.pollIntervalMs,
  };
}

export function enrichJobProgress<T extends ProgressJobLike>(job: T, now = Date.now()): T & { progress: HermesJobProgress; task: HermesTaskView; pollIntervalMs: number } {
  const progress = normalizeProgress(job, now);
  return {
    ...job,
    progress,
    task: taskViewForJob(job, progress),
    pollIntervalMs: progress.pollIntervalMs,
  };
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
