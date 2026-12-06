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

export type AcpActivityRouteContext = {
  maxBodyBytes: number;
  activeProjectId: string;
  activeSessionId: string;
  appendHostEvent?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  now?: () => string;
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
  return send(200, { ok: true, status: stored.status, eventType: mapped.envelope.type });
}
