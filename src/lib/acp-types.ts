/**
 * Frozen TypeScript v2 contracts matching Rust `src-tauri/src/acp/`
 * (`ThreadSnapshot`, `HarnessCard`, `ModelState`, `AcpReply`) and `nous://acp`
 * transient IPC payloads.
 */

import type { HandoffContextSummaryDto } from './settings-types';

export const ACP_HARNESS_KINDS = ['grok-build', 'cursor-agent', 'agy', 'claude-code'] as const;
export type AcpHarnessKind = (typeof ACP_HARNESS_KINDS)[number];

export const CONTINUITY_HANDOFF_HEADER = '[Nous Continuity Handoff v1]' as const;
export const CONTINUITY_HANDOFF_FOOTER = '[/Nous Continuity Handoff]' as const;
export const MAX_CONTINUITY_HANDOFF_BYTES = 12_288 as const;
export const ACP_PROMPT_LIMIT_BYTES = 65_536 as const;
export const ACP_TEXT_LIMIT = 64_000 as const;

export type AcpRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'interrupted';

export type AcpMessageRole = 'user' | 'agent' | 'thought';

export const ACP_TOOL_CATEGORIES = [
  'read',
  'write',
  'command',
  'plan',
  'permission',
  'other',
] as const;
export type AcpToolCategory = (typeof ACP_TOOL_CATEGORIES)[number];

export type AcpToolLifecycleStatus =
  | 'running'
  | 'in_progress'
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'declined'
  | 'stopped';

export interface AcpConfigOptionChoice {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface AcpConfigOption {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly type: string;
  readonly currentValue?: string;
  readonly options: readonly AcpConfigOptionChoice[];
}

export interface AcpMessageDto {
  readonly role: AcpMessageRole;
  readonly text: string;
  readonly messageId?: string;
  readonly turnIndex?: number;
}

export interface AcpToolRowDto {
  readonly id: string;
  readonly name: string;
  readonly category?: AcpToolCategory | string;
  readonly title: string;
  readonly status: AcpToolLifecycleStatus | string;
  readonly target: string;
  readonly diff: string;
  readonly sha: string;
  readonly turnIndex?: number;
}

export interface AcpPlanRowDto {
  readonly title: string;
  readonly status: string;
}

export interface AcpFileRowDto {
  readonly path: string;
  readonly status: string;
}

export interface AgentThreadSnapshotV2 {
  readonly executionId: string;
  readonly priorExecutionId?: string | null;
  readonly title: string;
  readonly status: AcpRunStatus;
  readonly harness: AcpHarnessKind | string;
  readonly messages: readonly AcpMessageDto[];
  readonly tools: readonly AcpToolRowDto[];
  readonly plan: readonly AcpPlanRowDto[];
  readonly files: readonly AcpFileRowDto[];
  readonly usage: string;
  readonly openedFiles: readonly AcpFileRowDto[];
  readonly editedFiles: readonly AcpFileRowDto[];
  readonly baseSha: string | null;
  readonly headSha: string | null;
  readonly thinkingActive: boolean;
  readonly thinkingMs: number;
  readonly configOptions: readonly AcpConfigOption[];
  readonly queuedPrompts?: number;
  readonly queuedMessages?: readonly string[];
}

export interface AcpPermissionOptionDto {
  readonly optionId: string;
  readonly label?: string;
  readonly kind?: string;
}

export interface AcpPermissionPendingPayload {
  readonly executionId: string;
  readonly kind: 'permission_pending';
  readonly requestId: string;
  readonly title: string;
  readonly category: AcpToolCategory;
  readonly target: string;
  readonly reasonCode?: string;
  readonly toolKind?: string;
  readonly allowThreadOption?: boolean;
  readonly options: readonly AcpPermissionOptionDto[];
}

export interface AcpHarnessCardDto {
  readonly kind: AcpHarnessKind | string;
  readonly label: string;
  readonly installed: boolean;
  readonly version: string;
  readonly signedIn: boolean | null;
  readonly authHint: string;
}

export interface AcpReplyDto {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly executionId: string | null;
  readonly priorExecutionId?: string | null;
  readonly harness: string | null;
  readonly status: string | null;
  readonly idleTimeoutSecs?: number | null;
  readonly resetAt?: string | null;
  readonly errorMessage?: string | null;
  readonly errorCode?: number | null;
  readonly queued?: boolean;
  readonly queuedCount?: number;
}

export interface AcpContinueThreadRequest {
  readonly priorExecutionId: string;
  readonly targetHarness: AcpHarnessKind;
  readonly session?: string;
}

export interface AcpModelChoiceDto {
  readonly id: string;
  readonly label: string;
}

export interface AcpModelStateDto {
  readonly current: string;
  readonly options: readonly AcpModelChoiceDto[];
}

export type AcpUpdatePayload =
  | {
      readonly executionId: string;
      readonly kind: 'status';
      readonly status: AcpRunStatus;
      readonly text?: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'message';
      readonly role: AcpMessageRole;
      readonly text: string;
      readonly status: AcpRunStatus | string;
      readonly messageId?: string;
      readonly turnIndex?: number;
    }
  | {
      readonly executionId: string;
      readonly kind: 'tool';
      readonly toolId: string;
      readonly toolName: string;
      readonly toolCategory?: AcpToolCategory | string;
      readonly title: string;
      readonly status: AcpToolLifecycleStatus | string;
      readonly target: string;
      readonly path: string | null;
      readonly opened: boolean;
      readonly diff: string;
      readonly sha: string;
      readonly turnIndex?: number;
    }
  | {
      readonly executionId: string;
      readonly kind: 'plan';
      readonly entries: readonly AcpPlanRowDto[];
      readonly status: AcpRunStatus | string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'permission';
      readonly requestId?: string;
      readonly title: string;
      readonly decision: string;
      readonly status: string;
      readonly reasonCode?: string;
    }
  | AcpPermissionPendingPayload
  | {
      readonly executionId: string;
      readonly kind: 'title';
      readonly title: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'usage';
      readonly text: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'model';
      readonly text: string;
      readonly status?: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'config_options';
      readonly configOptions: readonly AcpConfigOption[];
      readonly status?: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'context_status';
      readonly k5Attached: boolean;
      readonly capsuleId?: string;
      readonly handoff?: HandoffContextSummaryDto;
    }
  | {
      readonly executionId: string;
      readonly kind: 'thread_continued';
      readonly priorExecutionId: string;
      readonly fromHarness: AcpHarnessKind | string;
      readonly toHarness: AcpHarnessKind | string;
      readonly activeSource: string;
      readonly status: AcpRunStatus | string;
      readonly handoff?: HandoffContextSummaryDto;
    }
  | {
      readonly executionId: string;
      readonly kind: 'error';
      readonly reason: string;
      readonly harness?: AcpHarnessKind | string;
      readonly status?: AcpRunStatus | string;
      readonly code?: number;
      readonly providerCode?: string;
      readonly message?: string;
      readonly resetAt?: string;
    }
  | {
      readonly executionId: string;
      readonly kind: 'queue';
      readonly queuedPrompts: number;
      readonly queuedMessages?: readonly string[];
      readonly status?: AcpRunStatus | string;
    };
