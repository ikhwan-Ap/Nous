// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Live ACP desk state.
 *
 * The window holds the turn the operator is watching. Durable Nous rows are a
 * separate list: labels, status, and evidence pointers. They are not a second
 * copy of the message text.
 */

import {
  ACP_TEXT_LIMIT,
  type AcpPermissionOptionDto,
} from './acp-types';
import {
  ACTIVE_CREDENTIAL_SOURCES,
  type ActiveCredentialSource,
  type ContextStatusDto,
  type FallbackReplayPendingPayload,
  type HandoffContextSummaryDto,
  type ResumableThreadRow,
} from './settings-types';
import { getHarnessIntegration } from '../integrations/index';
import {
  isThirdPartyAgyChoice,
  isThirdPartyAgyModelId,
  isThirdPartyAgyModelOption,
} from '../integrations/antigravity/model-policy';
import type {
  AgentFile,
  AgentMessage,
  AgentPendingPermission,
  AgentPermission,
  AgentRole,
  AgentRunStatus,
  AgentThread,
  AgentTool,
  GitChangedFile,
  GitCommitSummary,
  GitSnapshot,
  RecentWorkEntry,
  RecordedActivity,
  ThreadRecordedFact,
} from './acp-desk-types';
import {
  classifyToolCategory,
  describeAcpRefusal,
  isSensitiveDisplayTarget,
  normalizeRelativeWorkspacePath,
  normalizeToolStatus,
  parseConfigOptions,
} from './acp-desk-options';

export {
  isThirdPartyAgyChoice,
  isThirdPartyAgyModelId,
  isThirdPartyAgyModelOption,
};
export * from './acp-desk-types';
export * from './acp-desk-options';

const TEXT_LIMIT = ACP_TEXT_LIMIT;
const MESSAGE_LIMIT = 48;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function optionalTurnIndex(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clipCodepoints(value: string, maxCodepoints: number): string {
  if (maxCodepoints <= 0) return '';
  if (value.length <= maxCodepoints) {
    return value;
  }
  let count = 0;
  let i = 0;
  while (i < value.length && count < maxCodepoints) {
    const hi = value.charCodeAt(i);
    const step =
      hi >= 0xd800 && hi <= 0xdbff && i + 1 < value.length
      && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff
        ? 2
        : 1;
    i += step;
    count += 1;
  }
  return value.slice(0, i);
}

export function countCodepoints(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const hi = value.charCodeAt(i);
    if (
      hi >= 0xd800 && hi <= 0xdbff && i + 1 < value.length
      && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff
    ) {
      i += 1;
    }
    count += 1;
  }
  return count;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? clipCodepoints(value, max) : '';
}

function optionalId(value: unknown, max = 160): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  return trimmed;
}

function statusOf(value: unknown, fallback: AgentRunStatus): AgentRunStatus {
  if (
    value === 'running'
    || value === 'waiting'
    || value === 'done'
    || value === 'interrupted'
    || value === 'idle'
    || value === 'history'
  ) {
    return value;
  }
  return fallback;
}

const HOST_CHATTER_LABEL = /^(?:tool|host):/;
const RAW_EXECUTION_ID = /^desktop\.exec\./;
const ACTIVE_SOURCE_SET = new Set<string>(ACTIVE_CREDENTIAL_SOURCES);

/**
 * Seed a newly opened thread from `acp_open` into the live list if no
 * `nous://acp` event has created it yet, so draft-first sends select it
 * immediately while `acp_prompt` is in flight.
 */
export function ensureOpenedThread(
  threads: readonly AgentThread[],
  opened: {
    readonly executionId: string;
    readonly harness: string;
    readonly status?: string | null;
  },
): AgentThread[] {
  const execId = opened.executionId.trim();
  if (!execId) return [...threads];
  const nextStatus = statusOf(opened.status, 'waiting');
  const existingIdx = threads.findIndex((thread) => thread.executionId === execId);
  if (existingIdx >= 0) {
    const existing = threads[existingIdx];
    if (!existing) return [...threads];
    const updated: AgentThread = {
      ...existing,
      harness: existing.harness || opened.harness,
      historical: false,
    };
    return threads.map((thread, idx) => (idx === existingIdx ? updated : thread));
  }
  return [
    ...threads,
    {
      executionId: execId,
      title: 'New thread',
      status: nextStatus,
      harness: opened.harness,
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      historical: false,
    },
  ];
}

function parseActiveSource(value: unknown): ActiveCredentialSource | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return ACTIVE_SOURCE_SET.has(trimmed) ? (trimmed as ActiveCredentialSource) : undefined;
}

function upsertRecordedFact(
  facts: readonly ThreadRecordedFact[] | undefined,
  fact: ThreadRecordedFact,
): ThreadRecordedFact[] {
  const existing = facts ? [...facts] : [];
  const idx = existing.findIndex((item) => item.id === fact.id);
  if (idx >= 0) existing[idx] = fact;
  else existing.push(fact);
  return existing.length > 24 ? existing.slice(existing.length - 24) : existing;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function boundedCount(value: unknown): number {
  const n = finiteNumber(value);
  if (n === undefined || n < 0) return 0;
  return Math.min(10_000, Math.trunc(n));
}

function parseHandoffContextSummary(value: unknown): HandoffContextSummaryDto | undefined {
  if (!record(value)) return undefined;
  const fromHarness = optionalId(value.fromHarness, 32) ?? '';
  return {
    fromHarness,
    includesTask: value.includesTask === true,
    turnCount: boundedCount(value.turnCount),
    activeDecisionCount: boundedCount(value.activeDecisionCount),
    supersededDecisionCount: boundedCount(value.supersededDecisionCount),
    includesOpenItems: value.includesOpenItems === true,
    touchedPathCount: boundedCount(value.touchedPathCount),
  };
}

function optionalSha(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 64) : undefined;
}

function isTerminalToolStatus(raw: string): boolean {
  return normalizeToolStatus(raw) !== 'inProgress';
}

function parsePermissionOptions(value: unknown): AcpPermissionOptionDto[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((opt) => {
    if (!record(opt)) return [];
    const optionId = optionalId(opt.optionId ?? opt.id, 80);
    if (!optionId) return [];
    const label = typeof opt.label === 'string'
      ? opt.label.slice(0, 80)
      : typeof opt.name === 'string'
        ? opt.name.slice(0, 80)
        : undefined;
    const kind = typeof opt.kind === 'string' ? opt.kind.slice(0, 40) : undefined;
    return [{ optionId, ...(label ? { label } : {}), ...(kind ? { kind } : {}) }];
  });
}

function parsePendingPermission(
  raw: Record<string, unknown>,
  fallbackExecutionId: string,
): AgentPendingPermission | null {
  const executionId = optionalId(raw.executionId) ?? fallbackExecutionId;
  if (!executionId) return null;
  const requestId = optionalId(raw.requestId, 120);
  if (!requestId) return null;
  const title = text(raw.title, 80) || 'Permission';
  const target = text(raw.target, 120);
  const category = text(raw.category, 24) || 'permission';
  const reasonCode = typeof raw.reasonCode === 'string' ? raw.reasonCode.slice(0, 48) : undefined;
  const toolKind = typeof raw.toolKind === 'string' ? raw.toolKind.slice(0, 24) : undefined;
  const allowThreadOption = typeof raw.allowThreadOption === 'boolean'
    ? raw.allowThreadOption
    : reasonCode === 'sensitive_file'
      ? false
      : !isSensitiveDisplayTarget(target);
  const options = parsePermissionOptions(raw.options);
  return {
    requestId,
    executionId,
    title,
    category,
    target,
    ...(reasonCode ? { reasonCode } : {}),
    ...(toolKind ? { toolKind } : {}),
    allowThreadOption,
    options,
  };
}

function parseFiles(value: unknown): AgentFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) => {
    if (!record(file)) return [];
    const normalized = normalizeRelativeWorkspacePath(file.path);
    if (!normalized) return [];
    return [{ path: normalized, status: text(file.status, 20) }];
  });
}

function humanHistoryTitle(label: string, executionId: string): string {
  const title = label.trim().slice(0, 80);
  if (!title || title === executionId || RAW_EXECUTION_ID.test(title)) return 'Recorded work';
  return title;
}

/**
 * Coalesce streamed message chunks matching Rust `protocol::push_message_with_id`:
 * - When `messageId` is present, merge onto the most recent same-role message
 *   with that `messageId` in the current turn (stopping at a `user` boundary).
 * - When `messageId` is absent, merge onto the last message if role matches
 *   and the last message also has no `messageId`.
 */
function appendMessage(
  messages: AgentMessage[],
  role: AgentRole,
  chunk: string,
  messageId?: string,
  turnIndex?: number,
): AgentMessage[] {
  if (!chunk) return messages;
  const next = messages.slice();
  if (messageId) {
    for (let i = next.length - 1; i >= 0; i -= 1) {
      const msg = next[i];
      if (!msg) continue;
      if (role !== 'user' && msg.role === 'user') break;
      if (msg.role === role && msg.messageId === messageId) {
        if (countCodepoints(msg.text) < TEXT_LIMIT) {
          const resolvedTurn = msg.turnIndex ?? turnIndex;
          next[i] = {
            role,
            text: clipCodepoints(msg.text + chunk, TEXT_LIMIT),
            messageId,
            ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
          };
        }
        return next;
      }
    }
  } else {
    const last = next[next.length - 1];
    const sameTurn = last?.turnIndex === turnIndex;
    if (last && last.role === role && !last.messageId && sameTurn && countCodepoints(last.text) < TEXT_LIMIT) {
      const resolvedTurn = last.turnIndex ?? turnIndex;
      next[next.length - 1] = {
        role,
        text: clipCodepoints(last.text + chunk, TEXT_LIMIT),
        ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
      };
      return next;
    }
  }
  next.push({
    role,
    text: clipCodepoints(chunk, TEXT_LIMIT),
    ...(messageId ? { messageId } : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
  });
  return next.length > MESSAGE_LIMIT ? next.slice(next.length - MESSAGE_LIMIT) : next;
}

function settleThinking(thread: AgentThread, nowMs: number): AgentThread {
  if (!thread.thinkingActive) return thread;
  const elapsed = thread.thinkingStartedAt !== undefined
    ? Math.max(0, nowMs - thread.thinkingStartedAt)
    : 0;
  return {
    ...thread,
    thinkingActive: false,
    thinkingStartedAt: undefined,
    thinkingMs: (thread.thinkingMs ?? 0) + elapsed,
  };
}

function upsertFileList(
  files: readonly AgentFile[],
  path: string,
  status: string,
  preserveOpened: boolean,
): AgentFile[] {
  const index = files.findIndex((item) => item.path === path);
  if (index >= 0) {
    if (preserveOpened && files[index]?.status === 'opened') return [...files];
    return files.map((item, idx) => (idx === index ? { ...item, status } : item));
  }
  return [...files, { path, status }];
}

/** Apply one `nous://acp` payload. Unknown payloads leave the list unchanged. */
export function applyAcpUpdate(
  threads: readonly AgentThread[],
  payload: unknown,
  nowMs: number = Date.now(),
): AgentThread[] {
  if (!record(payload) || typeof payload.executionId !== 'string') return [...threads];
  const executionId = payload.executionId;
  const index = threads.findIndex((thread) => thread.executionId === executionId);
  const current: AgentThread = index >= 0
    ? threads[index]
    : {
        executionId,
        title: 'New thread',
        status: 'idle',
        harness: '',
        messages: [],
        tools: [],
        plan: [],
        files: [],
        permissions: [],
        step: '',
      };
  const nextStatus = statusOf(payload.status, current.status);
  const leftRunning = current.status === 'running' && nextStatus !== 'running';
  let next: AgentThread = {
    ...current,
    status: nextStatus,
    step: leftRunning || nextStatus === 'done' || nextStatus === 'interrupted' ? '' : current.step,
  };
  if (leftRunning || nextStatus === 'done' || nextStatus === 'interrupted') {
    next = settleThinking(next, nowMs);
  }

  if (payload.kind === 'message') {
    const role: AgentRole = payload.role === 'user' || payload.role === 'thought' ? payload.role : 'agent';
    const messageId = optionalId(payload.messageId);
    const turnIndex = optionalTurnIndex(payload.turnIndex);
    next = {
      ...next,
      ...(role === 'user' ? { lastError: null } : {}),
      messages: appendMessage(next.messages, role, text(payload.text, TEXT_LIMIT), messageId, turnIndex),
    };
    if (role === 'thought') {
      next = {
        ...next,
        thinkingActive: true,
        thinkingStartedAt: next.thinkingActive ? (next.thinkingStartedAt ?? nowMs) : nowMs,
      };
    } else if (role === 'agent') {
      next = settleThinking(next, nowMs);
    }
    if (role === 'user' && next.title === 'New thread') {
      const title = text(payload.text, 48).trim();
      if (title) next = { ...next, title };
    }
  } else if (payload.kind === 'tool') {
    next = settleThinking(next, nowMs);
    const id = text(payload.toolId, 160) || 'tool';
    const tools = next.tools.slice();
    const toolIndex = tools.findIndex((item) => item.id === id);
    const previous = toolIndex >= 0 ? tools[toolIndex] : undefined;
    const toolName = text(payload.toolName, 40) || previous?.name || 'tool';
    const explicitCat = text(payload.toolCategory ?? payload.category, 24) || previous?.category;
    const category = classifyToolCategory(toolName, explicitCat);
    const turnIndex = optionalTurnIndex(payload.turnIndex) ?? previous?.turnIndex;
    const tool: AgentTool = {
      id,
      name: toolName,
      category,
      title: text(payload.title, 80) || previous?.title || toolName || 'tool',
      status: text(payload.status, 20) || previous?.status || 'running',
      target: text(payload.target, 120) || previous?.target || '',
      diff: text(payload.diff, 4_000) || previous?.diff,
      sha: text(payload.sha, 40) || previous?.sha,
      ...(turnIndex !== undefined ? { turnIndex } : {}),
    };
    if (toolIndex >= 0) tools[toolIndex] = tool;
    else tools.push(tool);

    let files = next.files;
    let openedFiles = next.openedFiles;
    let editedFiles = next.editedFiles;
    const normalizedPath = normalizeRelativeWorkspacePath(payload.path);
    if (normalizedPath) {
      const isRead = payload.opened === true || category === 'read';
      const fileStatus = isRead ? 'opened' : tool.status;
      files = upsertFileList(files, normalizedPath, fileStatus, true);
      if (isRead) {
        openedFiles = upsertFileList(openedFiles ?? [], normalizedPath, 'opened', true);
      } else if (category === 'write') {
        editedFiles = upsertFileList(editedFiles ?? [], normalizedPath, tool.status, false);
      }
    }
    const nextHeadSha = tool.sha && tool.sha.length >= 7 ? tool.sha : next.headSha;
    const nextRecordedFacts = isTerminalToolStatus(tool.status)
      ? upsertRecordedFact(next.recordedFacts, {
          id: `tool:${tool.id}`,
          label: tool.title,
          category,
          status: normalizeToolStatus(tool.status),
          ...(normalizedPath ? { path: normalizedPath } : {}),
          ...(tool.sha && tool.sha.length >= 7 ? { headSha: tool.sha } : {}),
        })
      : next.recordedFacts;
    next = {
      ...next,
      tools,
      files,
      ...(openedFiles ? { openedFiles } : {}),
      ...(editedFiles ? { editedFiles } : {}),
      ...(nextHeadSha ? { headSha: nextHeadSha } : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
      step: isTerminalToolStatus(tool.status) ? '' : tool.title,
    };
  } else if (payload.kind === 'permission') {
    const title = text(payload.title, 80) || 'Permission';
    const decision = text(payload.decision, 20) || 'allowed';
    const permStatus = text(payload.status, 20);
    const explicitReason = optionalId(payload.reasonCode, 48);
    const reqId = optionalId(payload.requestId, 120);

    let pendingPermissions = next.pendingPermissions ?? [];
    const wasPending = Boolean(reqId && pendingPermissions.some((item) => item.requestId === reqId));
    if (decision !== 'pending' && reqId && pendingPermissions.length > 0) {
      pendingPermissions = pendingPermissions.filter((item) => item.requestId !== reqId);
    }
    const reasonCode = explicitReason
      ?? (wasPending && decision === 'denied' && permStatus === 'cancelled'
        ? 'permission_timeout'
        : undefined);
    const settled = next.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = pendingPermissions.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    const settledRow: AgentPermission = {
      title,
      decision,
      ...(permStatus ? { status: permStatus } : {}),
      ...(reasonCode ? { reasonCode } : {}),
    };
    const permissions = decision === 'pending'
      ? [...settled, ...pendingRows, { title, decision: 'pending' }].slice(-12)
      : [...settled, settledRow, ...pendingRows].slice(-12);
    const nextRecordedFacts = decision !== 'pending'
      ? upsertRecordedFact(next.recordedFacts, {
          id: `perm:${reqId ?? `${title}:${next.permissions.length}`}`,
          label: title,
          category: 'permission',
          status: decision,
        })
      : next.recordedFacts;
    next = {
      ...next,
      step: pendingPermissions[0]?.title ?? (decision === 'pending' ? title : ''),
      permissions,
      ...(next.pendingPermissions !== undefined || pendingPermissions.length > 0
        ? { pendingPermissions }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'permission_pending') {
    const title = text(payload.title, 80) || 'Permission';
    const parsedPending = parsePendingPermission(payload, executionId);
    const existingPending = next.pendingPermissions ?? [];
    const pendingPermissions = parsedPending
      ? [
          ...existingPending.filter((item) => item.requestId !== parsedPending.requestId),
          parsedPending,
        ].slice(-12)
      : existingPending;
    next = {
      ...next,
      step: title,
      permissions: [...next.permissions, { title, decision: 'pending' }].slice(-12),
      ...(parsedPending || next.pendingPermissions !== undefined
        ? { pendingPermissions }
        : {}),
    };
  } else if (payload.kind === 'config_options') {
    const parsed = parseConfigOptions(payload.configOptions);
    const modelOpt = parsed.find((opt) => opt.id === 'model' || opt.category === 'model');
    next = {
      ...next,
      configOptions: parsed,
      ...(modelOpt?.currentValue ? { model: modelOpt.currentValue } : {}),
    };
  } else if (payload.kind === 'config_option_patch') {
    const configId = optionalId(payload.configId, 80);
    const value = text(payload.value, 120);
    if (configId && value) {
      const existing = next.configOptions ?? [];
      const hasExisting = existing.some((opt) => opt.id === configId);
      const updatedConfig = hasExisting
        ? existing.map((opt) =>
            opt.id === configId ? { ...opt, currentValue: value } : opt,
          )
        : [
            ...existing,
            {
              id: configId,
              label: configId === 'mode' ? 'Mode' : configId,
              category: configId,
              type: 'select',
              currentValue: value,
              options: [{ id: value, label: value }],
            },
          ];
      next = {
        ...next,
        configOptions: updatedConfig,
        ...(configId === 'model' ? { model: value } : {}),
      };
    }
  } else if (payload.kind === 'title') {
    const title = text(payload.title, 80);
    if (title) next = { ...next, title };
  } else if (payload.kind === 'usage') {
    next = { ...next, usage: text(payload.text, 40) };
  } else if (payload.kind === 'model') {
    const modelValue = text(payload.text, 120);
    const updatedConfig = next.configOptions?.map((opt) =>
      opt.id === 'model' || opt.category === 'model'
        ? { ...opt, currentValue: modelValue }
        : opt,
    );
    next = {
      ...next,
      model: modelValue,
      ...(updatedConfig ? { configOptions: updatedConfig } : {}),
    };
  } else if (payload.kind === 'plan' && Array.isArray(payload.entries)) {
    const plan = payload.entries.slice(0, 12).flatMap((entry) => {
      if (!record(entry) || typeof entry.title !== 'string') return [];
      return [{ title: entry.title.slice(0, 80), status: text(entry.status, 20) || 'pending' }];
    });
    const nextRecordedFacts = plan.length > 0
      ? upsertRecordedFact(next.recordedFacts, {
          id: 'plan:latest',
          label: `Plan updated (${plan.length} ${plan.length === 1 ? 'step' : 'steps'})`,
          category: 'plan',
          status: 'recorded',
        })
      : next.recordedFacts;
    next = {
      ...next,
      plan,
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'context_status') {
    const k5Attached = payload.k5Attached === true;
    const capsuleId = k5Attached ? (optionalId(payload.capsuleId) ?? null) : null;
    const handoff = parseHandoffContextSummary(payload.handoff);
    next = {
      ...next,
      k5Attached,
      k5CapsuleId: capsuleId,
      ...(handoff ? { handoffContext: handoff } : {}),
    };
  } else if (payload.kind === 'thread_continued') {
    const priorExecutionId = optionalId(payload.priorExecutionId) ?? next.priorExecutionId ?? null;
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const activeSource = parseActiveSource(payload.activeSource);
    const handoff = parseHandoffContextSummary(payload.handoff);
    const fromLabel = getHarnessIntegration(fromHarness)?.label ?? fromHarness;
    const toLabel = getHarnessIntegration(toHarness)?.label ?? toHarness;
    const nextRecordedFacts = upsertRecordedFact(next.recordedFacts, {
      id: `continued:${priorExecutionId ?? executionId}`,
      label: fromLabel && toLabel
        ? `Continue from ${fromLabel} to ${toLabel}`
        : fromLabel
          ? `Continue from ${fromLabel}`
          : 'Thread continued',
      category: 'session',
      status: 'continued',
      ...(activeSource ? { activeSource } : {}),
    });
    next = {
      ...next,
      ...(priorExecutionId ? { priorExecutionId } : {}),
      ...(toHarness ? { harness: toHarness } : {}),
      ...(activeSource ? { activeSource } : {}),
      ...(handoff ? { handoffContext: handoff } : {}),
      recordedFacts: nextRecordedFacts,
    };
  } else if (payload.kind === 'fallback_replay_pending') {
    const requestId = optionalId(payload.requestId, 120);
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48);
    if (requestId && fromHarness && toHarness) {
      const ctx = record(payload.contextScope) ? payload.contextScope : {};
      next = {
        ...next,
        pendingFallbackReplay: {
          executionId,
          kind: 'fallback_replay_pending',
          requestId,
          fromHarness: fromHarness as FallbackReplayPendingPayload['fromHarness'],
          toHarness: toHarness as FallbackReplayPendingPayload['toHarness'],
          reasonCode,
          promptBytes: finiteNumber(payload.promptBytes) ?? 0,
          contextScope: {
            includesPrompt: true,
            includesK5StartContext: ctx.includesK5StartContext === true,
            includesRehydratedSummary: ctx.includesRehydratedSummary === true,
          },
          expiresInMs: finiteNumber(payload.expiresInMs) ?? 60_000,
        },
      };
    }
  } else if (payload.kind === 'fallback_replay_cancelled') {
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48) || 'consent_required';
    const nextRecordedFacts = toHarness
      ? upsertRecordedFact(next.recordedFacts, {
          id: `fallback-cancelled:${optionalId(payload.requestId, 120) ?? toHarness}`,
          label: `Fallback replay declined (${fromHarness || next.harness || 'harness'} → ${toHarness})`,
          category: 'fallback',
          status: 'cancelled',
        })
      : next.recordedFacts;
    next = {
      ...next,
      pendingFallbackReplay: null,
      ...(toHarness
        ? {
            fallbackNotice: {
              kind: 'cancelled',
              fromHarness: fromHarness || next.harness,
              toHarness,
              reasonCode,
            },
          }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'provider_fallback') {
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48) || 'provider_error';
    const activeSource = parseActiveSource(payload.activeSource) ?? 'none';
    const validBoundary = Boolean(fromHarness && toHarness && fromHarness !== toHarness);
    const nextRecordedFacts = validBoundary
      ? upsertRecordedFact(next.recordedFacts, {
          id: `fallback:${fromHarness}:${toHarness}:${reasonCode}`,
          label: `Provider fallback ${fromHarness} → ${toHarness} (${reasonCode})`,
          category: 'fallback',
          status: 'confirmed',
          activeSource,
        })
      : next.recordedFacts;
    next = {
      ...next,
      pendingFallbackReplay: null,
      ...(validBoundary ? { harness: toHarness, activeSource } : {}),
      ...(validBoundary
        ? {
            fallbackNotice: {
              kind: 'confirmed',
              fromHarness,
              toHarness,
              reasonCode,
              activeSource,
            },
          }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'error') {
    const reason = optionalId(payload.reason, 64) ?? 'harness_error';
    const harnessForCopy = text(payload.harness, 32) || next.harness;
    const rawMsg = text(payload.message, 200).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    const resetAt = optionalId(payload.resetAt, 64);
    const code = finiteNumber(payload.code);
    const providerCode = optionalId(payload.providerCode, 64);
    const message =
      describeAcpRefusal(reason, harnessForCopy, {
        resetAt,
        errorMessage: rawMsg || null,
        errorCode: code ?? null,
      }) ?? (rawMsg || 'The harness reported an error.');
    next = {
      ...next,
      lastError: {
        reason,
        message,
        ...(code !== undefined ? { code: Math.trunc(code) } : {}),
        ...(providerCode ? { providerCode } : {}),
        ...(resetAt ? { resetAt } : {}),
      },
    };
  } else if (payload.kind === 'queue') {
    const queuedPrompts = boundedCount(payload.queuedPrompts);
    const queuedMessages = Array.isArray(payload.queuedMessages)
      ? payload.queuedMessages
          .slice(0, 8)
          .flatMap((entry) => {
            if (typeof entry !== 'string') return [];
            const cleaned = entry.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
            return cleaned ? [cleaned] : [];
          })
      : [];
    next = {
      ...next,
      queuedPrompts,
      queuedMessages,
    };
  }

  const copy = threads.slice();
  if (index >= 0) copy[index] = next;
  else copy.push(next);
  return copy;
}

/** Hydrate pending interactive permissions from `invoke('acp_pending_permissions')`. */
export function applyPendingPermissionsSnapshot(
  threads: readonly AgentThread[],
  rawDtos: unknown,
): AgentThread[] {
  if (!Array.isArray(rawDtos)) return [...threads];
  const byExecution = new Map<string, AgentPendingPermission[]>();
  for (const item of rawDtos) {
    if (!record(item)) continue;
    const parsed = parsePendingPermission(item, '');
    if (!parsed) continue;
    const list = byExecution.get(parsed.executionId) ?? [];
    list.push(parsed);
    byExecution.set(parsed.executionId, list);
  }
  return threads.map((thread) => {
    if (thread.historical) return thread;
    const pending = byExecution.get(thread.executionId) ?? [];
    const settled = thread.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = pending.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    return {
      ...thread,
      pendingPermissions: pending,
      permissions: [...settled, ...pendingRows].slice(-12),
      step: pending.length > 0 ? (pending[0]?.title ?? thread.step) : thread.step,
    };
  });
}

/** Optimistically clear one pending permission request after `acp_respond_permission`. */
export function removePendingPermission(
  threads: readonly AgentThread[],
  executionId: string,
  requestId: string,
): AgentThread[] {
  return threads.map((thread) => {
    if (thread.executionId !== executionId) return thread;
    const remaining = (thread.pendingPermissions ?? []).filter(
      (item) => item.requestId !== requestId,
    );
    const settled = thread.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = remaining.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    return {
      ...thread,
      pendingPermissions: remaining,
      permissions: [...settled, ...pendingRows].slice(-12),
      step: remaining[0]?.title ?? (thread.status === 'running' ? thread.step : ''),
    };
  });
}

/** Parse and validate a `GitSnapshot` returned by `invoke('acp_git_snapshot')`. */
export function parseGitSnapshot(raw: unknown): GitSnapshot | null {
  if (!record(raw)) return null;
  const branch = text(raw.branch, 120);
  const baseSha = optionalSha(raw.baseSha) ?? null;
  const headSha = optionalSha(raw.headSha) ?? null;
  const aheadCommits: GitCommitSummary[] = Array.isArray(raw.aheadCommits)
    ? raw.aheadCommits.slice(0, 10).flatMap((item) => {
        if (!record(item) || typeof item.sha !== 'string') return [];
        const sha = item.sha.trim().slice(0, 40);
        if (sha.length < 7) return [];
        return [{
          sha,
          shortSha: typeof item.shortSha === 'string' && item.shortSha
            ? item.shortSha.slice(0, 12)
            : sha.slice(0, 7),
          subject: text(item.subject, 120),
        }];
      })
    : [];
  const changedFiles: GitChangedFile[] = Array.isArray(raw.changedFiles)
    ? raw.changedFiles.slice(0, 200).flatMap((item) => {
        if (!record(item)) return [];
        const path = normalizeRelativeWorkspacePath(item.path);
        if (!path || isSensitiveDisplayTarget(path)) return [];
        return [{
          path,
          status: text(item.status, 20) || 'modified',
          additions: Math.max(0, Math.trunc(finiteNumber(item.additions) ?? 0)),
          deletions: Math.max(0, Math.trunc(finiteNumber(item.deletions) ?? 0)),
        }];
      })
    : [];
  const sensitiveChangedFiles: string[] = Array.isArray(raw.sensitiveChangedFiles)
    ? Array.from(
        new Set(
          raw.sensitiveChangedFiles.slice(0, 64).flatMap((item) => {
            const path = normalizeRelativeWorkspacePath(item);
            return path ? [path] : [];
          }),
        ),
      )
    : [];
  return { branch, baseSha, headSha, aheadCommits, changedFiles, sensitiveChangedFiles };
}

/** Attach transient Channel-1 git snapshot and update thread base/head SHAs. */
export function applyGitSnapshot(
  threads: readonly AgentThread[],
  executionId: string,
  snapshot: GitSnapshot | null,
): AgentThread[] {
  return threads.map((thread) => {
    if (thread.executionId !== executionId) return thread;
    return {
      ...thread,
      gitSnapshot: snapshot,
      baseSha: snapshot?.baseSha ?? thread.baseSha,
      headSha: snapshot?.headSha ?? thread.headSha,
    };
  });
}

function carried<T>(present: boolean, snapshotValue: T, priorValue: T | undefined): T | undefined {
  return present ? snapshotValue : priorValue;
}

/**
 * Replace the live list from host snapshots.
 *
 * Client-side permissions, the current step, and the selected model are not
 * on the snapshot, so a refresh keeps them. Files, thinking metrics, SHAs,
 * and config options come from the snapshot when it carries the field and
 * stay as they were when the field is absent.
 */
export function replaceThreads(snapshots: unknown, previous: readonly AgentThread[] = []): AgentThread[] {
  if (!Array.isArray(snapshots)) return [];
  return snapshots.flatMap((item) => {
    if (!record(item) || typeof item.executionId !== 'string') return [];
    const prior = previous.find((thread) => thread.executionId === item.executionId);
    const filesPresent = Array.isArray(item.files);
    const openedPresent = Array.isArray(item.openedFiles);
    const editedPresent = Array.isArray(item.editedFiles);
    const thinkingActivePresent = typeof item.thinkingActive === 'boolean';
    const thinkingMsPresent = finiteNumber(item.thinkingMs) !== undefined;
    const configPresent = Array.isArray(item.configOptions);
    const queuedPromptsPresent = finiteNumber(item.queuedPrompts) !== undefined;
    const queuedMessagesPresent = Array.isArray(item.queuedMessages);
    const headPresent = typeof item.headSha === 'string' || item.headSha === null;
    const basePresent = typeof item.baseSha === 'string' || item.baseSha === null;
    const nextStatus = statusOf(item.status, prior?.status ?? 'idle');
    const permissions = prior?.permissions ?? [];
    const pendingPermissions = prior?.pendingPermissions;
    const hasPendingPermission =
      permissions.some((permission) => permission.decision === 'pending')
      || (pendingPermissions?.length ?? 0) > 0;
    const leftRunning = prior?.status === 'running' && nextStatus !== 'running';
    const step = leftRunning
      || nextStatus === 'done'
      || nextStatus === 'interrupted'
      || (nextStatus !== 'running' && !hasPendingPermission)
      ? ''
      : (prior?.step ?? '');
    const nextThinkingActive = carried(
      thinkingActivePresent,
      item.thinkingActive === true,
      prior?.thinkingActive,
    );
    const nextThinkingStartedAt = nextThinkingActive === true
      ? (prior?.thinkingStartedAt ?? Date.now())
      : undefined;
    const nextConfigOptions = configPresent ? parseConfigOptions(item.configOptions) : prior?.configOptions;
    const modelFromConfig = nextConfigOptions?.find(
      (opt) => opt.id === 'model' || opt.category === 'model',
    )?.currentValue;

    return [{
      executionId: item.executionId,
      ...(typeof item.priorExecutionId === 'string' || item.priorExecutionId === null
        ? { priorExecutionId: item.priorExecutionId }
        : prior?.priorExecutionId !== undefined
          ? { priorExecutionId: prior.priorExecutionId }
          : {}),
      title: text(item.title, 80) || prior?.title || 'New thread',
      status: nextStatus,
      harness: text(item.harness, 40) || prior?.harness || '',
      messages: Array.isArray(item.messages)
        ? item.messages.flatMap((message) => {
            if (!record(message) || (message.role !== 'user' && message.role !== 'agent' && message.role !== 'thought')) return [];
            const messageId = optionalId(message.messageId);
            const turnIndex = optionalTurnIndex(message.turnIndex);
            return [{
              role: message.role,
              text: text(message.text, TEXT_LIMIT),
              ...(messageId ? { messageId } : {}),
              ...(turnIndex !== undefined ? { turnIndex } : {}),
            }];
          })
        : (prior?.messages ?? []),
      tools: Array.isArray(item.tools)
        ? item.tools.flatMap((tool) => {
            if (!record(tool) || typeof tool.id !== 'string') return [];
            const name = text(tool.name, 40);
            const category = classifyToolCategory(name, text(tool.category, 24) || undefined);
            const turnIndex = optionalTurnIndex(tool.turnIndex);
            return [{
              id: tool.id,
              name,
              category,
              title: text(tool.title, 80),
              status: text(tool.status, 20),
              target: text(tool.target, 120),
              diff: text(tool.diff, 4_000) || undefined,
              sha: text(tool.sha, 40) || undefined,
              ...(turnIndex !== undefined ? { turnIndex } : {}),
            }];
          })
        : (prior?.tools ?? []),
      plan: Array.isArray(item.plan)
        ? item.plan.flatMap((stepItem) => {
            if (!record(stepItem) || typeof stepItem.title !== 'string') return [];
            return [{ title: stepItem.title.slice(0, 80), status: text(stepItem.status, 20) }];
          })
        : (prior?.plan ?? []),
      files: filesPresent ? parseFiles(item.files) : (prior?.files ?? []),
      ...(openedPresent
        ? { openedFiles: parseFiles(item.openedFiles) }
        : prior?.openedFiles
          ? { openedFiles: prior.openedFiles }
          : {}),
      ...(editedPresent
        ? { editedFiles: parseFiles(item.editedFiles) }
        : prior?.editedFiles
          ? { editedFiles: prior.editedFiles }
          : {}),
      permissions,
      ...(pendingPermissions !== undefined ? { pendingPermissions } : {}),
      step,
      usage: text(item.usage, 40) || prior?.usage,
      model: modelFromConfig || prior?.model,
      headSha: carried(headPresent, optionalSha(item.headSha), prior?.headSha),
      baseSha: carried(basePresent, optionalSha(item.baseSha), prior?.baseSha),
      thinkingActive: nextThinkingActive,
      thinkingMs: carried(thinkingMsPresent, finiteNumber(item.thinkingMs), prior?.thinkingMs),
      ...(nextThinkingStartedAt !== undefined ? { thinkingStartedAt: nextThinkingStartedAt } : {}),
      configOptions: nextConfigOptions,
      ...(prior?.gitSnapshot !== undefined ? { gitSnapshot: prior.gitSnapshot } : {}),
      ...(prior?.pendingFallbackReplay !== undefined
        ? { pendingFallbackReplay: prior.pendingFallbackReplay }
        : {}),
      ...(prior?.fallbackNotice !== undefined ? { fallbackNotice: prior.fallbackNotice } : {}),
      ...(prior?.lastError !== undefined ? { lastError: prior.lastError } : {}),
      ...(queuedPromptsPresent
        ? { queuedPrompts: boundedCount(item.queuedPrompts) }
        : prior?.queuedPrompts !== undefined
          ? { queuedPrompts: prior.queuedPrompts }
          : {}),
      ...(queuedMessagesPresent
        ? {
            queuedMessages: (item.queuedMessages as unknown[])
              .slice(0, 8)
              .flatMap((entry) => {
                if (typeof entry !== 'string') return [];
                const cleaned = entry.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
                return cleaned ? [cleaned] : [];
              }),
          }
        : prior?.queuedMessages !== undefined
          ? { queuedMessages: prior.queuedMessages }
          : {}),
      ...(prior?.activeSource !== undefined ? { activeSource: prior.activeSource } : {}),
      ...(prior?.k5Attached !== undefined ? { k5Attached: prior.k5Attached } : {}),
      ...(prior?.k5CapsuleId !== undefined ? { k5CapsuleId: prior.k5CapsuleId } : {}),
      ...(prior?.handoffContext !== undefined ? { handoffContext: prior.handoffContext } : {}),
      ...(prior?.recordedFacts !== undefined ? { recordedFacts: prior.recordedFacts } : {}),
      historical: false,
    }];
  });
}

/** Hydrate K5 context attachment status from `invoke('acp_context_status')`. */
export function applyContextStatus(
  threads: readonly AgentThread[],
  dto: ContextStatusDto | null | undefined,
): AgentThread[] {
  if (!dto || !dto.executionId) return [...threads];
  const k5Attached = dto.k5Attached === true;
  const capsuleId = k5Attached ? (optionalId(dto.capsuleId) ?? null) : null;
  const handoff = parseHandoffContextSummary(dto.handoff);
  return threads.map((thread) =>
    thread.executionId === dto.executionId
      ? {
          ...thread,
          k5Attached,
          k5CapsuleId: capsuleId,
          ...(handoff ? { handoffContext: handoff } : {}),
        }
      : thread,
  );
}

/** Dismiss the transient fallback banner on one thread without touching history. */
export function dismissFallbackNotice(
  threads: readonly AgentThread[],
  executionId: string,
): AgentThread[] {
  return threads.map((thread) =>
    thread.executionId === executionId ? { ...thread, fallbackNotice: null } : thread,
  );
}

/**
 * Merge live threads, post-restart `acp_list_resumable` rows (`H9`), and
 * `/api/lifecycle/recent-work` entries without fabricating absent fields.
 */
export function mergeResumableThreads(
  live: readonly AgentThread[],
  resumable: readonly ResumableThreadRow[],
  recorded: readonly RecentWorkEntry[],
): AgentThread[] {
  const resumableById = new Map<string, ResumableThreadRow>();
  for (const row of resumable) {
    if (row.executionId && !resumableById.has(row.executionId)) {
      resumableById.set(row.executionId, row);
    }
  }
  const recordedById = new Map<string, RecentWorkEntry>();
  for (const entry of recorded) {
    if (
      typeof entry.executionId === 'string'
      && entry.executionId
      && !HOST_CHATTER_LABEL.test(entry.label)
      && !recordedById.has(entry.executionId)
    ) {
      recordedById.set(entry.executionId, entry);
    }
  }

  const enrichedLive = live.map((thread) => {
    const indexed = resumableById.get(thread.executionId);
    if (!indexed) return thread;
    return {
      ...thread,
      ...(thread.activeSource === undefined ? { activeSource: indexed.activeSource } : {}),
      ...(!thread.model && indexed.selectedModel ? { model: indexed.selectedModel } : {}),
      ...(thread.baseSha === undefined && indexed.baseSha ? { baseSha: indexed.baseSha } : {}),
      ...(thread.headSha === undefined && indexed.headSha ? { headSha: indexed.headSha } : {}),
    };
  });

  const liveIds = new Set(enrichedLive.map((thread) => thread.executionId));
  const resumableOnly: AgentThread[] = [];
  const seen = new Set<string>(liveIds);

  for (const row of resumable) {
    if (!row.executionId || seen.has(row.executionId)) continue;
    seen.add(row.executionId);
    const rec = recordedById.get(row.executionId);
    resumableOnly.push({
      executionId: row.executionId,
      title: row.title || (rec ? humanHistoryTitle(rec.label, row.executionId) : 'Resumable session'),
      status: 'history',
      harness: row.harness,
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      ...(row.selectedModel ? { model: row.selectedModel } : {}),
      ...(row.baseSha ? { baseSha: row.baseSha } : {}),
      ...(row.headSha ? { headSha: row.headSha } : {}),
      activeSource: row.activeSource,
      resumable: true,
      resumableUpdatedAt: row.updatedAt,
      historical: true,
      recordedStatus: rec?.status ?? row.status,
      recordedOutcome: rec?.outcome,
      recordedTime: rec?.time ?? (row.updatedAt || null),
    });
  }

  const remainingHistory = mergeHistoricalThreads([...enrichedLive, ...resumableOnly], recorded);
  return remainingHistory;
}

/**
 * Live runtime threads plus recent-work rows the runtime does not have.
 *
 * History rows use the recent-work fields only. They do not invent message
 * text, a harness, a SHA, or a path. `tool:` and `host:` labels are chatter.
 */
export function mergeHistoricalThreads(
  live: readonly AgentThread[],
  recorded: readonly RecentWorkEntry[],
): AgentThread[] {
  const liveIds = new Set(live.map((thread) => thread.executionId));
  const seen = new Set<string>();
  const history: AgentThread[] = [];
  for (const entry of recorded) {
    const executionId = typeof entry.executionId === 'string' ? entry.executionId : '';
    if (!executionId || liveIds.has(executionId) || seen.has(executionId)) continue;
    if (HOST_CHATTER_LABEL.test(entry.label)) continue;
    seen.add(executionId);
    history.push({
      executionId,
      title: humanHistoryTitle(entry.label, executionId),
      status: 'history',
      harness: '',
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      historical: true,
      recordedStatus: entry.status,
      recordedOutcome: entry.outcome,
      recordedTime: entry.time,
    });
  }
  return [...live, ...history];
}

/** Rows Nous stored for this execution. The work canvas hides these as chatter. */
export function recordedForExecution(
  entries: readonly RecordedActivity[],
  executionId: string | null,
): RecordedActivity[] {
  if (!executionId) return [];
  return entries.filter((entry) => entry.executionId === executionId);
}
