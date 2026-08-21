import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';

export interface ExecutorRouteContext {
  allowedOrigins: string[];
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ExecutorRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

export async function routeExecutor<T extends ExecutorRouteContext>(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: T,
): Promise<boolean> {
  const url = req.url || '';

  if (req.method === 'POST' && url === '/api/executor-pool/run') {
    json(req, res, ctx, 403, {
      error: {
        code: 'MUTATION_APPROVAL_UNAVAILABLE',
        message: 'Executor pool mutations are disabled until a server-owned scoped approval is available',
      },
    });
    return true;
  }

  return false;
}
