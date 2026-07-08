import { hermesBus } from './bus.js';
import { appendHermesEvent } from './store.js';
import type { HermesEventInput, EventPersistResult } from './types.js';

export interface EmitOptions {
  databaseUrl?: string;
  ensureSchema?: boolean;
  broadcast?: boolean;
}

export async function emitHermesEvent<TPayload extends Record<string, unknown>>(
  event: HermesEventInput<TPayload>,
  opts: EmitOptions = {},
): Promise<EventPersistResult> {
  const persistResult = await appendHermesEvent(event, { databaseUrl: opts.databaseUrl, ensureSchema: opts.ensureSchema });
  if (!persistResult.ok) return persistResult;
  if (opts.broadcast !== false) {
    hermesBus.broadcast({ ...persistResult.event, id: persistResult.eventId });
  }
  return persistResult;
}

export function onHermesEvent(
  eventType: string,
  listener: (event: HermesEventInput & { id?: string }) => void,
): () => void {
  return hermesBus.onEvent(eventType, listener);
}
