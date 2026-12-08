/**
 * Durable facts from the ACP desk.
 *
 * The Rust host is the only caller. It already holds the native credential.
 * The body names an observation; project and session scope come from the
 * server, the same way the rest of host control does.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import type { EventPersistResult } from '../lib/events/types.js';
import type { LifecycleEventEnvelope } from '../lib/lifecycle/contracts.js';
import { ID_RE } from '../lib/lifecycle/contracts.js';
import { readJson } from '../lib/http/json.js';
import { mapAcpActivity } from '../lib/integrations/acp-activity.js';

export const ACP_ACTIVITY_PATH = '/api/host-control/acp-activity';

export type PostTurnTriggerOptions = {
  debounceMs?: number;
  run: () => Promise<void>;
  onError?: (err: unknown) => void;
};

export type PostTurnTrigger = {
  schedule: () => void;
  dispose: () => void;
  isRunning: () => boolean;
  pending: () => boolean;
};

/**
 * Debounced, single-flight trigger for post-turn projection work.
 *
 * Bursts within `debounceMs` coalesce into one run. A schedule arriving while
 * a run is already in flight never launches a concurrent run; instead it marks
 * a single trailing rerun once the active run settles. Errors are forwarded to
 * `onError` and never crash the caller.
 */
export function createDebouncedPostTurnTrigger(opts: PostTurnTriggerOptions): PostTurnTrigger {
  const debounceMs = Math.max(
    0,
    Math.min(
      typeof opts.debounceMs === 'number' && Number.isFinite(opts.debounceMs)
        ? Math.floor(opts.debounceMs)
        : 250,
      60_000,
    ),
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let rerunRequested = false;
  let disposed = false;

  const armTimer = () => {
    if (disposed) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(execute, debounceMs);
    timer.unref?.();
  };

  const execute = () => {
    timer = null;
    if (disposed) return;
    if (inFlight) {
      rerunRequested = true;
      return;
    }
    inFlight = true;
    rerunRequested = false;
    void Promise.resolve()
      .then(() => opts.run())
      .catch((err) => {
        try {
          opts.onError?.(err);
        } catch {
          // Never allow an error logger to crash the server process.
        }
      })
      .finally(() => {
        inFlight = false;
        if (!disposed && rerunRequested) {
          rerunRequested = false;
          armTimer();
        }
      });
  };

  return {
    schedule() {
      if (disposed) return;
      if (inFlight) {
        rerunRequested = true;
        return;
      }
      armTimer();
    },
    dispose() {
      disposed = true;
      rerunRequested = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isRunning: () => inFlight,
    pending: () => timer !== null || rerunRequested,
  };
}

export type AcpActivityRouteContext = {
  maxBodyBytes: number;
  activeProjectId: string;
  activeSessionId: string;
  appendHostEvent?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  now?: () => string;
  onTurnCompleted?: (event: LifecycleEventEnvelope) => void;
};

function isPath(url: string): boolean {
  const [route] = url.split('?', 1);
  return route === ACP_ACTIVITY_PATH;
}

export async function routeAcpActivity(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AcpActivityRouteContext,
): Promise<boolean> {
  if (!isPath(req.url ?? '')) return false;

  const send = (status: number, body: Record<string, unknown>) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(text)),
      'Cache-Control': 'no-store',
    });
    res.end(text);
    return true;
  };

  if (req.method !== 'POST') return send(405, { ok: false, reason: 'unsupported_operation' });
  if (!ID_RE.test(ctx.activeProjectId) || !ID_RE.test(ctx.activeSessionId) || !ctx.appendHostEvent) {
    return send(503, { ok: false, reason: 'authority_unavailable' });
  }

  let body: unknown;
  try {
    body = await readJson(req, Math.min(ctx.maxBodyBytes, 8_192));
  } catch {
    return send(400, { ok: false, reason: 'invalid_activity' });
  }

  const mapped = mapAcpActivity(body, {
    projectId: ctx.activeProjectId,
    sessionId: ctx.activeSessionId,
    receivedAt: ctx.now?.() ?? new Date().toISOString(),
  });
  if (!mapped.ok) return send(400, { ok: false, reason: mapped.reason });

  let stored: EventPersistResult;
  try {
    stored = await ctx.appendHostEvent(mapped.envelope);
  } catch {
    return send(503, { ok: false, reason: 'append_failed' });
  }
  if (!stored.ok) return send(503, { ok: false, reason: 'append_failed' });
  if (mapped.envelope.type === 'host:turn:completed' && ctx.onTurnCompleted) {
    try {
      ctx.onTurnCompleted(mapped.envelope);
    } catch {
      // Post-turn trigger failures must never break activity ingestion.
    }
  }
  return send(200, { ok: true, status: stored.status, eventType: mapped.envelope.type });
}
