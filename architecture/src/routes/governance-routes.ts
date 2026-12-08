import type { IncomingMessage, ServerResponse } from 'http';
import {
  BRAND_SESSION_HEADER,
  hasExplicitInvalidSessionHeader,
  resolveSessionHeader,
} from '../lib/brand/brand-identity.js';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import {
  bindSessionProjectSlug,
  resolveSessionProjectSlug,
  type DurableSessionRecord,
  type SessionProjectBindingStore,
} from '../lib/server/session-project-binding.js';

export interface GovernanceRouteContext {
  allowedOrigins: string[];
  databaseUrl: string;
  nousRoot: string;
  defaultProjectSlug: string;
  maxBodyBytes: number;
  /**
   * Per-session active-project bindings. The active project belongs to a
   * session, never to the process: a shared mutable slug would let whichever
   * session switched last re-scope every other session's reads.
   */
  sessionBindings: SessionProjectBindingStore;
  projectProfile: (slug: string) => { gates?: Array<{ name: string; status: string; level: 'g' | 'r' | 'a'; dynamic?: string }> } | null;
  runtimeStateSummary: () => { runtime: string; mode: string; autonomousExecution: boolean; writeAccess: boolean };
  runtimeLabel: () => string;
  runtimeMode: () => string;
  projectLabel: (slug: string) => string;
  listKnownProjects: () => unknown[];
  isKnownProject: (slug: string) => boolean;
  resolveSession: (req: IncomingMessage, body: any, opts: { autoInit: boolean }) => Promise<any>;
  switchWorkspaceProject: (token: string, slug: string, databaseUrl: string, nousRoot: string) => Promise<any>;
  extractSessionToken: (req: IncomingMessage, body?: { sessionId?: unknown } | null) => string | null;
  /** Durable session lookup; present only when a workspace DB is configured. */
  lookupWorkspaceSession?: (token: string, databaseUrl: string) => Promise<DurableSessionRecord | null>;
  /** Issue a durable session bound to a project. */
  initWorkspaceSession?: (slug: string) => Promise<{ sessionToken: string; activeProject: string } | null>;
}

function resolveGovernanceSessionToken(
  req: IncomingMessage,
  ctx: GovernanceRouteContext,
  body?: { sessionId?: unknown } | null,
): string | null {
  if (hasExplicitInvalidSessionHeader(req.headers)) return null;
  return resolveSessionHeader(req.headers) ?? ctx.extractSessionToken(req, body ?? null);
}

/**
 * The active project for this request's session. Falls back to the configured
 * default only when the request carries no trusted session identity — never to
 * another session's project.
 */
async function sessionProject(req: IncomingMessage, ctx: GovernanceRouteContext, body?: { sessionId?: unknown } | null) {
  const sessionToken = resolveGovernanceSessionToken(req, ctx, body ?? null);
  return resolveSessionProjectSlug({
    sessionToken,
    defaultProjectSlug: ctx.defaultProjectSlug,
    bindings: ctx.sessionBindings,
    isKnownProject: ctx.isKnownProject,
    lookupDurableSession: ctx.databaseUrl && ctx.lookupWorkspaceSession
      ? (token) => ctx.lookupWorkspaceSession!(token, ctx.databaseUrl)
      : undefined,
  });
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

  if (req.method === 'GET' && (path === '/api/governance/gates' || path.startsWith('/api/governance/gates?'))) {
    // Scope comes from this session's binding, never the query: a caller must
    // not be able to select which project's gates it reads.
    const { projectSlug: slug } = await sessionProject(req, ctx);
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
      global: [{ name: 'Autonomous execution', status: 'BLOCKED', level: 'r' }],
      project: (profile?.gates || []).map(resolveDynamic),
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/health') {
    const rt = ctx.runtimeStateSummary();
    const { projectSlug: activeProjectSlug } = await sessionProject(req, ctx);
    json(req, res, ctx, 200, {
      status: 'ok',
      runtime: rt.runtime,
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
    const { projectSlug: activeProjectSlug, sessionToken } = await sessionProject(req, ctx);
    json(req, res, ctx, 200, { activeProject: activeProjectSlug, label: ctx.projectLabel(activeProjectSlug), runtime: ctx.runtimeLabel(), mode: ctx.runtimeMode(), known: ctx.listKnownProjects(), sessionToken });
    return true;
  }

  if (req.method === 'POST' && path === '/api/project') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { slug?: string; confirm?: boolean; sessionId?: unknown };
      const slug = (body.slug || '').trim();
      // The handshake and the refusal both report *this session's* project, so a
      // concurrent switch elsewhere can never make the response misdescribe it.
      const current = await sessionProject(req, ctx, body);
      const activeProjectSlug = current.projectSlug;
      if (!slug) { json(req, res, ctx, 400, { error: 'slug required' }); return true; }
      if (!ctx.isKnownProject(slug)) { json(req, res, ctx, 409, { error: `unknown project '${slug}'`, hint: 'add a project profile in lib/domain.ts before switching', known: ctx.listKnownProjects(), activeProject: activeProjectSlug }); return true; }
      if (body.confirm !== true) {
        json(req, res, ctx, 200, { requiresConfirmation: true, from: activeProjectSlug, to: slug, label: ctx.projectLabel(slug), message: `Switching project context from '${activeProjectSlug}' to '${slug}'. Re-send with confirm=true.` });
        return true;
      }
      const bound = await bindSessionProjectSlug({
        sessionToken: current.sessionToken,
        projectSlug: slug,
        previousProjectSlug: activeProjectSlug,
        bindings: ctx.sessionBindings,
        isKnownProject: ctx.isKnownProject,
        switchDurableSession: ctx.databaseUrl
          ? (token, target) => ctx.switchWorkspaceProject(token, target, ctx.databaseUrl, ctx.nousRoot)
          : undefined,
        initDurableSession: ctx.databaseUrl && ctx.initWorkspaceSession ? ctx.initWorkspaceSession : undefined,
      });
      if (!bound.ok) {
        // A refused switch leaves the session on the project it already had.
        json(req, res, ctx, bound.reason === 'unknown_project' ? 409 : 503, {
          switched: false,
          error: bound.message,
          reason: bound.reason,
          activeProject: bound.projectSlug,
        });
        return true;
      }
      json(req, res, ctx, 200, {
        switched: true,
        from: activeProjectSlug,
        to: bound.projectSlug,
        label: ctx.projectLabel(bound.projectSlug),
        sessionToken: bound.sessionToken,
        // Stated, not assumed: an in-process binding is lost on restart.
        durability: bound.durability,
      });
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
      const token = resolveGovernanceSessionToken(req, ctx, body);
      if (!token) throw new HttpError(400, `sessionId required (header ${BRAND_SESSION_HEADER} or body.sessionId)`);
      const updated = await ctx.switchWorkspaceProject(token, slug, ctx.databaseUrl, ctx.nousRoot);
      // Both switch routes write the same per-session binding, so this one
      // authority decides what every subsequent route reads for this session.
      ctx.sessionBindings.bind(token, updated.activeProject);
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

  return false;
}
