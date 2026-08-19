import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import type { ExternalWorkerRole, ExternalWorkerTool } from '../lib/integrations/external-worker.js';

export interface ExternalWorkerRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  maxMessageChars: number;
  nousRoot: string;
  externalWorkerStatusPayload: () => Record<string, unknown>;
  sanitizeExternalWorkerRole: (value: unknown) => ExternalWorkerRole;
  sanitizeExternalWorkerTools: (value: unknown) => ExternalWorkerTool[] | undefined;
  planExternalWorkerBatches: (input: { nousRoot: string; role: ExternalWorkerRole; task: string; tools?: ExternalWorkerTool[]; maxBatches?: number }) => Array<{ id: string; role: ExternalWorkerRole; tool: ExternalWorkerTool; model: string; source: string; batchIndex: number }>;
  inferExternalWorkerLane: (role: ExternalWorkerRole, task: string) => string;
  inferExternalWorkerCraftRole: (role: ExternalWorkerRole, task: string) => string | null;
  getAllRoles: (nousRoot: string) => string[];
  modelDiscoverySnapshot: (nousRoot: string, role: string) => Promise<unknown>;
  clearDiscoveryCache: () => void;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ExternalWorkerRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function routeError(req: IncomingMessage, res: ServerResponse, ctx: ExternalWorkerRouteContext, err: unknown, ok = undefined as boolean | undefined) {
  const msg = err instanceof Error ? err.message : String(err);
  const status = err instanceof HttpError ? err.status : /^Unsupported external worker role:/.test(msg) ? 400 : 500;
  json(req, res, ctx, status, ok === undefined ? { error: { message: msg } } : { ok, error: { message: msg } });
}

export async function routeExternalWorker(req: IncomingMessage, res: ServerResponse, ctx: ExternalWorkerRouteContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && (path === '/api/external-workers/status' || path.startsWith('/api/external-workers/status?'))) {
    json(req, res, ctx, 200, ctx.externalWorkerStatusPayload());
    return true;
  }

  if (req.method === 'GET' && (path === '/api/external-workers/config' || path.startsWith('/api/external-workers/config?'))) {
    json(req, res, ctx, 200, ctx.externalWorkerStatusPayload());
    return true;
  }

  if (req.method === 'POST' && path === '/api/external-workers/preview') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { role?: unknown; task?: unknown; tools?: unknown; maxBatches?: unknown };
      const role = ctx.sanitizeExternalWorkerRole(body.role);
      const task = typeof body.task === 'string' ? body.task.slice(0, ctx.maxMessageChars) : '';
      const tools = ctx.sanitizeExternalWorkerTools(body.tools);
      const maxBatches = Number(body.maxBatches);
      const batches = ctx.planExternalWorkerBatches({ nousRoot: ctx.nousRoot, role, task, tools, maxBatches: Number.isFinite(maxBatches) ? maxBatches : undefined });
      json(req, res, ctx, 200, {
        generatedAt: new Date().toISOString(),
        readOnly: true,
        role,
        taskPreview: task.slice(0, 240),
        inferredLane: ctx.inferExternalWorkerLane(role, task),
        inferredCraftRole: ctx.inferExternalWorkerCraftRole(role, task),
        batches: batches.map((b) => ({ id: b.id, role: b.role, tool: b.tool, model: b.model, source: b.source, batchIndex: b.batchIndex })),
        note: 'Preview only. No external CLI spawned, no config write, no patch.',
      });
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/external-workers/models' || path.startsWith('/api/external-workers/models?'))) {
    try {
      const urlObj = new URL(path, `http://${req.headers.host || 'localhost'}`);
      const role = urlObj.searchParams.get('role') || 'executor';
      const roles = urlObj.searchParams.get('roles') === 'all' ? ctx.getAllRoles(ctx.nousRoot) : [role];
      const snapshots = await Promise.all(roles.map((r) => ctx.modelDiscoverySnapshot(ctx.nousRoot, r)));
      json(req, res, ctx, 200, { generatedAt: new Date().toISOString(), snapshots: roles.length > 1 ? snapshots : snapshots[0], allRoles: ctx.getAllRoles(ctx.nousRoot) });
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'POST' && path === '/api/external-workers/discovery-cache-clear') {
    ctx.clearDiscoveryCache();
    json(req, res, ctx, 200, { ok: true, clearedAt: new Date().toISOString() });
    return true;
  }

  if (req.method === 'POST' && path === '/api/external-workers/wiring-update') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { role?: unknown; primaryModel?: unknown; parallelModels?: unknown };
      if (typeof body.role !== 'string' || !body.role.trim()) throw new HttpError(400, 'role is required');
      const role = ctx.sanitizeExternalWorkerRole(body.role);
      const primaryModel = typeof body.primaryModel === 'string' && body.primaryModel.trim() ? body.primaryModel.trim() : null;
      const parallelModels = Array.isArray(body.parallelModels) ? body.parallelModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()) : undefined;
      const configPath = join(ctx.nousRoot, 'config', 'nous-llm.json');
      if (!existsSync(configPath)) throw new HttpError(404, 'config/nous-llm.json not found');
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      if (primaryModel !== null) {
        if (!config.models) config.models = {};
        config.models[role] = primaryModel;
      } else if (config.models) {
        delete config.models[role];
      }
      if (parallelModels !== undefined) {
        if (!config.parallel) config.parallel = {};
        if (!config.parallel.roles) config.parallel.roles = {};
        config.parallel.roles[role] = parallelModels;
      }
      writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
      ctx.clearDiscoveryCache();
      json(req, res, ctx, 200, { ok: true, role, primaryModel: primaryModel || null, parallelModels: parallelModels || [], savedAt: new Date().toISOString() });
    } catch (err) { routeError(req, res, ctx, err, false); }
    return true;
  }

  return false;
}
