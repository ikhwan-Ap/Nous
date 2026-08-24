export type TaskStatus = 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';
export type TaskPriority = 'low' | 'normal' | 'high';
export type LockStatus = 'unclaimed' | 'claimed' | 'released';

export interface BrowserTask {
  id: string;
  selectionId: string;
  instruction: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignedAgentId: string | null;
  assignedAgentName: string | null;
  ownerSessionId: string | null;
  lockStatus: LockStatus;
  lockExpiresAt: string | null;
  aggregatorCaseId: string | null;
  executorJobId: string | null;
  currentStep: string | null;
  stepIndex: number | null;
  stepTotal: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  projectId: string | null;
}

export interface CreateTaskInput {
  selectionId: string;
  instruction: string;
  priority?: TaskPriority;
  createdBy: string;
  aggregatorCaseId?: string | null;
  executorJobId?: string | null;
  projectSlug: string;
}

export interface ClaimTaskInput {
  taskId: string;
  agentId: string;
  agentName: string;
  sessionId: string;
  projectSlug: string;
  lockTtlMs?: number;
}

export interface UpdateTaskStatusInput {
  taskId: string;
  status: TaskStatus;
  sessionId: string;
  projectSlug: string;
  currentStep?: string;
  stepIndex?: number;
  stepTotal?: number;
}

export interface ActivityEventInput {
  taskId: string;
  /**
   * Server-owned project that the caller has already proven owns `taskId`.
   * Optional so existing callers keep compiling; when absent the event persists
   * without a scope and is therefore never delivered to a project stream.
   */
  projectSlug?: string;
  agentId?: string;
  agentName?: string;
  type: 'thinking' | 'tool_call' | 'status' | 'finding' | 'done' | 'problem';
  message: string;
  toolName?: string;
  toolInputSummary?: string;
  toolOutputSummary?: string;
  artifactPath?: string;
}

export type TaskStoreError =
  | { ok: false; error: { code: string; message: string; where: string } }
  | { ok: false; error: { code: 'TASK_DB_UNAVAILABLE'; message: string; where: string } };

export const DEFAULT_LOCK_TTL_MS = 5 * 60 * 1000;
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const STALE_LOCK_MULTIPLIER = 2;
