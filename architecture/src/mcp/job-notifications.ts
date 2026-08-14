export type JsonRpcNotification = { jsonrpc: '2.0'; method: string; params: Record<string, unknown> };

export type JobStatusNotificationTarget = {
  jobId: string;
  /** Default poller is job_status; legacy status tools still accepted for old in-flight watches. */
  statusTool: 'job_status' | 'executor_status' | 'parallel_composer_status';
  pollIntervalMs?: number;
  task?: { taskId: string; status: string; statusMessage?: string; createdAt?: string; lastUpdatedAt?: string; pollInterval?: number };
  progress?: { progress?: number; total?: number; message?: string; phase?: string };
};

const KNOWN_STATUS_TOOLS = new Set(['job_status', 'executor_status', 'parallel_composer_status']);

export function maybeJobTarget(result: unknown): JobStatusNotificationTarget | null {
  if (!result || typeof result !== 'object') return null;
  const record = result as Record<string, unknown>;
  const statusTool = record.statusTool;
  const jobId = record.jobId;
  if (typeof statusTool !== 'string' || !KNOWN_STATUS_TOOLS.has(statusTool) || typeof jobId !== 'string') return null;
  return record as JobStatusNotificationTarget;
}

export function isTerminalTaskStatus(status: string | undefined): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

export function taskStatusNotification(target: JobStatusNotificationTarget): JsonRpcNotification | null {
  if (!target.task) return null;
  return {
    jsonrpc: '2.0',
    method: 'notifications/tasks/status',
    params: {
      taskId: target.task.taskId || target.jobId,
      status: target.task.status,
      statusMessage: target.task.statusMessage,
      createdAt: target.task.createdAt,
      lastUpdatedAt: target.task.lastUpdatedAt,
      pollInterval: target.task.pollInterval || target.pollIntervalMs,
    },
  };
}

export function progressNotification(target: JobStatusNotificationTarget): JsonRpcNotification | null {
  const progress = target.progress;
  if (!progress) return null;
  return {
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: {
      progressToken: target.jobId,
      progress: progress.progress ?? 0,
      total: progress.total ?? 1,
      message: progress.message || progress.phase || target.jobId,
    },
  };
}

export function jobNotifications(target: JobStatusNotificationTarget): JsonRpcNotification[] {
  return [taskStatusNotification(target), progressNotification(target)].filter(Boolean) as JsonRpcNotification[];
}
