/**
 * Agent-facing executor status facade.
 * Normalizes executor state into the job_status/v1 poll contract.
 */

import { DEFAULT_JOB_POLL_INTERVAL_MS } from './job-progress.js';

export type AgentJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'not_found';

const TERMINAL_STATUSES = new Set<AgentJobStatus>(['succeeded', 'failed', 'cancelled', 'not_found']);

export type ProgressLike = {
  progress?: number;
  phase?: string;
  message?: string;
  pollIntervalMs?: number;
  workUnits?: { completed: number; total: number; currentLabel?: string };
};

export type JobStatusLike = {
  jobId?: string;
  status: string;
  progress?: ProgressLike | null;
  pollIntervalMs?: number;
  task?: unknown;
  createdAt?: string;
  updatedAt?: string;
  finishedAt?: string;
  startedAt?: string;
  [key: string]: unknown;
};

export type AgentFacingJobStatus = {
  status: AgentJobStatus;
  percent: number | null;
  phase: string | null;
  message: string | null;
  terminal: boolean;
  stopPolling: boolean;
  pollIntervalMs: number;
  lane: 'executor';
  statusTool: 'job_status';
  task: unknown;
  /** True when percent is a time-based estimate (not measured work units). Aggregators must not treat as completion %. */
  progressEstimated: boolean;
};

/** Map storage statuses onto the agent poll contract. */
export function mapAgentJobStatus(raw: string): AgentJobStatus {
  if (raw === 'finished') return 'succeeded';
  if (raw === 'missing') return 'not_found';
  if (raw === 'queued' || raw === 'running' || raw === 'failed' || raw === 'cancelled' || raw === 'succeeded' || raw === 'not_found') {
    return raw;
  }
  return 'not_found';
}

function hasMeasuredWorkUnits(progress: ProgressLike | null | undefined): boolean {
  const units = progress?.workUnits;
  return !!units && typeof units.total === 'number' && units.total > 0;
}

export function normalizeAgentJobStatus<T extends JobStatusLike>(
  job: T,
): T & AgentFacingJobStatus {
  const status = mapAgentJobStatus(String(job.status ?? 'missing'));
  const progress = job.progress;
  const progressRatio = progress && typeof progress.progress === 'number' ? progress.progress : null;
  // not_found must never look like success (percent 100). Force null.
  const percent =
    status === 'not_found'
      ? null
      : progressRatio === null
        ? null
        : Math.round(progressRatio * 100);
  const terminal = TERMINAL_STATUSES.has(status);
  const pollIntervalMs =
    typeof job.pollIntervalMs === 'number'
      ? job.pollIntervalMs
      : typeof progress?.pollIntervalMs === 'number'
        ? progress.pollIntervalMs
        : DEFAULT_JOB_POLL_INTERVAL_MS;
  // Time-estimated running progress (no work-unit measurement) — not completion %.
  const progressEstimated =
    status === 'running' && percent !== null && !hasMeasuredWorkUnits(progress);

  return {
    ...job,
    status,
    percent,
    phase: typeof progress?.phase === 'string' ? progress.phase : null,
    message: typeof progress?.message === 'string' ? progress.message : null,
    terminal,
    stopPolling: terminal,
    pollIntervalMs,
    lane: 'executor',
    statusTool: 'job_status',
    task: job.task ?? null,
    progressEstimated,
  };
}
