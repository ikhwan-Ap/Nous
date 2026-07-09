/**
 * SSE events stream route.
 * GET /api/events/stream — Server-Sent Events live push for composer/executor completion.
 * Ephemeral transport; DB remains source of truth.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { hermesBus, type HermesBusEvent } from '../lib/events/bus.js';
import { enforcePayloadCap, redactPayload } from '../lib/events/redact.js';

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

export async function routeEvents(req: IncomingMessage, res: ServerResponse, ctx: EventsRouteContext): Promise<boolean> {
  const path = req.url || '';
  if (req.method !== 'GET' || !path.startsWith('/api/events/stream')) return false;

  res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }));

  const listener = (event: HermesBusEvent): void => {
    if (!SSE_EVENT_TYPES.has(event.eventType)) return;
    const capped = enforcePayloadCap(redactPayload(event.payload as Record<string, unknown>));
    const data = JSON.stringify({
      eventType: event.eventType,
      source: event.source,
      subjectType: event.subjectType ?? null,
      subjectId: event.subjectId ?? null,
      payload: capped.ok ? capped.payload : { error: 'payload_exceeds_cap' },
      createdAt: event.createdAt ?? new Date(),
    });
    res.write(`data: ${data}\n\n`);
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
