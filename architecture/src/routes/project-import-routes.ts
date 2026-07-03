import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';

export interface ProjectImportRoutesContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  hermesRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  composeRateLimited: (req: IncomingMessage) => boolean;
  controlRoomDbUnavailable: (err: unknown) => boolean;
  projectLabel: (slug: string) => string;
  detectProjectStack: (hermesRoot: string, projectSlug: string) => unknown;
  listControlRoomProjects: (databaseUrl: string, hermesRoot: string) => Promise<unknown[]>;
  projectsRoot?: (hermesRoot: string) => string;
  validateProjectImport: (body: unknown) => any;
  validateProjectPathImport: (body: unknown) => any;
  buildProjectImportFromPath: (hermesRoot: string, input: any) => any;
  importProject: (databaseUrl: string, input: any) => Promise<any>;
  writeAuditEvent: (hermesRoot: string, event: any) => unknown;
  ingestAuditEventToMemory: (databaseUrl: string, projectSlug: string, event: any) => Promise<unknown>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ProjectImportRoutesContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

export async function routeProjectImport(req: IncomingMessage, res: ServerResponse, ctx: ProjectImportRoutesContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && (path === '/api/projects' || path.startsWith('/api/projects?'))) {
    try {
      json(req, res, ctx, 200, { projects: await ctx.listControlRoomProjects(ctx.databaseUrl, ctx.hermesRoot), projectsRoot: ctx.projectsRoot?.(ctx.hermesRoot) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.controlRoomDbUnavailable(err)) {
        const fallback = { slug: ctx.activeProjectSlug, name: ctx.projectLabel(ctx.activeProjectSlug), topicCount: 0, ...(ctx.detectProjectStack(ctx.hermesRoot, ctx.activeProjectSlug) as object) };
        json(req, res, ctx, 200, { projects: [fallback], projectsRoot: ctx.projectsRoot?.(ctx.hermesRoot), schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg });
      } else {
        json(req, res, ctx, 503, { error: { message: msg }, projects: [] });
      }
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/projects/import') {
    if (ctx.composeRateLimited(req)) {
      json(req, res, ctx, 429, { error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
      return true;
    }
    try {
      const input = ctx.validateProjectImport(await readJson(req, ctx.maxBodyBytes));
      const result = await ctx.importProject(ctx.databaseUrl, input);
      const event = { source: 'http', eventType: 'project_import', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} (${result.topicCount} topics)`, payload: { topics: result.topics } };
      ctx.writeAuditEvent(ctx.hermesRoot, event);
      await ctx.ingestAuditEventToMemory(ctx.databaseUrl, result.slug, event).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (import) failed', err instanceof Error ? err.message : String(err)); });
      json(req, res, ctx, 200, { imported: true, ...result });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/projects/import-path') {
    if (ctx.composeRateLimited(req)) {
      json(req, res, ctx, 429, { error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
      return true;
    }
    try {
      const pathInput = ctx.validateProjectPathImport(await readJson(req, ctx.maxBodyBytes));
      const input = ctx.buildProjectImportFromPath(ctx.hermesRoot, pathInput);
      const result = await ctx.importProject(ctx.databaseUrl, input);
      const event = { source: 'http', eventType: 'project_import_path', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} from path (${result.topicCount} topics)`, payload: { stack: input.stack, topics: result.topics } };
      ctx.writeAuditEvent(ctx.hermesRoot, { ...event, payload: { root: input.root, stack: input.stack, topics: result.topics } });
      await ctx.ingestAuditEventToMemory(ctx.databaseUrl, result.slug, event).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (import path) failed', err instanceof Error ? err.message : String(err)); });
      json(req, res, ctx, 200, { imported: true, ...result, root: input.root, stack: input.stack });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/projects/preview-path') {
    try {
      const pathInput = ctx.validateProjectPathImport(await readJson(req, ctx.maxBodyBytes));
      const input = ctx.buildProjectImportFromPath(ctx.hermesRoot, pathInput);
      json(req, res, ctx, 200, { preview: true, ...input, root: input.root, stack: input.stack });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  return false;
}
