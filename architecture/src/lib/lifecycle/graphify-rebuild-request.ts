/**
 * One durable, bounded REQUEST that a project's structural graph be rebuilt.
 *
 * WHY THIS EXISTS. The HTTP surface used to spawn the Graphify CLI inline and
 * write graph output straight into
 * `projects/<slug>/runtime/graphify`. That made a website request a second
 * graph writer, bypassing `graphify_build_state`, the per-project advisory
 * lock, and the G2 prepare / G3 publish receipt entirely. This module replaces
 * that call with an *ask*, not a *do*: it records that a rebuild was requested
 * and returns. Preparation stays in `graphify_schedule` (G2) and publication
 * stays in `graphify_publication` (G3), which remains the only writer.
 *
 * AUTHORITY. The append-only authority is `nous_events` via `appendNousEvent`
 * — the same ledger the knowledge, achievement, and main-resume lanes write
 * to, and the only one with envelope validation, payload redaction, a payload
 * cap, and an idempotency index. No new table, no second authority, no third
 * prepare implementation.
 *
 * NAMING IS LOAD-BEARING. The type is `graphify:rebuild:requested`, with NO
 * `lifecycle:` prefix. `host-event-projector.ts` refuses any unknown
 * `lifecycle:`-prefixed type with `unsupported_lifecycle_event`, and that
 * error rolls back the whole projection batch — a `lifecycle:graphify:*` type
 * would permanently stall the projection lane. An unprefixed type falls
 * through the projector as inert, which is the intended relationship: the
 * projector does not own this event.
 *
 * WHAT IT CARRIES. Trusted lifecycle scope (`projectId`) at the envelope
 * level, plus exactly three payload keys: the registered project slug, a
 * closed reason, and this event's own version. No caller path, no source root,
 * no request body, no source bytes — not because they are redacted, but
 * because they are never read (core rule 7). The registered source root is
 * resolved by the worker from the project registry, so a caller cannot select
 * a tree.
 *
 * IDENTITY, AND WHAT `deduped` ACTUALLY MEANS. The idempotency key digests
 * project + slug + reason + the requested instant. The instant is IN the
 * identity on purpose, so two HTTP calls a second apart are two distinct asks
 * — not one ask retried. That is the intended behaviour: an operator who
 * clicks rebuild again is asking again, and every later ask must stay
 * reachable. Coalescing happens downstream, in G2, where all pending requests
 * above the cursor fold into one claim and therefore one prepare.
 *
 * So this module does NOT give HTTP-level retry dedupe, and a later retry is
 * NOT the same event. `deduped` is narrower than that: it is only the
 * persistence outcome when an envelope with a byte-identical idempotency key
 * already exists — an exact envelope collision, which in practice means the
 * same instant was submitted twice (a duplicated delivery of one append).
 * Reporting it distinctly keeps the answer honest rather than minting a second
 * event id for a row that was never written.
 *
 * WHAT IT DOES NOT DO. It does not build, prepare, copy, rename, or publish;
 * it does not claim `graphify_build_state`; it does not decide freshness; and
 * it never reports completion. Its honest answer is "recorded", which is why
 * the route answers 202 rather than 200 with graph counts.
 *
 * ADMISSION. This event is not audit-only. `GRAPHIFY_SOURCE_EVENT_TYPES` in
 * `graphify-schedule-worker.ts` widens the claimed page to cover this type,
 * and G2 and G3 were widened TOGETHER — they must select the identical range
 * and run the identical coalescer, because G3 re-derives the candidate
 * fingerprint to detect a stale receipt. A request admitted here contributes
 * its event id to that fingerprint, so a request-only page is claimable, and
 * G3 advances the cursor past the request, consuming it.
 */

import { createHash } from 'node:crypto';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from './contracts.js';
import { REGISTERED_SLUG_RE } from './project-identity.js';
import type { EventPersistResult } from '../events/types.js';

/** Unprefixed by design — see the header note on the projection lane. */
export const GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE = 'graphify:rebuild:requested' as const;
/** Required event identity, carried in-payload so a consumer can refuse a
 *  future shape instead of silently misreading it. */
export const GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION = 'graphify_rebuild_request/v1' as const;

/**
 * Closed reason vocabulary. A caller cannot supply free text: an open reason
 * field is how a raw request body, a path, or a smuggled authority claim would
 * re-enter durable state.
 */
export const GRAPHIFY_REBUILD_REASONS = ['operator_request'] as const;
export type GraphifyRebuildReason = (typeof GRAPHIFY_REBUILD_REASONS)[number];

export type GraphifyRebuildRequestEventInput = {
  /** Trusted lifecycle project id, resolved from registration — never caller text. */
  projectId: string;
  registeredProjectSlug: string;
  reason: GraphifyRebuildReason;
  requestedAt: string;
};

export type GraphifyRebuildRequestPayload = {
  eventVersion: typeof GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION;
  registeredProjectSlug: string;
  reason: GraphifyRebuildReason;
};

export type GraphifyRebuildRequestBuild =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; error: 'input_invalid' | 'envelope_invalid' };

/**
 * Deterministic event identity. Length-prefixing each part is the same
 * anti-ambiguity discipline the knowledge lane uses: without it two different
 * tuples could concatenate to one string and collapse into a single event.
 */
function deriveRebuildRequestIdentity(input: GraphifyRebuildRequestEventInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION),
    part(input.projectId),
    part(input.registeredProjectSlug),
    part(input.reason),
    part(input.requestedAt),
  ].join('|');
  return `grq_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/**
 * Build the bounded envelope for one rebuild request.
 *
 * Fails closed on every malformed input BEFORE an envelope exists, so an
 * invalid project, slug, reason, or instant cannot produce an event at all.
 */
export function buildGraphifyRebuildRequestEvent(
  input: GraphifyRebuildRequestEventInput,
): GraphifyRebuildRequestBuild {
  if (!input || typeof input !== 'object') return { ok: false, error: 'input_invalid' };
  if (
    typeof input.projectId !== 'string' || !ID_RE.test(input.projectId)
    || typeof input.registeredProjectSlug !== 'string'
    || !REGISTERED_SLUG_RE.test(input.registeredProjectSlug)
    || typeof input.reason !== 'string'
    || !(GRAPHIFY_REBUILD_REASONS as readonly string[]).includes(input.reason)
    || typeof input.requestedAt !== 'string'
    || !Number.isFinite(Date.parse(input.requestedAt))
  ) return { ok: false, error: 'input_invalid' };

  const idempotencyKey = deriveRebuildRequestIdentity(input);
  const payload: GraphifyRebuildRequestPayload = {
    eventVersion: GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION,
    registeredProjectSlug: input.registeredProjectSlug,
    reason: input.reason,
  };
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId: input.projectId,
    // This request arrives on a control surface, not inside a host session, but
    // the envelope requires a bounded session id. Deriving it from the event
    // identity invents no host session and keeps it stable for the one case
    // where identity repeats: a duplicated delivery of this exact envelope.
    sessionId: `graphify-rebuild:${idempotencyKey}`,
    taskId: null,
    runId: null,
    hostEventId: idempotencyKey,
    // A request to act, not a ratification: this event decides nothing about
    // freshness, acceptance, or what the graph will contain.
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
    subject: { type: 'graphify_rebuild', id: input.registeredProjectSlug },
    generation: 0,
    // Trusted only as far as its own claim: a request was recorded. It is not
    // structural truth and never proves acceptance.
    trustLevel: 'medium',
    causationId: null,
    correlationId: idempotencyKey,
    occurredAt: input.requestedAt,
    receivedAt: input.requestedAt,
    payload: payload as unknown as Record<string, unknown>,
  };
  if (!validateEventEnvelope(envelope).ok) return { ok: false, error: 'envelope_invalid' };
  return { ok: true, envelope };
}

/** The stored-row shape the schedule consumer reads. */
export type StoredGraphifyRebuildRequest = {
  projectId: string;
  eventType: string;
  payload: unknown;
};

const PAYLOAD_KEYS = ['eventVersion', 'registeredProjectSlug', 'reason'] as const;

/**
 * The three outcomes of reading one stored rebuild row, kept DISTINCT.
 *
 * `binding_mismatch` is separated from `malformed` on purpose. A malformed row
 * is unreadable noise: nothing can ever be done with it, so quarantining it by
 * advancing the cursor past it is correct and is what keeps the lane from
 * wedging. A binding mismatch is the opposite — a perfectly well-formed ask
 * whose payload names a DIFFERENT project than the lane is bound to. That is a
 * real request that something produced, and consuming it as poison would
 * silently destroy it. Collapsing the two would mean a mis-bound producer's
 * asks vanish with no signal.
 */
export type GraphifyRebuildReadResult =
  | { outcome: 'admitted'; payload: GraphifyRebuildRequestPayload }
  | { outcome: 'binding_mismatch' }
  | { outcome: 'malformed' };

/**
 * Classify a stored row against the lane's own bound slug.
 *
 * A stored row is untrusted input: it may predate this version, may have been
 * written by an older build, or may be poison. The key set is CLOSED — an
 * unexpected key is refused wholesale rather than ignored, because an extra key
 * is the shape a caller path or a smuggled authority field would take.
 *
 * `registeredProjectSlug` is COMPARED against the lane's own bound slug and
 * never used to select one. A payload naming a different project is a foreign
 * request, not an instruction to rebuild that project. Same law as the
 * host-control route: a request field may be compared, never select scope.
 *
 * Order matters: every shape check runs BEFORE the binding comparison, so a
 * row only earns `binding_mismatch` when it is otherwise a valid request. An
 * unreadable payload is `malformed` even if it happens to name another project.
 */
export function classifyGraphifyRebuildRequest(
  event: StoredGraphifyRebuildRequest,
  boundSlug: string,
): GraphifyRebuildReadResult {
  const malformed = { outcome: 'malformed' } as const;
  if (!event || typeof event !== 'object') return malformed;
  if (event.eventType !== GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE) return malformed;
  if (typeof event.projectId !== 'string' || !ID_RE.test(event.projectId)) return malformed;
  if (typeof boundSlug !== 'string' || !REGISTERED_SLUG_RE.test(boundSlug)) return malformed;

  let payload = event.payload;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return malformed; }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return malformed;
  const record = payload as Record<string, unknown>;

  const keys = Object.keys(record).sort();
  if (keys.length !== PAYLOAD_KEYS.length) return malformed;
  for (const key of PAYLOAD_KEYS) if (!Object.prototype.hasOwnProperty.call(record, key)) return malformed;

  if (record.eventVersion !== GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION) return malformed;
  const reason = record.reason;
  if (typeof reason !== 'string' || !(GRAPHIFY_REBUILD_REASONS as readonly string[]).includes(reason)) return malformed;
  const slug = record.registeredProjectSlug;
  if (typeof slug !== 'string' || !REGISTERED_SLUG_RE.test(slug)) return malformed;
  // Shape-valid, but bound elsewhere. Never admitted, never quarantined.
  if (slug !== boundSlug) return { outcome: 'binding_mismatch' };

  return {
    outcome: 'admitted',
    payload: {
      eventVersion: GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION,
      registeredProjectSlug: slug,
      reason: reason as GraphifyRebuildReason,
    },
  };
}

/** Admitted payload only. A mismatch and a malformed row both read as `null`. */
export function readGraphifyRebuildRequest(
  event: StoredGraphifyRebuildRequest,
  boundSlug: string,
): GraphifyRebuildRequestPayload | null {
  const result = classifyGraphifyRebuildRequest(event, boundSlug);
  return result.outcome === 'admitted' ? result.payload : null;
}

/**
 * Translate a registry lookup result into either an identity, a true
 * "unregistered" answer, or an OUTAGE.
 *
 * `withNousEventClient` reports a connection or transaction failure as
 * `{ ok: false }`. Flattening that to `null` — as the server wiring first did —
 * makes an outage indistinguishable from an absent row, so a database blip is
 * reported to the operator as 404 "your project is not registered". Throwing
 * instead lets `requestGraphifyRebuild` catch it as `authority_unavailable`
 * and answer a retryable 503.
 *
 * The thrown marker is internal: its message carries no driver text, host, or
 * credential, and the route never surfaces it.
 */
export async function resolveRegisteredProjectIdOrThrow(
  lookup: () => Promise<{ ok: true; value: string | null } | { ok: false; error?: unknown }>,
): Promise<string | null> {
  const resolved = await lookup();
  if (!resolved.ok) throw new Error('graphify_rebuild_registry_unavailable');
  return resolved.value;
}

export type GraphifyRebuildRequestInput = {
  registeredProjectSlug: string;
  reason: GraphifyRebuildReason;
};

export type GraphifyRebuildRequestDeps = {
  /**
   * Registration-proven slug → lifecycle project id. Injected, never
   * constructed here: this module owns request shape, the caller owns the
   * ledger and the database handle.
   */
  resolveProjectId: (slug: string) => Promise<string | null>;
  appendEvent: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  now?: () => Date;
};

/**
 * Closed refusal vocabulary. Each reason is a bare token: a caller maps it to a
 * status, and no driver text, connection string, or stack ever rides along.
 *
 * `authority_unavailable` exists so a registry or ledger OUTAGE is never
 * reported as `unregistered_project`. Those are different facts with different
 * statuses — a 503 the operator should retry versus a 404 telling them their
 * project does not exist — and collapsing them would make a database blip look
 * like a missing project.
 */
export type GraphifyRebuildRefusal =
  | 'invalid_project'
  | 'unregistered_project'
  | 'append_failed'
  | 'authority_unavailable'
  | 'request_failed';

export type GraphifyRebuildRequestResult =
  | { ok: true; status: 'requested' | 'deduped'; eventId: string }
  | { ok: false; reason: GraphifyRebuildRefusal };

/**
 * Read the current instant as a validated ISO string, or refuse.
 *
 * The clock is an injected dependency, so it is untrusted like any other: it
 * may throw, return a non-Date, or return an Invalid Date whose
 * `toISOString()` throws a RangeError. Any of those must refuse BEFORE an
 * envelope exists rather than propagate out of a function the route depends on
 * being total.
 */
function readRequestedAt(now: () => Date): string | null {
  try {
    const value = now();
    const iso = value?.toISOString?.();
    if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return null;
    return iso;
  } catch {
    return null;
  }
}

/**
 * Record one rebuild request durably, or refuse.
 *
 * TOTAL BY CONTRACT. This function never throws. The route maps its closed
 * reason to a status, so an escaping error would fall into the broad request
 * handler and answer 400 — telling an operator their well-formed request was
 * malformed when the real fact was a database outage. Every injected
 * dependency (registry, clock, ledger) is therefore wrapped, and a caught
 * error is converted to a bare token: the message is deliberately discarded,
 * never logged into the result, because driver text carries connection
 * strings, hosts, and credentials (core rule 7).
 *
 * Order is deliberate and fails closed at each step: shape before identity (an
 * unshaped slug never reaches the registry), identity before envelope (an
 * unregistered project produces no event), and envelope before append (a
 * malformed request never reaches the ledger). A degraded or failed append is
 * reported rather than smoothed into success — the caller must not tell an
 * operator the rebuild was recorded when it was not.
 */
export async function requestGraphifyRebuild(
  input: GraphifyRebuildRequestInput,
  deps: GraphifyRebuildRequestDeps,
): Promise<GraphifyRebuildRequestResult> {
  const slug = typeof input?.registeredProjectSlug === 'string' ? input.registeredProjectSlug.trim() : '';
  const reason = input?.reason;
  if (
    !REGISTERED_SLUG_RE.test(slug)
    || typeof reason !== 'string'
    || !(GRAPHIFY_REBUILD_REASONS as readonly string[]).includes(reason)
  ) return { ok: false, reason: 'invalid_project' };

  // A registry that cannot answer has not said "no such project". Reporting
  // the outage as `unregistered_project` would turn a retryable 503 into a
  // 404 that denies the project exists.
  let projectId: string | null;
  try {
    projectId = await deps.resolveProjectId(slug);
  } catch {
    return { ok: false, reason: 'authority_unavailable' };
  }
  if (!projectId || !ID_RE.test(projectId)) return { ok: false, reason: 'unregistered_project' };

  const requestedAt = readRequestedAt(deps.now ?? (() => new Date()));
  if (requestedAt === null) return { ok: false, reason: 'request_failed' };

  const built = buildGraphifyRebuildRequestEvent({
    projectId,
    registeredProjectSlug: slug,
    reason,
    requestedAt,
  });
  // An envelope this module built and could not validate is a defect in the
  // request, not a ledger outage: refuse as an invalid project request.
  if (!built.ok) return { ok: false, reason: 'invalid_project' };

  // A ledger that threw is an outage; a ledger that answered `ok: false` gave a
  // durable verdict. They are reported distinctly so a retryable transport
  // failure is not filed as a rejected append.
  let appended: EventPersistResult;
  try {
    appended = await deps.appendEvent(built.envelope);
  } catch {
    return { ok: false, reason: 'authority_unavailable' };
  }
  if (!appended || appended.ok !== true) return { ok: false, reason: 'append_failed' };
  return { ok: true, status: appended.status === 'deduped' ? 'deduped' : 'requested', eventId: appended.eventId };
}
