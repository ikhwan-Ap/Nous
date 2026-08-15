import { createHash } from 'node:crypto';
import {
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';

export type ClaudeHookInput = {
  hook_event_name: string;
  session_id?: string;
  prompt_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  effort?: string;
  model?: string;
  source?: string;
  reason?: string;
  trigger?: string;
  tool_name?: string;
  tool_use_id?: string;
  duration_ms?: number;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  agent_id?: string;
  agent_type?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  [key: string]: unknown;
};

type AdapterOptions = {
  projectId: string;
  receivedAt: string;
  changedFile?: { path: string; digest: string };
};

const FILE_DIGEST_RE = /^[0-9a-f]{64}$/;

function validChangedFile(changedFile: AdapterOptions['changedFile']): changedFile is NonNullable<AdapterOptions['changedFile']> {
  if (!changedFile || !FILE_DIGEST_RE.test(changedFile.digest)) return false;
  const path = changedFile.path.replace(/\\/g, '/');
  return path.length > 0 && path.length <= 500 && !path.startsWith('/') && !/^[A-Za-z]:\//.test(path) && !path.split('/').includes('..');
}

export type ClaudeHookMapResult =
  | { status: 'mapped'; envelopes: LifecycleEventEnvelope[] }
  | { status: 'ignored' }
  | { status: 'failed'; error: string };

const supported = new Set(['SessionStart', 'PostToolUse', 'SubagentStop', 'Stop', 'PreCompact', 'SessionEnd']);

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function id(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value.slice(0, 160) : fallback;
}

function envelope(
  input: ClaudeHookInput,
  options: AdapterOptions,
  params: { type: string; hostIdentity: string; subjectType: string; subjectId: string; payload: Record<string, unknown> },
): LifecycleEventEnvelope {
  const sessionId = id(input.session_id, 'session-unavailable');
  const hostEventId = digest([input.hook_event_name, sessionId, params.hostIdentity]);
  const event: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: digest(['claude-code-hook', options.projectId, input.hook_event_name, sessionId, params.hostIdentity]),
    projectId: options.projectId,
    sessionId,
    taskId: null,
    runId: null,
    hostEventId,
    eventClass: 'RAW_EVENT',
    source: 'claude-code-hook',
    type: params.type,
    subject: { type: params.subjectType, id: id(params.subjectId, hostEventId) },
    generation: 0,
    trustLevel: 'high',
    causationId: null,
    correlationId: id(input.prompt_id, sessionId),
    occurredAt: options.receivedAt,
    receivedAt: options.receivedAt,
    payload: params.payload,
  };
  const validation = validateEventEnvelope(event);
  if (!validation.ok) throw new Error(validation.errors.map((item) => item.code).join(','));
  return event;
}

export function mapClaudeCodeHook(input: ClaudeHookInput, options: AdapterOptions): ClaudeHookMapResult {
  if (!supported.has(input.hook_event_name)) return { status: 'ignored' };
  if (!input.session_id) return { status: 'failed', error: 'missing_session_id' };
  try {
    switch (input.hook_event_name) {
      case 'SessionStart':
        return { status: 'mapped', envelopes: [envelope(input, options, {
          type: 'host:session:started',
          hostIdentity: id(input.source, 'startup'),
          subjectType: 'host_session',
          subjectId: input.session_id,
          payload: {
            source: id(input.source, 'unknown'),
            cwd: id(input.cwd, ''),
            ...(typeof input.model === 'string' && input.model
              ? { model: id(input.model, 'unknown') }
              : {}),
            ...(typeof input.permission_mode === 'string' ? { permissionMode: input.permission_mode } : {}),
          },
        })] };
      case 'PostToolUse': {
        if (!input.tool_use_id) return { status: 'failed', error: 'missing_tool_use_id' };
        if (!input.tool_name) return { status: 'failed', error: 'missing_tool_name' };
        if (options.changedFile && !validChangedFile(options.changedFile)) return { status: 'failed', error: 'invalid_changed_file' };
        const events = [envelope(input, options, {
          type: 'host:tool:completed',
          hostIdentity: input.tool_use_id,
          subjectType: 'tool_use',
          subjectId: input.tool_use_id,
          payload: {
            toolName: input.tool_name,
            outcome: 'success',
            ...(Number.isSafeInteger(input.duration_ms) && input.duration_ms! >= 0
              ? { durationMs: input.duration_ms }
              : {}),
          },
        })];
        if ((input.tool_name === 'Edit' || input.tool_name === 'Write') && options.changedFile) {
          events.push(envelope(input, options, {
            type: 'host:file:changed',
            hostIdentity: `${input.tool_use_id}:file`,
            subjectType: 'file',
            subjectId: digest([options.changedFile.path]),
            payload: { path: options.changedFile.path.slice(0, 500), digest: options.changedFile.digest },
          }));
        }
        return { status: 'mapped', envelopes: events };
      }
      case 'SubagentStop': {
        if (!input.agent_id) return { status: 'failed', error: 'missing_agent_id' };
        return { status: 'mapped', envelopes: [envelope(input, options, {
          type: 'host:agent:run:finished',
          hostIdentity: input.agent_id,
          subjectType: 'agent_run',
          subjectId: input.agent_id,
          payload: { agentType: id(input.agent_type, 'unknown'), outcome: 'finished' },
        })] };
      }
      case 'Stop':
        if (!input.prompt_id) return { status: 'failed', error: 'missing_prompt_id' };
        return { status: 'mapped', envelopes: [envelope(input, options, {
          type: 'host:turn:completed',
          hostIdentity: `${input.prompt_id}:${input.stop_hook_active === true ? 'continued' : 'completed'}`,
          subjectType: 'host_turn',
          subjectId: input.prompt_id,
          payload: { status: input.stop_hook_active === true ? 'continued' : 'completed' },
        })] };
      case 'PreCompact':
        if (!input.prompt_id) return { status: 'failed', error: 'missing_prompt_id' };
        return { status: 'mapped', envelopes: [envelope(input, options, {
          type: 'host:context:compacting',
          // ponytail: Claude exposes no compaction occurrence ID; same-trigger retries within one prompt dedupe.
          hostIdentity: `${input.prompt_id}:${id(input.trigger, 'unknown')}`,
          subjectType: 'host_context',
          subjectId: input.prompt_id,
          payload: { trigger: id(input.trigger, 'unknown') },
        })] };
      case 'SessionEnd':
        return { status: 'mapped', envelopes: [envelope(input, options, {
          type: 'host:session:ended',
          hostIdentity: id(input.reason, 'other'),
          subjectType: 'host_session',
          subjectId: input.session_id,
          payload: { reason: id(input.reason, 'other') },
        })] };
      default:
        return { status: 'ignored' };
    }
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}
