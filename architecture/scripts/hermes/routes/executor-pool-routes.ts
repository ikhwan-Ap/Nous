import type { IncomingMessage, ServerResponse } from 'http';
import { randomUUID } from 'crypto';
import { corsHeaders } from '../http/cors.js';
import { HttpError } from '../http/errors.js';
import { readJson } from '../http/json.js';
import type { ExecutorPoolResult, WorkerPatch } from '../lib/executor-pool.js';
import type { ExternalWorkerTool } from '../lib/external-worker.js';

export interface ExecutorRouteContext {
  listPersistedExecutorJobs: (limit: number) => Promise<Array<Record<string, unknown>>>;
  getPersistedExecutorJob: (id: string) => Promise<Record<string, unknown> | null>;
  allowedOrigins: string[];
  maxBodyBytes?: number;
  hermesRoot?: string;
  databaseUrl?: string;
  composeRateLimited?: (req: IncomingMessage) => boolean;
  resolveSession?: (req: IncomingMessage, body: any, opts: { autoInit: boolean }) => Promise<{ projectSlug: string }>;
  sanitizePromptInjection?: (input: string) => { sanitized: string };
  runExecutorPool?: (input: {
    task: string;
    patches: WorkerPatch[];
    allowedFiles: string[];
    pmApproved: boolean;
    approvalScope: string;
    safeExecutor: boolean;
    commands: string[];
    repoRoot: string;
    hermesRoot: string;
    runId: string;
    projectSlug: string;
    externalWorkers: boolean;
    workerCount?: number;
    workerTools?: ExternalWorkerTool[];
  }) => ExecutorPoolResult;
  persistExecutorPoolRun?: (input: {
    databaseUrl: string;
    jobId: string;
    projectSlug: string;
    task: string;
    pmApproved: boolean;
    approvalScope?: string;
    allowedFiles: string[];
    result: ExecutorPoolResult & Record<string, unknown>;
  }) => Promise<unknown>;
  randomId?: () => string;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

function normalizeAllowedFiles(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((p): p is string => typeof p === 'string').slice(0, 50).map((p) => p.replace(/\\/g, '/').trim()).filter((p) => p && !p.includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p))
    : [];
}

function normalizePatches(value: unknown): WorkerPatch[] {
  return Array.isArray(value)
    ? value.slice(0, 10).map((p: any) => ({ path: String(p?.path ?? ''), oldString: String(p?.oldString ?? ''), newString: String(p?.newString ?? '') })).filter((p: WorkerPatch) => p.path && p.oldString)
    : [];
}

function normalizeWorkerTools(value: unknown): ExternalWorkerTool[] | undefined {
  const tools = Array.isArray(value) ? value.filter((v): v is ExternalWorkerTool => v === 'opencode' || v === 'claude-code').slice(0, 2) : [];
  return tools.length ? tools : undefined;
}

async function handleRun(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext) {
  if (!ctx.composeRateLimited || !ctx.resolveSession || !ctx.sanitizePromptInjection || !ctx.runExecutorPool || !ctx.persistExecutorPoolRun || !ctx.hermesRoot) return false;
  if (ctx.composeRateLimited(req)) {
    json(req, res, ctx, 429, { error: { message: 'executor pool rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
    return true;
  }
  try {
    const body = await readJson(req, ctx.maxBodyBytes ?? 1024 * 1024) as { task?: unknown; patches?: unknown; allowedFiles?: unknown; pmApproved?: unknown; approvalScope?: unknown; safeExecutor?: unknown; externalWorkers?: unknown; workerCount?: unknown; workerTools?: unknown; commands?: unknown; projectSlug?: unknown };
    const resolved = await ctx.resolveSession(req, body, { autoInit: true });
    const task = typeof body.task === 'string' ? ctx.sanitizePromptInjection(body.task).sanitized.slice(0, 4000) : '';
    const patches = normalizePatches(body.patches);
    const allowedFiles = normalizeAllowedFiles(body.allowedFiles);
    const commands = Array.isArray(body.commands) ? body.commands.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 5) : [];
    const workerTools = normalizeWorkerTools(body.workerTools);
    const runId = ctx.randomId?.() ?? `exec_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const pmApproved = body.pmApproved === true;
    const approvalScope = typeof body.approvalScope === 'string' ? body.approvalScope.trim().slice(0, 200) : '';
    const result = ctx.runExecutorPool({
      task,
      patches,
      allowedFiles,
      pmApproved,
      approvalScope,
      safeExecutor: body.safeExecutor === true,
      commands,
      repoRoot: ctx.hermesRoot,
      hermesRoot: ctx.hermesRoot,
      runId,
      projectSlug: resolved.projectSlug,
      externalWorkers: body.externalWorkers === true,
      workerCount: typeof body.workerCount === 'number' ? body.workerCount : undefined,
      workerTools,
    });
    const persistence = await ctx.persistExecutorPoolRun({
      databaseUrl: ctx.databaseUrl ?? '',
      jobId: runId,
      projectSlug: resolved.projectSlug,
      task,
      pmApproved,
      approvalScope,
      allowedFiles,
      result,
    });
    json(req, res, ctx, result.status === 'blocked' ? 403 : result.status === 'needs_pm_review' ? 202 : 200, { jobId: runId, project: resolved.projectSlug, persistence, ...result });
  } catch (err) {
    json(req, res, ctx, err instanceof HttpError ? err.status : 500, { error: { message: err instanceof Error ? err.message : String(err) } });
  }
  return true;
}

async function handleListJobs(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const jobs = await ctx.listPersistedExecutorJobs(50);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ generatedAt: new Date().toISOString(), count: jobs.length, jobs }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleGetJob(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const id = decodeURIComponent((req.url || '').slice('/api/executor-pool/jobs/'.length).split('?')[0]);
    const job = await ctx.getPersistedExecutorJob(id);
    if (!job) {
      res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'executor pool job not found' } }));
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(job));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

export async function routeExecutor(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ExecutorRouteContext,
): Promise<boolean> {
  const url = req.url || '';

  if (req.method === 'POST' && url === '/api/executor-pool/run') {
    return handleRun(req, res, ctx);
  }

  if (req.method === 'GET' && (url === '/api/executor-pool/jobs' || url.startsWith('/api/executor-pool/jobs?'))) {
    await handleListJobs(req, res, ctx);
    return true;
  }

  if (req.method === 'GET' && url.startsWith('/api/executor-pool/jobs/') && !url.startsWith('/api/executor-pool/jobs?')) {
    await handleGetJob(req, res, ctx);
    return true;
  }

  return false;
}

