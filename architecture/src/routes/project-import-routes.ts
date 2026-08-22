import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';

export interface ProjectImportRoutesContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  nousRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  mutationRateLimited: (req: IncomingMessage) => boolean;
  controlRoomDbUnavailable: (err: unknown) => boolean;
  projectLabel: (slug: string) => string;
  detectProjectStack: (nousRoot: string, projectSlug: string) => unknown;
  listControlRoomProjects: (databaseUrl: string, nousRoot: string) => Promise<unknown[] | { projects: unknown[]; topicCountsAvailable?: boolean }>;
  projectsRoot?: (nousRoot: string) => string;
  validateProjectImport: (body: unknown) => any;
  validateProjectPathImport: (body: unknown) => any;
  buildProjectImportFromPath: (nousRoot: string, input: any) => any;
  importProject: (databaseUrl: string, input: any) => Promise<any>;
  writeAuditEvent: (nousRoot: string, event: any) => unknown;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ProjectImportRoutesContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

export async function routeProjectImport(req: IncomingMessage, res: ServerResponse, ctx: ProjectImportRoutesContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && (path === '/api/projects' || path.startsWith('/api/projects?'))) {
    try {
      // The static project list stays legitimate; only DB-derived topic counts degrade.
      const listed = await ctx.listControlRoomProjects(ctx.databaseUrl, ctx.nousRoot);
      const result = Array.isArray(listed) ? { projects: listed, topicCountsAvailable: undefined } : listed;
      const projects = result.projects as Array<Record<string, unknown>>;
      // Availability is the provider's to report: an empty list satisfies every() vacuously.
      const counted = result.topicCountsAvailable ?? (projects.length > 0 && projects.every((project) => typeof project.topicCount === 'number'));
      json(req, res, ctx, 200, {
        projects,
        projectsRoot: ctx.projectsRoot?.(ctx.nousRoot),
        topicCounts: counted ? 'available' : 'unavailable',
        ...(counted ? {} : { degraded: 'project_topics_unavailable' }),
      });
    } catch (err) {
      if (ctx.controlRoomDbUnavailable(err)) {
        const fallback = { slug: ctx.activeProjectSlug, name: ctx.projectLabel(ctx.activeProjectSlug), topicCount: null, ...(ctx.detectProjectStack(ctx.nousRoot, ctx.activeProjectSlug) as object) };
        json(req, res, ctx, 200, { projects: [fallback], projectsRoot: ctx.projectsRoot?.(ctx.nousRoot), topicCounts: 'unavailable', degraded: 'project_topics_unavailable' });
      } else {
        // Stable code only: never surface driver text for a hard provider failure.
        json(req, res, ctx, 503, { state: 'unavailable', reason: 'projects_read_failed', projects: [] });
      }
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/projects/import') {
    if (ctx.mutationRateLimited(req)) {
      json(req, res, ctx, 429, { error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
      return true;
    }
    try {
      const input = ctx.validateProjectImport(await readJson(req, ctx.maxBodyBytes));
      const result = await ctx.importProject(ctx.databaseUrl, input);
      const event = { source: 'http', eventType: 'project_import', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} (${result.topicCount} topics)`, payload: { topics: result.topics } };
      ctx.writeAuditEvent(ctx.nousRoot, event);
      json(req, res, ctx, 200, { imported: true, ...result });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/projects/import-path') {
    if (ctx.mutationRateLimited(req)) {
      json(req, res, ctx, 429, { error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
      return true;
    }
    try {
      const pathInput = ctx.validateProjectPathImport(await readJson(req, ctx.maxBodyBytes));
      const input = ctx.buildProjectImportFromPath(ctx.nousRoot, pathInput);
      const result = await ctx.importProject(ctx.databaseUrl, input);
      const event = { source: 'http', eventType: 'project_import_path', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} from path (${result.topicCount} topics)`, payload: { stack: input.stack, topics: result.topics } };
      ctx.writeAuditEvent(ctx.nousRoot, { ...event, payload: { root: input.root, stack: input.stack, topics: result.topics } });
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
      const input = ctx.buildProjectImportFromPath(ctx.nousRoot, pathInput);
      json(req, res, ctx, 200, { preview: true, ...input, root: input.root, stack: input.stack });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  return false;
}
