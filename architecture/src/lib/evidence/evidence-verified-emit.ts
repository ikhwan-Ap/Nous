/**
 * The promoter-side emit hook for `lifecycle:evidence:verified` — the producer
 * this event type never had.
 *
 * WHAT WAS MISSING. The type has two consumers and, until this module, nothing
 * that wrote it. `milestone-worker.ts` lists it in
 * `MILESTONE_MEANINGFUL_EVENT_TYPES` and classifies it as `evidence_verified`;
 * `host-event-projector.ts` lists it as worker-owned. Its own header said so
 * plainly: "no owner… `lib/evidence/` does not reference `nous_events` anywhere
 * and emits nothing; the type has never been written by anything, in tests or
 * otherwise." Two consumers, zero producers — the same asymmetry that left
 * `lifecycle:decision:ratified` dormant, in the same lane.
 *
 * WHY THE BINDING ADMISSION IS THE RIGHT SOURCE. E3 verification already
 * happens: `admitEvidence` grades the inspection receipt, the roles, and the
 * tier, and `persistEvidenceBindingWithClient` writes the admitted binding plus
 * its `evidence_binding_events` row. That table is the binding lane's own
 * private record; it is not the lifecycle ledger, so nothing outside the
 * persistence module ever learns that evidence was verified. This hook is the
 * announcement of a fact the product was already establishing — it invents no
 * new verification and grades nothing itself.
 *
 * ATOMICITY. Like `knowledge/eligible-emit.ts`, `append` runs on the promoter's
 * OPEN transaction client, so the event commits with the admission or not at
 * all. Emitted after commit, a crash between the two would leave verified
 * evidence that no consumer ever hears about; emitted before the binding is
 * written, the event could announce a verification that never landed. An
 * append failure is therefore propagated, never swallowed.
 *
 * DEDUPE IS THE ADMISSION, NOT THE PROMOTION. Identity is derived from the
 * binding id, which already carries the full §7 context (anchor digest,
 * dependency fingerprint, inspector/runner/contract versions). So a re-run of
 * the same promotion is inert, while re-binding the same artifact under a
 * changed selector or contract version is a genuinely different verification
 * and emits its own event.
 *
 * NOTHING SEMANTIC CROSSES. The payload carries the binding id, the claim,
 * criterion and proof role, the tier, and the anchor outcome — all bounded
 * stable identifiers the promoter already holds. The body, its pointer, the
 * producer's claimed outcome, and any reviewer prose are never parameters.
 *
 * VERIFIED IS NOT PASS. `admitEvidence` returns `criterionClosed: false` by
 * construction, and this event repeats that: only the evaluator closes a
 * criterion. A consumer reading this as acceptance would be reading it wrong,
 * so `criterionClosed` is carried explicitly rather than left to inference.
 */

import { createHash } from 'node:crypto';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';
import type { EventPersistResult } from '../events/types.js';
import { EVIDENCE_TIERS, type EvidenceTier } from './evidence-authority.js';

/** The event type this module produces. Consumed by the milestone worker. */
export const EVIDENCE_VERIFIED_EVENT_TYPE = 'lifecycle:evidence:verified';
/** Verification is an action taken on evidence, not a decision or an insight. */
export const EVIDENCE_VERIFIED_EVENT_CLASS = 'ACTION_EVENT';

/** Anchor outcomes `admitEvidence` can return on success. */
const ADMISSIBLE_ANCHOR_OUTCOMES = ['current', 'qualified'] as const;
export type AdmissibleAnchorOutcome = (typeof ADMISSIBLE_ANCHOR_OUTCOMES)[number];

const BINDING_ID_RE = /^evb_[0-9a-f]{32}$/;

/**
 * Bounded facts the promoter holds at the moment a binding is admitted.
 * Anything not listed is not accepted-then-redacted — it is never a parameter.
 */
export type EvidenceVerifiedAdmission = {
  projectId: string;
  /** Deterministic binding id; carries the full §7 context in its derivation. */
  evidenceBindingId: string;
  claimId: string;
  criterionId: string;
  proofRole: string;
  /** The graded evidence tier, as admitted. */
  tier: EvidenceTier;
  /** `admitEvidence`'s anchor verdict, passed through rather than re-derived. */
  anchorOutcome: AdmissibleAnchorOutcome;
  occurredAt: string;
};

export type EvidenceVerifiedEmitDeps = {
  /** Appends on the caller's OPEN transaction client. */
  append: (envelope: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export type EvidenceVerifiedEmitResult =
  | { ok: true; status: 'emitted' | 'deduped'; eventId: string }
  | { ok: true; status: 'skipped'; eventId: null }
  | { ok: false; error: string };

const skipped = { ok: true, status: 'skipped', eventId: null } as const;

export type EvidenceVerifiedBuild =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; error: string };

/**
 * Deterministic identity over the verified FACT.
 *
 * Length-prefixed for the same reason as the ratification identity: the ids are
 * adjacent in the pre-image, so without framing `('claim-a','b')` and
 * `('claim-ab','')` would collide and the second verification would vanish as a
 * duplicate of the first.
 */
function deriveVerifiedIdentity(input: {
  projectId: string;
  evidenceBindingId: string;
  claimId: string;
  criterionId: string;
  proofRole: string;
}): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(LIFECYCLE_CONTRACT_VERSION),
    part(input.projectId),
    part(input.evidenceBindingId),
    part(input.claimId),
    part(input.criterionId),
    part(input.proofRole),
  ].join('|');
  return `evv_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/**
 * Build the bounded envelope for one admitted binding.
 *
 * Exported so the shape can be pinned without a database, and so a caller can
 * see the refusal reason rather than only that nothing was emitted.
 */
export function buildEvidenceVerifiedEvent(
  admission: EvidenceVerifiedAdmission,
): EvidenceVerifiedBuild {
  if (!admission || typeof admission !== 'object') return { ok: false, error: 'input_invalid' };

  const projectId = typeof admission.projectId === 'string' ? admission.projectId.trim() : '';
  if (!ID_RE.test(projectId)) return { ok: false, error: 'invalid_project_id' };

  // The binding id is checked against its own derived shape, not the generic id
  // grammar: this event's whole meaning is "THIS binding was admitted", and a
  // free-form string here would let a caller announce a verification for
  // something that is not a binding at all.
  const evidenceBindingId = typeof admission.evidenceBindingId === 'string'
    ? admission.evidenceBindingId.trim()
    : '';
  if (!BINDING_ID_RE.test(evidenceBindingId)) return { ok: false, error: 'invalid_binding_id' };

  const claimId = typeof admission.claimId === 'string' ? admission.claimId.trim() : '';
  if (!ID_RE.test(claimId)) return { ok: false, error: 'invalid_claim_id' };
  const criterionId = typeof admission.criterionId === 'string' ? admission.criterionId.trim() : '';
  if (!ID_RE.test(criterionId)) return { ok: false, error: 'invalid_criterion_id' };
  const proofRole = typeof admission.proofRole === 'string' ? admission.proofRole.trim() : '';
  if (!ID_RE.test(proofRole)) return { ok: false, error: 'invalid_proof_role' };

  if (!(EVIDENCE_TIERS as readonly string[]).includes(admission.tier)) {
    return { ok: false, error: 'invalid_tier' };
  }
  if (!(ADMISSIBLE_ANCHOR_OUTCOMES as readonly string[]).includes(admission.anchorOutcome)) {
    // A non-admissible outcome cannot have come from a successful admission, so
    // announcing it as verified would be a false statement about the ledger.
    return { ok: false, error: 'invalid_anchor_outcome' };
  }

  if (typeof admission.occurredAt !== 'string' || !Number.isFinite(Date.parse(admission.occurredAt))) {
    return { ok: false, error: 'invalid_occurred_at' };
  }
  const occurredAt = new Date(admission.occurredAt).toISOString();

  const idempotencyKey = deriveVerifiedIdentity({
    projectId, evidenceBindingId, claimId, criterionId, proofRole,
  });

  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId,
    // Verification happens inside the promoter transaction, not a host session.
    // The session id is derived from the event identity so it invents no host
    // session and stays stable across a repeated delivery.
    sessionId: `evidence-verified:${idempotencyKey}`,
    taskId: null,
    runId: null,
    hostEventId: idempotencyKey,
    eventClass: EVIDENCE_VERIFIED_EVENT_CLASS,
    // The Nous promoter transaction is what admitted this, and saying so is the
    // honest attribution: no human ratified it and no host reported it.
    source: 'nous-worker',
    type: EVIDENCE_VERIFIED_EVENT_TYPE,
    // The milestone worker reads `payload.evidenceId ?? subjectId`, so the
    // subject is the binding — the thing that was actually verified.
    subject: { type: 'evidence', id: evidenceBindingId },
    generation: 0,
    // Deterministic admission over an inspected receipt, committed atomically
    // with the binding. Not a report about a verification — the verification.
    trustLevel: 'canonical',
    causationId: null,
    correlationId: idempotencyKey,
    occurredAt,
    receivedAt: occurredAt,
    payload: {
      // Named `evidenceId` because that is the key the milestone worker's
      // content builder already reads; renaming it would silently degrade every
      // milestone to the subject-id fallback.
      evidenceId: evidenceBindingId,
      claimId,
      criterionId,
      proofRole,
      tier: admission.tier,
      anchorOutcome: admission.anchorOutcome,
      // Carried explicitly: verified evidence is never criterion PASS, and a
      // consumer must not have to infer that from absence.
      criterionClosed: false,
    },
  };

  if (!validateEventEnvelope(envelope).ok) return { ok: false, error: 'envelope_invalid' };
  return { ok: true, envelope };
}

/**
 * Emit the verified event for one admitted binding, or skip it.
 *
 * A promotion with no evidence binding is not an error — most promotions carry
 * none — so it returns `skipped` with nothing appended. Only a genuinely
 * emittable event that could not be appended fails, and that is the one case
 * where the caller must roll back.
 */
export async function emitEvidenceVerifiedEvent(
  admission: EvidenceVerifiedAdmission,
  deps: EvidenceVerifiedEmitDeps,
): Promise<EvidenceVerifiedEmitResult> {
  if (!admission || typeof admission !== 'object') return skipped;
  if (typeof admission.evidenceBindingId !== 'string' || admission.evidenceBindingId === '') {
    return skipped;
  }

  const built = buildEvidenceVerifiedEvent(admission);
  // A malformed admission is NOT skipped, unlike the K1 eligible hook. There,
  // skipping is right because most promotions are simply not knowledge sources.
  // Here the caller has already admitted a binding, so a build failure means
  // the promoter passed something inconsistent with what it just wrote — and
  // silently dropping the announcement would leave the ledger disagreeing with
  // `evidence_bindings` with nothing to detect it.
  if (!built.ok) return { ok: false, error: `evidence_verified_invalid:${built.error}` };

  const appended = await deps.append(built.envelope);
  if (!appended.ok) return { ok: false, error: 'evidence_verified_emit_failed' };
  return {
    ok: true,
    status: appended.status === 'success' ? 'emitted' : 'deduped',
    eventId: appended.eventId,
  };
}
