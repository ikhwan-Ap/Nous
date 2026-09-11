import type { IncomingMessage, ServerResponse } from 'node:http';
import { ID_RE } from '../lib/lifecycle/contracts.js';
import { readJson } from '../lib/http/json.js';
import { resolveAdmittedStartExecution, type StartAdmissionOptions } from '../lib/integrations/host-control-admission.js';
import { buildClaudeStartIntent } from '../lib/integrations/claude-host-control-adapter.js';
import { isNativeAdmissionPath } from '../lib/integrations/host-endpoint-startup.js';

const VERSION = 'nous_local_host/v1';
export type NativeAdmissionContext = StartAdmissionOptions & {
  activeProjectId: string;
  activeSessionId: string;
  /**
   * Absolute directory the admitted CLI should run in, when the registry knows
   * one. The host launches into it so the project's own hooks are discovered;
   * a CLI started elsewhere collects no task context, however healthy the
   * launch looks. Resolved here from the registered project, never from a
   * request field — a caller that could name this could run a CLI anywhere.
   */
  activeProjectRoot?: string | null;
  /**
   * Called once when a start-context pickup actually delivered.
   *
   * This is the correlated native-session startup signal the readiness
   * vocabulary was waiting for. Only a CLI this host spawned can reach the
   * pickup — it carries `NOUS_START_EXECUTION_ID` and reads the loopback
   * credential from the endpoint handoff file — so a successful delivery is
   * evidence that the process launched and ran its SessionStart hook. A refused
   * pickup is evidence of nothing and never calls this.
   *
   * It receives the execution id and nothing else: no context bytes, no
   * capsule, no credential. Failures here are contained, because the CLI has
   * already been handed its floor by the time this runs.
   */
  onStartContextDelivered?: (executionId: string) => void;
  maxBodyBytes: number;
};

export const NATIVE_START_CONTEXT_PATH = '/api/host-control/start-context';

/**
 * Resolve one admitted execution to the bounded intent the start route would
 * itself accept, or to the reason it refuses.
 *
 * Shared with the admission route rather than reimplemented so the two can
 * never disagree: a caller must not be able to collect context here that the
 * start route would have refused, which would route around the mandatory floor.
 */
async function resolveStartIntent(executionId: string, ctx: NativeAdmissionContext) {
  if (!ctx.activeProjectId || !ctx.activeSessionId) return { reason: 'not_admitted' as const };
  const identity = { projectId: ctx.activeProjectId, sessionId: ctx.activeSessionId, executionId };
  if (!ctx.composeTaskContext) return { reason: 'context_incomplete' as const };
  const result = await resolveAdmittedStartExecution(identity, ctx);
  if (!result.ok) {
    const reason = result.reason === 'context_unavailable' ? 'authority_unavailable'
      : result.reason === 'project_mismatch' || result.reason === 'session_mismatch' ? 'identity_mismatch'
        : result.reason === 'invalid_identity' || result.reason === 'execution_not_admitted' ? 'not_admitted' : result.reason;
    return { reason };
  }
  if (result.execution.state !== 'admitted') return { reason: 'not_admitted' as const };
  const intent = buildClaudeStartIntent(result.execution);
  if (!intent) return { reason: 'context_incomplete' as const };
  return { intent };
}

/**
 * Hand the compiled mandatory context to a CLI this host started.
 *
 * The reader is that CLI's SessionStart hook: a same-user child that finds the
 * loopback credential in the endpoint handoff file. This is a GET because
 * collecting context must not be able to change lifecycle state, and it is one
 * exact path rather than a family of them.
 *
 * It delivers ONLY a schemaVersion 2 intent. A V1 intent carries identity with
 * no compiled context, so returning one here would hand a host an empty
 * envelope while looking like a successful pickup — the same silence the
 * mandatory floor exists to prevent.
 */
export async function routeNativeStartContext(req: IncomingMessage, res: ServerResponse, ctx: NativeAdmissionContext): Promise<boolean> {
  const [route, query = ''] = (req.url ?? '').split('?', 2);
  if (route !== NATIVE_START_CONTEXT_PATH || req.method !== 'GET') return false;
  const respond = (body: Record<string, unknown>) => {
    const text = JSON.stringify({ contractVersion: VERSION, ...body });
    // The Rust reader requires Content-Length; never stream a chunked reply.
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), 'Cache-Control': 'no-store' });
    res.end(text);
    return true;
  };
  const refuse = (reason: string) => respond({ status: 'refused', reason });

  // Exactly one executionId. A repeated parameter is ambiguous, and resolving
  // the ambiguity in either direction would let a caller pair one identity with
  // another's answer.
  const values = new URLSearchParams(query).getAll('executionId');
  if (values.length !== 1 || !ID_RE.test(values[0])) return refuse('not_admitted');

  let resolved: Awaited<ReturnType<typeof resolveStartIntent>>;
  try {
    resolved = await resolveStartIntent(values[0], ctx);
  } catch {
    // Authority detail (queries, connection strings, stacks) never reaches a
    // pickup response.
    return refuse('authority_unavailable');
  }
  if (!resolved.intent) return refuse(resolved.reason ?? 'not_admitted');
  if (resolved.intent.schemaVersion !== '2') return refuse('context_incomplete');
  const answer = respond({ status: 'admitted', intent: resolved.intent });
  // Reported after the answer is written, and never able to withdraw it: the
  // CLI holds its context by this point, so a failing sink must not be turned
  // into a refusal that strands a process which is genuinely running.
  try {
    ctx.onStartContextDelivered?.(values[0]);
  } catch {
    // Contained deliberately. Losing the readiness signal degrades a launch to
    // the startup deadline it already had; it must not break the delivery.
  }
  return answer;
}

/** Called only after native bearer auth and trusted session/project resolution. */
export async function routeNativeAdmission(req: IncomingMessage, res: ServerResponse, ctx: NativeAdmissionContext): Promise<boolean> {
  if (!isNativeAdmissionPath(req.url ?? '')) return false;
  const respond = (reason?: string) => {
    // The directory rides only on an admission. A refusal names no place to
    // run, and attaching one would invite a caller to read it as a hint.
    const root = !reason && typeof ctx.activeProjectRoot === 'string' && ctx.activeProjectRoot
      ? { projectRoot: ctx.activeProjectRoot } : {};
    const text = JSON.stringify({ contractVersion: VERSION, status: reason ? 'refused' : 'admitted', ...(reason ? { reason } : {}), ...root });
    // The Rust reader requires Content-Length; never stream a chunked reply.
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), 'Cache-Control': 'no-store' });
    res.end(text);
    return true;
  };
  if (req.method !== 'POST') return respond('not_admitted');
  let value: unknown;
  try { value = await readJson(req, Math.min(ctx.maxBodyBytes, 4096)); } catch { return respond('not_admitted'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return respond('not_admitted');
  const body = value as Record<string, unknown>;
  if (body.contractVersion !== VERSION || Object.keys(body).length !== 4
    || !['projectId', 'sessionId', 'executionId'].every(key => typeof body[key] === 'string' && ID_RE.test(body[key] as string))) return respond('not_admitted');
  if (!ctx.activeProjectId || !ctx.activeSessionId) return respond('not_admitted');
  if (body.projectId !== ctx.activeProjectId || body.sessionId !== ctx.activeSessionId) return respond('identity_mismatch');
  const identity = { projectId: ctx.activeProjectId, sessionId: ctx.activeSessionId, executionId: body.executionId as string };
  if (!ctx.composeTaskContext) return respond('context_incomplete');
  const result = await resolveAdmittedStartExecution(identity, ctx);
  if (!result.ok) {
    const reason = result.reason === 'context_unavailable' ? 'authority_unavailable'
      : result.reason === 'project_mismatch' || result.reason === 'session_mismatch' ? 'identity_mismatch'
        : result.reason === 'invalid_identity' || result.reason === 'execution_not_admitted' ? 'not_admitted' : result.reason;
    return respond(reason);
  }
  if (result.execution.state !== 'admitted') return respond('not_admitted');
  const intent = buildClaudeStartIntent(result.execution);
  if (!intent) return respond('context_incomplete');
  if (req.url!.endsWith('/resume')) return respond('resume_unavailable');
  // A V2 intent means mandatory context exists for this execution. It is not
  // carried here: the CLI collects it from the pickup route below, in its own
  // SessionStart hook. That hook is registered relative to the project, so a
  // CLI started anywhere else never runs it — the floor would silently not
  // arrive while this answer claimed a healthy launch. Admitting therefore
  // requires a project directory for the host to start in.
  //
  // This is a check that delivery is REACHABLE, not that it happened:
  // admission necessarily precedes the spawn that would collect it.
  if (intent.schemaVersion === '2'
    && !(typeof ctx.activeProjectRoot === 'string' && ctx.activeProjectRoot)) {
    return respond('context_incomplete');
  }
  return respond();
}
