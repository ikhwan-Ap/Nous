import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';
import { browserStatus, clickElement, connectBrowser, navigateBrowser, readPageContent } from '../lib/browser/engine.js';
import { attachSelectionToTask, getLatestSelection, getLatestUnconsumedSelection, getSelectionById } from '../lib/browser/store.js';
import { createTask } from '../lib/browser-tasks/store.js';
import type { TaskPriority } from '../lib/browser-tasks/types.js';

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
    json(res, req, ctx, 500, { error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } });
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

function parseApproval(body: Record<string, unknown>): {
  approvalId: string; origin: string; action: 'navigate' | 'click' | 'fill' | 'evaluate'; expiresAt: string;
} | undefined {
  if (typeof body.approvalId !== 'string' || !body.approvalId) return undefined;
  if (typeof body.approvalOrigin !== 'string' || !body.approvalOrigin) return undefined;
  if (typeof body.approvalAction !== 'string') return undefined;
  if (typeof body.approvalExpiresAt !== 'string' || !body.approvalExpiresAt) return undefined;
  return {
    approvalId: body.approvalId as string,
    origin: body.approvalOrigin as string,
    action: body.approvalAction as 'navigate' | 'click' | 'fill' | 'evaluate',
    expiresAt: body.approvalExpiresAt as string,
  };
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
    if (req.method === 'GET' && pathname === '/api/browser/status') {
      json(res, req, ctx, 200, browserStatus());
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

    if (req.method === 'POST' && pathname === '/api/browser/navigate') {
      const body = await readBody(req, ctx);
      const ident = requireBrowserIdentity(body, res, req, ctx);
      if (!ident) return true;
      const targetUrl = String(body.url ?? '');
      if (!targetUrl) {
        json(res, req, ctx, 400, { error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'url is required' } });
        return true;
      }
      const result = await navigateBrowser(targetUrl, {
        sessionId: String(body.sessionId),
        targetId: String(body.targetId),
        approval: parseApproval(body),
      });
      json(res, req, ctx, result.ok ? 200 : 400, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/read') {
      const body = await readBody(req, ctx);
      const ident = requireBrowserIdentity(body, res, req, ctx);
      if (!ident) return true;
      const result = await readPageContent({
        sessionId: String(body.sessionId),
        targetId: String(body.targetId),
      });
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/select-mode') {
      const body = await readBody(req, ctx);
      const ident = requireBrowserIdentity(body, res, req, ctx);
      if (!ident) return true;
      const result = await clickElement('button[data-nous-select="true"]', {
        sessionId: String(body.sessionId),
        targetId: String(body.targetId),
        approval: parseApproval(body),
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
        ? await getSelectionById(id, ctx.databaseUrl)
        : consume
        ? await getLatestUnconsumedSelection(u.searchParams.get('sessionId') || 'dashboard-browser-view', ctx.databaseUrl)
        : await getLatestSelection(ctx.databaseUrl);
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/tasks') {
      const body = await readBody(req, ctx);
      const ident = requireBrowserIdentity(body, res, req, ctx);
      if (!ident) return true;
      const selectionId = String(body.selectionId ?? '');
      const instruction = String(body.instruction ?? '');
      const createdBy = String(body.createdBy ?? 'PM');
      const priority = String(body.priority ?? 'normal') as TaskPriority;
      if (!['low', 'normal', 'high'].includes(priority)) {
        json(res, req, ctx, 400, { error: { code: 'INVALID_PRIORITY', message: 'priority must be low, normal, or high' } });
        return true;
      }
      const selection = await getSelectionById(selectionId, ctx.databaseUrl);
      if (!selection.ok || !selection.selection) {
        json(res, req, ctx, 400, { error: selection.ok ? { code: 'BROWSER_SELECTION_NOT_FOUND', message: `Selection ${selectionId} not found` } : selection.error });
        return true;
      }
      const result = await createTask({ selectionId, instruction, createdBy, priority, projectSlug: ctx.projectSlug }, ctx.databaseUrl);
      if (result.ok) {
        const attached = await attachSelectionToTask(selectionId, result.task.id, ctx.databaseUrl);
        if (!attached.ok) {
          json(res, req, ctx, 500, { task: result.task, error: attached.error });
          return true;
        }
      }
      json(res, req, ctx, result.ok ? 200 : 400, result);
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
