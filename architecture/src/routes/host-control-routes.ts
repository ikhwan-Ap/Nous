import type { IncomingMessage, ServerResponse } from 'http';
import type { EventPersistResult } from '../lib/events/types.js';
import type { LifecycleEventEnvelope } from '../lib/lifecycle/contracts.js';
import { corsHeaders } from '../lib/http/cors.js';
import { errorStatus } from '../lib/http/errors.js';
import { readJson } from '../lib/http/json.js';
import { createClaudeHostControlEventIngest } from '../lib/integrations/claude-host-control-adapter.js';
import { resolveHostExecution } from '../lib/integrations/host-control-admission.js';
import {
  validateHostControlEvent,
  type CanonicalExecutionResolution,
  type HostControlService,
} from '../lib/integrations/host-control-adapter.js';

const HOST_CONTROL_PREFIX = '/api/host-control';

/**
 * Bounded HTTP status per ingest reason.
 *
 * Inbound host events are reported with the same vocabulary the ingest already
 * returns; the route adds a status code and nothing else. `append_failed` is
 * deliberately 503 rather than 500: the observation was well-formed and the
 * host may retry it, and the idempotency key makes that retry safe.
 */
const INGEST_STATUS: Record<string, number> = {
  invalid_event: 400,
  event_too_large: 413,
  forbidden_event_payload: 400,
  unknown_execution: 404,
  project_mismatch: 403,
  session_mismatch: 403,
  append_failed: 503,
};

type HostControlRouteContext = {
  allowedOrigins: string[];
  maxBodyBytes: number;
  activeProjectId: string;
  activeSessionId: string;
  service: HostControlService;
  /**
   * Bounded lifecycle append for inbound host events. Injected, never
   * constructed here: the route owns scope and shape, the caller owns the
   * ledger. When it is absent the seam has no durable store, so `/events`
   * fails closed instead of echoing a success it cannot back.
   */
  appendHostEvent?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  /**
   * Canonical execution resolution for inbound events. The server passes the
   * SAME resolver it gave the control service, so the route and the control
   * surface can never disagree about which execution an event belongs to.
   * Injected rather than constructed here: this module owns scope and shape,
   * not database access.
   */
  resolveCanonicalExecution?: (
    projectId: string,
    executionId: string,
  ) => Promise<CanonicalExecutionResolution>;
  now?: () => string;
};

function json(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HostControlRouteContext,
  status: number,
  payload: unknown,
): void {
  res.writeHead(status, corsHeaders(req, ctx.allowedOrigins, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  }));
  res.end(JSON.stringify(payload));
}

function identity(
  body: Record<string, unknown>,
  ctx: HostControlRouteContext,
): { projectId: string; sessionId: string; executionId: string } {
  return {
    // Project and session scope are server-owned. Request fields are compared
    // below but never select a scope for adapter resolution.
    projectId: ctx.activeProjectId,
    sessionId: ctx.activeSessionId,
    executionId: typeof body.executionId === 'string' ? body.executionId : '',
  };
}

function requestScopeError(
  body: Record<string, unknown>,
  ctx: HostControlRouteContext,
): 'project_mismatch' | 'session_mismatch' | null {
  if (body.projectId !== undefined && body.projectId !== ctx.activeProjectId) return 'project_mismatch';
  if (body.sessionId !== undefined && body.sessionId !== ctx.activeSessionId) return 'session_mismatch';
  return null;
}

function resultStatus(result: unknown): number {
  if (!result || typeof result !== 'object') return 500;
  const status = (result as Record<string, unknown>).status;
  if (status === 'rejected' && ['project_mismatch', 'session_mismatch'].includes(String((result as Record<string, unknown>).reason))) return 403;
  return 200;
}

export async function routeHostControl(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: HostControlRouteContext,
): Promise<boolean> {
  const path = req.url || '';
  if (!path.startsWith(HOST_CONTROL_PREFIX)) return false;

  if (req.method === 'GET' && (path === `${HOST_CONTROL_PREFIX}/capabilities` || path.startsWith(`${HOST_CONTROL_PREFIX}/capabilities?`))) {
    json(req, res, ctx, 200, ctx.service.capabilities());
    return true;
  }

  // Whether ONE named execution is admitted, so a pane can bind to real work
  // instead of an identity it made up. Read-only: it starts nothing, and the
  // project and session in the answer are the server's own scope, never the
  // caller's. An unresolved execution carries no identity back, because
  // echoing the requested id would let the pane offer controls over work no
  // authority ever admitted.
  if (req.method === 'GET' && (path === `${HOST_CONTROL_PREFIX}/admission-status`
    || path.startsWith(`${HOST_CONTROL_PREFIX}/admission-status?`))) {
    const refuse = (reason: string) => {
      json(req, res, ctx, 200, { admitted: false, identity: null, reason });
      return true;
    };
    const query = path.slice(path.indexOf('?') + 1);
    const executionId = path.includes('?')
      ? new URLSearchParams(query).get('executionId') ?? ''
      : '';
    const identity = { projectId: ctx.activeProjectId, sessionId: ctx.activeSessionId, executionId };
    if (!ctx.resolveCanonicalExecution) return refuse('authority_unavailable');
    const resolved = await resolveHostExecution(identity, ctx.resolveCanonicalExecution);
    if (!resolved.ok) return refuse(resolved.reason);
    json(req, res, ctx, 200, {
      admitted: resolved.execution.state === 'admitted',
      identity: {
        projectId: resolved.execution.projectId,
        sessionId: resolved.execution.sessionId,
        executionId: resolved.execution.executionId,
      },
      reason: null,
    });
    return true;
  }

  const operation = path.slice(HOST_CONTROL_PREFIX.length);
  if (req.method !== 'POST' || !['/start', '/stop', '/input', '/resume', '/events'].includes(operation)) {
    return false;
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await readJson(req, ctx.maxBodyBytes);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      json(req, res, ctx, 400, { status: 'rejected', reason: 'invalid_request' });
      return true;
    }
    body = parsed as Record<string, unknown>;
  } catch (err) {
    // `readJson` distinguishes 413 (too large) and 415 (wrong content type)
    // from a 400 parse failure. Collapsing all three to 400 would misreport an
    // oversized body as malformed, so the established `errorStatus` mapping is
    // preserved. Only the status crosses over — the message is dropped, since
    // parser text can quote the caller's own bytes back at them.
    const { status } = errorStatus(err);
    const reason = status === 413
      ? 'request_too_large'
      : status === 415
        ? 'unsupported_media_type'
        : 'invalid_request';
    json(req, res, ctx, status >= 400 && status < 500 ? status : 400, { status: 'rejected', reason });
    return true;
  }

  const scopeError = requestScopeError(body, ctx);
  if (scopeError) {
    json(req, res, ctx, 403, { status: 'rejected', reason: scopeError });
    return true;
  }

  const execution = identity(body, ctx);
  if (operation === '/start') {
    const result = await ctx.service.start(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/stop') {
    const result = await ctx.service.stop(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/input') {
    const result = await ctx.service.sendLiveInput({
      ...execution,
      input: typeof body.input === 'string' ? body.input : '',
    });
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }
  if (operation === '/resume') {
    const result = await ctx.service.resume(execution);
    json(req, res, ctx, resultStatus(result), result);
    return true;
  }

  // The CALLER'S body is validated as a closed envelope, before any rebuild.
  //
  // Rebuilding an allowlisted object first would silently discard a top-level
  // `stdout`/`transcript` or an unknown field and then answer 200 — the host
  // would believe a stripped version of its event was accepted. The closed-
  // envelope check is what makes those keys reject at real HTTP ingress.
  // Server-owned scope is stamped in for the check so a body that omits it (the
  // normal case) is judged on the scope it will actually be persisted under,
  // and a body that names a DIFFERENT scope was already refused by
  // requestScopeError above.
  const candidate = {
    ...body,
    projectId: ctx.activeProjectId,
    sessionId: ctx.activeSessionId,
    executionId: execution.executionId,
  };

  // Shape and content are judged before infrastructure availability. A
  // transcript body or a bare secret is refused on its own terms whether or not
  // a ledger happens to be bound, so an unbound store can never turn a
  // forbidden payload into an infrastructure-sounding answer.
  const validation = validateHostControlEvent(candidate);
  if (!validation.ok) {
    json(req, res, ctx, INGEST_STATUS[validation.reason] ?? 400, validation);
    return true;
  }

  // Derived only from an already-validated closed envelope. `taskId` is
  // deliberately absent — the ingest takes it from the resolved canonical
  // execution, so a caller cannot bind an event to work it does not name.
  const event = validation.event;

  // Fail closed when no ledger is bound. Reporting success without a durable
  // append would claim a persistence guarantee the seam cannot honour.
  if (!ctx.appendHostEvent || !ctx.resolveCanonicalExecution) {
    json(req, res, ctx, INGEST_STATUS.append_failed, { ok: false, reason: 'append_failed' });
    return true;
  }

  const ingest = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: ctx.resolveCanonicalExecution,
    append: ctx.appendHostEvent,
    now: ctx.now,
  });
  const result = await ingest(event);
  json(req, res, ctx, result.ok ? 200 : (INGEST_STATUS[result.reason] ?? 400), result);
  return true;
}

export type { HostControlRouteContext };
