import type { LifecycleEventEnvelope } from '../lifecycle/contracts.js';

export const NOUS_EVENT_PAYLOAD_MAX_BYTES = 10 * 1024;

export type NousEventType =
  | 'executor:queued'
  | 'executor:started'
  | 'executor:complete'
  | 'executor:failed'
  | 'browser:selection:created'
  | 'browser:task:created'
  | 'agent:task:claimed'
  | 'agent:activity'
  | 'agent:task:done'
  | 'agent:task:problem'
  | 'agent:task:blocked';

export type NousEventSource =
  | 'executor-pool'
  | 'worker'
  | 'browser-engine'
  | 'dashboard'
  | 'agent'
  | 'system';

export type NousEventSubjectType =
  | 'executor_job'
  | 'browser_selection'
  | 'browser_task'
  | 'agent_task'
  | 'system';

/**
 * Project identity as it is stamped on `nous_events.project_id` and compared by
 * the SSE route: the registered project *slug*, not the `projects.id` UUID.
 * Same shape the lifecycle lane validates against (contracts `ID_RE`).
 */
const PROJECT_BINDING_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Narrows an untrusted value to a usable project binding, or `undefined`.
 *
 * A binding that does not survive this check is dropped rather than repaired:
 * an event with no scope is invisible, which is the safe failure, whereas a
 * half-trusted scope would be delivered to a project that never owned it.
 */
export function toTrustedProjectBinding(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return PROJECT_BINDING_RE.test(trimmed) ? trimmed : undefined;
}

export interface NousEventInput<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  eventType: NousEventType;
  source: NousEventSource;
  payload: TPayload;
  subjectType?: NousEventSubjectType;
  subjectId?: string;
  taskId?: string;
  sessionId?: string;
  createdAt?: Date;
  /**
   * Server-owned project scope. Producers must derive this from a trusted
   * record (a stored row, an owned session) — never from request input, which
   * would let a caller choose its own audience. Absent means "not deliverable
   * to any project stream", which is the intended fail-closed default.
   */
  projectId?: string;
}

export type PersistableNousEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  | NousEventInput<TPayload>
  | LifecycleEventEnvelope;

export interface StoredNousEvent<TPayload = unknown> {
  id: string;
  eventType: string;
  source: string;
  subjectType: string | null;
  subjectId: string | null;
  taskId: string | null;
  sessionId: string | null;
  payload: TPayload;
  createdAt: string;
  consumedAt: string | null;
  idempotencyKey: string | null;
  hostEventId: string | null;
  projectId: string | null;
  runId: string | null;
  eventClass: string | null;
  causationId: string | null;
  correlationId: string | null;
  generation: number;
  trustLevel: string | null;
  receivedAt: string | null;
}

export type EventPersistResult =
  | { ok: true; status: 'success'; eventId: string; event: PersistableNousEvent }
  | { ok: true; status: 'deduped'; eventId: string }
  | { ok: false; status: 'degraded' | 'failed'; error: string };

export type PendingEventsResult =
  | { ok: true; events: StoredNousEvent[] }
  | { ok: false; error: string };

export const NOUS_EVENT_TYPES: readonly NousEventType[] = [
  'executor:queued',
  'executor:started',
  'executor:complete',
  'executor:failed',
  'browser:selection:created',
  'browser:task:created',
  'agent:task:claimed',
  'agent:activity',
  'agent:task:done',
  'agent:task:problem',
  'agent:task:blocked',
];

const NOUS_EVENT_TYPE_SET = new Set<string>(NOUS_EVENT_TYPES);

export function isNousEventType(value: string): value is NousEventType {
  return NOUS_EVENT_TYPE_SET.has(value);
}

export function isLifecycleEvent(event: PersistableNousEvent): event is LifecycleEventEnvelope {
  return 'schemaVersion' in event || 'idempotencyKey' in event;
}
