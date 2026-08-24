import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import {
  type HostControlService,
  validateHostControlEvent,
} from '../lib/integrations/host-control-adapter.js';

const HOST_CONTROL_PREFIX = '/api/host-control';

type HostControlRouteContext = {
  allowedOrigins: string[];
  maxBodyBytes: number;
  activeProjectId: string;
  activeSessionId: string;
  service: HostControlService;
};

function json(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HostControlRouteContext,
  status: number,
  payload: unknown,
): void {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  }));
  res.end(JSON.stringify(payload));
}

function identity(
  body: Record<string, unknown>,
  ctx: HostControlRouteContext,
): { projectId: string; sessionId: string; executionId: string } {
  return {
    // Project and session scope are server-owned. Request fields are compared
    // below but never select a scope for adapter resolution.
    projectId: ctx.activeProjectId,
    sessionId: ctx.activeSessionId,
    executionId: typeof body.executionId === 'string' ? body.executionId : '',
  };
}

function requestScopeError(
  body: Record<string, unknown>,
  ctx: HostControlRouteContext,
): 'project_mismatch' | 'session_mismatch' | null {
  if (body.projectId !== undefined && body.projectId !== ctx.activeProjectId) return 'project_mismatch';
  if (body.sessionId !== undefined && body.sessionId !== ctx.activeSessionId) return 'session_mismatch';
  return null;
}

function resultStatus(result: unknown): number {
  if (!result || typeof result !== 'object') return 500;
  const status = (result as Record<string, unknown>).status;
  if (status === 'rejected' && ['project_mismatch', 'session_mismatch'].includes(String((result as Record<string, unknown>).reason))) return 403;
  return 200;
}

export async function routeHostControl(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HostControlRouteContext,
): Promise<boolean> {
  const path = req.url || '';
  if (!path.startsWith(HOST_CONTROL_PREFIX)) return false;

  if (req.method === 'GET' && (path === `${HOST_CONTROL_PREFIX}/capabilities` || path.startsWith(`${HOST_CONTROL_PREFIX}/capabilities?`))) {
    json(req, res, ctx, 200, ctx.service.capabilities());
    return true;
  }

  const operation = path.slice(HOST_CONTROL_PREFIX.length);
  if (req.method !== 'POST' || !['/start', '/stop', '/input', '/resume', '/events'].includes(operation)) {
    return false;
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await readJson(req, ctx.maxBodyBytes);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      json(req, res, ctx, 400, { status: 'rejected', reason: 'invalid_request' });
      return true;
    }
    body = parsed as Record<string, unknown>;
  } catch {
    json(req, res, ctx, 400, { status: 'rejected', reason: 'invalid_request' });
    return true;
  }

  const scopeError = requestScopeError(body, ctx);
  if (scopeError) {
    json(req, res, ctx, 403, { status: 'rejected', reason: scopeError });
    return true;
  }

  const execution = identity(body, ctx);
  if (operation === '/start') {
    const result = await ctx.service.start(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/stop') {
    const result = await ctx.service.stop(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/input') {
    const result = await ctx.service.sendLiveInput({
      ...execution,
      input: typeof body.input === 'string' ? body.input : '',
    });
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/resume') {
    const result = await ctx.service.resume(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }

  const event = {
    projectId: ctx.activeProjectId,
    sessionId: ctx.activeSessionId,
    executionId: execution.executionId,
    type: body.type,
    occurredAt: body.occurredAt,
    data: body.data,
  };
  const validation = validateHostControlEvent(event);
  if (!validation.ok) {
    json(req, res, ctx, 400, validation);
    return true;
  }
  json(req, res, ctx, 200, ctx.service.ingestEvent(validation.event));
  return true;
}

export type { HostControlRouteContext };
