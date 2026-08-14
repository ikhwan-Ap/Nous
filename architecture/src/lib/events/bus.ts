import { EventEmitter } from 'node:events';
import type { PersistableHermesEvent } from './types.js';
import { isLifecycleEvent } from './types.js';

export type HermesBusEvent = {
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

type BroadcastInput = PersistableHermesEvent & { id?: string };

class HermesEventBus extends EventEmitter {
  private static instance: HermesEventBus | null = null;

  static getInstance(): HermesEventBus {
    if (!this.instance) {
      this.instance = new HermesEventBus();
      this.instance.setMaxListeners(100);
    }
    return this.instance;
  }

  broadcast(event: BroadcastInput): void {
    const normalized: HermesBusEvent = isLifecycleEvent(event)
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
      : event;
    this.emit(normalized.eventType, normalized);
    this.emit('*', normalized);
  }

  onEvent<T extends HermesBusEvent>(
    eventType: string,
    listener: (event: T) => void,
  ): () => void {
    this.on(eventType, listener as (event: HermesBusEvent) => void);
    return () => this.off(eventType, listener as (event: HermesBusEvent) => void);
  }
}

export const hermesBus = HermesEventBus.getInstance();

export { HermesEventBus };
