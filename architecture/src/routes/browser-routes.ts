import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, createReadStream, statSync } from 'fs';
import { resolve, extname } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';
import { browserStatus, clickElement, connectBrowser, navigateBrowser, readPageContent, takeScreenshot } from '../lib/browser/engine.js';
import { attachSelectionToTask, getLatestSelection, getLatestUnconsumedSelection, getSelectionById } from '../lib/browser/store.js';
import { createTask } from '../lib/browser-tasks/store.js';
import type { TaskPriority } from '../lib/browser-tasks/types.js';

export interface BrowserRouteContext {
  allowedOrigins: string[];
  databaseUrl: string;
  hermesRoot: string;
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

function requirePmApproved(body: Record<string, unknown>, res: ServerResponse, req: IncomingMessage, ctx: BrowserRouteContext): boolean {
  if (body.pmApproved === true) return true;
  json(res, req, ctx, 403, { error: { code: 'PM_APPROVAL_REQUIRED', message: 'pmApproved must be true for browser mutations' } });
  return false;
}

function isLocalCdpTarget(host: string, wsEndpoint?: string): boolean {
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (wsEndpoint) {
    try {
      return localHosts.has(new URL(wsEndpoint).hostname);
    } catch {
      return false;
    }
  }
  return localHosts.has(host);
}

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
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
      if (!requirePmApproved(body, res, req, ctx)) return true;
      const host = typeof body.host === 'string' ? body.host : '127.0.0.1';
      const wsEndpoint = typeof body.wsEndpoint === 'string' ? body.wsEndpoint : undefined;
      const port = body.port === undefined ? 9222 : body.port;
      if (!isLocalCdpTarget(host, wsEndpoint)) {
        json(res, req, ctx, 400, { error: { code: 'BROWSER_CDP_TARGET_BLOCKED', message: 'Only localhost Chrome CDP targets are allowed' } });
        return true;
      }
      if (!isValidPort(port)) {
        json(res, req, ctx, 400, { error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'port must be an integer from 1 to 65535' } });
        return true;
      }
      const result = await connectBrowser({
        host,
        port,
        wsEndpoint,
        hermesRoot: ctx.hermesRoot,
        projectSlug: ctx.projectSlug,
      });
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/navigate') {
      const body = await readBody(req, ctx);
      if (!requirePmApproved(body, res, req, ctx)) return true;
      const targetUrl = String(body.url ?? '');
      if (!targetUrl) {
        json(res, req, ctx, 400, { error: { code: 'BROWSER_INVALID_ARGUMENT', message: 'url is required' } });
        return true;
      }
      const result = await navigateBrowser(targetUrl);
      json(res, req, ctx, result.ok ? 200 : 400, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/read') {
      const result = await readPageContent();
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/select-mode') {
      const body = await readBody(req, ctx);
      if (!requirePmApproved(body, res, req, ctx)) return true;
      const result = await clickElement('button[data-hermes-select="true"]');
      json(res, req, ctx, result.ok ? 200 : 503, result);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/browser/screenshot') {
      const body = await readBody(req, ctx);
      if (!requirePmApproved(body, res, req, ctx)) return true;
      const result = await takeScreenshot({
        hermesRoot: ctx.hermesRoot,
        projectSlug: ctx.projectSlug,
        selector: typeof body.selector === 'string' && body.selector.trim() ? body.selector : undefined,
      });
      json(res, req, ctx, result.ok ? 200 : 503, result);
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
      if (!requirePmApproved(body, res, req, ctx)) return true;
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
      const result = await createTask({ selectionId, instruction, createdBy, priority }, ctx.databaseUrl);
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

    // Static evidence file serving: /api/browser/evidence/<selectionId>/<filename>
    const evidenceMatch = pathname.match(/^\/api\/browser\/evidence\/([^/]+)\/([^/]+)$/);
    if (req.method === 'GET' && evidenceMatch) {
      const [, selectionId, filename] = evidenceMatch;
      const safeId = selectionId.replace(/[^a-zA-Z0-9_-]/g, '');
      const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '');
      if (!safeId || !safeName || safeName.includes('..') || safeId.includes('..')) {
        json(res, req, ctx, 400, { error: { code: 'INVALID_PATH', message: 'Invalid evidence path' } });
        return true;
      }
      const filePath = resolve(ctx.hermesRoot, 'projects', ctx.projectSlug, 'runtime', 'evidence', 'browser', safeId, safeName);
      if (!existsSync(filePath)) {
        json(res, req, ctx, 404, { error: { code: 'FILE_NOT_FOUND', message: 'Evidence file not found' } });
        return true;
      }
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size > 52_428_800) {
        json(res, req, ctx, 400, { error: { code: 'INVALID_FILE', message: 'Not a valid evidence file' } });
        return true;
      }
      const ext = extname(safeName).toLowerCase();
      const mimeTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json', '.txt': 'text/plain' };
      const contentType = mimeTypes[ext] || 'application/octet-stream';
      res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': contentType, 'Content-Length': stat.size.toString(), 'Cache-Control': 'private, max-age=3600' }));
      createReadStream(filePath).on('error', () => { if (!res.writableEnded) res.end(); }).pipe(res);
      return true;
    }
  } catch (err) {
    sendHttpError(res, req, ctx, err);
    return true;
  }

  return false;
}
