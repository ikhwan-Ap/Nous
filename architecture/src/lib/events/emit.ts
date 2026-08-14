import { hermesBus, type HermesBusEvent } from './bus.js';
import { appendHermesEvent } from './store.js';
import type { EventPersistResult, PersistableHermesEvent } from './types.js';

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export interface EmitOptions {
  databaseUrl?: string;
  ensureSchema?: boolean;
  broadcast?: boolean;
  client?: QueryClient;
}

export async function emitHermesEvent(
  event: PersistableHermesEvent,
  opts: EmitOptions = {},
): Promise<EventPersistResult> {
  const persistResult = await appendHermesEvent(event, {
    databaseUrl: opts.databaseUrl,
    ensureSchema: opts.ensureSchema,
    client: opts.client,
  });
  if (!persistResult.ok) return persistResult;
  if (persistResult.status === 'success' && opts.broadcast !== false) {
    hermesBus.broadcast({ ...persistResult.event, id: persistResult.eventId });
  }
  return persistResult;
}

export function onHermesEvent(
  eventType: string,
  listener: (event: HermesBusEvent) => void,
): () => void {
  return hermesBus.onEvent(eventType, listener);
}
