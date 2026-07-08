import { EventEmitter } from 'node:events';
import type { HermesEventInput } from './types.js';

export type HermesBusEvent = HermesEventInput & { id?: string };

class HermesEventBus extends EventEmitter {
  private static instance: HermesEventBus | null = null;

  static getInstance(): HermesEventBus {
    if (!this.instance) {
      this.instance = new HermesEventBus();
      this.instance.setMaxListeners(100);
    }
    return this.instance;
  }

  broadcast(event: HermesBusEvent): void {
    this.emit(event.eventType, event);
    this.emit('*', event);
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
