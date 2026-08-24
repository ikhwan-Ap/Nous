/**
 * SSE events stream route.
 * GET /api/events/stream — Server-Sent Events live push for executor state.
 * Supports Last-Event-ID header for durable replay of missed events from DB.
 * Ephemeral transport; DB remains source of truth.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { nousBus, type NousBusEvent } from '../lib/events/bus.js';
import { enforcePayloadCap, redactPayload } from '../lib/events/redact.js';
import { getEventsAfterId } from '../lib/events/store.js';

export interface EventsRouteContext {
  allowedOrigins: string[];
  /**
   * Server-owned active project. The stream is bound to this and only this:
   * a caller cannot widen or redirect its scope via query or header.
   */
  activeProjectSlug: string | null;
  /** Injectable for tests; defaults to the durable event store. */
  readEventsAfterId?: typeof getEventsAfterId;
}

const SSE_EVENT_TYPES = new Set([
  'executor:queued',
  'executor:started',
  'executor:complete',
  'executor:failed',
]);

const HEARTBEAT_MS = 30_000;
const REPLAY_LIMIT = 200;

/**
 * An event is delivered only when it carries an explicit project binding that
 * matches the stream's server-owned scope. `projectId` is the only trustworthy
 * project field on the event contract; legacy `NousEventInput` broadcasts carry
 * none, so they fail closed rather than leaking across a project boundary.
 */
function isBoundToProject(projectId: string | null | undefined, activeProjectSlug: string): boolean {
  const bound = typeof projectId === 'string' ? projectId.trim() : '';
  return bound !== '' && bound === activeProjectSlug;
}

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

  // Bind the stream to the server-owned active project before anything is
  // written. Without a trusted scope we refuse the stream outright rather than
  // opening an unscoped firehose over every project's executor activity.
  const activeProjectSlug = ctx.activeProjectSlug?.trim() || '';
  if (!activeProjectSlug) {
    res.writeHead(503, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ error: { message: 'project_scope_unavailable' } }));
    return true;
  }

  res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }));

  const lastEventId = req.headers['last-event-id'] as string | undefined;
  let replayed = 0;

  if (lastEventId && /^\d+$/.test(lastEventId)) {
    const dbUrl = process.env.NOUS_DATABASE_URL || '';
    const readEvents = ctx.readEventsAfterId ?? getEventsAfterId;
    // The default reader needs a database URL; an injected reader supplies its
    // own source, so it must not be gated on the ambient environment.
    if (dbUrl || ctx.readEventsAfterId) {
      try {
        const result = await readEvents(lastEventId, {
          databaseUrl: dbUrl,
          limit: REPLAY_LIMIT,
          eventTypes: [...SSE_EVENT_TYPES],
        });
        if (result.ok) {
          for (const evt of result.events) {
            if (!isBoundToProject(evt.projectId, activeProjectSlug)) continue;
            res.write(formatSseEvent(evt.id, evt.eventType, evt.source, evt.subjectType, evt.subjectId, evt.payload as Record<string, unknown>, evt.createdAt));
            replayed++;
          }
        }
      } catch { /* DB unavailable; skip replay */ }
    }
  }

  const listener = (event: NousBusEvent): void => {
    if (!SSE_EVENT_TYPES.has(event.eventType)) return;
    if (!isBoundToProject(event.projectId, activeProjectSlug)) return;
    res.write(formatSseEvent(event.id ?? null, event.eventType, event.source, event.subjectType ?? null, event.subjectId ?? null, event.payload as Record<string, unknown>, event.createdAt ?? new Date().toISOString()));
  };

  nousBus.onEvent('*', listener);

  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); } catch { /* client gone */ }
  }, HEARTBEAT_MS);

  const cleanup = (): void => {
    clearInterval(heartbeat);
    nousBus.off('*', listener);
    try { res.end(); } catch { /* already closed */ }
  };

  req.on('close', cleanup);
  req.on('error', cleanup);

  return true;
}
