/**
 * Mysterium VPN proxy API routes.
 * Extracted from hermes-v2-server.ts (Batch R2).
 *
 * Endpoints:
 *   GET  /api/mysterium/status    → current connection status
 *   POST /api/mysterium/connect   → establish connection (optional providerId)
 *   POST /api/mysterium/disconnect → disconnect current connection
 *   POST /api/mysterium/rotate    → rotate to new provider
 *   POST /api/mysterium/assign    → assign proxy URLs to 9router keys
 *   GET  /api/mysterium/config    → current mysterium config
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';

export interface MysteriumRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  getMysteriumStatus: () => Promise<unknown>;
  connectMysterium: (providerId?: string) => Promise<{ ok: boolean; [key: string]: unknown }>;
  disconnectMysterium: () => Promise<{ ok: boolean; [key: string]: unknown }>;
  rotateMysterium: () => Promise<{ ok: boolean; [key: string]: unknown }>;
  getMysteriumConfig: () => unknown;
  getMysteriumProxyUrl: () => string;
  assignProxyToSingleKey: (keyId: string, proxyUrl: string) => { ok: boolean; error?: string };
  assignProxiesToKeys: (mode: 'random' | 'round-robin', proxyList: string[]) => { assigned: number; skipped: number; errors: string[] };
}

async function handleStatus(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const status = await ctx.getMysteriumStatus();
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(status));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleConnect(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const body = await readJson(req, ctx.maxBodyBytes) as { providerId?: unknown };
    const providerId = typeof body.providerId === 'string' && body.providerId ? body.providerId : undefined;
    const result = await ctx.connectMysterium(providerId);
    res.writeHead(result.ok ? 200 : 500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleDisconnect(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const result = await ctx.disconnectMysterium();
    res.writeHead(result.ok ? 200 : 500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleRotate(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const result = await ctx.rotateMysterium();
    res.writeHead(result.ok ? 200 : 500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleAssign(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const body = await readJson(req, ctx.maxBodyBytes) as { proxyUrl?: unknown; mode?: unknown; keyId?: unknown };
    const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : ctx.getMysteriumProxyUrl();
    const mode = typeof body.mode === 'string' && body.mode === 'round-robin' ? 'round-robin' : 'random';
    const keyId = typeof body.keyId === 'string' ? body.keyId : undefined;
    let result;
    if (keyId) {
      result = ctx.assignProxyToSingleKey(keyId, proxyUrl);
    } else {
      const proxyList = proxyUrl.split(',').map(p => p.trim()).filter(Boolean);
      result = ctx.assignProxiesToKeys(mode as 'random' | 'round-robin', proxyList);
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

async function handleConfig(req: IncomingMessage, res: ServerResponse, ctx: MysteriumRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ctx.getMysteriumConfig()));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Route dispatcher for Mysterium VPN endpoints.
 * Returns true if the request was handled, false otherwise.
 */
export async function routeMysterium(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: MysteriumRouteContext,
): Promise<boolean> {
  const url = req.url || '';

  if (req.method === 'GET' && url === '/api/mysterium/status') {
    await handleStatus(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && url === '/api/mysterium/connect') {
    await handleConnect(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && url === '/api/mysterium/disconnect') {
    await handleDisconnect(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && url === '/api/mysterium/rotate') {
    await handleRotate(req, res, ctx);
    return true;
  }

  if (req.method === 'POST' && url === '/api/mysterium/assign') {
    await handleAssign(req, res, ctx);
    return true;
  }

  if (req.method === 'GET' && url === '/api/mysterium/config') {
    await handleConfig(req, res, ctx);
    return true;
  }

  return false;
}
