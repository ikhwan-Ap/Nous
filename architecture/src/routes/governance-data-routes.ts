import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';

export interface GovernanceDataRouteContext {
  allowedOrigins: string[];
  maxBodyBytes: number;
  hermesRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  defaultProjectSlug: string;
  composeRateLimited: (req: IncomingMessage) => boolean;
  controlRoomDbUnavailable: (err: unknown) => boolean;
  emptyTokenMetrics: (projectSlug: string | undefined, days: number) => unknown;
  wantsDebug: (req: IncomingMessage) => boolean;
  listControlRoomSessions: (databaseUrl: string, projectSlug?: string) => Promise<Array<{ sessionToken: string; redactedToken: string; activeProject: string; eventSource: string; expiresAt: string }>>;
  tokenMetrics: (databaseUrl: string, projectSlug: string | undefined, days: number) => Promise<unknown>;
  validateAuditEvent: (body: unknown) => any;
  writeAuditEvent: (hermesRoot: string, event: any) => { accepted: boolean; event: { ts: string } };
  ingestAuditEventToMemory: (databaseUrl: string, projectSlug: string, event: any) => Promise<unknown>;
  readAuditEvents: (hermesRoot: string, limit: number, projectSlug?: string) => unknown[];
  resolveProjectRoot: (hermesRoot: string, slug: string) => string;
  buildMdIndex: (input: { hermesRoot: string; projectSlug: string; projectRoot: string; write: boolean }) => unknown;
  recordImplementationEvent: (hermesRoot: string, input: any) => unknown;
  readImplementationEvents: (hermesRoot: string, slug: string, limit: number) => unknown[];
  riskLogs: (databaseUrl: string, projectSlug?: string, limit?: number) => Promise<unknown>;
  storeFeedback: (deps: { databaseUrl: string; projectSlug: string }, input: any) => Promise<unknown>;
  getCodeIndex: (root: string) => any;
  searchSourcesForTopic: (input: any, topic: any) => any[];
  getRegistryIndex: (hermesRoot: string, projectSlug: string) => any;
  searchSources: (question: string, sources: any[], limit: number, index: any) => any[];
  reconcileHighRisk: (input: any) => unknown;
  sanitizePromptInjection: (input: string) => { sanitized: string };
}

function json(req: IncomingMessage, res: ServerResponse, ctx: GovernanceDataRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

function routeError(req: IncomingMessage, res: ServerResponse, ctx: GovernanceDataRouteContext, err: unknown, fallbackStatus = 500) {
  const status = err instanceof HttpError ? err.status : fallbackStatus;
  const msg = err instanceof Error ? err.message : String(err);
  json(req, res, ctx, status, { error: { message: msg } });
}

export async function routeGovernanceData(req: IncomingMessage, res: ServerResponse, ctx: GovernanceDataRouteContext): Promise<boolean> {
  const path = req.url || '';

  if (req.method === 'GET' && (path === '/api/reconcile' || path.startsWith('/api/reconcile?'))) {
    const monorepoRoot = join(ctx.hermesRoot, '..', ctx.activeProjectSlug);
    const code = ctx.getCodeIndex(monorepoRoot);
    const byKind: Record<string, number> = {};
    for (const [kind, set] of code.byKind) byKind[kind] = set.size;
    const byDomain: Record<string, number> = {};
    for (const [dom, set] of code.byDomain) byDomain[dom] = set.size;
    json(req, res, ctx, 200, {
      project: ctx.activeProjectSlug,
      codeIndex: { fileCount: code.fileCount, symbolCount: code.symbols.length, byKind, byDomain, loaded: Boolean(code.loadedFrom) },
      roleSlugs: [...(code.byKind.get('role_slug') ?? [])].sort(),
      scopeRoles: [...(code.byKind.get('scope_role') ?? [])].sort(),
      highRiskDomains: ['rbac', 'tenant', 'stock', 'payment'],
      note: 'Code = source of truth. MD claims reconciled per-query in chat/api responses (field: hermes.reconcile).',
    });
    return true;
  }

  if (req.method === 'POST' && path === '/api/reconcile') {
    if (ctx.composeRateLimited(req)) {
      json(req, res, ctx, 429, { error: { message: 'reconcile rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
      return true;
    }
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { question?: unknown };
      if (typeof body.question !== 'string' || !body.question.trim()) throw new HttpError(400, 'question must be a non-empty string');
      const question = ctx.sanitizePromptInjection(body.question).sanitized;
      const sources = ctx.searchSourcesForTopic({ hermesRoot: ctx.hermesRoot, monorepoRoot: join(ctx.hermesRoot, '..', ctx.activeProjectSlug), hermesMappingRoot: join(ctx.hermesRoot, '..', 'hermes-mapping', 'mapping'), projectSlug: ctx.activeProjectSlug }, 'project');
      const idx = ctx.getRegistryIndex(ctx.hermesRoot, ctx.activeProjectSlug);
      const hits = ctx.searchSources(question, sources, 12, idx);
      const summary = ctx.reconcileHighRisk({ question, hits, monorepoRoot: join(ctx.hermesRoot, '..', ctx.activeProjectSlug) });
      json(req, res, ctx, 200, { project: ctx.activeProjectSlug, reconcile: summary });
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/sessions' || path.startsWith('/api/sessions?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || undefined;
      const debug = ctx.wantsDebug(req);
      const rows = await ctx.listControlRoomSessions(ctx.databaseUrl, projectSlug);
      json(req, res, ctx, 200, { sessions: rows.map((row) => ({ sessionToken: debug ? row.sessionToken : row.redactedToken, activeProject: row.activeProject, eventSource: row.eventSource, expiresAt: row.expiresAt })) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.controlRoomDbUnavailable(err)) json(req, res, ctx, 200, { sessions: [], schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg });
      else json(req, res, ctx, 503, { error: { message: msg }, sessions: [] });
    }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/metrics/tokens' || path.startsWith('/api/metrics/tokens?'))) {
    const url = new URL(path, 'http://localhost');
    const projectSlug = url.searchParams.get('projectSlug') || undefined;
    const days = Number(url.searchParams.get('days') || '7');
    try {
      json(req, res, ctx, 200, await ctx.tokenMetrics(ctx.databaseUrl, projectSlug, days));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.controlRoomDbUnavailable(err)) json(req, res, ctx, 200, { ...(ctx.emptyTokenMetrics(projectSlug, days) as object), warning: msg });
      else json(req, res, ctx, 503, { error: { message: msg } });
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/audit/events') {
    try {
      const event = ctx.validateAuditEvent(await readJson(req, ctx.maxBodyBytes));
      const written = ctx.writeAuditEvent(ctx.hermesRoot, event);
      await ctx.ingestAuditEventToMemory(ctx.databaseUrl, event.projectSlug || ctx.activeProjectSlug, event).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest failed', err instanceof Error ? err.message : String(err)); });
      json(req, res, ctx, 200, { accepted: written.accepted, ts: written.event.ts });
    } catch (err) { routeError(req, res, ctx, err, 400); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/audit/events' || path.startsWith('/api/audit/events?'))) {
    const url = new URL(path, 'http://localhost');
    const limit = Number(url.searchParams.get('limit') || '50');
    const projectSlug = url.searchParams.get('projectSlug') || undefined;
    json(req, res, ctx, 200, { events: ctx.readAuditEvents(ctx.hermesRoot, limit, projectSlug), projectSlug: projectSlug || null });
    return true;
  }

  if (req.method === 'GET' && (path === '/api/signal/audit' || path.startsWith('/api/signal/audit?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const limit = Math.min(Number(url.searchParams.get('limit') || '50'), 200);
      const { getRecentAuditEvents } = await import('../lib/analysis/audit-trail.js');
      const events = await getRecentAuditEvents({ databaseUrl: ctx.databaseUrl, projectSlug: ctx.activeProjectSlug, sessionToken: 'server' }, limit);
      json(req, res, ctx, 200, { events, count: events.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(req, res, ctx, 503, { error: { message: msg }, events: [] });
    }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/md-index' || path.startsWith('/api/md-index?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || ctx.activeProjectSlug;
      const projectRoot = ctx.resolveProjectRoot(ctx.hermesRoot, slug);
      const cachedPath = join(ctx.hermesRoot, 'Hermes', 'registry', `md-index.${slug}.json`);
      const index = url.searchParams.get('refresh') !== '1' && existsSync(cachedPath)
        ? JSON.parse(readFileSync(cachedPath, 'utf8'))
        : ctx.buildMdIndex({ hermesRoot: ctx.hermesRoot, projectSlug: slug, projectRoot, write: true });
      json(req, res, ctx, 200, index);
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'POST' && path === '/api/impl-events') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { projectSlug?: unknown; kind?: unknown; title?: unknown; files?: unknown; commands?: unknown; verify?: unknown; runId?: unknown; source?: unknown };
      const slug = typeof body.projectSlug === 'string' && body.projectSlug.trim() ? body.projectSlug.trim() : ctx.activeProjectSlug;
      const kind = (typeof body.kind === 'string' && ['implementation', 'milestone', 'fix', 'audit', 'decision'].includes(body.kind) ? body.kind : 'implementation') as 'implementation' | 'milestone' | 'fix' | 'audit' | 'decision';
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 240) : '';
      if (!title) throw new HttpError(400, 'title required');
      const event = ctx.recordImplementationEvent(ctx.hermesRoot, {
        projectSlug: slug,
        kind,
        title,
        files: Array.isArray(body.files) ? body.files.filter((p): p is string => typeof p === 'string').slice(0, 50) : undefined,
        commands: Array.isArray(body.commands) ? body.commands.filter((c): c is string => typeof c === 'string').slice(0, 10) : undefined,
        verify: typeof body.verify === 'string' ? body.verify.slice(0, 500) : undefined,
        runId: typeof body.runId === 'string' ? body.runId.slice(0, 80) : undefined,
        source: typeof body.source === 'string' && body.source.trim() ? body.source.slice(0, 80) : 'http',
      });
      json(req, res, ctx, 200, { accepted: true, event });
    } catch (err) { routeError(req, res, ctx, err, 400); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/impl-events' || path.startsWith('/api/impl-events?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || ctx.activeProjectSlug;
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || '50')));
      const events = ctx.readImplementationEvents(ctx.hermesRoot, slug, limit);
      json(req, res, ctx, 200, { projectSlug: slug, count: events.length, events });
    } catch (err) { routeError(req, res, ctx, err); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/storage/summary' || path.startsWith('/api/storage/summary?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const slug = (url.searchParams.get('projectSlug') || ctx.activeProjectSlug || ctx.defaultProjectSlug).trim();
      const { withClient } = await import('../lib/conversation/workspace-state.js');
      const counts = await withClient(ctx.databaseUrl, async (client) => {
        const q = async (sql: string) => {
          try { const r = await client.query(sql, [slug]); return Number(r.rows[0]?.count || 0); } catch { return null; }
        };
        return {
          sessions: await q(`SELECT COUNT(*) FROM workspace_sessions ws JOIN projects p ON p.id=ws.project_id WHERE p.slug=$1`),
          llmMetrics: await q(`SELECT COUNT(*) FROM llm_metrics m JOIN projects p ON p.id=m.project_id WHERE p.slug=$1`),
          riskLogs: await q(`SELECT COUNT(*) FROM risk_heuristic_logs l JOIN projects p ON p.id=l.project_id WHERE p.slug=$1`),
          feedback: await q(`SELECT COUNT(*) FROM feedback f JOIN projects p ON p.id=f.project_id WHERE p.slug=$1`),
          alerts: await q(`SELECT COUNT(*) FROM alerts a JOIN projects p ON p.id=a.project_id WHERE p.slug=$1`),
        };
      });
      json(req, res, ctx, 200, { projectSlug: slug, db: counts, file: { auditEvents: ctx.readAuditEvents(ctx.hermesRoot, 500, slug).length } });
    } catch (err) { routeError(req, res, ctx, err, 503); }
    return true;
  }

  if (req.method === 'GET' && (path === '/api/risk/logs' || path.startsWith('/api/risk/logs?'))) {
    try {
      const url = new URL(path, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || undefined;
      const limit = Number(url.searchParams.get('limit') || '50');
      json(req, res, ctx, 200, { logs: await ctx.riskLogs(ctx.databaseUrl, projectSlug, limit) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.controlRoomDbUnavailable(err)) json(req, res, ctx, 200, { logs: [], schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg });
      else json(req, res, ctx, 503, { error: { message: msg }, logs: [] });
    }
    return true;
  }

  if (req.method === 'POST' && path === '/api/feedback') {
    try {
      const body = await readJson(req, ctx.maxBodyBytes) as { source?: unknown; projectSlug?: unknown; question?: unknown; answer?: unknown; rating?: unknown };
      const question = String(body.question || '').slice(0, 2000);
      const answer = String(body.answer || '').slice(0, 4000);
      const rating = String(body.rating || '');
      const feedbackType = rating === 'good' ? 'reuse' : 'reject';
      await ctx.storeFeedback({ databaseUrl: ctx.databaseUrl, projectSlug: String(body.projectSlug || ctx.activeProjectSlug) }, { question, priorAnswer: answer, feedbackType, signal: rating, detail: String(body.source || 'dashboard') });
      json(req, res, ctx, 200, { accepted: true, feedbackType });
    } catch (err) { routeError(req, res, ctx, err, 400); }
    return true;
  }

  return false;
}
