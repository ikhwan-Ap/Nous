/**
 * Alerts API routes.
 * Extracted from nous-v2-server.ts (Batch R1).
 *
 * Endpoints:
 *   GET  /api/alerts                          → list alerts
 *   POST /api/alerts                          → create alert
 *   POST /api/alerts/:id/acknowledge          → acknowledge single alert
 *   POST /api/alerts/acknowledge-all          → bulk acknowledge
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { readJson } from '../lib/http/json.js';
import { HttpError } from '../lib/http/errors.js';
import type { AlertSeverity, AlertRow, ListAlertsOptions, CreateAlertInput } from '../lib/reporting/alerts.js';

export interface AlertsRouteContext {
  databaseUrl: string;
  activeProjectSlug: string | null;
  maxBodyBytes: number;
  allowedOrigins: string[];
  listAlerts: (dbUrl: string, opts: ListAlertsOptions) => Promise<AlertRow[]>;
  createAlert: (dbUrl: string, alert: CreateAlertInput) => Promise<AlertRow>;
  acknowledgeAlertById: (dbUrl: string, id: string, ackBy: string) => Promise<AlertRow | null>;
  acknowledgeAlertsBulk: (dbUrl: string, opts: { by: string; fromStatus?: string; projectId?: string | null }) => Promise<number>;
  resolveProjectId?: (projectSlug: string) => Promise<string | null>;
}

/**
 * Handle GET /api/alerts — list currently open alerts.
 */
async function handleListAlerts(req: IncomingMessage, res: ServerResponse, ctx: AlertsRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const url = new URL(req.url || '', 'http://localhost');
    const severity = url.searchParams.get('severity') || undefined;
    const status = url.searchParams.get('status') || undefined;
    const limit = Math.min(Number(url.searchParams.get('limit') || '50'), 200);
    // Scope comes from the server's active project, never the query: a caller
    // must not be able to select which project's alerts it reads. With no
    // server-owned scope we fail closed rather than listing every project.
    const projectSlug = ctx.activeProjectSlug?.trim() || '';
    if (!projectSlug) {
      res.writeHead(503, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'project_scope_unavailable' }, alerts: [] }));
      return;
    }
    const alerts = await ctx.listAlerts(ctx.databaseUrl, { severity, status, projectSlug, limit });
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ alerts, count: alerts.length }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(503, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg }, alerts: [] }));
  }
}

/**
 * Handle POST /api/alerts — create a new alert.
 */
async function handleCreateAlert(req: IncomingMessage, res: ServerResponse, ctx: AlertsRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const body = await readJson(req, ctx.maxBodyBytes) as Record<string, unknown>;
    const source = String(body.source || '').slice(0, 64);
    const severityRaw = String(body.severity || 'medium');
    const summary = String(body.summary || '').slice(0, 320);
    if (!source || !summary) throw new HttpError(400, 'source and summary are required');
    if (!['low', 'medium', 'high', 'critical'].includes(severityRaw)) throw new HttpError(400, 'invalid severity');
    const created = await ctx.createAlert(ctx.databaseUrl, {
      source,
      eventType: typeof body.eventType === 'string' ? body.eventType.slice(0, 64) : undefined,
      severity: severityRaw as AlertSeverity,
      summary,
      detail: typeof body.detail === 'string' ? body.detail.slice(0, 4000) : undefined,
      payload: typeof body.payload === 'object' && body.payload ? body.payload as Record<string, unknown> : {},
      projectSlug: typeof body.projectSlug === 'string' ? body.projectSlug : undefined,
      correlationId: typeof body.correlationId === 'string' ? body.correlationId : undefined,
    });
    res.writeHead(201, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ alert: created }));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 400;
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Handle POST /api/alerts/:id/acknowledge — acknowledge a single alert.
 */
async function handleAcknowledgeById(req: IncomingMessage, res: ServerResponse, ctx: AlertsRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const url = req.url || '';
    const match = url.match(/^\/api\/alerts\/([0-9a-f-]{36})\/acknowledge$/);
    if (!match) {
      res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid alert acknowledge URL' } }));
      return;
    }
    const alertId = match[1];
    const body = await readJson(req, ctx.maxBodyBytes).catch(() => ({})) as { acknowledgedBy?: unknown };
    const ackBy = typeof body.acknowledgedBy === 'string' ? body.acknowledgedBy.slice(0, 120) : 'dashboard';
    const updated = await ctx.acknowledgeAlertById(ctx.databaseUrl, alertId, ackBy);
    if (!updated) {
      res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'alert not found or already acknowledged' } }));
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ alert: updated }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Handle POST /api/alerts/acknowledge-all — bulk acknowledge alerts.
 */
async function handleAcknowledgeAll(req: IncomingMessage, res: ServerResponse, ctx: AlertsRouteContext) {
  const headers = corsHeaders(req, ctx.allowedOrigins);
  try {
    const url = new URL(req.url || '', 'http://localhost');
    const statusFilter = url.searchParams.get('status') || undefined;
    const body = await readJson(req, ctx.maxBodyBytes).catch(() => ({})) as { acknowledgedBy?: unknown; projectSlug?: unknown };
    const ackBy = typeof body.acknowledgedBy === 'string' ? body.acknowledgedBy.slice(0, 120) : 'dashboard-bulk';
    // A body-supplied projectSlug must not select whose alerts get acknowledged.
    const projectSlug = ctx.activeProjectSlug;
    let projectId: string | null = null;
    if (projectSlug && ctx.resolveProjectId) {
      projectId = await ctx.resolveProjectId(projectSlug);
    }
    const updated = await ctx.acknowledgeAlertsBulk(ctx.databaseUrl, {
      by: ackBy,
      fromStatus: statusFilter,
      projectId,
    });
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ updated, projectSlug: projectSlug ?? null, fromStatus: statusFilter ?? null }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.writeHead(500, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: msg } }));
  }
}

/**
 * Route dispatcher for alerts endpoints.
 * Returns true if the request was handled, false otherwise.
 */
export async function routeAlerts(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AlertsRouteContext,
): Promise<boolean> {
  const url = req.url || '';

  // GET /api/alerts
  if (req.method === 'GET' && (url === '/api/alerts' || url.startsWith('/api/alerts?'))) {
    await handleListAlerts(req, res, ctx);
    return true;
  }

  // POST /api/alerts
  if (req.method === 'POST' && url === '/api/alerts') {
    await handleCreateAlert(req, res, ctx);
    return true;
  }

  // POST /api/alerts/:id/acknowledge
  if (req.method === 'POST' && /^\/api\/alerts\/[0-9a-f-]{36}\/acknowledge$/.test(url)) {
    await handleAcknowledgeById(req, res, ctx);
    return true;
  }

  // POST /api/alerts/acknowledge-all
  if (req.method === 'POST' && (url === '/api/alerts/acknowledge-all' || url.startsWith('/api/alerts/acknowledge-all?'))) {
    await handleAcknowledgeAll(req, res, ctx);
    return true;
  }

  return false;
}