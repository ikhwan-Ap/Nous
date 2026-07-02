import type { IncomingMessage, ServerResponse } from 'http';
import { corsHeaders } from '../lib/http/cors.js';
import { HttpError } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import { buildContextPack, type ContextPackRole } from '../lib/context/context-pack.js';
import { buildHandoffProposal, executionReadiness, validateHandoff } from '../lib/conversation/handoff.js';
import { runtimeStateSummary } from '../lib/core/runtime-state.js';
import { sanitizePromptInjection } from '../lib/security/redaction.js';

export interface ChatRouteContext {
  allowedOrigins: string[];
  hermesRoot: string;
  databaseUrl: string;
  activeProjectSlug: string;
  maxMessageChars: number;
  openaiModelId: string;
  streamChunkSize: number;
  streamDelayMs: number;
  composeRateLimited: (req: IncomingMessage) => boolean;
  validateMessages: (value: unknown) => any[];
  lastUserMessage: (messages: any[] | undefined) => string;
  resolveSession: (req: IncomingMessage, body: any, opts: { autoInit: boolean }) => Promise<any>;
  meteredLlm: (llm: any, opts: any) => any;
  llm: any;
  detectProjectStack: (hermesRoot: string, projectSlug: string) => { stack: string; languages: string[]; frameworks: string[]; markers: string[] };
  answerWithHermesV2: (question: string, opts: any) => Promise<any>;
  runHermes: (question: string, messages?: any[], projectSlugOverride?: string, llmOverride?: any) => Promise<any>;
  presentAnswer: (result: any, req: IncomingMessage, opts?: { source?: string; wantsDetail?: boolean }) => { answer: string; footer: string | null; debug: boolean };
  maybeAdvisorEnrich: (question: string) => Promise<unknown>;
  chunkText: (text: string, size: number) => string[];
  sleep: (ms: number) => Promise<void>;
}

function json(req: IncomingMessage, res: ServerResponse, ctx: ChatRouteContext, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'application/json', ...extra }));
  res.end(JSON.stringify(payload));
}

function rateLimited(req: IncomingMessage, res: ServerResponse, ctx: ChatRouteContext, label: string): boolean {
  if (!ctx.composeRateLimited(req)) return false;
  json(req, res, ctx, 429, { error: { message: `${label} rate limit exceeded`, type: 'rate_limit_error' } }, { 'Retry-After': '60' });
  return true;
}

export async function routeChat(req: IncomingMessage, res: ServerResponse, ctx: ChatRouteContext): Promise<boolean> {
  const url = req.url || '';

  if (req.method === 'POST' && url === '/api/handoff') {
    if (rateLimited(req, res, ctx, 'handoff')) return true;
    try {
      const body = await readJson(req, ctx.maxMessageChars * 2) as { input?: unknown; role?: unknown; allowedPaths?: unknown };
      if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
      if (body.input.length > ctx.maxMessageChars) throw new HttpError(413, 'input too large');
      const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
      const allowedPaths = Array.isArray(body.allowedPaths) ? body.allowedPaths.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, 64) : [];
      const pack = buildContextPack({ hermesRoot: ctx.hermesRoot, projectSlug: ctx.activeProjectSlug, userInput: body.input, role });
      const proposal = buildHandoffProposal(pack, allowedPaths);
      json(req, res, ctx, 200, {
        mode: 'dry_run',
        note: 'Proposal only. No file edits, no execution. Executor wiring is intentionally absent.',
        proposal,
        validation: validateHandoff(proposal),
        executionReadiness: executionReadiness(),
        runtime: runtimeStateSummary(),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      json(req, res, ctx, status, { error: { message: msg } });
    }
    return true;
  }

  if (req.method === 'GET' && (url === '/v1/models' || url === '/api/models' || url === '/models')) {
    json(req, res, ctx, 200, { object: 'list', data: [{ id: ctx.openaiModelId, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'hermes' }] });
    return true;
  }

  if (req.method === 'POST' && (url === '/v1/chat/completions' || url === '/chat/completions' || url === '/api/chat/completions')) {
    try {
      const body = await readJson(req, ctx.maxMessageChars * 4) as { messages?: unknown; stream?: boolean; source?: unknown; projectSlug?: unknown };
      const messages = ctx.validateMessages(body.messages);
      const question = ctx.lastUserMessage(messages);
      if (!question) {
        json(req, res, ctx, 400, { error: { message: 'no user message' } });
        return true;
      }
      const sanitized = sanitizePromptInjection(question).sanitized;
      const resolved = await ctx.resolveSession(req, body, { autoInit: true });
      const sessionProjectSlug = resolved.projectSlug;
      const wantsDetail = /\b(detail|detailed|sumber|bukti|evidence|lengkap|rinci|panjang|mendalam|full|deep|analisa penuh|analisis penuh)\b/i.test(sanitized);
      const source = String(body.source || 'dashboard');
      const isDashboard = source === 'dashboard' || source === 'n8n' || source === 'chat';
      const stackInfo = ctx.detectProjectStack(ctx.hermesRoot, sessionProjectSlug);
      const requestLlm = ctx.meteredLlm(ctx.llm, { projectId: resolved.session?.projectId, sessionId: resolved.session?.sessionId, provider: `hermes-v2:${source}` });
      const result = await ctx.answerWithHermesV2(sanitized, {
        hermesRoot: ctx.hermesRoot,
        databaseUrl: ctx.databaseUrl,
        projectSlug: sessionProjectSlug,
        llm: requestLlm,
        messages,
        compact: isDashboard ? !wantsDetail : false,
        showEvidence: isDashboard ? wantsDetail : true,
        fastLlm: isDashboard ? !wantsDetail : false,
        maxLlmIterations: isDashboard ? (wantsDetail ? 2 : 1) : undefined,
        pmApproved: false,
      });
      const presented = ctx.presentAnswer(result, req, { source, wantsDetail });
      const advisorMeta = await ctx.maybeAdvisorEnrich(sanitized);
      const created = Math.floor(Date.now() / 1000);
      const id = `chatcmpl-hermes-${created}`;
      if (body.stream) {
        res.writeHead(200, corsHeaders(req, ctx.allowedOrigins, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }));
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: ctx.openaiModelId, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })}\n\n`);
        for (const piece of ctx.chunkText(presented.answer, ctx.streamChunkSize)) {
          res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: ctx.openaiModelId, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
          if (ctx.streamDelayMs > 0) await ctx.sleep(ctx.streamDelayMs);
        }
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: ctx.openaiModelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return true;
      }
      json(req, res, ctx, 200, {
        id,
        object: 'chat.completion',
        created,
        model: ctx.openaiModelId,
        choices: [{ index: 0, message: { role: 'assistant', content: presented.answer }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        hermes: { memoryHit: result.memoryHit, llmUsed: result.llmUsed, iterations: result.iterations, confidence: result.confidence, sourceType: result.sourceType, awareness: result.awareness, posture: result.posture, route: result.route, advisor: advisorMeta, footer: presented.footer, debug: presented.debug, detailMode: wantsDetail, reconcile: result.reconcile ? { domain: result.reconcile.domain, status: result.reconcile.status, oneLine: result.reconcile.oneLine, claimCount: result.reconcile.claims.length } : null, project: sessionProjectSlug, stack: stackInfo.stack, languages: stackInfo.languages, frameworks: stackInfo.frameworks, stackMarkers: stackInfo.markers, sessionToken: resolved.sessionToken, sessionReason: resolved.reason, eventSource: resolved.source, scope: result.scope?.mode, topic: result.topic?.currentTopic, topicShifted: result.topic?.topicShifted ?? false, needsScopeChoice: result.needsScopeChoice ?? false, scopeOptions: result.needsScopeChoice ? result.topic?.scopeOptions : undefined },
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) json(req, res, ctx, status, { error: { message: msg } });
    }
    return true;
  }

  if (req.method === 'POST' && url === '/api/ask') {
    try {
      const body = await readJson(req, ctx.maxMessageChars * 2) as { question?: unknown; sessionId?: unknown; source?: unknown; projectSlug?: unknown };
      if (typeof body.question !== 'string') throw new HttpError(400, 'question must be a string');
      if (body.question.length > ctx.maxMessageChars) throw new HttpError(413, 'question too large');
      const question = body.question.trim();
      if (!question) {
        json(req, res, ctx, 400, { error: 'empty question' });
        return true;
      }
      const resolved = await ctx.resolveSession(req, body, { autoInit: true });
      const requestLlm = ctx.meteredLlm(ctx.llm, { projectId: resolved.session?.projectId, sessionId: resolved.session?.sessionId, provider: `hermes-v2:${resolved.source}` });
      const result = await ctx.runHermes(sanitizePromptInjection(question).sanitized, undefined, resolved.projectSlug, requestLlm);
      const presented = ctx.presentAnswer(result, req);
      const advisorMeta = await ctx.maybeAdvisorEnrich(question);
      json(req, res, ctx, 200, {
        answer: presented.answer,
        memoryHit: result.memoryHit,
        llmUsed: result.llmUsed,
        iterations: result.iterations,
        confidence: result.confidence,
        sourceType: result.sourceType,
        awareness: result.awareness,
        posture: result.posture,
        route: result.route,
        advisor: advisorMeta,
        footer: presented.footer,
        debug: presented.debug,
        reconcile: result.reconcile ? { domain: result.reconcile.domain, status: result.reconcile.status, oneLine: result.reconcile.oneLine, claimCount: result.reconcile.claims.length } : null,
        project: resolved.projectSlug,
        sessionToken: resolved.sessionToken,
        sessionReason: resolved.reason,
        eventSource: resolved.source,
        scope: result.scope,
        topic: result.topic ? { currentTopic: result.topic.currentTopic, priorTopic: result.topic.priorTopic, topicShifted: result.topic.topicShifted, ambiguous: result.topic.ambiguous } : undefined,
        needsScopeChoice: result.needsScopeChoice ?? false,
        scopeOptions: result.needsScopeChoice ? result.topic?.scopeOptions : undefined,
        ownership: result.ownership,
        evidence: result.hits.slice(0, 8).map((hit: any) => ({ path: hit.path, trust: hit.trust, score: hit.score })),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) json(req, res, ctx, status, { error: msg });
    }
    return true;
  }

  return false;
}
