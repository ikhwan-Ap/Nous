import { EventEmitter } from 'node:events';
import type { PersistableNousEvent } from './types.js';
import { isLifecycleEvent, toTrustedProjectBinding } from './types.js';

export type NousBusEvent = {
  id?: string;
  eventType: string;
  source: string;
  subjectType?: string;
  subjectId?: string;
  taskId?: string;
  sessionId?: string;
  payload: Record<string, unknown>;
  createdAt?: string | Date;
  projectId?: string;
  runId?: string;
  hostEventId?: string;
  eventClass?: string;
  causationId?: string | null;
  correlationId?: string;
  generation?: number;
  trustLevel?: string;
  occurredAt?: string;
  receivedAt?: string;
};

type BroadcastInput = PersistableNousEvent & { id?: string };

/**
 * Returns the legacy event with only a trustworthy project binding left on it.
 *
 * The common case — no binding at all — returns the event untouched, so an
 * unbound broadcast keeps its exact original shape.
 */
function scrubLegacyProjectBinding(event: BroadcastInput): NousBusEvent {
  const raw = (event as { projectId?: unknown }).projectId;
  if (raw === undefined) return event as NousBusEvent;
  const trusted = toTrustedProjectBinding(raw);
  if (trusted !== undefined) return { ...event, projectId: trusted } as NousBusEvent;
  const { projectId: _dropped, ...rest } = event as BroadcastInput & { projectId?: unknown };
  return rest as NousBusEvent;
}

class NousEventBus extends EventEmitter {
  private static instance: NousEventBus | null = null;

  static getInstance(): NousEventBus {
    if (!this.instance) {
      this.instance = new NousEventBus();
      this.instance.setMaxListeners(100);
    }
    return this.instance;
  }

  broadcast(event: BroadcastInput): void {
    const normalized: NousBusEvent = isLifecycleEvent(event)
      ? {
          id: event.id,
          eventType: event.type,
          source: event.source,
          subjectType: event.subject.type,
          subjectId: event.subject.id,
          taskId: event.taskId ?? undefined,
          sessionId: event.sessionId,
          payload: event.payload,
          createdAt: event.receivedAt,
          projectId: event.projectId,
          runId: event.runId ?? undefined,
          hostEventId: event.hostEventId,
          eventClass: event.eventClass,
          causationId: event.causationId ?? null,
          correlationId: event.correlationId,
          generation: event.generation,
          trustLevel: event.trustLevel,
          occurredAt: event.occurredAt,
          receivedAt: event.receivedAt,
        }
      : // A legacy event's binding is re-validated here rather than forwarded as
        // given. `broadcast` is reachable from any producer, so this is the last
        // point where an unusable scope can be dropped before subscribers treat
        // it as a delivery decision. An unusable binding is deleted rather than
        // set to undefined, so an unbound event stays byte-identical to what the
        // producer passed and existing subscribers see no new key.
        scrubLegacyProjectBinding(event);
    this.emit(normalized.eventType, normalized);
    this.emit('*', normalized);
  }

  onEvent<T extends NousBusEvent>(
    eventType: string,
    listener: (event: T) => void,
  ): () => void {
    this.on(eventType, listener as (event: NousBusEvent) => void);
    return () => this.off(eventType, listener as (event: NousBusEvent) => void);
  }
}

export const nousBus = NousEventBus.getInstance();

export { NousEventBus };
