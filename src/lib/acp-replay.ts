// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Replay recorded ACP notifications into the desk's live state.
 *
 * This is the same reduction the window applies to `nous://acp` events. The
 * Rust host emits that shape from `session/update` and `session/request_permission`.
 * A fixture can prove the timeline before a signed-in CLI is available.
 */
import { ACP_TEXT_LIMIT } from './acp-types';
import {
  applyAcpUpdate,
  classifyToolCategory,
  clipCodepoints,
  countCodepoints,
  normalizeRelativeWorkspacePath,
  parseConfigOptions,
  type AgentThread,
} from './acp-desk';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalTurnIndex(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? clipCodepoints(value, max) : '';
}

function extractMessageId(update: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [
    update.messageId,
    record(update._meta) ? update._meta.messageId : undefined,
    record(update.content) && record(update.content._meta)
      ? update.content._meta.messageId
      : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed && trimmed.length <= 160 && !/[\u0000-\u001f\u007f]/.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

/** Turn one ACP JSON-RPC line into the desk event, or null when it is not activity. */
export function deskEventFromAcpLine(
  line: string,
  executionId: string,
  turnIndex?: number,
): Record<string, unknown> | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (!record(message)) return null;

  // Handle `session/new` or `session/load` JSON-RPC results carrying `configOptions`.
  if (typeof message.method !== 'string') {
    if (record(message.result) && Array.isArray(message.result.configOptions)) {
      const configOptions = parseConfigOptions(message.result.configOptions);
      if (configOptions.length > 0) {
        return { executionId, kind: 'config_options', configOptions, status: 'waiting' };
      }
    }
    return null;
  }

  if (message.method === 'session/set_config_option') {
    const params = record(message.params) ? message.params : {};
    const value = text(params.value, 120);
    if (params.configId !== 'model' || !value) return null;
    return { executionId, kind: 'model', text: value, status: 'waiting' };
  }
  if (message.method === 'session/cancel') {
    return { executionId, kind: 'status', status: 'interrupted', text: 'cancelled' };
  }
  if (message.method === 'session/load') {
    return { executionId, kind: 'status', status: 'waiting', text: 'loaded' };
  }
  if (message.method === 'session/request_permission') {
    const params = record(message.params) ? message.params : {};
    const tool = record(params.toolCall) ? params.toolCall : {};
    const raw = record(tool.rawInput)
      ? tool.rawInput
      : record(params.rawInput)
        ? params.rawInput
        : {};
    const location = Array.isArray(tool.locations) && record(tool.locations[0])
      ? tool.locations[0].path
      : Array.isArray(params.locations) && record(params.locations[0])
        ? params.locations[0].path
        : undefined;
    const toolName = text(tool.kind ?? tool.name ?? params.toolKind ?? params.kind, 40);
    const category = classifyToolCategory(toolName);
    const target = normalizeRelativeWorkspacePath(location ?? raw.path ?? params.path)
      ?? text(raw.command ?? raw.cmd ?? params.command, 120);
    const requestId = typeof message.id === 'string' || typeof message.id === 'number'
      ? `rpc-${String(message.id)}`
      : text(params.requestId, 80) || undefined;
    return {
      executionId,
      kind: 'permission_pending',
      ...(requestId ? { requestId } : {}),
      title: text(tool.title ?? params.title, 80) || 'Permission',
      category: category === 'other' ? 'permission' : category,
      target,
      ...(Array.isArray(params.options) ? { options: params.options } : {}),
      status: 'running',
    };
  }
  if (message.method !== 'session/update' || !record(message.params) || !record(message.params.update)) {
    return null;
  }
  const update = message.params.update;
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  if (
    kind === 'agent_message_chunk'
    || kind === 'agent_thought_chunk'
    || kind === 'user_message_chunk'
  ) {
    const content = record(update.content) ? update.content : {};
    const messageId = extractMessageId(update);
    const resolvedTurn = optionalTurnIndex(update.turnIndex) ?? optionalTurnIndex(turnIndex);
    const role = kind === 'agent_thought_chunk'
      ? 'thought'
      : kind === 'user_message_chunk'
        ? 'user'
        : 'agent';
    return {
      executionId,
      kind: 'message',
      role,
      text: text(content.text, ACP_TEXT_LIMIT),
      ...(messageId ? { messageId } : {}),
      ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
      status: 'running',
    };
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const location = Array.isArray(update.locations) && record(update.locations[0])
      ? update.locations[0].path
      : undefined;
    const raw = record(update.rawInput) ? update.rawInput : {};
    const normalizedPath = normalizeRelativeWorkspacePath(location ?? raw.path);
    const target = normalizedPath ?? text(raw.command ?? raw.cmd, 120);
    const name = text(update.kind ?? update.title, 40) || 'tool';
    const category = classifyToolCategory(name);
    const diff = diffText(update);
    const sha = shaText(update);
    const resolvedTurn = optionalTurnIndex(update.turnIndex) ?? optionalTurnIndex(turnIndex);
    return {
      executionId,
      kind: 'tool',
      toolId: text(update.toolCallId, 160) || 'tool',
      toolName: name,
      toolCategory: category,
      title: text(update.title, 80) || name || 'tool',
      status: text(update.status, 20) || 'running',
      target,
      path: normalizedPath ?? undefined,
      opened: category === 'read',
      diff,
      sha,
      ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
    };
  }
  if (kind === 'config_option_update') {
    if (Array.isArray(update.configOptions)) {
      const configOptions = parseConfigOptions(update.configOptions);
      if (configOptions.length > 0) {
        return { executionId, kind: 'config_options', configOptions, status: 'running' };
      }
    }
    const configId = text(update.configId ?? update.id, 80);
    const val = text(update.currentValue ?? update.value, 120);
    if (configId === 'model' && val) {
      return { executionId, kind: 'model', text: val, status: 'running' };
    }
    if (configId && val) {
      return { executionId, kind: 'config_option_patch', configId, value: val, status: 'running' };
    }
    return null;
  }
  if (kind === 'current_mode_update') {
    const modeId = text(update.currentModeId ?? update.modeId, 80);
    if (!modeId) return null;
    return {
      executionId,
      kind: 'config_option_patch',
      configId: 'mode',
      value: modeId,
      status: 'running',
    };
  }
  if (kind === 'session_info_update') {
    const title = text(update.title ?? update.name, 80);
    return title ? { executionId, kind: 'title', title } : null;
  }
  if (kind === 'usage_update') {
    const used = typeof update.used === 'number' ? update.used : update.usedTokens;
    const size = typeof update.size === 'number' ? update.size : update.limit;
    if (typeof used !== 'number' || typeof size !== 'number') return null;
    return { executionId, kind: 'usage', text: `${used}/${size}` };
  }
  if (kind === 'plan' && Array.isArray(update.entries)) {
    return {
      executionId,
      kind: 'plan',
      status: 'running',
      entries: update.entries.slice(0, 12).flatMap((entry) => {
        if (!record(entry) || typeof entry.content !== 'string') return [];
        return [{ title: entry.content.slice(0, 80), status: text(entry.status, 20) || 'pending' }];
      }),
    };
  }
  return null;
}

function diffText(update: Record<string, unknown>): string {
  if (!Array.isArray(update.content)) return '';
  let out = '';
  for (const item of update.content.slice(0, 4)) {
    if (!record(item) || item.type !== 'diff') continue;
    const normalizedPath = normalizeRelativeWorkspacePath(item.path);
    if (!normalizedPath) continue;
    const oldText = typeof item.oldText === 'string' ? item.oldText : '';
    const newText = typeof item.newText === 'string' ? item.newText : '';
    const piece = `--- ${normalizedPath}\n-${oldText}\n+${newText}\n`;
    if (out.length + piece.length > 4_000) break;
    out += piece;
  }
  return out;
}

function shaText(update: Record<string, unknown>): string {
  const raw = record(update.rawOutput) ? update.rawOutput : {};
  const candidate = raw.sha ?? raw.commit ?? raw.oid ?? update.sha;
  if (typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (trimmed.length < 7 || trimmed.length > 40 || !/^[0-9a-fA-F]+$/.test(trimmed)) return '';
  return trimmed;
}

export interface ReplayOptions {
  readonly startTimeMs?: number;
  readonly stepMs?: number;
}

/** Fold a transcript into the threads the desk would show. */
export function replayAcpTranscript(
  lines: readonly string[],
  executionId: string,
  options?: ReplayOptions,
): AgentThread[] {
  const startMs = options?.startTimeMs ?? Date.now();
  const stepMs = options?.stepMs ?? 0;
  let threads: AgentThread[] = [];
  let turnIndex = 0;
  let pendingPromptTurn = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = null;
    }
    if (record(parsed) && typeof parsed.method === 'string') {
      if (parsed.method === 'session/prompt') {
        turnIndex += 1;
        pendingPromptTurn = true;
        continue;
      }
      if (
        parsed.method === 'session/update'
        && record(parsed.params)
        && record(parsed.params.update)
      ) {
        const update = parsed.params.update;
        const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
        if (kind === 'user_message_chunk') {
          const content = record(update.content) ? update.content : {};
          const hasText = typeof content.text === 'string' && content.text.length > 0;
          if (hasText) {
            if (pendingPromptTurn) {
              pendingPromptTurn = false;
            } else {
              const currentThread = threads.find((t) => t.executionId === executionId);
              const messages = currentThread?.messages ?? [];
              const msgId = extractMessageId(update);
              const coalescesExisting = msgId
                ? messages.some((m) => m.role === 'user' && m.messageId === msgId)
                : (() => {
                    const last = messages[messages.length - 1];
                    return Boolean(
                      last
                        && last.role === 'user'
                        && !last.messageId
                        && last.turnIndex === turnIndex
                        && countCodepoints(last.text) < ACP_TEXT_LIMIT,
                    );
                  })();
              if (!coalescesExisting) {
                turnIndex += 1;
              }
            }
          }
        } else if (
          kind === 'agent_message_chunk'
          || kind === 'agent_thought_chunk'
          || kind === 'tool_call'
          || kind === 'tool_call_update'
        ) {
          pendingPromptTurn = false;
        }
      }
    }
    const event = deskEventFromAcpLine(line, executionId, turnIndex > 0 ? turnIndex : 0);
    if (event) {
      threads = applyAcpUpdate(threads, event, startMs + index * stepMs);
    }
  }
  return threads;
}
