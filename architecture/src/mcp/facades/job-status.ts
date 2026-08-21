import { getPendingNotifications } from '../../lib/events/subscribers/aggregator-queue.js';
import {
  getExecutorJobStatus,
  listExecutorJobs,
} from '../../lib/persistence/executor-dispatch.js';
import { normalizeAgentJobStatus } from '../../lib/persistence/job-status-facade.js';
import type { McpHandlerContext, McpToolHandler } from '../handler-context.js';

export const JOB_STATUS_TOOL = {
  name: 'job_status',
  description: 'Read executor job status through the normalized job_status/v1 poll contract.',
  inputSchema: {
    type: 'object',
    properties: {
      jobId: { type: 'string', description: 'Executor job ID. Omit for list mode.' },
      mode: { type: 'string', enum: ['status', 'list'] },
      limit: { type: 'number', description: 'List limit. Default 20.' },
      includeNotifications: { type: 'boolean' },
    },
  },
} as const;

export function createJobStatusHandler(ctx: McpHandlerContext): McpToolHandler {
  return (args) => {
    const mode = typeof args.mode === 'string'
      ? args.mode
      : typeof args.jobId === 'string' && args.jobId.trim()
        ? 'status'
        : 'list';
    if (mode !== 'status' && mode !== 'list') {
      throw new Error('mode must be one of status, list');
    }
    const withNotifications = <T extends Record<string, unknown>>(payload: T) =>
      args.includeNotifications === true
        ? { ...payload, notifications: getPendingNotifications({ limit: 100, clear: false }).notifications }
        : payload;
    if (mode === 'list') {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const jobs = listExecutorJobs(ctx.nousRoot, ctx.projectSlug, limit)
        .map((job) => normalizeAgentJobStatus(job));
      return withNotifications({ jobs, mode, limit });
    }
    const jobId = String(args.jobId ?? '').trim();
    if (!jobId) throw new Error('jobId is required');
    return withNotifications(
      normalizeAgentJobStatus(getExecutorJobStatus(jobId, ctx.nousRoot, ctx.projectSlug)),
    );
  };
}
