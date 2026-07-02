/**
 * Executor pool read-only routes.
 * Extracted from hermes-v2-server.ts (Batch R1).
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';

export interface ExecutorRouteContext {
  listPersistedExecutorJobs: (limit: number) => Promise<Array<Record<string, unknown>>>;
  getPersistedExecutorJob: (id: string) => Promise<Record<string, unknown> | null>;
  allowedOrigins: string[];
}

/**
 * Handle GET /api/executor-pool/jobs — list persisted executor jobs.
 */
async function handleListJobs(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const jobs = await ctx.listPersistedExecutorJobs(50);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ generatedAt: new Date().toISOString(), count: jobs.length, jobs }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = err instanceof HttpError ? err.status : 500;
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Handle GET /api/executor-pool/jobs/:id — get persisted executor job by ID.
 */
async function handleGetJob(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const id = decodeURIComponent((req.url || '').slice('/api/executor-pool/jobs/'.length).split('?')[0]);
    const job = await ctx.getPersistedExecutorJob(id);
    if (!job) throw new HttpError(404, 'executor pool job not found');
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(job));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = err instanceof HttpError ? err.status : 500;
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Route dispatcher for executor pool endpoints.
 * Returns true if the request was handled, false otherwise.
 */
export async function routeExecutor(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ExecutorRouteContext,
): Promise<boolean> {
  const url = req.url || '';

  // GET /api/executor-pool/jobs
  if (req.method === 'GET' && (url === '/api/executor-pool/jobs' || url.startsWith('/api/executor-pool/jobs?'))) {
    await handleListJobs(req, res, ctx);
    return true;
  }

  // GET /api/executor-pool/jobs/:id
  if (req.method === 'GET' && url.startsWith('/api/executor-pool/jobs/') && !url.startsWith('/api/executor-pool/jobs?')) {
    await handleGetJob(req, res, ctx);
    return true;
  }

  return false;
}