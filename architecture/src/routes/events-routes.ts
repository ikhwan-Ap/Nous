/**
 * SSE events stream route.
 * GET /api/events/stream — Server-Sent Events live push for composer/executor completion.
 * Supports Last-Event-ID header for durable replay of missed events from DB.
 * Ephemeral transport; DB remains source of truth.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { hermesBus, type HermesBusEvent } from '../lib/events/bus.js';
import { enforcePayloadCap, redactPayload } from '../lib/events/redact.js';
import { getEventsAfterId } from '../lib/events/store.js';

export interface EventsRouteContext {
  allowedOrigins: string[];
}

const SSE_EVENT_TYPES = new Set([
  'composer:started',
  'composer:complete',
  'executor:queued',
  'executor:started',
  'executor:complete',
  'executor:failed',
]);

const HEARTBEAT_MS = 30_000;
const REPLAY_LIMIT = 200;

function formatSseEvent(id: string | null, eventType: string, source: string, subjectType: string | null, subjectId: string | null, payload: Record<string, unknown>, createdAt: string | Date): string {
  const capped = enforcePayloadCap(redactPayload(payload));
  const data = JSON.stringify({
    eventType,
    source,
    subjectType,
    subjectId,
    payload: capped.ok ? capped.payload : { error: 'payload_exceeds_cap' },
    createdAt: createdAt instanceof Date ? createdAt.toISOString() : createdAt,
  });
  return (id ? `id: ${id}\n` : '') + `data: ${data}\n\n`;
}

export async function routeEvents(req: IncomingMessage, res: ServerResponse, ctx: EventsRouteContext): Promise<boolean> {
  const path = req.url || '';
  if (req.method !== 'GET' || !path.startsWith('/api/events/stream')) return false;

  res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }));

  const lastEventId = req.headers['last-event-id'] as string | undefined;
  let replayed = 0;

  if (lastEventId && /^\d+$/.test(lastEventId)) {
    const dbUrl = process.env.HERMES_DATABASE_URL || '';
    if (dbUrl) {
      try {
        const result = await getEventsAfterId(lastEventId, {
          databaseUrl: dbUrl,
          limit: REPLAY_LIMIT,
          eventTypes: [...SSE_EVENT_TYPES],
        });
        if (result.ok) {
          for (const evt of result.events) {
            res.write(formatSseEvent(evt.id, evt.eventType, evt.source, evt.subjectType, evt.subjectId, evt.payload as Record<string, unknown>, evt.createdAt));
            replayed++;
          }
        }
      } catch { /* DB unavailable; skip replay */ }
    }
  }

  const listener = (event: HermesBusEvent): void => {
    if (!SSE_EVENT_TYPES.has(event.eventType)) return;
    res.write(formatSseEvent(event.id ?? null, event.eventType, event.source, event.subjectType ?? null, event.subjectId ?? null, event.payload as Record<string, unknown>, event.createdAt ?? new Date().toISOString()));
  };

  hermesBus.onEvent('*', listener);

  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); } catch { /* client gone */ }
  }, HEARTBEAT_MS);

  const cleanup = (): void => {
    clearInterval(heartbeat);
    hermesBus.off('*', listener);
    try { res.end(); } catch { /* already closed */ }
  };

  req.on('close', cleanup);
  req.on('error', cleanup);

  return true;
}
