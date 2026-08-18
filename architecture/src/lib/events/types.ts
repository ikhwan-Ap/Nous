import type { LifecycleEventEnvelope } from '../lifecycle/contracts.js';

export const NOUS_EVENT_PAYLOAD_MAX_BYTES = 10 * 1024;

export type NousEventType =
  | 'composer:started'
  | 'composer:role:complete'
  | 'composer:complete'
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
  | 'composer-dispatch'
  | 'task-swarm'
  | 'executor-pool'
  | 'worker'
  | 'browser-engine'
  | 'dashboard'
  | 'agent'
  | 'system';

export type NousEventSubjectType =
  | 'composer_case'
  | 'executor_job'
  | 'browser_selection'
  | 'browser_task'
  | 'agent_task'
  | 'system';

export interface NousEventInput<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  eventType: NousEventType;
  source: NousEventSource;
  payload: TPayload;
  subjectType?: NousEventSubjectType;
  subjectId?: string;
  taskId?: string;
  sessionId?: string;
  createdAt?: Date;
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
  'composer:started',
  'composer:role:complete',
  'composer:complete',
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
