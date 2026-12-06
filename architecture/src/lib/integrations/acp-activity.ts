/**
 * Map one ACP desk observation into a lifecycle event.
 *
 * The desktop host owns the agent process and the live transcript. What reaches
 * PostgreSQL is a bounded fact: which execution, which kind of activity, a
 * short label, and a digest. Message text, prompts, and tool output stay in
 * the window. They are not fields on this envelope.
 */
import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';

export const ACP_ACTIVITY_CONTRACT = 'acp_activity/v1' as const;

export const ACP_ACTIVITIES = [
  'session_started',
  'session_resumed',
  'tool_completed',
  'file_changed',
  'plan_updated',
  'turn_completed',
  'turn_cancelled',
] as const;
export type AcpActivityKind = (typeof ACP_ACTIVITIES)[number];

export const ACP_HARNESSES = ['grok-build', 'cursor-agent', 'agy'] as const;
export type AcpHarnessName = (typeof ACP_HARNESSES)[number];

const STATUSES = new Set(['pending', 'started', 'running', 'waiting', 'completed', 'done', 'cancelled', 'failed', 'active']);
const OUTCOMES = new Set(['succeeded', 'failed', 'cancelled', 'blocked']);
const KEYS = new Set([
  'executionId', 'activity', 'observationId', 'harness', 'label',
  'toolName', 'outcome', 'status', 'path', 'stepCount', 'byteCount',
]);

export type AcpActivityScope = {
  projectId: string;
  sessionId: string;
  receivedAt: string;
};

export type AcpActivityMapResult =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; reason: 'invalid_activity' };

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function shortToken(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function relativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.replace(/\\/g, '/').trim();
  if (!path || path.length > 240 || path.startsWith('/') || /^[A-Za-z]:\//.test(path)) return null;
  if (path.split('/').includes('..') || path.split('/').includes('')) return null;
  return path;
}

function eventType(activity: AcpActivityKind): string {
  switch (activity) {
    case 'session_started': return 'host:session:started';
    case 'session_resumed': return 'host:session:resumed';
    case 'tool_completed': return 'host:tool:completed';
    case 'file_changed': return 'host:file:changed';
    case 'plan_updated': return 'host:plan:updated';
    case 'turn_completed': return 'host:turn:completed';
    case 'turn_cancelled': return 'host:turn:cancelled';
  }
}

/**
 * Fail closed. An unknown field is a refusal, not something to drop, so the
 * host cannot believe a transcript key was stored when it was discarded.
 */
export function mapAcpActivity(input: unknown, scope: AcpActivityScope): AcpActivityMapResult {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_activity' };
  if (!ID_RE.test(scope.projectId) || !ID_RE.test(scope.sessionId)) return { ok: false, reason: 'invalid_activity' };
  const keys = Object.keys(input);
  if (keys.some((key) => !KEYS.has(key))) return { ok: false, reason: 'invalid_activity' };

  const executionId = input.executionId;
  const observationId = input.observationId;
  const activity = input.activity;
  const harness = input.harness;
  const label = shortToken(input.label, 60);
  if (typeof executionId !== 'string' || !ID_RE.test(executionId)) return { ok: false, reason: 'invalid_activity' };
  if (typeof observationId !== 'string' || !ID_RE.test(observationId)) return { ok: false, reason: 'invalid_activity' };
  if (typeof activity !== 'string' || !(ACP_ACTIVITIES as readonly string[]).includes(activity)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  if (typeof harness !== 'string' || !(ACP_HARNESSES as readonly string[]).includes(harness)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  if (!label) return { ok: false, reason: 'invalid_activity' };

  const toolName = input.toolName === undefined ? undefined : shortToken(input.toolName, 40);
  if (input.toolName !== undefined && !toolName) return { ok: false, reason: 'invalid_activity' };
  if (activity === 'tool_completed' && !toolName) return { ok: false, reason: 'invalid_activity' };

  const path = input.path === undefined ? undefined : relativePath(input.path);
  if (input.path !== undefined && !path) return { ok: false, reason: 'invalid_activity' };
  if (activity === 'file_changed' && !path) return { ok: false, reason: 'invalid_activity' };

  const status = input.status === undefined ? undefined : shortToken(input.status, 20)?.toLowerCase();
  if (input.status !== undefined && (!status || !STATUSES.has(status))) return { ok: false, reason: 'invalid_activity' };
  const outcome = input.outcome === undefined ? undefined : shortToken(input.outcome, 20)?.toLowerCase();
  if (input.outcome !== undefined && (!outcome || !OUTCOMES.has(outcome))) return { ok: false, reason: 'invalid_activity' };

  const stepCount = input.stepCount;
  if (stepCount !== undefined && (!Number.isSafeInteger(stepCount) || Number(stepCount) < 0 || Number(stepCount) > 64)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const byteCount = input.byteCount;
  if (byteCount !== undefined && (!Number.isSafeInteger(byteCount) || Number(byteCount) < 0 || Number(byteCount) > 1_000_000)) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const kind = activity as AcpActivityKind;
  const observationDigest = digest([observationId, kind, path ?? '']);
  const payload: Record<string, unknown> = {
    label,
    harness,
    digest: observationDigest,
    ...(status ? { status } : {}),
    ...(outcome ? { outcome } : {}),
    ...(toolName ? { toolName } : {}),
    ...(path ? { path } : {}),
    ...(stepCount !== undefined ? { stepCount } : {}),
    ...(byteCount !== undefined ? { byteCount } : {}),
  };
  if (containsBareSecret(JSON.stringify(payload))) return { ok: false, reason: 'invalid_activity' };

  const hostEventId = digest([scope.projectId, kind, observationId]);
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: hostEventId,
    projectId: scope.projectId,
    sessionId: scope.sessionId,
    taskId: null,
    runId: null,
    hostEventId,
    eventClass: 'RAW_EVENT',
    source: 'acp-host',
    type: eventType(kind),
    subject: { type: 'host_execution', id: executionId },
    generation: 0,
    trustLevel: 'medium',
    causationId: null,
    correlationId: executionId,
    occurredAt: scope.receivedAt,
    receivedAt: scope.receivedAt,
    payload,
  };
  if (!validateEventEnvelope(envelope).ok) return { ok: false, reason: 'invalid_activity' };
  return { ok: true, envelope };
}
