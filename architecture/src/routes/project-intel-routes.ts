import { existsSync, readFileSync } from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { join } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import type { AuditEventInput } from '../lib/reporting/control-room.js';
import { normalizeProjectSlug } from '../lib/persistence/project-ensure.js';
import type { GraphifyNotesResult, GraphifyQueryResult, GraphifyStatus, GraphifyViewResult } from '../lib/integrations/graphify.js';
import type {
  GraphifyRebuildRefusal,
  GraphifyRebuildRequestInput,
  GraphifyRebuildRequestResult,
} from '../lib/lifecycle/graphify-rebuild-request.js';

export interface ProjectIntelRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  nousRoot: string;
  activeProjectSlug: string;
  mutationRateLimited: (req: IncomingMessage) => boolean;
  checkGraphifyStatus: (nousRoot: string, projectSlug: string) => Promise<GraphifyStatus>;
  graphifyOutputDir: (nousRoot: string, projectSlug: string) => string;
  graphifyViewDto: (nousRoot: string, projectSlug: string) => GraphifyViewResult;
  runGraphifyQuery: (nousRoot: string, projectSlug: string, question: string) => Promise<GraphifyQueryResult>;
  generateGraphifyNotes: (nousRoot: string, projectSlug: string) => GraphifyNotesResult;
  /**
   * Durable rebuild request seam. Injected, never constructed here: this module
   * owns request shape and status mapping, the caller owns the ledger and the
   * database handle. When it is absent the surface has no durable store, so the
   * rebuild endpoints fail closed instead of echoing an acceptance they cannot
   * back — the same law `/api/host-control/events` follows.
   */
  requestGraphifyRebuild?: (input: GraphifyRebuildRequestInput) => Promise<GraphifyRebuildRequestResult>;
  writeAuditEvent: (nousRoot: string, event: AuditEventInput) => { accepted: boolean; event: AuditEventInput & { ts?: string } };
}

/**
 * Bounded HTTP status per closed refusal reason.
 *
 * The failure statuses are 503 rather than 500 for the same reason the
 * host-control ingest uses it: the request was well-formed and the operator
 * may retry it. `authority_unavailable` is deliberately NOT 404 — a registry
 * or ledger outage is not evidence that the project is unregistered.
 *
 * Typed as a total Record over `GraphifyRebuildRefusal`, so adding a reason
 * without giving it a status is a compile error rather than a silent fallback.
 */
const REBUILD_REFUSAL_STATUS: Record<GraphifyRebuildRefusal, number> = {
  invalid_project: 400,
  unregistered_project: 404,
  append_failed: 503,
  authority_unavailable: 503,
  request_failed: 503,
};

function json(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function rateLimited(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, label: string): boolean {
  if (!ctx.mutationRateLimited(req)) return false;
  res.writeHead(429, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
  res.end(JSON.stringify({ error: { message: `${label} rate limit exceeded`, type: 'rate_limit_error' } }));
  return true;
}

function error(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext, err: unknown, fallbackStatus = 400) {
  const status = err instanceof HttpError ? err.status : fallbackStatus;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, ctx, status, { error: { message: msg } });
}

function parseRequestUrl(rawUrl: string): URL {
  try {
    return new URL(rawUrl, 'http://localhost');
  } catch {
    throw new HttpError(400, 'invalid request url');
  }
}

function resolveScopedProjectSlug(
  rawSlug: unknown,
  activeProjectSlug: string,
  opts: { required?: boolean; invalidMessage?: string } = {},
): string {
  const missing = rawSlug === undefined || rawSlug === null
    || (typeof rawSlug === 'string' && rawSlug.trim() === '');
  if (missing) {
    if (opts.required) {
      throw new HttpError(400, opts.invalidMessage ?? 'projectSlug is required');
    }
    if (!activeProjectSlug) {
      throw new HttpError(403, 'active_project_mismatch');
    }
    return activeProjectSlug;
  }
  let slug: string;
  try {
    slug = normalizeProjectSlug(rawSlug);
  } catch (err) {
    const msg = opts.invalidMessage ?? (err instanceof Error ? err.message : 'invalid projectSlug');
    throw new HttpError(400, msg);
  }
  if (!activeProjectSlug || slug !== activeProjectSlug) {
    throw new HttpError(403, 'active_project_mismatch');
  }
  return slug;
}

export async function routeProjectIntel(req: IncomingMessage, res: ServerResponse, ctx: ProjectIntelRouteContext): Promise<boolean> {
  const rawUrl = req.url || '';

  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/status')) {
    let slug: string;
    try {
      const url = parseRequestUrl(rawUrl);
      slug = resolveScopedProjectSlug(url.searchParams.get('projectSlug'), ctx.activeProjectSlug);
    } catch (err) {
      error(req, res, ctx, err, 400);
      return true;
    }
    try {
      json(req, res, ctx, 200, await ctx.checkGraphifyStatus(ctx.nousRoot, slug));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(req, res, ctx, 503, { available: false, error: msg });
    }
    return true;
  }

  // Read-only structural view over the published graph. The caller names a project,
  // never a path; unreadable graphs fail closed rather than looking empty.
  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/view')) {
    let slug: string;
    try {
      const url = parseRequestUrl(rawUrl);
      // Explicit slug required, like /api/graphify/report: an implicit fallback could
      // silently render a different project's structure than the caller asked for.
      slug = resolveScopedProjectSlug(url.searchParams.get('projectSlug'), ctx.activeProjectSlug, {
        required: true,
        invalidMessage: 'graphify_view_invalid_project',
      });
    } catch (err) {
      error(req, res, ctx, err, 400);
      return true;
    }
    const result = ctx.graphifyViewDto(ctx.nousRoot, slug);
    if (!result.ok) {
      json(req, res, ctx, result.reason === 'graphify_view_invalid_project' ? 400 : 409, {
        error: { message: result.reason },
      });
      return true;
    }
    json(req, res, ctx, 200, result.view);
    return true;
  }

  if (req.method === 'GET' && rawUrl.startsWith('/api/graphify/report')) {
    try {
      const url = parseRequestUrl(rawUrl);
      const slug = resolveScopedProjectSlug(url.searchParams.get('projectSlug'), ctx.activeProjectSlug, {
        required: true,
      });
      const reportPath = join(ctx.graphifyOutputDir(ctx.nousRoot, slug), 'GRAPH_REPORT.md');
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
      const projectSlug = resolveScopedProjectSlug(body.projectSlug, ctx.activeProjectSlug);
      const question = body.question || '';
      const result = await ctx.runGraphifyQuery(ctx.nousRoot, projectSlug, question);
      ctx.writeAuditEvent(ctx.nousRoot, { source: 'http', eventType: 'graphify_query', projectSlug, severity: 'low', summary: `graphify query: ${question}`, payload: { question, nodes: result.nodes } });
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
      const projectSlug = resolveScopedProjectSlug(body.projectSlug, ctx.activeProjectSlug);
      const result = ctx.generateGraphifyNotes(ctx.nousRoot, projectSlug);
      ctx.writeAuditEvent(ctx.nousRoot, { source: 'http', eventType: 'graphify_notes', projectSlug, severity: 'low', summary: `graphify notes: ${projectSlug} (${result.files.length} files)`, payload: { files: result.files, counts: result.counts } });
      json(req, res, ctx, 200, result);
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  // Both rebuild endpoints record an ASK and return. They do not build,
  // prepare, copy, rename, or publish: `graphify_schedule` (G2) prepares and
  // `graphify_publication` (G3) remains the only writer. The answer is
  // deliberately 202 with a request status rather than 200 with graph counts —
  // the graph has not changed when this response is written, and claiming node
  // or edge totals here would be a lie the surface cannot back.
  if (req.method === 'POST' && (rawUrl === '/api/projects/build-graphify' || rawUrl === '/api/projects/import-graphify')) {
    if (rateLimited(req, res, ctx, 'rebuild')) return true;
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string; slug?: string };
      // Shape first: an unshaped slug never reaches the durable seam.
      const primaryRawSlug = body.projectSlug !== undefined && body.projectSlug !== ''
        ? body.projectSlug
        : body.slug;
      const projectSlug = resolveScopedProjectSlug(primaryRawSlug, ctx.activeProjectSlug);
      if (body.projectSlug && body.slug) {
        resolveScopedProjectSlug(body.slug, ctx.activeProjectSlug);
      }
      // No caller path, no caller ignore flags, no caller name. The registered
      // source root is resolved by the worker from the project registry, so a
      // request cannot select a tree to index.
      if (!ctx.requestGraphifyRebuild) {
        json(req, res, ctx, 503, { error: { message: 'graphify_rebuild_unavailable' } });
        return true;
      }
      // The seam is contracted to be total, but it is injected, so a throwing
      // implementation must not reach the broad handler below: that maps an
      // unknown error to 400 and would tell the operator a well-formed request
      // was malformed. A caught error is reported as a bare reason — never the
      // thrown text, which carries driver and connection detail.
      let result: GraphifyRebuildRequestResult;
      try {
        result = await ctx.requestGraphifyRebuild({
          registeredProjectSlug: projectSlug,
          reason: 'operator_request',
        });
      } catch {
        json(req, res, ctx, 503, { error: { message: 'authority_unavailable' } });
        return true;
      }
      if (!result.ok) {
        json(req, res, ctx, REBUILD_REFUSAL_STATUS[result.reason] ?? 503, { error: { message: result.reason } });
        return true;
      }
      // Audit the ask, never a completion: no path, no source body, no counts.
      //
      // BEST-EFFORT, AND DELIBERATELY AFTER THE APPEND. The lifecycle event in
      // PostgreSQL is the authority; this is the secondary human-readable
      // ledger, and it is synchronous filesystem I/O (mkdirSync /
      // appendFileSync / aggregate refresh) that can fail on a full disk, a
      // permission change, or a vanished directory. By the time it runs the ask
      // is already durable, so letting its failure reach the handler below
      // would answer 400 for a request that IS recorded — and because
      // `requestedAt` is part of the event identity, the operator's retry would
      // mint ANOTHER distinct ask rather than dedupe onto the first.
      //
      // So the failure is caught and dropped here: no detail is surfaced (the
      // error carries a filesystem path and errno), no second lifecycle event
      // is appended to compensate, and the response still reports exactly what
      // the authority accepted. Losing a line in a convenience log is strictly
      // better than lying about durable state.
      try {
        ctx.writeAuditEvent(ctx.nousRoot, {
          source: 'http',
          eventType: 'graphify_rebuild_requested',
          projectSlug,
          severity: 'low',
          summary: `graphify rebuild ${result.status}: ${projectSlug}`,
          payload: { status: result.status, eventId: result.eventId },
        });
      } catch {
        /* secondary ledger only; the durable ask stands */
      }
      json(req, res, ctx, 202, { status: result.status, projectSlug, eventId: result.eventId });
    } catch (err) {
      error(req, res, ctx, err);
    }
    return true;
  }

  return false;
}
