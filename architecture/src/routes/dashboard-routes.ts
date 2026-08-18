import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';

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
}

function html(req: IncomingMessage, res: ServerResponse, ctx: DashboardRouteContext, status: number, body: string, contentType = 'text/html; charset=utf-8') {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }));
  res.end(body);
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
