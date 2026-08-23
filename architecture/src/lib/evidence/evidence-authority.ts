/**
 * Task 379 — E3 evidence authority: role separation and Tier A/B/C admission
 * (pure logic, no database I/O).
 *
 * `docs/architecture/NOUS_EVIDENCE_SPEC.md` §4 separates six responsibilities:
 *
 *   producer  → creates the artifact and a *claimed* outcome. Never authority.
 *   proposer  → submits the typed artifact/anchor/claim binding. May be an LLM.
 *   inspector → proves deterministic integrity and admissibility only.
 *   reviewer  → decides semantic applicability for this project and claim scope.
 *   promoter  → the atomic transaction boundary.
 *   evaluator → closes the exact complete frozen criterion set.
 *
 * Two axes stay independent, exactly as in the decision lane: the *evidence*
 * tier grades the risk of the claim, while an actor's `clearance` grades who
 * that actor is. Neither implies the other.
 *
 * Evidence tier ≠ decision tier. They are separate policies over separate
 * subjects (§4 table vs. knowledge spec §5) that happen to share the labels
 * A/B/C. `evaluateAuthority` is reused only for the actor-side gates the two
 * lanes genuinely share — LLM exclusion, producer self-authority, clearance,
 * and scoped delegation — while the evidence-specific path (which roles are
 * required at which tier, and what an inspector must prove) lives here. The
 * `DecisionTier` values are structurally identical, so no translation table
 * earns its place; a comment is cheaper than a mapping that could drift.
 *
 * Outputs are verdicts. Persisting them is the promoter transaction's job.
 *
 * ponytail: pure admission logic over a caller-supplied inspection receipt;
 * no schema, no transaction, no anchor re-resolution. Add persistence when the
 * promotion transaction lands — this module is what it will call.
 */

import {
  evaluateAuthority,
  type AuthorityActor,
  type DecisionTier,
} from '../lifecycle/decision-authority.js';
import type { ClaimAnchorOutcome } from './claim-anchor.js';

/** The six separated responsibilities. Ordered by the spec's own pipeline. */
export const EVIDENCE_ROLES = [
  'producer', 'proposer', 'inspector', 'reviewer', 'promoter', 'evaluator',
] as const;
export type EvidenceRole = (typeof EVIDENCE_ROLES)[number];

/**
 * Risk/authority class of the *evidence*, per §4:
 *   A → mechanical; inspector → promoter → evaluator, no user required.
 *   B → semantic project; adds an authorized local reviewer.
 *   C → high impact; adds an explicit authorized approval. Auto cannot bypass.
 */
export const EVIDENCE_TIERS = ['A', 'B', 'C'] as const;
export type EvidenceTier = (typeof EVIDENCE_TIERS)[number];

export type ProducerClaim = {
  producerId: string;
  /**
   * The producer's own account of what happened. Recorded, never trusted: no
   * branch in this module reads it. Present so the control room can display
   * the producer claim separately from the verified state rather than
   * collapsing both into one badge.
   */
  claimedOutcome?: 'pass' | 'fail' | 'unknown';
};

export const REVIEW_VERDICTS = ['accept', 'correct', 'reject', 'defer'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

/**
 * What the deterministic inspector proved. Supplied by the caller that ran the
 * inspection; this module grades it and never re-derives it. `anchorOutcome`
 * is E2's verdict (`evaluateClaimAnchor`), reused rather than restated.
 */
export type InspectionReceipt = {
  inspector: AuthorityActor;
  /** The project the inspection was performed under. Must match the candidate. */
  projectId: string;
  anchorOutcome: ClaimAnchorOutcome;
  containmentOk: boolean;
  digestOk: boolean;
  forbiddenDataFound: boolean;
};

export type EvidenceCandidate = {
  projectId: string;
  claimId: string;
  tier: EvidenceTier;
  producer: ProducerClaim;
  proposer: AuthorityActor;
  inspection: InspectionReceipt;
  promoter: AuthorityActor;
  /** Required at Tier B and above. */
  review?: { reviewer: AuthorityActor; verdict: ReviewVerdict };
  /** Required at Tier C only. */
  approval?: { approver: AuthorityActor };
};

export type EvidenceAdmission =
  | {
      ok: true;
      /** The promoter transaction may run. Still not criterion PASS. */
      promotionAdmissible: true;
      /** Verified evidence is never criterion PASS; only the evaluator closes. */
      criterionClosed: false;
      anchorOutcome: Extract<ClaimAnchorOutcome, 'current' | 'qualified'>;
    }
  | { ok: false; error: string };

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Mirrors `sameIdentity` in decision-authority.ts, which keeps it private.
 * Case folds for the same reason: no repo-wide canonical-id contract exists,
 * so `Runner-1` inspecting `runner-1` must not slip past the self-PASS gate.
 */
const sameIdentity = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

/**
 * Grade one actor through the shared authority gate, then prefix the error
 * with the role so a caller learns which of six separated responsibilities
 * failed rather than only that "something" was unauthorized.
 *
 * `act: 'ratify'` is used for every gate here, including the mechanical ones:
 * `'promote'` in the decision lane means *propose*, which mints no authority
 * and would skip the clearance and auto-mode checks this module needs.
 *
 * `gradedTier` is the tier the *actor* is graded against, which is not always
 * the evidence tier — see MECHANICAL_GRADE.
 */
function gate(
  role: EvidenceRole | 'approver',
  actor: AuthorityActor,
  producerId: string,
  gradedTier: DecisionTier,
): { ok: true } | { ok: false; error: string } {
  const verdict = evaluateAuthority({ act: 'ratify', tier: gradedTier, actor, producerId });
  return verdict.ok ? { ok: true } : { ok: false, error: `${role}:${verdict.error}` };
}

/**
 * Inspection and promotion are deterministic mechanics, so their bar does not
 * rise with the claim's risk: §4 grants a component "deterministic mechanics
 * only when doing so grants no semantic, approval, or acceptance authority",
 * and the Tier C row escalates *review and approval*, not inspection. Grading
 * them at 'A' still enforces the checks that always apply — LLM exclusion and
 * producer self-authority — while letting the trusted host inspect and promote
 * Tier C evidence it did not produce. What Tier C actually forbids is the host
 * *approving* it, which the semantic gates below enforce.
 */
const MECHANICAL_GRADE: DecisionTier = 'A';

/**
 * Deterministic role/tier admission for one evidence candidate.
 *
 * Denial order is fixed — identity, then inspection integrity, then the tier's
 * required roles — so a caller gets one stable code. Integrity outranks every
 * semantic gate: a failed digest must not be reachable by adding an approver.
 */
export function admitEvidence(candidate: EvidenceCandidate): EvidenceAdmission {
  const deny = (error: string): EvidenceAdmission => ({ ok: false, error });

  if (candidate === null || typeof candidate !== 'object') return deny('candidate_invalid');
  const { producer, inspection, tier } = candidate;
  if (!(EVIDENCE_TIERS as readonly string[]).includes(tier)) return deny('unknown_tier');
  if (!ID_RE.test(candidate.projectId ?? '')) return deny('invalid_project_id');
  if (!ID_RE.test(candidate.claimId ?? '')) return deny('invalid_claim_id');
  if (producer === null || typeof producer !== 'object') return deny('producer_invalid');
  if (!ID_RE.test(producer.producerId ?? '')) return deny('invalid_producer_id');
  if (inspection === null || typeof inspection !== 'object') return deny('inspector:receipt_invalid');

  const producerId = producer.producerId;

  // The proposer is the one role an LLM may hold, and the only one the producer
  // itself may hold: a proposal is a typed candidate, not a verification. It is
  // still validated so a malformed actor cannot reach the store.
  if (!ID_RE.test(candidate.proposer?.actorId ?? '')) return deny('proposer:invalid_actor_id');

  // --- inspector: authority, then the deterministic gates it must prove ---
  const inspectorGate = gate('inspector', inspection.inspector, producerId, MECHANICAL_GRADE);
  if (!inspectorGate.ok) return deny(inspectorGate.error);

  if (!ID_RE.test(inspection.projectId ?? '')) return deny('inspector:invalid_project_id');
  if (!sameIdentity(inspection.projectId, candidate.projectId)) return deny('inspector:project_mismatch');
  if (inspection.containmentOk !== true) return deny('inspector:containment_unverified');
  if (inspection.digestOk !== true) return deny('inspector:digest_unverified');
  if (inspection.forbiddenDataFound !== false) return deny('inspector:forbidden_data_present');
  // `qualified` is usable within the recorded claim scope; every other outcome
  // requires revalidation and cannot be promoted.
  if (inspection.anchorOutcome !== 'current' && inspection.anchorOutcome !== 'qualified') {
    return deny(`inspector:anchor_not_current:${inspection.anchorOutcome}`);
  }

  // --- reviewer: required at Tier B and above, graded wherever it is present ---
  //
  // A review that was performed is a fact about this evidence at every tier. A
  // Tier A candidate carrying a `reject` is not unreviewed, so the receipt is
  // graded whenever present and only its *requirement* is tier-dependent.
  const review = candidate.review;
  if (review === undefined || review === null) {
    if (tier !== 'A') return deny(`reviewer:review_required:${tier}`);
  } else {
    // Grading at the evidence tier is what excludes `host` at B/C: the shared
    // ratify table admits host at 'A' only. Pinned by the host-reviewer and
    // host-approver tests, so this needs no second local clearance table.
    const reviewerGate = gate('reviewer', review.reviewer, producerId, tier);
    if (!reviewerGate.ok) return deny(reviewerGate.error);
    if (!(REVIEW_VERDICTS as readonly string[]).includes(review.verdict)) {
      return deny('reviewer:unknown_verdict');
    }
    // Only `accept` admits. `correct` produces a new candidate, and
    // `reject`/`defer` leave the criterion open.
    if (review.verdict !== 'accept') return deny(`reviewer:review_not_accepted:${review.verdict}`);
  }

  // --- approver: required at Tier C, graded wherever it is present ---
  const approval = candidate.approval;
  if (approval === undefined || approval === null) {
    if (tier === 'C') return deny('approver:approval_required:C');
  } else {
    // Graded at 'C' regardless of the candidate's tier: an approval record
    // claims high-impact authority, so it is held to that bar or refused.
    const approverGate = gate('approver', approval.approver, producerId, 'C');
    if (!approverGate.ok) return deny(approverGate.error);
    // The approval must be independent of the review that preceded it.
    const reviewerId = review?.reviewer?.actorId;
    if (reviewerId !== undefined && sameIdentity(approval.approver.actorId, reviewerId)) {
      return deny('approver:reviewer_self_approval');
    }
  }

  // --- promoter: the atomic transaction boundary ---
  const promoterGate = gate('promoter', candidate.promoter, producerId, MECHANICAL_GRADE);
  if (!promoterGate.ok) return deny(promoterGate.error);

  return {
    ok: true,
    promotionAdmissible: true,
    criterionClosed: false,
    anchorOutcome: inspection.anchorOutcome,
  };
}

// --- acceptance evaluator --------------------------------------------------------

/** Lifecycle states of an already-admitted proof, per §7. */
export const PROOF_STATES = ['current', 'qualified', 'superseded', 'revoked', 'stale'] as const;
export type ProofState = (typeof PROOF_STATES)[number];

export type AdmittedProof = {
  /** Which complementary role of the criterion's frozen set this proof fills. */
  proofRole: string;
  producerId: string;
  /**
   * The project this proof was admitted under. Cross-project evidence is
   * precedent-only (§4), so this must match the criterion's project.
   */
  projectId: string;
  state: ProofState;
};

export type FrozenCriterion = {
  criterionId: string;
  /** The complete frozen set. An empty set cannot close. */
  requiredProofRoles: readonly string[];
};

/**
 * Ceiling on the frozen role set and on the proofs weighed in one closure.
 *
 * Deliberately far below the shared `MAX_TRANSITION_DEPENDENTS` blast-radius
 * cap it is checked against: a criterion whose frozen contract names dozens of
 * complementary proof roles is a modelling error, not a large criterion. Kept
 * as a separate constant so tightening it cannot widen a blast radius.
 */
export const MAX_CRITERION_PROOFS = 64;

/**
 * Stand-in producer used only to grade the evaluator's own authority, where no
 * single producer applies (the closure spans every admitted proof).
 *
 * It must satisfy ID_RE so the shared gate validates it, and must not collide
 * with a real actor id — otherwise `evaluateAuthority` would short-circuit on
 * producer self-authority *before* clearance and delegation are checked, which
 * is exactly the bypass this constant exists to avoid. An evaluator presenting
 * this reserved id is refused rather than silently compared against itself.
 */
const EVALUATOR_AUTHORITY_SENTINEL = 'nous.reserved.evaluator-authority-probe';

export type CriterionClosure =
  | { ok: true; closed: boolean; missingRoles: string[] }
  | { ok: false; error: string };

/** Only these states support a criterion. `superseded` is carried by a successor. */
const SUPPORTING_STATES: readonly ProofState[] = ['current', 'qualified'];

/**
 * Close a criterion only against the exact complete frozen role set.
 *
 * Verified evidence is not criterion PASS and criterion PASS is not plan
 * achievement, so this returns `closed` rather than any PASS vocabulary.
 * Revocation removes support outright; supersession does not, because the
 * successor supplies the role and the predecessor stays as history.
 *
 * ponytail: closure verdict only. Correction/supersession lineage and
 * idempotent atomic promotion belong to the integrated promoter transaction,
 * not to this pure function — it is given already-admitted proofs and never
 * writes, so it cannot enforce either. Add when that transaction lands.
 */
export function closeCriterion(input: {
  /** The project whose criterion is being closed. */
  projectId: string;
  criterion: FrozenCriterion;
  evaluator: AuthorityActor;
  admitted: readonly AdmittedProof[];
}): CriterionClosure {
  const fail = (error: string): CriterionClosure => ({ ok: false, error });
  const criterion = input.criterion;

  if (!ID_RE.test(input.projectId ?? '')) return fail('evaluator:invalid_project_id');
  if (criterion === null || typeof criterion !== 'object') return fail('evaluator:criterion_invalid');
  if (!ID_RE.test(criterion.criterionId ?? '')) return fail('evaluator:invalid_criterion_id');
  if (!Array.isArray(criterion.requiredProofRoles)) return fail('evaluator:criterion_invalid');
  // A criterion with no frozen obligations would close on zero evidence.
  if (criterion.requiredProofRoles.length === 0) return fail('evaluator:empty_criterion');
  if (criterion.requiredProofRoles.length > MAX_CRITERION_PROOFS) {
    return fail(`evaluator:too_many_required_roles:${MAX_CRITERION_PROOFS}`);
  }
  if (!Array.isArray(input.admitted)) return fail('evaluator:admitted_invalid');
  if (input.admitted.length > MAX_CRITERION_PROOFS) {
    return fail(`evaluator:too_many_admitted_proofs:${MAX_CRITERION_PROOFS}`);
  }
  for (const role of criterion.requiredProofRoles) {
    if (typeof role !== 'string' || !ID_RE.test(role)) return fail('evaluator:invalid_proof_role');
  }

  // The evaluator's own authority is validated exactly once, before any proof
  // is read. Deriving it from the proof loop let an LLM or malformed evaluator
  // return ok:true whenever `admitted` was empty or matched no required role.
  //
  // `producerId` is the sentinel, never the evaluator's own id: passing the
  // evaluator's id made `evaluateAuthority` short-circuit on its
  // producer-self-authority check, which sits *above* clearance and delegation,
  // so an undelegated delegate was never graded. Real self-authority is caught
  // per proof by `sameIdentity` below, where the actual producer is known.
  if (sameIdentity(input.evaluator?.actorId ?? '', EVALUATOR_AUTHORITY_SENTINEL)) {
    return fail('evaluator:reserved_actor_id');
  }
  const authority = evaluateAuthority({
    act: 'ratify',
    tier: 'A',
    actor: input.evaluator,
    producerId: EVALUATOR_AUTHORITY_SENTINEL,
  });
  if (!authority.ok) return fail(`evaluator:${authority.error}`);

  for (const proof of input.admitted) {
    if (proof === null || typeof proof !== 'object') return fail('evaluator:proof_invalid');
    if (typeof proof.proofRole !== 'string' || !ID_RE.test(proof.proofRole)) return fail('evaluator:invalid_proof_role');
    if (!ID_RE.test(proof.producerId ?? '')) return fail('evaluator:invalid_producer_id');
    if (!ID_RE.test(proof.projectId ?? '')) return fail('evaluator:invalid_project_id');
    if (!(PROOF_STATES as readonly string[]).includes(proof.state)) return fail('evaluator:unknown_proof_state');
    // Cross-project evidence is precedent-only: another project's proof cannot
    // close a local criterion even when every other check passes.
    if (!sameIdentity(proof.projectId, input.projectId)) return fail('evaluator:proof_project_mismatch');
    // The evaluator may not close over evidence it produced itself. Checked
    // against every proof, since one self-produced proof taints the closure.
    if (sameIdentity(input.evaluator.actorId, proof.producerId)) {
      return fail('evaluator:producer_self_authority');
    }
  }

  const supported = new Set(
    input.admitted.filter((proof) => SUPPORTING_STATES.includes(proof.state)).map((proof) => proof.proofRole),
  );
  const missingRoles = criterion.requiredProofRoles.filter((role) => !supported.has(role));
  return { ok: true, closed: missingRoles.length === 0, missingRoles };
}
