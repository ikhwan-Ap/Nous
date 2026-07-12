import type { IncomingMessage, ServerResponse } from 'http';
import { randomUUID } from 'crypto';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import type { ContextPackRole } from '../lib/context/context-pack.js';

export interface AdvisorRouteContext {
  allowedOrigins: string[];
  maxBodyBytes?: number;
  maxMessageChars?: number;
  advisorJobs: Map<string, any>;
  listPersistedAdvisorJobs: (limit: number) => Promise<any[]>;
  getPersistedAdvisorJob: (id: string) => Promise<any | null>;
  composeRateLimited?: (req: IncomingMessage) => boolean;
  resolveSession?: (req: IncomingMessage, body: any, opts: { autoInit: boolean }) => Promise<{ projectSlug: string; source?: string }>;
  sanitizePromptInjection?: (input: string) => { sanitized: string };
  advisorRolesFromBody?: (body: { roles?: unknown; mode?: unknown }) => { mode: 'team_review' | 'execution' | 'custom'; roles: string[] };
  enqueueAdvisorJob?: (job: any, role: ContextPackRole, timeoutMs: number) => void;
  runtimeStateSummary?: () => unknown;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: AdvisorRouteContext, status: number, payload: unknown) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

export async function routeAdvisor(req: IncomingMessage, res: ServerResponse, ctx: AdvisorRouteContext): Promise<boolean> {
  const url = req.url || '';

  if (req.method === 'POST' && url === '/api/advisor/run') {
    if (!ctx.composeRateLimited || !ctx.resolveSession || !ctx.sanitizePromptInjection || !ctx.advisorRolesFromBody || !ctx.enqueueAdvisorJob || !ctx.runtimeStateSummary) return false;
    if (ctx.composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'advisor rate limit exceeded', type: 'rate_limit_error' } }));
      return true;
    }
    try {
      const body = await readJson(req, ctx.maxBodyBytes ?? 1024 * 1024) as { input?: unknown; role?: unknown; roles?: unknown; mode?: unknown; parallel?: unknown; source?: unknown; timeoutMs?: unknown; pmApproved?: unknown; approvalScope?: unknown; strictWorkerJson?: unknown; artifactOnly?: unknown; safeExecutor?: unknown; applyPatches?: unknown; allowedFiles?: unknown; autoLoop?: unknown; maxLoops?: unknown; forcedCommands?: unknown; modelOverrides?: unknown; externalWorkers?: unknown; caseId?: unknown };
      if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
      if (body.input.length > (ctx.maxMessageChars ?? 20_000)) throw new HttpError(413, 'input too large');
      const resolved = await ctx.resolveSession(req, body, { autoInit: true });
      const input = ctx.sanitizePromptInjection(body.input).sanitized;
      const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
      const { mode, roles } = ctx.advisorRolesFromBody(body);
      const parallel = body.parallel !== false;
      const timeoutMs = Math.max(5_000, Math.min(180_000, Number(body.timeoutMs) || 30_000));
      const pmApproved = body.pmApproved === true;
      const approvalScope = typeof body.approvalScope === 'string' ? body.approvalScope.trim().slice(0, 200) : undefined;
      const strictWorkerJson = body.strictWorkerJson === false ? false : pmApproved;
      const artifactOnly = body.artifactOnly === false ? false : strictWorkerJson;
      const maxLoops = Math.max(0, Math.min(3, Number(body.maxLoops) || 1));
      const allowedFiles = (Array.isArray(body.allowedFiles) ? body.allowedFiles.filter((p): p is string => typeof p === 'string').slice(0, 50) : [])
        .map((p) => p.replace(/\\/g, '/').trim())
        .filter((p) => p && !p.includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p));
      const scopedPmApproval = Boolean(pmApproved && strictWorkerJson && approvalScope && allowedFiles.length > 0);
      const safeExecutor = Boolean(body.safeExecutor === true && pmApproved && approvalScope);
      const applyPatches = body.applyPatches === false ? false : scopedPmApproval;
      const autoLoop = body.autoLoop === false ? false : scopedPmApproval;
      const forcedCommands = Array.isArray(body.forcedCommands) ? body.forcedCommands.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 5) : [];
      const externalWorkers = body.externalWorkers === true;
      const caseId = typeof body.caseId === 'string' && body.caseId.trim() ? body.caseId.trim().slice(0, 50) : undefined;
      const requestedModelOverrides = body.modelOverrides && typeof body.modelOverrides === 'object' && !Array.isArray(body.modelOverrides)
        ? Object.fromEntries(Object.entries(body.modelOverrides as Record<string, unknown>)
          .filter(([roleKey, model]) => roles.includes(roleKey) && typeof model === 'string' && model.trim().length > 0 && model.length <= 160)
          .map(([roleKey, model]) => [roleKey, (model as string).trim()]))
        : {};
      const id = `adv_${Date.now()}_${randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      const job: any = { id, status: 'accepted', input, mode, roles, parallel, createdAt: now, updatedAt: now, projectSlug: resolved.projectSlug, source: String(body.source || resolved.source || 'http'), pmApproved, approvalScope, strictWorkerJson, artifactOnly, safeExecutor, applyPatches, allowedFiles, autoLoop, maxLoops, forcedCommands, externalWorkers, caseId, requestedModelOverrides, stages: [], runtime: ctx.runtimeStateSummary() };
      ctx.advisorJobs.set(id, job);
      ctx.enqueueAdvisorJob(job, role, timeoutMs);
      json(req, res, ctx, 202, {
        jobId: id,
        status: job.status,
        mode,
        roles,
        parallel,
        project: resolved.projectSlug,
        poll: `/api/advisor/jobs/${id}`,
        concurrency: job.concurrency,
        queuePosition: job.queuePosition ?? null,
        pmApproved,
        approvalScope: approvalScope ?? null,
        strictWorkerJson,
        artifactOnly,
        safeExecutor,
        applyPatches,
        allowedFiles,
        autoLoop,
        maxLoops,
        externalWorkers,
        caseId: caseId ?? null,
        modelOverrides: requestedModelOverrides,
        note: pmApproved ? 'Hermes v2 advisor accepted with bounded autonomous loop: project-scoped artifacts, allowedFiles-only patches, and per-project write lock.' : 'Hermes v2 direct advisor job accepted. No executor unlock.',
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
    }
    return true;
  }

  if (req.method === 'GET' && (url === '/api/advisor/jobs' || url.startsWith('/api/advisor/jobs?'))) {
    let dbJobs: any[] = [];
    try {
      dbJobs = await ctx.listPersistedAdvisorJobs(50);
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('advisor jobs DB list failed', err instanceof Error ? err.message : String(err));
    }
    const dbIds = new Set(dbJobs.map((job) => job.id));
    const memoryJobs = Array.from(ctx.advisorJobs.values())
      .filter((job) => !dbIds.has(job.id))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .map((job) => ({
        id: job.id,
        status: job.status,
        mode: job.mode,
        roles: job.roles,
        parallel: job.parallel,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        projectSlug: job.projectSlug,
        source: job.source,
        pmApproved: job.pmApproved,
        approvalScope: job.approvalScope ?? null,
        applyPatches: job.applyPatches,
        safeExecutor: job.safeExecutor,
        stageCount: Array.isArray(job.stages) ? job.stages.length : 0,
        inputPreview: typeof job.input === 'string' ? job.input.slice(0, 160) : '',
        verdict: job.verdict ?? null,
        reason: job.reason ?? null,
      }));
    const all = [...dbJobs, ...memoryJobs]
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, 50);
    json(req, res, ctx, 200, { generatedAt: new Date().toISOString(), source: dbJobs.length ? 'db_first' : 'memory', count: all.length, jobs: all });
    return true;
  }

  if (req.method === 'GET' && url.startsWith('/api/advisor/jobs/')) {
    const id = decodeURIComponent(url.slice('/api/advisor/jobs/'.length).split('?')[0]);
    try {
      const persisted = await ctx.getPersistedAdvisorJob(id);
      if (persisted) {
        json(req, res, ctx, 200, { ...persisted, source: 'db' });
        return true;
      }
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('advisor job DB detail failed', err instanceof Error ? err.message : String(err));
    }
    const job = ctx.advisorJobs.get(id);
    if (!job) {
      json(req, res, ctx, 404, { error: { message: 'advisor job not found or expired' } });
      return true;
    }
    json(req, res, ctx, 200, job);
    return true;
  }

  return false;
}
