import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';
import { browserStatus, connectBrowser, disconnectBrowser, readPageContent } from '../lib/browser/engine.js';
import { getLatestSelection, getLatestUnconsumedSelection, getSelectionById } from '../lib/browser/store.js';

export interface BrowserRouteContext {
  allowedOrigins: string[];
  databaseUrl: string;
  nousRoot: string;
  projectSlug: string;
  maxBodyBytes: number;
}

function json(res: ServerResponse, req: IncomingMessage, ctx: BrowserRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function sendHttpError(res: ServerResponse, req: IncomingMessage, ctx: BrowserRouteContext, err: unknown) {
  if (err instanceof HttpError) {
    json(res, req, ctx, err.status, { error: { code: 'HTTP_ERROR', message: err.message } });
  } else {
    json(res, req, ctx, 500, { error: { code: 'INTERNAL', message: 'internal error' } });
  }
}

function requireBrowserIdentity(body: Record<string, unknown>, res: ServerResponse, req: IncomingMessage, ctx: BrowserRouteContext): string | null {
  const sid = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null;
  const tid = typeof body.targetId === 'string' && body.targetId.trim() ? body.targetId.trim() : null;
  if (!sid || !tid) {
    json(res, req, ctx, 400, { error: { code: 'SESSION_INVALID_ARGUMENT', message: 'sessionId and targetId are required for browser mutations' } });
    return null;
  }
  return `${sid}::${tid}`;
}

function hasLegacyConnectArgs(body: Record<string, unknown>): string | null {
  const legacy = ['host', 'port', 'wsEndpoint', 'controlledMarker'].filter(k => body[k] !== undefined);
  return legacy.length ? legacy.join(', ') : null;
}

async function readBody(req: IncomingMessage, ctx: BrowserRouteContext): Promise<Record<string, unknown>> {
  return (await readJson(req, ctx.maxBodyBytes)) as Record<string, unknown>;
}

export async function routeBrowser(req: IncomingMessage, res: ServerResponse, ctx: BrowserRouteContext): Promise<boolean> {
  const url = req.url || '';
  const pathname = url.split('?')[0];
  if (!pathname.startsWith('/api/browser')) return false;

  try {
    if (req.method === 'POST' && ['/api/browser/navigate', '/api/browser/select-mode', '/api/browser/tasks'].includes(pathname)) {
      json(res, req, ctx, 403, { error: { code: 'MUTATION_APPROVAL_UNAVAILABLE', message: 'Server-owned mutation approval is unavailable' } });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/browser/status') {
      json(res, req, ctx, 200, browserStatus(ctx.projectSlug));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/connect') {
      const body = await readBody(req, ctx);
      const legacy = hasLegacyConnectArgs(body);
      if (legacy) {
        json(res, req, ctx, 400, { error: { code: 'BROWSER_INVALID_ARGUMENT', message: `legacy attach arguments rejected: ${legacy}` } });
        return true;
      }
      const result = await connectBrowser({ nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug });
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/disconnect') {
      const body = await readBody(req, ctx);
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        json(res, req, ctx, 400, { error: { code: 'SESSION_INVALID_ARGUMENT', message: 'sessionId is required for disconnect' } });
        return true;
      }
      const result = await disconnectBrowser({ sessionId, projectSlug: ctx.projectSlug });
      json(res, req, ctx, result.ok ? 200 : (result.error.code === 'SESSION_NOT_FOUND' ? 404 : 400), result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/read') {
      const body = await readBody(req, ctx);
      const ident = requireBrowserIdentity(body, res, req, ctx);
      if (!ident) return true;
      const result = await readPageContent({
        sessionId: String(body.sessionId),
        targetId: String(body.targetId),
        projectSlug: ctx.projectSlug,
      });
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/screenshot') {
      json(res, req, ctx, 410, { error: { code: 'FEATURE_REMOVED', message: 'Screenshot durable write removed. Use /api/browser/read for digest-based evidence.' } });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/browser/selection') {
      const u = new URL(url, 'http://x');
      const id = u.searchParams.get('id');
      const consume = u.searchParams.get('consume') === 'true';
      const result = id
        ? await getSelectionById(id, ctx.projectSlug, ctx.databaseUrl)
        : consume
        ? await getLatestUnconsumedSelection(u.searchParams.get('sessionId') || 'dashboard-browser-view', ctx.projectSlug, ctx.databaseUrl)
        : await getLatestSelection(ctx.projectSlug, ctx.databaseUrl);
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    // Evidence file serving removed — use digest-only evidence
    if (req.method === 'GET' && pathname.startsWith('/api/browser/evidence/')) {
      json(res, req, ctx, 410, { error: { code: 'FEATURE_REMOVED', message: 'Raw evidence file serving removed. Use digest-only evidence.' } });
      return true;
    }
  } catch (err) {
    sendHttpError(res, req, ctx, err);
    return true;
  }

  return false;
}
