/**
 * Read-only lifecycle overview route.
 * GET /api/lifecycle/overview?projectSlug=<slug>
 * Bounded output, stable unavailable reasons, no raw payloads.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import type { LifecycleOverviewResult } from '../lib/lifecycle/overview.js';

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export interface LifecycleRouteContext {
  allowedOrigins: string[];
  activeProjectSlug: string;
  isKnownProject: (slug: string) => boolean;
  readOverview: (input: { projectSlug: string }) => Promise<LifecycleOverviewResult>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: LifecycleRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));
  res.end(JSON.stringify(payload));
}

export async function routeLifecycle(req: IncomingMessage, res: ServerResponse, ctx: LifecycleRouteContext): Promise<boolean> {
  const path = req.url || '';
  if (req.method !== 'GET' || !(path === '/api/lifecycle/overview' || path.startsWith('/api/lifecycle/overview?'))) return false;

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
  try {
    json(req, res, ctx, 200, await ctx.readOverview({ projectSlug: slug }));
  } catch {
    // Stable code only: never surface connection strings or driver messages.
    json(req, res, ctx, 503, { state: 'unavailable', reason: 'overview_read_failed' });
  }
  return true;
}
