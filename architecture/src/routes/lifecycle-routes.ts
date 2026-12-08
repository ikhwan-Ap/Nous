/**
 * Read-only lifecycle & K3 knowledge overview routes.
 * GET /api/lifecycle/overview?projectSlug=<slug>
 * GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<limit>
 * GET /api/lifecycle/decisions?projectSlug=<slug>
 * GET /api/knowledge/overview?projectSlug=<slug>
 * Bounded output, stable unavailable reasons, no raw payloads.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import {
  K3_OVERVIEW_CONTRACT_VERSION,
  K3_OVERVIEW_HELD_LIMIT,
  type KnowledgeK3OverviewResult,
} from '../lib/knowledge/k3-overview-read.js';
import type { LifecycleDecisionsResult } from '../lib/lifecycle/decision-ledger-read.js';
import type { LifecycleOverviewResult } from '../lib/lifecycle/overview.js';
import type { RecentWorkResult } from '../lib/lifecycle/recent-work.js';
import type { ResolvedSessionProject } from '../lib/server/session-project-binding.js';
import {
  readLifecycleWorkspaceProjection,
  type LifecycleWorkspaceProjectionResult,
} from '../lib/lifecycle/workspace-projection.js';

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export interface LifecycleRouteContext {
  allowedOrigins: string[];
  activeProjectSlug: string;
  requestSession?: ResolvedSessionProject;
  nativeAuthorized?: boolean;
  isKnownProject: (slug: string) => boolean;
  readOverview: (input: { projectSlug: string }) => Promise<LifecycleOverviewResult>;
  readRecentWork?: (input: { projectSlug: string; limit?: number }) => Promise<RecentWorkResult>;
  readWorkspaceProjection?: (input: { projectSlug: string }) => Promise<LifecycleWorkspaceProjectionResult>;
  readDecisions?: (input: { projectSlug: string }) => Promise<LifecycleDecisionsResult>;
  readKnowledgeOverview?: (input: { projectSlug: string }) => Promise<KnowledgeK3OverviewResult>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: LifecycleRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));
  res.end(JSON.stringify(payload));
}

export async function routeLifecycle(req: IncomingMessage, res: ServerResponse, ctx: LifecycleRouteContext): Promise<boolean> {
  const path = req.url || '';
  if (req.method !== 'GET') return false;

  if (path === '/api/lifecycle/overview' || path.startsWith('/api/lifecycle/overview?')) {
    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || '').trim();
    if (!SLUG_RE.test(slug)) {
      json(req, res, ctx, 400, { state: 'unavailable', reason: 'invalid_project_slug' });
      return true;
    }
    if (!ctx.isKnownProject(slug)) {
      json(req, res, ctx, 200, { state: 'unavailable', reason: 'unknown_project' });
      return true;
    }
    if (slug !== ctx.activeProjectSlug) {
      json(req, res, ctx, 403, { state: 'unavailable', reason: 'active_project_mismatch' });
      return true;
    }
    try {
      json(req, res, ctx, 200, await ctx.readOverview({ projectSlug: ctx.activeProjectSlug }));
    } catch {
      // Stable code only: never surface connection strings or driver messages.
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'overview_read_failed' });
    }
    return true;
  }

  if (path === '/api/lifecycle/workspace-projection' || path.startsWith('/api/lifecycle/workspace-projection?')) {
    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || '').trim();
    if (!SLUG_RE.test(slug)) {
      json(req, res, ctx, 400, { state: 'unavailable', reason: 'invalid_project_slug' });
      return true;
    }
    if (!ctx.isKnownProject(slug)) {
      json(req, res, ctx, 200, { state: 'unavailable', reason: 'unknown_project' });
      return true;
    }
    if (slug !== ctx.activeProjectSlug) {
      json(req, res, ctx, 403, { state: 'unavailable', reason: 'active_project_mismatch' });
      return true;
    }
    try {
      json(req, res, ctx, 200, await (ctx.readWorkspaceProjection ?? readLifecycleWorkspaceProjection)({ projectSlug: ctx.activeProjectSlug }));
    } catch {
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'workspace_projection_read_failed' });
    }
    return true;
  }

  if (path === '/api/lifecycle/recent-work' || path.startsWith('/api/lifecycle/recent-work?')) {
    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || '').trim();
    if (!SLUG_RE.test(slug)) {
      json(req, res, ctx, 400, { state: 'unavailable', reason: 'invalid_project_slug', entries: [] });
      return true;
    }
    if (!ctx.isKnownProject(slug)) {
      json(req, res, ctx, 200, { state: 'unavailable', reason: 'unknown_project', entries: [] });
      return true;
    }
    // The server resolves activeProjectSlug from the opaque session header once
    // per request. A known query slug is still caller input and cannot override
    // that binding; project switching has its own confirmed mutation route.
    if (slug !== ctx.activeProjectSlug) {
      json(req, res, ctx, 403, { state: 'unavailable', reason: 'active_project_mismatch', entries: [] });
      return true;
    }
    if (!ctx.readRecentWork) {
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'recent_work_unconfigured', entries: [] });
      return true;
    }
    try {
      const limit = Number(url.searchParams.get('limit') || '50');
      json(req, res, ctx, 200, await ctx.readRecentWork({ projectSlug: slug, limit }));
    } catch {
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'recent_work_read_failed', entries: [] });
    }
    return true;
  }

  if (path === '/api/lifecycle/decisions' || path.startsWith('/api/lifecycle/decisions?')) {
    // Session-scope fail-closed parity with `/api/host-control/start-context`:
    // if the caller supplied a stale/unbound `X-Nous-Session` token (which fell
    // back to `server_default`) or used native endpoint auth without a bound
    // session, refuse instead of leaking the default project's decisions.
    const staleOrUnboundToken =
      ctx.requestSession !== undefined
      && ctx.requestSession.sessionToken !== null
      && ctx.requestSession.boundSessionToken === null;
    const nativeWithoutBoundSession =
      ctx.nativeAuthorized === true
      && (ctx.requestSession?.boundSessionToken ?? null) === null;
    if (staleOrUnboundToken || nativeWithoutBoundSession) {
      json(req, res, ctx, 403, {
        state: 'unavailable',
        reason: 'unbound_session',
        active: [],
        superseded: [],
      });
      return true;
    }

    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || '').trim();
    if (!SLUG_RE.test(slug)) {
      json(req, res, ctx, 400, { state: 'unavailable', reason: 'invalid_project_slug', active: [], superseded: [] });
      return true;
    }
    if (!ctx.isKnownProject(slug)) {
      json(req, res, ctx, 200, { state: 'unavailable', reason: 'unknown_project', active: [], superseded: [] });
      return true;
    }
    if (slug !== ctx.activeProjectSlug) {
      json(req, res, ctx, 403, { state: 'unavailable', reason: 'active_project_mismatch', active: [], superseded: [] });
      return true;
    }
    if (!ctx.readDecisions) {
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'decisions_unconfigured', active: [], superseded: [] });
      return true;
    }
    try {
      json(req, res, ctx, 200, await ctx.readDecisions({ projectSlug: ctx.activeProjectSlug }));
    } catch {
      json(req, res, ctx, 503, { state: 'unavailable', reason: 'decisions_read_failed', active: [], superseded: [] });
    }
    return true;
  }

  if (path === '/api/knowledge/overview' || path.startsWith('/api/knowledge/overview?')) {
    const unavailablePayload = (reason: string) => ({
      state: 'unavailable' as const,
      contractVersion: K3_OVERVIEW_CONTRACT_VERSION,
      reason,
      publishedCount: null,
      publishedByTier: null,
      heldCount: null,
      discussionRequiredCount: null,
      heldCandidates: [],
      limit: K3_OVERVIEW_HELD_LIMIT,
      truncated: false,
    });

    // Session-scope fail-closed parity with `/api/lifecycle/decisions`:
    // refuse stale/unbound `X-Nous-Session` tokens and native requests without a
    // bound session rather than falling back to the default project.
    const staleOrUnboundToken =
      ctx.requestSession !== undefined
      && ctx.requestSession.sessionToken !== null
      && ctx.requestSession.boundSessionToken === null;
    const nativeWithoutBoundSession =
      ctx.nativeAuthorized === true
      && (ctx.requestSession?.boundSessionToken ?? null) === null;
    if (staleOrUnboundToken || nativeWithoutBoundSession) {
      json(req, res, ctx, 403, unavailablePayload('unbound_session'));
      return true;
    }

    const url = new URL(path, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || '').trim();
    if (!SLUG_RE.test(slug)) {
      json(req, res, ctx, 400, unavailablePayload('invalid_project_slug'));
      return true;
    }
    if (!ctx.isKnownProject(slug)) {
      json(req, res, ctx, 200, unavailablePayload('unknown_project'));
      return true;
    }
    if (slug !== ctx.activeProjectSlug) {
      json(req, res, ctx, 403, unavailablePayload('active_project_mismatch'));
      return true;
    }
    if (!ctx.readKnowledgeOverview) {
      json(req, res, ctx, 503, unavailablePayload('knowledge_overview_unconfigured'));
      return true;
    }
    try {
      json(req, res, ctx, 200, await ctx.readKnowledgeOverview({ projectSlug: ctx.activeProjectSlug }));
    } catch {
      json(req, res, ctx, 503, unavailablePayload('knowledge_overview_read_failed'));
    }
    return true;
  }

  return false;
}
