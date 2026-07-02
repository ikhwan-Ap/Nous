import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';

export interface GovernanceRouteContext {
  allowedOrigins: string[];
  databaseUrl: string;
  hermesRoot: string;
  defaultProjectSlug: string;
  maxBodyBytes: number;
  getActiveProjectSlug: () => string;
  setActiveProjectSlug: (slug: string) => void;
  projectProfile: (slug: string) => { gates?: Array<{ name: string; status: string; level: 'g' | 'r' | 'a'; dynamic?: string }> } | null;
  runtimeStateSummary: () => { runtime: string; mode: string; autonomousExecution: boolean; writeAccess: boolean };
  runtimeLabel: () => string;
  runtimeMode: () => string;
  llmHasConfig: () => boolean;
  projectLabel: (slug: string) => string;
  listKnownProjects: () => unknown[];
  isKnownProject: (slug: string) => boolean;
  resolveSession: (req: IncomingMessage, body: any, opts: { autoInit: boolean }) => Promise<any>;
  switchWorkspaceProject: (token: string, slug: string, databaseUrl: string, hermesRoot: string) => Promise<any>;
  extractSessionToken: (req: IncomingMessage, body?: { sessionId?: unknown } | null) => string | null;
  memoryStats: (deps: { databaseUrl: string; projectSlug: string }, options: { limit: number; topicFilter?: string }) => Promise<unknown>;
  memoryGraph: (deps: { databaseUrl: string; projectSlug: string }, options: { limit: number }) => Promise<unknown>;
  memoryAnalytics: (deps: { databaseUrl: string; projectSlug: string }) => Promise<unknown>;
  getLlmMetricsSummary: () => unknown;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: GovernanceRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function error(req: IncomingMessage, res: ServerResponse, ctx: GovernanceRouteContext, err: unknown) {
  const status = err instanceof HttpError ? err.status : 500;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, ctx, status, { error: msg });
}

export async function routeGovernance(req: IncomingMessage, res: ServerResponse, ctx: GovernanceRouteContext): Promise<boolean> {
  const path = req.url || '';
  const activeProjectSlug = ctx.getActiveProjectSlug();

  if (req.method === 'GET' && (path === '/api/governance/gates' || path.startsWith('/api/governance/gates?'))) {
    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || activeProjectSlug || ctx.defaultProjectSlug).trim();
    const profile = ctx.projectProfile(slug);
    const rt = ctx.runtimeStateSummary();
    const resolveDynamic = (g: { name: string; status: string; level: 'g' | 'r' | 'a'; dynamic?: string }) => {
      if (g.dynamic === 'runtime') {
        const status = rt.runtime === 'ENABLED' ? 'ENABLED' : 'NOT_ENABLED';
        return { name: g.name, status, level: rt.runtime === 'ENABLED' ? 'g' : 'r' };
      }
      if (g.dynamic === 'writeAccess') {
        const status = rt.writeAccess ? 'WIRED' : 'DEFERRED';
        return { name: g.name, status, level: rt.writeAccess ? 'g' : 'a' };
      }
      return { name: g.name, status: g.status, level: g.level };
    };
    json(req, res, ctx, 200, {
      projectSlug: slug,
      global: [{ name: 'P-003 — Auto-fix / Executor', status: 'BLOCKED', level: 'r' }],
      project: (profile?.gates || []).map(resolveDynamic),
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/health') {
    const rt = ctx.runtimeStateSummary();
    json(req, res, ctx, 200, {
      status: 'ok',
      llm: ctx.llmHasConfig(),
      runtime: rt.runtime,
      phase4: rt.runtime,
      mode: rt.mode,
      autonomousExecution: rt.autonomousExecution,
      writeAccess: rt.writeAccess,
      activeProject: activeProjectSlug,
      assistantLayers: ['code-source-search', 'trust-label-canonical/code/curated/governance/reference/unverified', 'ownership-gate-resolver', 'domain-guard', 'project-switch'],
      note: rt.runtime === 'ENABLED'
        ? 'Runtime enabled: actions evaluated against policy matrix. PM gate still required for writes. Bounded autonomous loop available for PM-approved strict worker jobs with allowedFiles.'
        : 'Read-only assistant. No autonomous action, no production write, no auto-fix.',
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/project') {
    json(req, res, ctx, 200, { activeProject: activeProjectSlug, label: ctx.projectLabel(activeProjectSlug), runtime: ctx.runtimeLabel(), mode: ctx.runtimeMode(), known: ctx.listKnownProjects() });
    return true;
  }

  if (req.method === 'POST' && path === '/api/project') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { slug?: string; confirm?: boolean };
      const slug = (body.slug || '').trim();
      if (!slug) { json(req, res, ctx, 400, { error: 'slug required' }); return true; }
      if (!ctx.isKnownProject(slug)) { json(req, res, ctx, 409, { error: `unknown project '${slug}'`, hint: 'add a project profile in lib/domain.ts before switching', known: ctx.listKnownProjects() }); return true; }
      if (body.confirm !== true) {
        json(req, res, ctx, 200, { requiresConfirmation: true, from: activeProjectSlug, to: slug, label: ctx.projectLabel(slug), message: `Switching project context from '${activeProjectSlug}' to '${slug}'. Re-send with confirm=true.` });
        return true;
      }
      ctx.setActiveProjectSlug(slug);
      json(req, res, ctx, 200, { switched: true, from: activeProjectSlug, to: slug, label: ctx.projectLabel(slug) });
    } catch (err) { error(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/session' || path.startsWith('/api/session?'))) {
    try {
      const resolved = await ctx.resolveSession(req, null, { autoInit: false });
      json(req, res, ctx, 200, {
        sessionToken: resolved.sessionToken,
        projectSlug: resolved.projectSlug,
        label: ctx.projectLabel(resolved.projectSlug),
        eventSource: resolved.source,
        reason: resolved.reason,
        branch: resolved.session?.activeBranch || null,
        touchedFiles: resolved.session?.recentTouchedFiles || [],
        activeFile: resolved.session?.activeFile || null,
        globalFallback: !resolved.session,
      });
    } catch (err) { error(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'POST' && path === '/api/session/switch') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { slug?: unknown; sessionId?: unknown };
      const slug = String(body.slug || '').trim();
      if (!slug) throw new HttpError(400, 'slug required');
      if (!ctx.isKnownProject(slug)) { json(req, res, ctx, 409, { error: `unknown project '${slug}'`, known: ctx.listKnownProjects() }); return true; }
      if (!ctx.databaseUrl) throw new HttpError(503, 'workspace DB unavailable; cannot persist session switch');
      const token = ctx.extractSessionToken(req, body);
      if (!token) throw new HttpError(400, 'sessionId required (header X-Hermes-Session or body.sessionId)');
      const updated = await ctx.switchWorkspaceProject(token, slug, ctx.databaseUrl, ctx.hermesRoot);
      json(req, res, ctx, 200, {
        switched: true,
        sessionToken: token,
        projectSlug: updated.activeProject,
        label: ctx.projectLabel(updated.activeProject),
        branch: updated.activeBranch,
        eventSource: updated.eventSource,
        message: `Session locked to project '${updated.activeProject}'.`,
      });
    } catch (err) { error(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/memory' || path.startsWith('/api/memory?'))) {
    const url = new URL(path, 'http://localhost');
    const topicFilter = url.searchParams.get('topic') || undefined;
    const limit = Number(url.searchParams.get('limit') || '8');
    const stats = await ctx.memoryStats({ databaseUrl: ctx.databaseUrl, projectSlug: activeProjectSlug }, { limit, topicFilter }).catch(() => null);
    json(req, res, ctx, 200, { projectSlug: activeProjectSlug, stats });
    return true;
  }

  if (req.method === 'GET' && (path === '/api/memory/graph' || path.startsWith('/api/memory/graph?'))) {
    const url = new URL(path, 'http://localhost');
    const projectSlug = url.searchParams.get('projectSlug') || activeProjectSlug;
    const limit = Number(url.searchParams.get('limit') || '60');
    const graph = await ctx.memoryGraph({ databaseUrl: ctx.databaseUrl, projectSlug }, { limit }).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
    json(req, res, ctx, 200, { projectSlug, graph });
    return true;
  }

  if (req.method === 'GET' && (path === '/api/analytics' || path.startsWith('/api/analytics?'))) {
    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || activeProjectSlug || ctx.defaultProjectSlug).trim();
    const analytics = await ctx.memoryAnalytics({ databaseUrl: ctx.databaseUrl, projectSlug: slug }).catch(() => null);
    json(req, res, ctx, 200, { projectSlug: slug, analytics });
    return true;
  }

  if (req.method === 'GET' && (path === '/api/llm-metrics' || path.startsWith('/api/llm-metrics?'))) {
    json(req, res, ctx, 200, ctx.getLlmMetricsSummary());
    return true;
  }

  return false;
}
