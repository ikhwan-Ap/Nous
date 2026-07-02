import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import type { ContextPackRole } from '../lib/context/context-pack.js';

export interface ComposeRouteContext {
  allowedOrigins: string[];
  activeProjectSlug: string;
  hermesRoot: string;
  maxMessageChars: number;
  maxBodyBytes: number;
  composeRateLimited: (req: IncomingMessage) => boolean;
  buildContextPack: (input: { hermesRoot: string; projectSlug: string; userInput: string; role: ContextPackRole }) => any;
  summarizeContextPack: (pack: any) => unknown;
  routeTask: (input: { userInput: string; mission: any; evidence: any[]; memoryHit: boolean }) => any;
  runAdvisorLoop: (input: { pack: any; llm: any; route: any }) => Promise<any>;
  runtimeStateSummary: () => unknown;
  llm: any;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ComposeRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

export async function routeCompose(req: IncomingMessage, res: ServerResponse, ctx: ComposeRouteContext): Promise<boolean> {
  if (!(req.method === 'POST' && req.url === '/api/compose')) return false;
  if (ctx.composeRateLimited(req)) {
    json(req, res, ctx, 429, { error: { message: 'compose rate limit exceeded', type: 'rate_limit_error' } }, { 'Retry-After': '60' });
    return true;
  }
  try {
    const body = await readJson(req, ctx.maxBodyBytes) as { input?: unknown; role?: unknown; runAdvisor?: unknown };
    if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
    if (body.input.length > ctx.maxMessageChars) throw new HttpError(413, 'input too large');
    const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
    const pack = ctx.buildContextPack({ hermesRoot: ctx.hermesRoot, projectSlug: ctx.activeProjectSlug, userInput: body.input, role });
    const route = ctx.routeTask({ userInput: body.input, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
    const advisor = body.runAdvisor === true ? await ctx.runAdvisorLoop({ pack, llm: ctx.llm, route }) : null;
    json(req, res, ctx, 200, {
      summary: ctx.summarizeContextPack(pack),
      mission: pack.mission.classification,
      posture: pack.mission.classification.responsePosture,
      pmPersona: pack.pmPersona.patterns,
      authority: pack.authority,
      evidenceCount: pack.evidence.hits.length,
      route: { complexity: route.complexity, primaryRole: route.primaryRole, escalateTo: route.escalateTo, maxIterations: route.maxIterations, verdict: route.verdict, reason: route.reason },
      advisor: advisor ? { verdict: advisor.verdict, reason: advisor.reason, blockedByMission: advisor.blockedByMission, stages: advisor.stages.map((s: any) => ({ role: s.role, status: s.status })) } : null,
      runtime: ctx.runtimeStateSummary(),
    });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    json(req, res, ctx, status, { error: { message: err instanceof Error ? err.message : String(err) } });
  }
  return true;
}
