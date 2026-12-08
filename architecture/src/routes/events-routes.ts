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
export const MAX_SSE_CLIENTS = 32;
const MAX_REPLAY_BUFFER = 2_048;

const activeSseStreams = new Set<symbol>();

export function getActiveSseClientCount(): number {
  return activeSseStreams.size;
}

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

  if (activeSseStreams.size >= MAX_SSE_CLIENTS) {
    res.writeHead(503, corsHeaders(req, ctx.allowedOrigins, {
      'Content-Type': 'application/json',
      'Retry-After': '5',
    }));
    res.end(JSON.stringify({ error: { message: 'sse_client_limit_reached' } }));
    return true;
  }

  const streamToken = Symbol('sse-stream');
  activeSseStreams.add(streamToken);

  let closed = false;
  let buffering = false;
  const buffered: NousBusEvent[] = [];
  let maxReplayedId: bigint | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    buffered.length = 0;
    activeSseStreams.delete(streamToken);
    if (heartbeat !== null) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    nousBus.off('*', listener);
    req.off?.('close', cleanup);
    req.off?.('error', cleanup);
    res.off?.('close', cleanup);
    res.off?.('error', cleanup);
    if (!res.writableEnded && !res.destroyed) {
      try { res.end(); } catch { /* already closed */ }
    }
  };

  const safeWrite = (chunk: string): boolean => {
    if (closed || res.writableEnded || res.destroyed) {
      cleanup();
      return false;
    }
    try {
      res.write(chunk);
      return true;
    } catch {
      cleanup();
      return false;
    }
  };

  const deliverEvent = (event: NousBusEvent): boolean => safeWrite(
    formatSseEvent(
      event.id ?? null,
      event.eventType,
      event.source,
      event.subjectType ?? null,
      event.subjectId ?? null,
      event.payload as Record<string, unknown>,
      event.createdAt ?? new Date().toISOString(),
    ),
  );

  const listener = (event: NousBusEvent): void => {
    if (closed) return;
    if (!SSE_EVENT_TYPES.has(event.eventType)) return;
    if (!isBoundToProject(event.projectId, activeProjectSlug)) return;
    if (buffering) {
      if (buffered.length < MAX_REPLAY_BUFFER) buffered.push(event);
      return;
    }
    if (maxReplayedId !== null && typeof event.id === 'string' && /^\d+$/.test(event.id)) {
      const id = BigInt(event.id);
      if (id <= maxReplayedId) return;
      maxReplayedId = id;
    }
    deliverEvent(event);
  };

  if (req.destroyed || res.writableEnded || res.destroyed) {
    cleanup();
    return true;
  }

  try {
    res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }));
    res.flushHeaders?.();
  } catch {
    cleanup();
    return true;
  }

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on?.('close', cleanup);
  res.on?.('error', cleanup);

  const rawLastEventId = req.headers['last-event-id'];
  const lastEventId = Array.isArray(rawLastEventId) ? rawLastEventId[0] : rawLastEventId;
  const dbUrl = process.env.NOUS_DATABASE_URL || '';
  // The default reader needs a database URL; an injected reader supplies its
  // own source, so it must not be gated on the ambient environment.
  const canReplay = Boolean(lastEventId && /^\d+$/.test(lastEventId) && (dbUrl || ctx.readEventsAfterId));

  if (canReplay) {
    buffering = true;
    maxReplayedId = BigInt(lastEventId!);
  }

  // Attach in buffering mode *before* awaiting durable replay so events emitted
  // while the replay query is in flight are never missed.
  nousBus.onEvent('*', listener);

  if (canReplay) {
    const readEvents = ctx.readEventsAfterId ?? getEventsAfterId;
    try {
      const result = await readEvents(lastEventId!, {
        databaseUrl: dbUrl,
        limit: REPLAY_LIMIT,
        eventTypes: [...SSE_EVENT_TYPES],
      });
      if (closed) return true;
      if (result.ok) {
        const orderedReplay = [...result.events].sort((left, right) => {
          const leftNumeric = /^\d+$/.test(left.id);
          const rightNumeric = /^\d+$/.test(right.id);
          if (leftNumeric && rightNumeric) {
            const diff = BigInt(left.id) - BigInt(right.id);
            return diff < 0n ? -1 : diff > 0n ? 1 : 0;
          }
          return 0;
        });
        for (const evt of orderedReplay) {
          if (closed) return true;
          if (!SSE_EVENT_TYPES.has(evt.eventType)) continue;
          if (!isBoundToProject(evt.projectId, activeProjectSlug)) continue;
          const numericId = /^\d+$/.test(evt.id) ? BigInt(evt.id) : null;
          if (numericId !== null && numericId <= maxReplayedId!) continue;
          const wrote = safeWrite(formatSseEvent(
            evt.id,
            evt.eventType,
            evt.source,
            evt.subjectType,
            evt.subjectId,
            evt.payload as Record<string, unknown>,
            evt.createdAt,
          ));
          if (!wrote) return true;
          if (numericId !== null && numericId > maxReplayedId!) {
            maxReplayedId = numericId;
          }
        }
      }
    } catch { /* DB unavailable; skip replay */ }

    if (closed) return true;

    while (buffered.length > 0 && !closed) {
      const batch = buffered.splice(0, buffered.length);
      const byNumericId = new Map<bigint, NousBusEvent>();
      const unindexed: NousBusEvent[] = [];
      for (const evt of batch) {
        if (typeof evt.id === 'string' && /^\d+$/.test(evt.id)) {
          const id = BigInt(evt.id);
          if (id <= maxReplayedId!) continue;
          if (!byNumericId.has(id)) byNumericId.set(id, evt);
        } else {
          unindexed.push(evt);
        }
      }
      const orderedIds = [...byNumericId.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
      for (const id of orderedIds) {
        if (closed) return true;
        if (!deliverEvent(byNumericId.get(id)!)) return true;
        if (id > maxReplayedId!) maxReplayedId = id;
      }
      for (const evt of unindexed) {
        if (closed) return true;
        if (!deliverEvent(evt)) return true;
      }
    }

    buffering = false;
  }

  if (closed) return true;

  heartbeat = setInterval(() => {
    safeWrite(': heartbeat\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return true;
}
