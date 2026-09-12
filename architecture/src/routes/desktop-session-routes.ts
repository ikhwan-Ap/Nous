/**
 * Create ONE admitted execution for an interactive desktop session.
 *
 * # Why this route exists
 *
 * Measured on the live system: `orchestration_executions` held zero rows, so
 * `/api/host-control/admission-status` could never answer `admitted: true`, the
 * desktop pane bound to nothing, and no Start control was reachable anywhere in
 * the product. The only writer of that table was a stdin-fed CLI
 * (`architecture/src/cli/orchestration-dispatch.ts`). A user who can never
 * reach Start has no path into the product.
 *
 * # What it does NOT do
 *
 * It is not a general orchestration-submission endpoint and not a write proxy.
 * It accepts exactly one host-produced dispatch receipt:
 *
 * - project and session come from the same trusted resolution every other
 *   host-control surface uses; the receipt cannot name either;
 * - plan identity and shape are fixed here; the host receipt reports only its
 *   native run/task/execution/agent identities and bounded opaque attestations;
 * - `registerActiveSubmission` remains the sole writer, so the execution row,
 *   the `lifecycle:task:updated` started event and the mandatory-context floor
 *   are still written together on one transaction with all their validation.
 *
 * Starting a CLI is emphatically NOT done here. This produces the admitted
 * identity; the host adapter still resolves admission itself and still owns the
 * process. Registration is a lifecycle fact, not a launch.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJson } from '../lib/http/json.js';
import { ID_RE, type OrchestrationPlan } from '../lib/lifecycle/contracts.js';
import {
  validateHostDispatchReceipt,
  type HostDispatchReceipt,
} from '../lib/orchestration/host-dispatch-receipt.js';
import { registerActiveSubmission } from '../lib/persistence/orchestration-submissions.js';

export const DESKTOP_SESSION_PATH = '/api/host-control/session/start';

export function isDesktopSessionStartPath(path: string): boolean {
  return path === DESKTOP_SESSION_PATH;
}

/**
 * The interactive session's plan namespace.
 *
 * One host-generated plan id per native session. `orchestration_submissions`
 * keeps only one active run per (project, plan); a global plan id would therefore
 * supersede every previous desktop execution as soon as New Session was used,
 * making honest session history and later native resume impossible. The prefix
 * is fixed and the route fixes every plan field except that opaque suffix, so
 * this is still one bounded session-registration contract, not a general plan
 * endpoint.
 */
export const DESKTOP_SESSION_PLAN_PREFIX = 'nous.desktop.session.';
export const DESKTOP_SESSION_PLAN_VERSION = '1';
const DESKTOP_SESSION_ROLE = 'operator';
const DESKTOP_SESSION_OUTPUT_SCHEMA = 'operator_session/v1';
/**
 * Capability the session declares. `[]` would be deny-all, which the mandatory
 * floor reads as a real scope bound rather than as absence.
 */
const DESKTOP_SESSION_CAPABILITY = 'local_host_cli';
const LEASE_TTL_MS = 3_600_000;

export type DesktopSessionContext = {
  /** Server-owned project scope. Never a request field. */
  activeProjectId: string;
  /** Server-owned session scope. Never a request field. */
  activeSessionId: string;
  maxBodyBytes: number;
  /** Injected for tests; production uses the real registrar. */
  register?: typeof registerActiveSubmission;
  databaseUrl?: string;
};

function sessionPlan(planId: string, taskId: string): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId,
    planVersion: DESKTOP_SESSION_PLAN_VERSION,
    capabilityRequirements: [DESKTOP_SESSION_CAPABILITY],
    tasks: [{
      taskId,
      role: DESKTOP_SESSION_ROLE,
      // Not a model prompt: only its digest and byte count are persisted, and
      // this session's real instructions are whatever the operator types into
      // the CLI. A blank prompt is refused by the plan validator, so this
      // states what the task is rather than leaving it empty.
      prompt: 'Interactive operator session on the local host CLI.',
      dependsOn: [],
      capabilityRequirements: [DESKTOP_SESSION_CAPABILITY],
      outputSchemaVersion: DESKTOP_SESSION_OUTPUT_SCHEMA,
    }],
    isolation: { owner: 'host', mode: 'none' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['operator_closes_session'],
  };
}

/**
 * The host's own dispatch receipt, read from the request.
 *
 * This is the one thing the caller legitimately supplies, because a receipt is
 * by definition the HOST's report of what it dispatched — run, task, execution,
 * agent and the opaque capsule attestations. Nous validates bounds, persists and
 * exact-equality fences those attestations; it never builds or recomputes them
 * (AGENTS.md rule 6). Having the server mint them would make Nous assert host
 * facts no host produced.
 *
 * Trust still does not come from the body: the caller is the local host holding
 * the native handoff credential, project and session remain server-owned, and
 * the plan this receipt is checked against is fixed below.
 */
function readSessionReceipt(body: Record<string, unknown>): HostDispatchReceipt | null {
  const receipt = body.receipt;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const candidate = receipt as HostDispatchReceipt;
  // Exactly one task: this route registers ONE interactive session, and a
  // multi-task plan would be an orchestration submission wearing its name.
  if (!Array.isArray(candidate.tasks) || candidate.tasks.length !== 1) return null;
  if (typeof candidate.planId !== 'string'
    || !candidate.planId.startsWith(DESKTOP_SESSION_PLAN_PREFIX)
    || candidate.planId.length === DESKTOP_SESSION_PLAN_PREFIX.length
    || !ID_RE.test(candidate.planId)
    || candidate.planVersion !== DESKTOP_SESSION_PLAN_VERSION) return null;
  return candidate;
}

/** Called only after native bearer auth and trusted session/project resolution. */
export async function routeDesktopSessionStart(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: DesktopSessionContext,
): Promise<boolean> {
  if (!isDesktopSessionStartPath(req.url ?? '')) return false;

  const respond = (status: number, body: Record<string, unknown>) => {
    const text = JSON.stringify(body);
    // The Rust reader requires Content-Length; never stream a chunked reply.
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(text)),
      'Cache-Control': 'no-store',
    });
    res.end(text);
    return true;
  };
  const refuse = (status: number, reason: string) => respond(status, { status: 'refused', reason });

  if (req.method !== 'POST') return refuse(405, 'unsupported_operation');

  // One field exactly — the host-produced receipt. Unknown top-level fields are
  // rejected rather than ignored, so the host cannot believe a scope or launch
  // parameter was applied when this route never reads one.
  let body: unknown;
  try {
    body = await readJson(req, Math.min(ctx.maxBodyBytes, 16_384));
  } catch {
    return refuse(400, 'invalid_request');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'receipt')) {
    return refuse(400, 'invalid_request');
  }

  // Server-owned scope must exist before anything is registered. Without it
  // there is no project or session to speak for.
  if (!ID_RE.test(ctx.activeProjectId ?? '') || !ID_RE.test(ctx.activeSessionId ?? '')) {
    return refuse(503, 'authority_unavailable');
  }

  const receipt = readSessionReceipt(body as Record<string, unknown>);
  const taskId = receipt?.tasks[0]?.taskId ?? '';
  const plan = sessionPlan(receipt?.planId ?? '', taskId);
  if (!receipt || !validateHostDispatchReceipt(receipt, plan, receipt.runId).ok) {
    return refuse(400, 'invalid_request');
  }
  const register = ctx.register ?? registerActiveSubmission;

  let result: Awaited<ReturnType<typeof registerActiveSubmission>>;
  try {
    result = await register({
      projectId: ctx.activeProjectId,
      runId: receipt.runId,
      plan,
      receipt,
      // The lease belongs to this server process, which is the coordinator for
      // an interactive session.
      coordinatorHolderId: `desktop.session.${ctx.activeSessionId}`,
      leaseTtlMs: LEASE_TTL_MS,
    }, { databaseUrl: ctx.databaseUrl ?? '' });
  } catch {
    // Authority detail — queries, connection strings, stacks — never reaches a
    // session response.
    return refuse(503, 'authority_unavailable');
  }

  if (!result.ok) return refuse(503, 'authority_unavailable');

  // Only bounded identity crosses back. The pane reads admission for itself
  // against this id; this answer is a pointer, never an admission claim.
  return respond(200, {
    status: 'started',
    executionId: receipt.tasks[0].executionId,
    taskId,
  });
}
