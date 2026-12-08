import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';

export interface ControlRoomRouteContext {
  allowedOrigins: string[];
  nousRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  controlRoomHealth: (nousRoot: string, projectSlug: string, databaseUrl: string) => unknown;
  backupStatus: (nousRoot: string) => unknown;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ControlRoomRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

export async function routeControlRoom(req: IncomingMessage, res: ServerResponse, ctx: ControlRoomRouteContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && path === '/api/control-room/health') {
    try {
      json(req, res, ctx, 200, { ...(ctx.controlRoomHealth(ctx.nousRoot, ctx.activeProjectSlug, ctx.databaseUrl) as object), backup: ctx.backupStatus(ctx.nousRoot) });
    } catch {
      // Stable code only: a failed inspection is never reported as a healthy control room.
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'health_read_failed' });
    }
    return true;
  }

  return false;
}
