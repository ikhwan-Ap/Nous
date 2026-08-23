import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { listTasks, getTask } from '../lib/browser-tasks/store.js';
import type { TaskStatus } from '../lib/browser-tasks/types.js';
import { getSelectionsByTask, MAX_TASK_SELECTIONS } from '../lib/browser/store.js';
import { getEventsByTask } from '../lib/events/store.js';

export interface BrowserTasksRouteContext {
  allowedOrigins: string[];
  databaseUrl: string;
  maxBodyBytes: number;
  projectSlug: string;
}

function json(res: ServerResponse, req: IncomingMessage, ctx: BrowserTasksRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function splitSegments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean);
}

export async function routeBrowserTasks(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: BrowserTasksRouteContext,
): Promise<boolean> {
  const url = req.url || '';
  const pathname = url.split('?')[0];

  if (req.method === 'GET' && pathname === '/api/browser-tasks') {
    const u = new URL(url, 'http://x');
    const status = u.searchParams.get('status') as TaskStatus | null;
    const parsedLimit = parseInt(u.searchParams.get('limit') || '50', 10);
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(200, parsedLimit)) : 50;
    const result = await listTasks(
      { status: status ?? undefined, limit, projectSlug: ctx.projectSlug },
      ctx.databaseUrl,
    );
    if (result.ok) {
      json(res, req, ctx, 200, { tasks: result.tasks, count: result.tasks.length });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  const segments = splitSegments(pathname);
  if (segments.length < 3 || segments[0] !== 'api' || segments[1] !== 'browser-tasks') return false;

  const taskId = segments[2];

  if (segments.length === 3 && req.method === 'GET') {
    if (!taskId) {
      json(res, req, ctx, 400, { error: 'taskId is required' });
      return true;
    }
    const result = await getTask(taskId, ctx.projectSlug, ctx.databaseUrl);
    if (result.ok && result.task) {
      json(res, req, ctx, 200, { task: result.task });
    } else if (result.ok) {
      json(res, req, ctx, 404, { error: { code: 'TASK_NOT_FOUND', message: 'Task not found in project' } });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  if (segments.length === 4 && req.method === 'GET' && segments[3] === 'evidence') {
    const taskCheck = await getTask(taskId, ctx.projectSlug, ctx.databaseUrl);
    if (!taskCheck.ok || !taskCheck.task) { json(res, req, ctx, 404, { error: { code: 'TASK_NOT_FOUND', message: 'Task not found in project' } }); return true; }
    const parsedLimit = parseInt(new URL(url, 'http://x').searchParams.get('limit') || String(MAX_TASK_SELECTIONS), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(MAX_TASK_SELECTIONS, parsedLimit)) : MAX_TASK_SELECTIONS;
    const result = await getSelectionsByTask(taskId, ctx.projectSlug, limit, ctx.databaseUrl);
    if (result.ok) {
      json(res, req, ctx, 200, { selections: result.selections, count: result.count });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  if (segments.length === 4 && req.method === 'GET' && segments[3] === 'activity') {
    const taskCheck = await getTask(taskId, ctx.projectSlug, ctx.databaseUrl);
    if (!taskCheck.ok || !taskCheck.task) { json(res, req, ctx, 404, { error: { code: 'TASK_NOT_FOUND', message: 'Task not found in project' } }); return true; }
    const u = new URL(url, 'http://x');
    const limit = parseInt(u.searchParams.get('limit') || '100', 10);
    const result = await getEventsByTask(taskId, { databaseUrl: ctx.databaseUrl, limit: isNaN(limit) ? 100 : limit, projectSlug: ctx.projectSlug });
    if (result.ok) {
      json(res, req, ctx, 200, { events: result.events, count: result.events.length });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  if (segments.length === 4 && req.method === 'POST' && segments[3] === 'actions') {
    json(res, req, ctx, 403, { error: { code: 'MUTATION_APPROVAL_UNAVAILABLE', message: 'Browser task mutations are disabled until a server-owned scoped approval is available' } });
    return true;
  }

  return false;
}
