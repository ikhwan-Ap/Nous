import { existsSync, readFileSync } from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { join } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import type { AuditEventInput, ProjectImportInput } from '../lib/reporting/control-room.js';
import type { ProjectProfile } from '../lib/core/domain.js';
import type { GraphifyNotesResult, GraphifyQueryResult, GraphifyStatus } from '../lib/integrations/graphify.js';
import type { ScannerDetail, ScannerSummary } from '../lib/search/scanners.js';

export interface ProjectIntelRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  hermesRoot: string;
  hermesRepoRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  composeRateLimited: (req: IncomingMessage) => boolean;
  projectRoot: (projectSlug: string) => string | null;
  smartposRepoRoot: () => string;
  projectProfile: (projectSlug: string) => ProjectProfile | null;
  checkGraphifyStatus: (hermesRoot: string, projectSlug: string) => Promise<GraphifyStatus>;
  graphifyOutputDir: (hermesRoot: string, projectSlug: string) => string;
  runGraphifyQuery: (hermesRoot: string, projectSlug: string, question: string) => Promise<GraphifyQueryResult>;
  generateGraphifyNotes: (hermesRoot: string, projectSlug: string) => GraphifyNotesResult;
  runGraphifyBuild: (hermesRoot: string, path: string, projectSlug: string, timeoutMs?: number, opts?: { autoWriteGraphifyIgnore?: boolean; profileStack?: string | null; extraIgnore?: string[] }) => Promise<Record<string, unknown>>;
  buildProjectImportFromPath: (hermesRoot: string, input: { path: string; slug: string; name: string }) => ProjectImportInput;
  importProject: (databaseUrl: string, input: ProjectImportInput) => Promise<Record<string, unknown> & { slug: string; topics?: unknown }>;
  writeAuditEvent: (hermesRoot: string, event: AuditEventInput) => { accepted: boolean; event: AuditEventInput & { ts?: string } };
  ingestAuditEventToMemory: (databaseUrl: string, projectSlug: string, event: AuditEventInput & { ts?: string }) => Promise<unknown>;
  listScannerReports: (projectSlug: string) => ScannerSummary[];
  readScannerDetail: (projectSlug: string, id: string, opts: { limit: number; severity: 'critical' | 'high' | 'medium' | 'low' | 'info' | 'any' }) => ScannerDetail | null;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function rateLimited(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, label: string): boolean {
  if (!ctx.composeRateLimited(req)) return false;
  res.writeHead(429, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
  res.end(JSON.stringify({ error: { message: `${label} rate limit exceeded`, type: 'rate_limit_error' } }));
  return true;
}

function error(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, err: unknown, fallbackStatus = 400) {
  const status = err instanceof HttpError ? err.status : fallbackStatus;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, ctx, status, { error: { message: msg } });
}

export async function routeProjectIntel(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext): Promise<boolean> {
  const rawUrl = req.url || '';

  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/status')) {
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || ctx.activeProjectSlug;
      json(req, res, ctx, 200, await ctx.checkGraphifyStatus(ctx.hermesRoot, slug));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(req, res, ctx, 503, { available: false, error: msg });
    }
    return true;
  }

  if (req.method === 'GET' && rawUrl.startsWith('/api/scanners')) {
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || ctx.activeProjectSlug;
      const id = url.searchParams.get('id');
      if (id) {
        const severity = url.searchParams.get('severity') as 'critical' | 'high' | 'medium' | 'low' | 'info' | 'any' | null;
        const detail = ctx.readScannerDetail(slug, id, { limit: Number(url.searchParams.get('limit') || '200'), severity: severity || 'any' });
        if (!detail) {
          json(req, res, ctx, 404, { error: 'scanner report not found', slug, id });
          return true;
        }
        json(req, res, ctx, 200, detail);
        return true;
      }
      json(req, res, ctx, 200, { projectSlug: slug, reports: ctx.listScannerReports(slug) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(req, res, ctx, 500, { error: msg });
    }
    return true;
  }

  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/tree')) {
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const slug = decodeURIComponent(url.searchParams.get('projectSlug') || '');
      if (!slug) throw new HttpError(400, 'projectSlug is required');
      const treePath = join(ctx.graphifyOutputDir(ctx.hermesRoot, slug), 'GRAPH_TREE.html');
      if (!existsSync(treePath)) throw new HttpError(404, 'GRAPH_TREE.html not found — build Graphify first');
      res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(readFileSync(treePath, 'utf8'));
    } catch (err) {
      error(req, res, ctx, err, 500);
    }
    return true;
  }

  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/report')) {
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const slug = decodeURIComponent(url.searchParams.get('projectSlug') || '');
      if (!slug) throw new HttpError(400, 'projectSlug is required');
      const reportPath = join(ctx.graphifyOutputDir(ctx.hermesRoot, slug), 'GRAPH_REPORT.md');
      if (!existsSync(reportPath)) throw new HttpError(404, 'GRAPH_REPORT.md not found — build Graphify first');
      res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'text/markdown; charset=utf-8' }));
      res.end(readFileSync(reportPath, 'utf8'));
    } catch (err) {
      error(req, res, ctx, err, 500);
    }
    return true;
  }

  if (req.method === 'POST' && rawUrl === '/api/graphify/query') {
    if (rateLimited(req, res, ctx, 'query')) return true;
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string; question?: string };
      const projectSlug = body.projectSlug || ctx.activeProjectSlug;
      const question = body.question || '';
      const result = await ctx.runGraphifyQuery(ctx.hermesRoot, projectSlug, question);
      ctx.writeAuditEvent(ctx.hermesRoot, { source: 'http', eventType: 'graphify_query', projectSlug, severity: 'low', summary: `graphify query: ${question}`, payload: { question, nodes: result.nodes } });
      json(req, res, ctx, 200, result);
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  if (req.method === 'POST' && rawUrl === '/api/graphify/notes') {
    if (rateLimited(req, res, ctx, 'notes')) return true;
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string };
      const projectSlug = body.projectSlug || ctx.activeProjectSlug;
      const result = ctx.generateGraphifyNotes(ctx.hermesRoot, projectSlug);
      ctx.writeAuditEvent(ctx.hermesRoot, { source: 'http', eventType: 'graphify_notes', projectSlug, severity: 'low', summary: `graphify notes: ${projectSlug} (${result.files.length} files)`, payload: { files: result.files, counts: result.counts } });
      json(req, res, ctx, 200, result);
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  if (req.method === 'POST' && rawUrl === '/api/projects/build-graphify') {
    if (rateLimited(req, res, ctx, 'build')) return true;
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { path?: string; projectSlug?: string; slug?: string; name?: string; importProject?: boolean; autoWriteGraphifyIgnore?: boolean };
      const projectSlug = body.projectSlug || body.slug || ctx.activeProjectSlug;
      const root = ctx.projectRoot(projectSlug);
      const path = body.path || root || ctx.smartposRepoRoot();
      const shouldImport = body.importProject === true || !root;
      const profile = ctx.projectProfile(projectSlug);
      const result = await ctx.runGraphifyBuild(ctx.hermesRepoRoot, path, projectSlug, undefined, {
        autoWriteGraphifyIgnore: body.autoWriteGraphifyIgnore === true,
        profileStack: profile?.stack ?? null,
        extraIgnore: profile?.extraIgnore ?? [],
      });
      let importResult: (Record<string, unknown> & { slug: string; topics?: unknown }) | null = null;
      if (shouldImport) {
        const input = ctx.buildProjectImportFromPath(ctx.hermesRepoRoot, { path, slug: projectSlug, name: body.name || projectSlug });
        importResult = await ctx.importProject(ctx.databaseUrl, input);
      }
      ctx.writeAuditEvent(ctx.hermesRoot, { source: 'http', eventType: shouldImport ? 'graphify_build_import' : 'graphify_build', projectSlug: importResult?.slug || projectSlug, severity: 'low', summary: `graphify build: ${result.slug} (${result.nodes} nodes, ${result.edges} edges, stack=${result.stack || 'unknown'})`, payload: { slug: result.slug, nodes: result.nodes, edges: result.edges, stack: result.stack, ignoreSource: result.ignoreSource, autoWritten: result.autoWritten, extraIgnoreApplied: result.extraIgnoreApplied, imported: shouldImport } });
      json(req, res, ctx, 200, { imported: shouldImport, ...result, ...(importResult || {}) });
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  if (req.method === 'POST' && rawUrl === '/api/projects/import-graphify') {
    if (rateLimited(req, res, ctx, 'import')) return true;
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { path?: string; projectSlug?: string; slug?: string; name?: string; autoWriteGraphifyIgnore?: boolean };
      const projectSlug = body.projectSlug || body.slug || ctx.activeProjectSlug;
      const path = body.path || ctx.projectRoot(projectSlug) || ctx.smartposRepoRoot();
      const profile = ctx.projectProfile(projectSlug);
      const buildResult = await ctx.runGraphifyBuild(ctx.hermesRepoRoot, path, projectSlug, undefined, {
        autoWriteGraphifyIgnore: body.autoWriteGraphifyIgnore === true,
        profileStack: profile?.stack ?? null,
        extraIgnore: profile?.extraIgnore ?? [],
      });
      const importInput = ctx.buildProjectImportFromPath(ctx.hermesRepoRoot, { path, slug: projectSlug, name: body.name || projectSlug });
      const importMeta = importInput as ProjectImportInput & { root?: string; stack?: unknown };
      const importResult = await ctx.importProject(ctx.databaseUrl, importInput);
      const event: AuditEventInput = { source: 'http', eventType: 'graphify_import', projectSlug: importResult.slug, severity: 'low', summary: `graphify import: ${importResult.slug} (${buildResult.nodes} nodes, ${buildResult.edges} edges)`, payload: { ...buildResult, topics: importResult.topics } };
      ctx.writeAuditEvent(ctx.hermesRoot, event);
      await ctx.ingestAuditEventToMemory(ctx.databaseUrl, importResult.slug, event).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (graphify import) failed', err instanceof Error ? err.message : String(err)); });
      json(req, res, ctx, 200, { imported: true, ...buildResult, ...importResult, root: importMeta.root, stack: importMeta.stack });
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  return false;
}
