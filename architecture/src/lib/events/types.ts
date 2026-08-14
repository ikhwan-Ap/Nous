import type { LifecycleEventEnvelope } from '../lifecycle/contracts.js';

export const HERMES_EVENT_PAYLOAD_MAX_BYTES = 10 * 1024;

export type HermesEventType =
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

export type HermesEventSource =
  | 'composer-dispatch'
  | 'task-swarm'
  | 'executor-pool'
  | 'worker'
  | 'browser-engine'
  | 'dashboard'
  | 'agent'
  | 'system';

export type HermesEventSubjectType =
  | 'composer_case'
  | 'executor_job'
  | 'browser_selection'
  | 'browser_task'
  | 'agent_task'
  | 'system';

export interface HermesEventInput<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  eventType: HermesEventType;
  source: HermesEventSource;
  payload: TPayload;
  subjectType?: HermesEventSubjectType;
  subjectId?: string;
  taskId?: string;
  sessionId?: string;
  createdAt?: Date;
}

export type PersistableHermesEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  | HermesEventInput<TPayload>
  | LifecycleEventEnvelope;

export interface StoredHermesEvent<TPayload = unknown> {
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
  | { ok: true; status: 'success'; eventId: string; event: PersistableHermesEvent }
  | { ok: true; status: 'deduped'; eventId: string }
  | { ok: false; status: 'degraded' | 'failed'; error: string };

export type PendingEventsResult =
  | { ok: true; events: StoredHermesEvent[] }
  | { ok: false; error: string };

export const HERMES_EVENT_TYPES: readonly HermesEventType[] = [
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

const HERMES_EVENT_TYPE_SET = new Set<string>(HERMES_EVENT_TYPES);

export function isHermesEventType(value: string): value is HermesEventType {
  return HERMES_EVENT_TYPE_SET.has(value);
}

export function isLifecycleEvent(event: PersistableHermesEvent): event is LifecycleEventEnvelope {
  return 'schemaVersion' in event || 'idempotencyKey' in event;
}
