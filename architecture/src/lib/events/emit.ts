import { nousBus, type NousBusEvent } from './bus.js';
import { appendNousEvent } from './store.js';
import type { EventPersistResult, PersistableNousEvent } from './types.js';

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export interface EmitOptions {
  databaseUrl?: string;
  ensureSchema?: boolean;
  broadcast?: boolean;
  client?: QueryClient;
}

export async function emitNousEvent(
  event: PersistableNousEvent,
  opts: EmitOptions = {},
): Promise<EventPersistResult> {
  const persistResult = await appendNousEvent(event, {
    databaseUrl: opts.databaseUrl,
    ensureSchema: opts.ensureSchema,
    client: opts.client,
  });
  if (!persistResult.ok) return persistResult;
  if (persistResult.status === 'success' && opts.broadcast !== false) {
    nousBus.broadcast({ ...persistResult.event, id: persistResult.eventId });
  }
  return persistResult;
}

export function onNousEvent(
  eventType: string,
  listener: (event: NousBusEvent) => void,
): () => void {
  return nousBus.onEvent(eventType, listener);
}
