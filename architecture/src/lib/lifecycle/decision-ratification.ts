/**
 * PM decision ratification — the producer side of `lifecycle:decision:ratified`.
 *
 * WHAT WAS MISSING. This event type had three production consumers and no
 * producer at all. `decision-invalidation-worker.ts` builds
 * `decision_authority_store` from it, `milestone-worker.ts` projects a
 * continuity milestone from it, and `host-event-projector.ts` acknowledges it
 * as worker-owned. Yet the only rows in the live ledger came from `*-test`
 * sources against fixture projects — the real `nous` project had none, so
 * `decision_authority_store` was empty, so `createGraphAuthorityResolver` could
 * resolve no authority, so no graph annotation could ever be admitted. One
 * absent producer, four dormant lanes downstream.
 *
 * WHY IT CANNOT BE DERIVED. The obvious candidate was a reader over the
 * `projects/` corpus, and it does not work. Only five markdown files across the
 * whole corpus carry a decision id, all of them free-form prose, none carrying
 * a parseable ratification marker — and `invalidation.ts` states the governing
 * rule in its own header: LLM extraction stays candidate-only, and only a
 * ratified decision event activates authority. So an interpreting reader is
 * barred by contract and a deterministic one has nothing to key on.
 *
 * The missing piece was never an emitter. It was the human ratification act,
 * for which Nous had no surface. This module is that act's envelope; the CLI
 * `decision-ratify.ts` is its surface.
 *
 * WHY THIS MODULE IS PURE. Ratification is the ONLY thing that activates
 * decision authority. A malformed one is not a bad record — it is a false
 * authority that every later lane will treat as governing, and which the
 * supersession chain will carry forward. So every rejection happens here,
 * before an envelope exists, rather than being left to the worker: a
 * quarantined event has still consumed a cursor position and still sits in the
 * immutable ledger.
 */
import { createHash } from 'node:crypto';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from './contracts.js';
import {
  DECISION_DEPENDENT_KINDS,
  parseRatifiedDecisionPayload,
  type DecisionDependentKind,
} from './invalidation.js';
import { DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE } from './decision-invalidation-worker.js';

/** Mirrors the worker's own truncation bound, so both agree on what was stored. */
const MAX_RATIONALE_LENGTH = 4000;

export type DecisionRatificationInput = {
  /** Lifecycle project key the decision governs. */
  projectId: string;
  /** Stable id of the decision being ratified. */
  decisionId: string;
  /** Why it was ratified. Bounded, never refused for length. */
  rationale: string;
  /** ISO instant the ratification happened. */
  ratifiedAt: string;
  /** Decision this one replaces, if it is a supersession. */
  supersedesId?: string | null;
  /** Things whose validity depends on this decision. */
  dependents?: Array<{ kind: DecisionDependentKind; id: string }>;
};

export type DecisionRatificationError =
  | 'input_invalid'
  | 'invalid_project_id'
  | 'invalid_decision_id'
  | 'invalid_supersedes_id'
  | 'supersedes_self'
  | 'invalid_ratified_at'
  | 'invalid_dependents'
  | 'payload_invalid'
  | 'envelope_invalid';

export type DecisionRatificationBuild =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; error: DecisionRatificationError };

/**
 * Deterministic event identity over the ratified FACT.
 *
 * Length-prefixing each part is load-bearing rather than stylistic: the
 * decision id and rationale are adjacent in the pre-image, so without it
 * ('D-A','BC') and ('D-AB','C') concatenate to the same string and the second
 * ratification is silently swallowed as a duplicate of the first.
 *
 * The rationale is INSIDE the identity on purpose. Keying on the decision id
 * alone would make a corrected rationale a no-op dedupe; keying on the instant
 * as well would make an identical re-run write a second authority row. What is
 * here is exactly the content the consumer stores.
 */
function deriveRatificationIdentity(input: {
  projectId: string;
  decisionId: string;
  rationale: string;
  supersedesId: string | null;
}): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(LIFECYCLE_CONTRACT_VERSION),
    part(input.projectId),
    part(input.decisionId),
    part(input.supersedesId ?? ''),
    part(input.rationale),
  ].join('|');
  return `dcr_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/**
 * Build the bounded envelope for one PM ratification.
 *
 * Fails closed on every malformed input before an envelope exists.
 */
export function buildDecisionRatificationEvent(
  input: DecisionRatificationInput,
): DecisionRatificationBuild {
  if (!input || typeof input !== 'object') return { ok: false, error: 'input_invalid' };

  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  if (!ID_RE.test(projectId)) return { ok: false, error: 'invalid_project_id' };

  const decisionId = typeof input.decisionId === 'string' ? input.decisionId.trim() : '';
  if (!ID_RE.test(decisionId)) return { ok: false, error: 'invalid_decision_id' };

  const rawSupersedes = input.supersedesId ?? null;
  const supersedesId = typeof rawSupersedes === 'string' ? rawSupersedes.trim() : rawSupersedes;
  if (supersedesId !== null) {
    if (typeof supersedesId !== 'string' || !ID_RE.test(supersedesId)) {
      return { ok: false, error: 'invalid_supersedes_id' };
    }
    // A one-node supersession cycle. `planDecisionInvalidation` resolves the
    // predecessor chain, so an authority that is its own predecessor is a cycle
    // the traversal would have to detect later — cheaper and safer to refuse
    // than to admit and quarantine.
    if (supersedesId === decisionId) return { ok: false, error: 'supersedes_self' };
  }

  if (typeof input.ratifiedAt !== 'string' || !Number.isFinite(Date.parse(input.ratifiedAt))) {
    return { ok: false, error: 'invalid_ratified_at' };
  }
  const ratifiedAt = new Date(input.ratifiedAt).toISOString();

  const rawDependents = input.dependents ?? [];
  if (!Array.isArray(rawDependents)) return { ok: false, error: 'invalid_dependents' };
  const dependents: Array<{ kind: DecisionDependentKind; id: string }> = [];
  for (const dependent of rawDependents) {
    if (!dependent || typeof dependent !== 'object') return { ok: false, error: 'invalid_dependents' };
    const { kind, id } = dependent;
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(kind)) {
      return { ok: false, error: 'invalid_dependents' };
    }
    if (typeof id !== 'string') return { ok: false, error: 'invalid_dependents' };
    dependents.push({ kind, id: id.trim() });
  }

  // Bounded, not refused: the consumer truncates at the same length, so a long
  // rationale costs detail rather than losing the ratification entirely.
  const rationale = typeof input.rationale === 'string'
    ? input.rationale.slice(0, MAX_RATIONALE_LENGTH)
    : '';

  const payload = {
    decisionId,
    rationale,
    supersedesId,
    dependents,
  } satisfies Record<string, unknown>;

  // Validate through the CONSUMER's own parser rather than re-deriving its
  // rules here. Dependent-id bounds in particular are enforced by a code-point
  // walk in `invalidation.ts`, not a regex, and a second copy of that walk is
  // exactly the fork this check exists to prevent. If the worker would refuse
  // the payload, no event is written.
  const parsed = parseRatifiedDecisionPayload(payload);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error === 'invalid_decision_id' ? 'invalid_decision_id' : 'payload_invalid' };
  }

  const idempotencyKey = deriveRatificationIdentity({ projectId, decisionId, rationale, supersedesId });
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId,
    // Ratification arrives on a control surface, not inside a host session. A
    // bounded session id is still required, so it is derived from the event
    // identity: it invents no host session and stays stable across a repeated
    // delivery of this exact ratification.
    sessionId: `decision-ratify:${idempotencyKey}`,
    taskId: null,
    runId: null,
    hostEventId: idempotencyKey,
    eventClass: DECISION_EVENT_CLASS,
    // A human act, recorded honestly. `nous-worker` here would make the ledger
    // claim the system ratified its own decision.
    source: 'pm-controller',
    type: DECISION_RATIFIED_EVENT_TYPE,
    subject: { type: 'decision', id: decisionId },
    generation: 0,
    // Canonical is reserved for exactly this shape: the event IS the authority,
    // not a report about one.
    trustLevel: 'canonical',
    causationId: null,
    correlationId: idempotencyKey,
    occurredAt: ratifiedAt,
    receivedAt: ratifiedAt,
    payload: payload as unknown as Record<string, unknown>,
  };

  if (!validateEventEnvelope(envelope).ok) return { ok: false, error: 'envelope_invalid' };
  return { ok: true, envelope };
}
