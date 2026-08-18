import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';
import { listTasks, getTask, claimTask, releaseTask, updateTaskStatus } from '../lib/browser-tasks/store.js';
import { getSelectionsByTask } from '../lib/browser/store.js';
import { getEventsByTask } from '../lib/events/store.js';
import type { TaskStatus } from '../lib/browser-tasks/types.js';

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

function sendHttpError(res: ServerResponse, req: IncomingMessage, ctx: BrowserTasksRouteContext, err: unknown) {
  if (err instanceof HttpError) {
    json(res, req, ctx, err.status, { error: { code: 'HTTP_ERROR', message: err.message } });
  } else {
    json(res, req, ctx, 500, { error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } });
  }
}

const ALLOWED_ACTIONS = new Set(['claim', 'release', 'update_status']);
const ALLOWED_STATUSES = new Set<TaskStatus>(['pending', 'in_progress', 'done', 'problem', 'blocked', 'cancelled']);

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
    const limit = parseInt(u.searchParams.get('limit') || '50', 10);
    const result = await listTasks(
      { status: status ?? undefined, limit: isNaN(limit) ? 50 : limit, projectSlug: ctx.projectSlug },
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
    if (result.ok) {
      json(res, req, ctx, 200, { task: result.task });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  if (segments.length === 4 && req.method === 'GET' && segments[3] === 'evidence') {
    const taskCheck = await getTask(taskId, ctx.projectSlug, ctx.databaseUrl);
    if (!taskCheck.ok || !taskCheck.task) { json(res, req, ctx, 404, { error: { code: 'TASK_NOT_FOUND', message: 'Task not found in project' } }); return true; }
    const result = await getSelectionsByTask(taskId, ctx.databaseUrl);
    if (result.ok) {
      json(res, req, ctx, 200, { selections: result.selections, count: result.selections.length });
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
    const result = await getEventsByTask(taskId, { databaseUrl: ctx.databaseUrl, limit: isNaN(limit) ? 100 : limit });
    if (result.ok) {
      json(res, req, ctx, 200, { events: result.events, count: result.events.length });
    } else {
      json(res, req, ctx, 503, { error: result.error });
    }
    return true;
  }

  if (segments.length === 4 && req.method === 'POST' && segments[3] === 'actions') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as Record<string, unknown>;
      const action = String(body.action ?? '');
      const pmApproved = body.pmApproved === true;
      if (!pmApproved) {
        json(res, req, ctx, 403, { error: { code: 'PM_APPROVAL_REQUIRED', message: 'pmApproved must be true to mutate task state' } });
        return true;
      }
      if (!ALLOWED_ACTIONS.has(action)) {
        json(res, req, ctx, 400, { error: { code: 'INVALID_ACTION', message: `action must be one of: ${Array.from(ALLOWED_ACTIONS).join(', ')}` } });
        return true;
      }
      const agentId = String(body.agentId ?? '');
      const agentName = String(body.agentName ?? '');
      const sessionId = String(body.sessionId ?? '');

      if (action === 'claim') {
        if (!agentId || !agentName || !sessionId) {
          json(res, req, ctx, 400, { error: { code: 'MISSING_FIELDS', message: 'claim requires agentId, agentName, sessionId' } });
          return true;
        }
        const result = await claimTask({ taskId, agentId, agentName, sessionId, projectSlug: ctx.projectSlug, lockTtlMs: body.lockTtlMs as number | undefined }, ctx.databaseUrl);
        if (result.ok) {
          json(res, req, ctx, 200, { task: result.task });
        } else {
          json(res, req, ctx, 409, { error: result.error });
        }
        return true;
      }

      if (action === 'release') {
        if (!sessionId) {
          json(res, req, ctx, 400, { error: { code: 'MISSING_FIELDS', message: 'release requires sessionId' } });
          return true;
        }
        const result = await releaseTask(taskId, sessionId, ctx.projectSlug, ctx.databaseUrl);
        if (result.ok) {
          json(res, req, ctx, 200, { task: result.task });
        } else {
          json(res, req, ctx, 503, { error: result.error });
        }
        return true;
      }

      if (action === 'update_status') {
        if (!sessionId) {
          json(res, req, ctx, 400, { error: { code: 'MISSING_FIELDS', message: 'update_status requires sessionId' } });
          return true;
        }
        const status = String(body.status ?? '') as TaskStatus;
        if (!ALLOWED_STATUSES.has(status)) {
          json(res, req, ctx, 400, { error: { code: 'INVALID_STATUS', message: `status must be one of: ${Array.from(ALLOWED_STATUSES).join(', ')}` } });
          return true;
        }
        const result = await updateTaskStatus({
          taskId,
          status,
          sessionId,
          projectSlug: ctx.projectSlug,
          currentStep: body.currentStep as string | undefined,
          stepIndex: body.stepIndex as number | undefined,
          stepTotal: body.stepTotal as number | undefined,
        }, ctx.databaseUrl);
        if (result.ok) {
          json(res, req, ctx, 200, { task: result.task });
        } else {
          json(res, req, ctx, 503, { error: result.error });
        }
        return true;
      }
    } catch (err) {
      sendHttpError(res, req, ctx, err);
      return true;
    }
  }

  return false;
}
