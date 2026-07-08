import { hermesBus, type HermesBusEvent } from '../bus.js';
import { enforcePayloadCap, redactPayload } from '../redact.js';

export interface AggregatorNotification {
  id: string | null;
  eventType: HermesBusEvent['eventType'];
  source: HermesBusEvent['source'];
  subjectType: HermesBusEvent['subjectType'] | null;
  subjectId: string | null;
  taskId: string | null;
  sessionId: string | null;
  payload: Record<string, unknown>;
  queuedAt: string;
}

const DEFAULT_MAX_NOTIFICATIONS = 100;
const NOTIFICATION_EVENTS = new Set(['composer:complete', 'executor:complete', 'executor:failed']);

let initialized = false;
let maxNotifications = DEFAULT_MAX_NOTIFICATIONS;
let pendingNotifications: AggregatorNotification[] = [];

function toNotification(event: HermesBusEvent): AggregatorNotification {
  const capped = enforcePayloadCap(redactPayload(event.payload as Record<string, unknown>));
  return {
    id: event.id ?? null,
    eventType: event.eventType,
    source: event.source,
    subjectType: event.subjectType ?? null,
    subjectId: event.subjectId ?? null,
    taskId: event.taskId ?? null,
    sessionId: event.sessionId ?? null,
    payload: capped.ok ? capped.payload : { error: 'payload_exceeds_cap' },
    queuedAt: new Date().toISOString(),
  };
}

function enqueueNotification(event: HermesBusEvent): void {
  pendingNotifications.push(toNotification(event));
  if (pendingNotifications.length > maxNotifications) {
    pendingNotifications = pendingNotifications.slice(-maxNotifications);
  }
}

export function initAggregatorQueue(opts: { maxNotifications?: number } = {}): () => void {
  if (initialized) return () => undefined;
  initialized = true;
  maxNotifications = Math.max(1, Math.min(opts.maxNotifications ?? DEFAULT_MAX_NOTIFICATIONS, 500));

  const listener = (event: HermesBusEvent): void => {
    if (NOTIFICATION_EVENTS.has(event.eventType)) enqueueNotification(event);
  };

  hermesBus.onEvent('*', listener);
  return () => {
    hermesBus.off('*', listener);
    pendingNotifications = [];
    initialized = false;
    maxNotifications = DEFAULT_MAX_NOTIFICATIONS;
  };
}

export function getPendingNotifications(opts: { limit?: number; clear?: boolean } = {}): { notifications: AggregatorNotification[]; remaining: number } {
  const limit = Math.max(1, Math.min(opts.limit ?? (pendingNotifications.length || DEFAULT_MAX_NOTIFICATIONS), 500));
  const notifications = pendingNotifications.slice(0, limit);
  const remaining = Math.max(0, pendingNotifications.length - notifications.length);
  if (opts.clear !== false && notifications.length > 0) {
    pendingNotifications = pendingNotifications.slice(notifications.length);
  }
  return { notifications, remaining };
}

export function clearPendingNotifications(): void {
  pendingNotifications = [];
}
