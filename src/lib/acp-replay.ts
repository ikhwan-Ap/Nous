/**
 * Replay recorded ACP notifications into the desk's live state.
 *
 * This is the same reduction the window applies to `nous://acp` events. The
 * Rust host emits that shape from `session/update` and `session/request_permission`.
 * A fixture can prove the timeline before a signed-in CLI is available.
 */
import { applyAcpUpdate, type AgentThread } from './acp-desk';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Turn one ACP JSON-RPC line into the desk event, or null when it is not activity. */
export function deskEventFromAcpLine(line: string, executionId: string): Record<string, unknown> | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (!record(message) || typeof message.method !== 'string') return null;
  if (message.method === 'session/request_permission') {
    const params = record(message.params) ? message.params : {};
    const tool = record(params.toolCall) ? params.toolCall : {};
    return {
      executionId,
      kind: 'permission',
      title: text(tool.title ?? params.title, 80) || 'Permission',
      decision: 'pending',
      status: 'running',
    };
  }
  if (message.method !== 'session/update' || !record(message.params) || !record(message.params.update)) {
    return null;
  }
  const update = message.params.update;
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const content = record(update.content) ? update.content : {};
    return {
      executionId,
      kind: 'message',
      role: kind === 'agent_thought_chunk' ? 'thought' : 'agent',
      text: text(content.text, 8_000),
      status: 'running',
    };
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const location = Array.isArray(update.locations) && record(update.locations[0])
      ? update.locations[0].path
      : undefined;
    const raw = record(update.rawInput) ? update.rawInput : {};
    const target = text(location ?? raw.path ?? raw.command, 120);
    return {
      executionId,
      kind: 'tool',
      toolId: text(update.toolCallId, 80) || 'tool',
      toolName: text(update.kind ?? update.title, 40) || 'tool',
      title: text(update.title, 80) || 'tool',
      status: text(update.status, 20) || 'running',
      target,
      path: typeof location === 'string' && !location.startsWith('/') ? location : undefined,
    };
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

/** Fold a transcript into the threads the desk would show. */
export function replayAcpTranscript(lines: readonly string[], executionId: string): AgentThread[] {
  return lines.reduce<AgentThread[]>((threads, line) => {
    const event = deskEventFromAcpLine(line, executionId);
    return event ? applyAcpUpdate(threads, event) : threads;
  }, []);
}
