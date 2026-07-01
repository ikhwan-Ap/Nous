import type { IncomingMessage, ServerResponse } from 'http';
import { readFileSync } from 'fs';
import { extname, join } from 'path';
import { corsHeaders } from '../http/cors.js';
import { HttpError } from '../http/errors.js';
import { readJson } from '../http/json.js';

export interface DashboardRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  activeProjectSlug: string;
  defaultProjectSlug: string;
  smokeSummaryPayload: (slug: string) => unknown;
  smokeChecklistSummary: (slug: string) => unknown;
  smokeChecklistV2Payload: (slug: string) => unknown;
  toggleSmokeChecklistItem: (slug: string, sectionId: string, groupLabel: string, itemIndex: number, checked: boolean) => unknown;
  updateSmokeChecklistNotes: (slug: string, sectionId: string, notes: { result?: string; screenshot?: string }) => unknown;
  updateSmokeChecklistSignoff: (slug: string, sectionId: string, signoff: Record<string, string>) => unknown;
  dashboardPlansPayload: () => unknown;
  dashboardEvidencePayload: () => unknown;
  dashboardSettingsPayload: () => unknown;
  landingHtml?: () => string;
  dashboardDir?: string;
}

function html(req: IncomingMessage, res: ServerResponse, ctx: DashboardRouteContext, status: number, body: string, contentType = 'text/html; charset=utf-8') {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }));
  res.end(body);
}

function analyticsDashboardHtml(ctx: DashboardRouteContext): string {
  try {
    return readFileSync(join(ctx.dashboardDir ?? '', 'index.html'), 'utf8');
  } catch {
    return '<!doctype html><html><head><title>Hermes Dashboard</title></head><body style="background:#0a0e14;color:#e2e8f0;font-family:system-ui;padding:40px"><h1>Dashboard not found</h1><p style="color:#94a3b8">Missing dashboard/index.html. Rebuild dashboard assets.</p></body></html>';
  }
}

function serveStatic(pathname: string, ctx: DashboardRouteContext): { body: string; contentType: string } | null {
  const normalized = pathname.replace(/^\/dashboard\//, '').replace(/\.\./g, '');
  const allowed = ['index.html', 'dashboard.css', 'dashboard.js', 'dashboard-memory-graph.js'];
  if (!allowed.includes(normalized)) return null;
  try {
    const body = readFileSync(join(ctx.dashboardDir ?? '', normalized), 'utf8');
    const ext = extname(normalized);
    const mimes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
    return { body, contentType: mimes[ext] || 'text/plain' };
  } catch { return null; }
}

function json(req: IncomingMessage, res: ServerResponse, ctx: DashboardRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function slugFrom(req: IncomingMessage, ctx: DashboardRouteContext) {
  const u = new URL(req.url || '', 'http://x');
  return (u.searchParams.get('projectSlug') || ctx.activeProjectSlug || ctx.defaultProjectSlug).trim();
}

function routeError(req: IncomingMessage, res: ServerResponse, ctx: DashboardRouteContext, err: unknown) {
  const status = err instanceof HttpError ? err.status : 500;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, ctx, status, { error: msg });
}

export async function routeDashboard(req: IncomingMessage, res: ServerResponse, ctx: DashboardRouteContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && (path === '/' || path === '/index.html') && ctx.landingHtml) {
    html(req, res, ctx, 200, ctx.landingHtml());
    return true;
  }

  if (req.method === 'GET' && (path === '/dashboard' || path === '/dashboard.html' || path === '/dashboard/' || path === '/dashboard-legacy' || path === '/dashboard-legacy/' || path === '/dashboard-legacy.html')) {
    html(req, res, ctx, 200, analyticsDashboardHtml(ctx));
    return true;
  }

  if (req.method === 'GET' && path.startsWith('/dashboard/')) {
    const static_ = serveStatic(path.split('?')[0], ctx);
    if (static_) html(req, res, ctx, 200, static_.body, static_.contentType);
    else html(req, res, ctx, 404, 'not found', 'text/plain');
    return true;
  }

  if (req.method === 'GET' && (path === '/api/smoke/summary' || path.startsWith('/api/smoke/summary?'))) {
    json(req, res, ctx, 200, ctx.smokeSummaryPayload(slugFrom(req, ctx)));
    return true;
  }

  if (req.method === 'GET' && (path === '/api/smoke/checklist' || path.startsWith('/api/smoke/checklist?'))) {
    json(req, res, ctx, 200, ctx.smokeChecklistSummary(slugFrom(req, ctx)));
    return true;
  }

  if (req.method === 'GET' && (path === '/api/smoke/checklist/v2' || path.startsWith('/api/smoke/checklist/v2?'))) {
    json(req, res, ctx, 200, ctx.smokeChecklistV2Payload(slugFrom(req, ctx)));
    return true;
  }

  if (req.method === 'POST' && path === '/api/smoke/checklist/toggle') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string; sectionId: string; groupLabel: string; itemIndex: number; checked: boolean };
      const slug = (body.projectSlug || ctx.activeProjectSlug || ctx.defaultProjectSlug).trim();
      if (!body.sectionId || !body.groupLabel || body.itemIndex == null || body.checked == null) {
        json(req, res, ctx, 400, { error: 'sectionId, groupLabel, itemIndex, checked required' });
        return true;
      }
      json(req, res, ctx, 200, ctx.toggleSmokeChecklistItem(slug, body.sectionId, body.groupLabel, body.itemIndex, body.checked));
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'POST' && path === '/api/smoke/checklist/notes') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string; sectionId: string; result?: string; screenshot?: string };
      const slug = (body.projectSlug || ctx.activeProjectSlug || ctx.defaultProjectSlug).trim();
      if (!body.sectionId) { json(req, res, ctx, 400, { error: 'sectionId required' }); return true; }
      json(req, res, ctx, 200, ctx.updateSmokeChecklistNotes(slug, body.sectionId, { result: body.result, screenshot: body.screenshot }));
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'POST' && path === '/api/smoke/checklist/signoff') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: string; sectionId: string; date?: string; tester?: string; verdict?: string };
      const slug = (body.projectSlug || ctx.activeProjectSlug || ctx.defaultProjectSlug).trim();
      if (!body.sectionId) { json(req, res, ctx, 400, { error: 'sectionId required' }); return true; }
      const signoff: Record<string, string> = {};
      if (body.date !== undefined) signoff.date = body.date;
      if (body.tester !== undefined) signoff.tester = body.tester;
      if (body.verdict !== undefined) signoff.verdict = body.verdict;
      json(req, res, ctx, 200, ctx.updateSmokeChecklistSignoff(slug, body.sectionId, signoff));
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/dashboard/plans' || path.startsWith('/api/dashboard/plans?'))) {
    json(req, res, ctx, 200, ctx.dashboardPlansPayload());
    return true;
  }

  if (req.method === 'GET' && (path === '/api/dashboard/evidence' || path.startsWith('/api/dashboard/evidence?'))) {
    json(req, res, ctx, 200, ctx.dashboardEvidencePayload());
    return true;
  }

  if (req.method === 'GET' && (path === '/api/dashboard/settings' || path.startsWith('/api/dashboard/settings?'))) {
    json(req, res, ctx, 200, ctx.dashboardSettingsPayload());
    return true;
  }

  return false;
}
