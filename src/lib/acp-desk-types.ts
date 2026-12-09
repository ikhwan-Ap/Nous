// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Leaf type definitions and shared constants for the live ACP desk state.
 */

import type {
  AcpConfigOption,
  AcpPermissionOptionDto,
  AcpToolCategory,
} from './acp-types';
import type {
  ActiveCredentialSource,
  FallbackReplayPendingPayload,
  HandoffContextSummaryDto,
} from './settings-types';

export type AgentRole = 'user' | 'agent' | 'thought';
export type AgentRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'interrupted' | 'history';

/** Five canonical lifecycle states rendered by `AgentToolCard`. */
export type AgentToolLifecycleState =
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'declined'
  | 'stopped';

/** Bounded thread-grant ceilings matching Rust `src-tauri/src/acp/permissions.rs`. */
export const PERMISSION_THREAD_GRANT_TTL_MINUTES = 30 as const;
export const PERMISSION_THREAD_GRANT_MAX_USES = 25 as const;

/** Shown on a non-resumable historical row. */
export const HISTORY_RESUME_NOTE =
  'History — read-only record (use Resume or Continue if listed as resumable)';

export interface AgentMessage {
  role: AgentRole;
  text: string;
  messageId?: string;
  turnIndex?: number;
}

export interface AgentTool {
  id: string;
  name: string;
  category?: AcpToolCategory | string;
  title: string;
  status: string;
  target: string;
  diff?: string;
  sha?: string;
  turnIndex?: number;
}

export interface AgentPermission {
  title: string;
  decision: string;
  status?: string;
  reasonCode?: string;
}

/** Transient Channel-1 pending interactive permission request (RAM/IPC only). */
export interface AgentPendingPermission {
  requestId: string;
  executionId: string;
  title: string;
  category: string;
  target: string;
  reasonCode?: string;
  toolKind?: string;
  allowThreadOption: boolean;
  options: readonly AcpPermissionOptionDto[];
}

export interface AgentPlanStep {
  title: string;
  status: string;
}

export interface AgentFile {
  path: string;
  status: string;
}

/** Transient Channel-1 commit summary from `acp_git_snapshot`. */
export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
}

/** Transient Channel-1 changed file stat from `acp_git_snapshot`. */
export interface GitChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

/** Transient Channel-1 workspace git snapshot (never persisted to Nous). */
export interface GitSnapshot {
  branch: string;
  baseSha: string | null;
  headSha: string | null;
  aheadCommits: readonly GitCommitSummary[];
  changedFiles: readonly GitChangedFile[];
  sensitiveChangedFiles?: readonly string[];
}

/** Transient Channel-1 single-file unified diff from `acp_file_diff`. */
export interface GitFileDiff {
  path: string;
  diff: string;
  additions: number;
  deletions: number;
  truncated: boolean;
}

export interface ContextUsageSummary {
  used: number;
  size: number;
  percent: number;
  tone: 'normal' | 'warn' | 'critical';
  label: string;
}

export type ThreadFallbackNotice =
  | {
      readonly kind: 'confirmed';
      readonly fromHarness: string;
      readonly toHarness: string;
      readonly reasonCode: string;
      readonly activeSource: ActiveCredentialSource;
    }
  | {
      readonly kind: 'cancelled';
      readonly fromHarness: string;
      readonly toHarness: string;
      readonly reasonCode: string;
    };

export type ThreadRecordedFactCategory =
  | 'read'
  | 'write'
  | 'command'
  | 'plan'
  | 'permission'
  | 'fallback'
  | 'session'
  | 'other';

/** Bounded live Channel-2 observation metadata attached to a thread for `AgentRecordedPanel`. */
export interface ThreadRecordedFact {
  readonly id: string;
  readonly label: string;
  readonly category: ThreadRecordedFactCategory;
  readonly status?: string;
  readonly path?: string;
  readonly headSha?: string;
  readonly digest?: string;
  readonly activeSource?: ActiveCredentialSource;
}

/** Transient Channel-1 error banner emitted on rate-limit, provider, or RPC errors. */
export interface ThreadErrorNotice {
  readonly reason: string;
  readonly message: string;
  readonly code?: number;
  readonly providerCode?: string;
  readonly resetAt?: string;
}

export interface AgentThread {
  executionId: string;
  priorExecutionId?: string | null;
  title: string;
  status: AgentRunStatus;
  harness: string;
  messages: AgentMessage[];
  tools: AgentTool[];
  plan: AgentPlanStep[];
  files: AgentFile[];
  openedFiles?: AgentFile[];
  editedFiles?: AgentFile[];
  permissions: AgentPermission[];
  pendingPermissions?: AgentPendingPermission[];
  step: string;
  usage?: string;
  model?: string;
  headSha?: string;
  baseSha?: string;
  thinkingActive?: boolean;
  thinkingMs?: number;
  /** Transient client-side timestamp for live thinking elapsed display only. */
  thinkingStartedAt?: number;
  configOptions?: readonly AcpConfigOption[];
  /** Transient Channel-1 local git inspection snapshot. */
  gitSnapshot?: GitSnapshot | null;
  /** Plumbed OQ-4 per-replay confirmation payload. */
  pendingFallbackReplay?: FallbackReplayPendingPayload | null;
  /** Dismissible banner after confirmed or declined/expired fallback replay. */
  fallbackNotice?: ThreadFallbackNotice | null;
  /** Transient Channel-1 error banner from `kind: "error"` (US-23 G1/G3). */
  lastError?: ThreadErrorNotice | null;
  /** Client-side queued follow-up count and bounded previews (US-23 G5). */
  queuedPrompts?: number;
  queuedMessages?: readonly string[];
  /** Live credential source enum from runtime or `acp_list_resumable` (never fabricated). */
  activeSource?: ActiveCredentialSource;
  /** K5 task-capsule attachment state from `context_status` / `acp_context_status`. */
  k5Attached?: boolean;
  k5CapsuleId?: string | null;
  /** Bounded summary of sections carried in a cross-harness handoff capsule. */
  handoffContext?: HandoffContextSummaryDto | null;
  /** Bounded live Channel-2 observations observed for this execution. */
  recordedFacts?: readonly ThreadRecordedFact[];
  /** True when backed by a host-indexed `acp_list_resumable` row (H9). */
  resumable?: boolean;
  resumableUpdatedAt?: string;
  /** Recent-work row that is not in the live runtime. */
  historical?: boolean;
  recordedStatus?: string;
  recordedOutcome?: string;
  recordedTime?: string | null;
}

export interface RecordedActivity {
  id: string;
  label: string;
  status?: string;
  outcome?: string;
  time: string | null;
  executionId: string | null;
}

/**
 * Fields `/api/lifecycle/recent-work` actually returns. Historical threads are
 * built from these only.
 */
export interface RecentWorkEntry extends RecordedActivity {
  operation?: string;
  duration?: number;
  runId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  workerId?: string;
}
