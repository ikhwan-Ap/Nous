import { randomUUID } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import {
  assignProxiesToKeys,
  bulkAddProviders,
  clearProxiesFromKeys,
  deleteProvider,
  fetch9routerModels,
  fetchModelsFromEndpoint,
  getApiKeyById,
  getApiKeyForGroup,
  getProviderModels,
  getProxyStats,
  harvestProxies,
  importModelsForGroup,
  importModelsForProvider,
  listProviders,
  smokeTestOpenAICompatibleModels,
  testModelConnection,
  toggleProvider,
  toggleProviderGroup,
} from '../lib/integrations/nine-router.js';

export interface NineRouterRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
}

function json(req: IncomingMessage, res: ServerResponse, status: number, payload: unknown, allowedOrigins: string[]) {
  res.writeHead(status, corsHeaders(req, allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function error(req: IncomingMessage, res: ServerResponse, err: unknown, allowedOrigins: string[]) {
  const status = err instanceof HttpError ? err.status : 500;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, status, { error: { message: msg } }, allowedOrigins);
}

export async function routeNineRouter(req: IncomingMessage, res: ServerResponse, ctx: NineRouterRouteContext): Promise<boolean> {
  const url = req.url || '';

  try {
    if (req.method === 'GET' && (url === '/api/9router/providers' || url.startsWith('/api/9router/providers?'))) {
      json(req, res, 200, await listProviders(), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'GET' && (url === '/api/9router/models' || url.startsWith('/api/9router/models?'))) {
      const result = await fetch9routerModels();
      json(req, res, 200, { models: result.models, total: result.models.length, online: !result.error, error: result.error || null }, ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/fetch-models') {
      const body = await readJson(req, ctx.maxBodyBytes) as { baseUrl?: unknown; apiKey?: unknown };
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!baseUrl || !apiKey) throw new HttpError(400, 'baseUrl and apiKey are required');
      const result = await fetchModelsFromEndpoint(baseUrl, apiKey);
      json(req, res, 200, { models: result.models, total: result.models.length, error: result.error || null }, ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/bulk-add') {
      const body = await readJson(req, ctx.maxBodyBytes) as { entries?: unknown; autoFetchModels?: unknown };
      if (!Array.isArray(body.entries) || body.entries.length === 0) throw new HttpError(400, 'entries must be non-empty array');
      const entries = body.entries
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => {
          const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
          const baseUrl = typeof entry.baseUrl === 'string' ? entry.baseUrl.trim() : '';
          const nameRaw = typeof entry.name === 'string' ? entry.name.trim() : '';
          const prefix = typeof entry.prefix === 'string' ? entry.prefix.trim() : '';
          const defaultModel = typeof entry.defaultModel === 'string' ? entry.defaultModel.trim() : '';
          const nodeName = typeof entry.nodeName === 'string' ? entry.nodeName.trim() : '';
          const autoName = nameRaw || `Key-${apiKey.slice(0, 6)}${apiKey.slice(-4)}`;
          const autoPrefix = prefix || `k${randomUUID().slice(0, 4)}`;
          return { name: autoName, apiKey, baseUrl, prefix: autoPrefix, defaultModel, nodeName: nodeName || autoName };
        })
        .filter((entry) => entry.apiKey && entry.baseUrl && entry.defaultModel)
        .slice(0, 100);
      if (!entries.length) throw new HttpError(400, 'no valid entries after validation');
      const result = await bulkAddProviders(entries);
      let modelsDiscovered = 0;
      if (body.autoFetchModels === true && result.added > 0) {
        for (const entry of entries.slice(0, 20)) modelsDiscovered += (await fetchModelsFromEndpoint(entry.baseUrl, entry.apiKey)).models.length;
      }
      json(req, res, 200, { ...result, modelsDiscovered }, ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/import-models') {
      const body = await readJson(req, ctx.maxBodyBytes) as { id?: unknown; baseUrl?: unknown; models?: unknown; prefix?: unknown; autoFetch?: unknown; scope?: unknown };
      const scope = typeof body.scope === 'string' ? body.scope : 'key';
      const prefix = typeof body.prefix === 'string' ? body.prefix.trim() : '';
      if (scope === 'group') {
        const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
        if (!baseUrl) throw new HttpError(400, 'baseUrl is required for group scope');
        const apiKey = getApiKeyForGroup(baseUrl);
        if (!apiKey) throw new HttpError(400, 'no active key found for this provider group');
        const fetched = await fetchModelsFromEndpoint(baseUrl, apiKey);
        if (fetched.error) throw new HttpError(400, `fetch models failed: ${fetched.error}`);
        const availableModels = new Set(fetched.models.map((m) => m.id));
        const requested = body.autoFetch === true ? Array.from(availableModels) : Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 500) : [];
        const valid = requested.filter((m) => availableModels.has(m));
        const invalid = requested.filter((m) => !availableModels.has(m));
        if (invalid.length && !valid.length) throw new HttpError(400, `none of the models exist on endpoint: ${invalid.slice(0, 5).join(', ')}`);
        if (!valid.length) throw new HttpError(400, 'no valid models to import');
        json(req, res, 200, { ...importModelsForGroup(baseUrl, valid), totalRequested: requested.length, validated: valid.length, rejected: invalid.length, rejectedModels: invalid.slice(0, 20) }, ctx.allowedOrigins);
      } else {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) throw new HttpError(400, 'id is required');
        const resolved = getApiKeyById(id);
        if (!resolved) throw new HttpError(400, 'could not resolve key/baseUrl from id');
        const fetched = await fetchModelsFromEndpoint(resolved.baseUrl, resolved.apiKey);
        const availableModels = new Set(fetched.models.map((m) => m.id));
        if (body.autoFetch === true && fetched.error) throw new HttpError(400, `fetch models failed: ${fetched.error}`);
        const requested = body.autoFetch === true ? Array.from(availableModels) : Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 500) : [];
        const valid = requested.filter((m) => availableModels.has(m));
        const invalid = requested.filter((m) => !availableModels.has(m));
        if (invalid.length && !valid.length) throw new HttpError(400, `none of the models exist on endpoint: ${invalid.slice(0, 5).join(', ')}`);
        if (!valid.length) throw new HttpError(400, 'no valid models to import');
        json(req, res, 200, { ...importModelsForProvider(id, valid, prefix), totalRequested: requested.length, validated: valid.length, rejected: invalid.length, rejectedModels: invalid.slice(0, 20) }, ctx.allowedOrigins);
      }
      return true;
    }

    if (req.method === 'GET' && url.startsWith('/api/9router/providers/') && url.endsWith('/models')) {
      const id = decodeURIComponent(url.slice('/api/9router/providers/'.length, -'/models'.length));
      if (!id) throw new HttpError(400, 'id is required');
      const models = getProviderModels(id);
      json(req, res, 200, { models, total: models.length }, ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/toggle') {
      const body = await readJson(req, ctx.maxBodyBytes) as { id?: unknown; isActive?: unknown; scope?: unknown };
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw new HttpError(400, 'id is required');
      const scope = typeof body.scope === 'string' ? body.scope : 'key';
      if (scope === 'group') {
        const result = toggleProviderGroup(id, Boolean(body.isActive));
        if (!result.success) throw new HttpError(400, result.error || 'toggle group failed');
        json(req, res, 200, { success: true, affected: result.affected }, ctx.allowedOrigins);
      } else {
        const result = toggleProvider(id, Boolean(body.isActive));
        if (!result.success) throw new HttpError(400, result.error || 'toggle failed');
        json(req, res, 200, { success: true }, ctx.allowedOrigins);
      }
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/test-connection') {
      const body = await readJson(req, ctx.maxBodyBytes) as { baseUrl?: unknown; apiKey?: unknown; model?: unknown; id?: unknown };
      let baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!model) throw new HttpError(400, 'model is required');
      if (id && !apiKey) {
        const resolved = getApiKeyById(id);
        if (resolved) {
          apiKey = resolved.apiKey;
          if (!baseUrl) baseUrl = resolved.baseUrl;
        }
      }
      if (!apiKey && baseUrl) apiKey = getApiKeyForGroup(baseUrl) || '';
      if (!baseUrl || !apiKey) throw new HttpError(400, 'could not resolve baseUrl/apiKey');
      json(req, res, 200, await testModelConnection(baseUrl, apiKey, model, id || undefined), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/models/smoke') {
      const body = await readJson(req, ctx.maxBodyBytes) as { models?: unknown; prefix?: unknown; attemptsPerModel?: unknown; concurrency?: unknown; delayMs?: unknown; timeoutMs?: unknown };
      const models = Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 20) : undefined;
      json(req, res, 200, await smokeTestOpenAICompatibleModels({
        models,
        prefix: typeof body.prefix === 'string' ? body.prefix : 'al',
        attemptsPerModel: Number(body.attemptsPerModel),
        concurrency: Number(body.concurrency),
        delayMs: Number(body.delayMs),
        timeoutMs: Number(body.timeoutMs),
      }), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/proxies/harvest') {
      const result = await harvestProxies();
      json(req, res, 200, { proxies: result.proxies, total: result.proxies.length, errors: result.errors }, ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/proxies/auto-assign') {
      const body = await readJson(req, ctx.maxBodyBytes) as { proxies?: unknown; mode?: unknown };
      const proxyList = Array.isArray(body.proxies) ? body.proxies.filter((p: unknown) => typeof p === 'string') as string[] : [];
      const mode = typeof body.mode === 'string' && body.mode === 'round-robin' ? 'round-robin' : 'random';
      if (!proxyList.length) throw new HttpError(400, 'proxies must be non-empty string array');
      json(req, res, 200, assignProxiesToKeys(mode, proxyList), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/proxies/clear') {
      json(req, res, 200, clearProxiesFromKeys(), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'GET' && url === '/api/9router/proxies/stats') {
      json(req, res, 200, getProxyStats(), ctx.allowedOrigins);
      return true;
    }

    if (req.method === 'POST' && url === '/api/9router/providers/delete') {
      const body = await readJson(req, ctx.maxBodyBytes) as { id?: unknown };
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw new HttpError(400, 'id is required');
      const result = await deleteProvider(id);
      if (!result.success) throw new HttpError(400, result.error || 'delete failed');
      json(req, res, 200, { success: true }, ctx.allowedOrigins);
      return true;
    }
  } catch (err) {
    error(req, res, err, ctx.allowedOrigins);
    return true;
  }

  return false;
}
