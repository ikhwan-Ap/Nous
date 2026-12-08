/**
 * K3 candidate → publication bridge (pure decision, no I/O).
 *
 * K3-A admits a version; K3-B publishes it. Nothing joined them: no production
 * caller ever read `knowledge_candidate_receipts` and handed it to
 * `publishKnowledgeVersion`. Admitted versions therefore never became project
 * authority, K4 refused every unpublished record, and K5 composed an empty
 * orientation. This module supplies the missing decision; the persistence
 * caller applies it.
 *
 * WHY A SEPARATE FORWARD PUBLICATION, NOT A PROMOTION. The candidate row is
 * locked `authority_granted CHECK (= false)` and is immutable against update
 * and delete, and `knowledge_publications` CHECKs `reviewer_id <> producer_id`.
 * Together those say a producer may never ratify its own output. So the bridge
 * never touches the candidate row: it reads it and writes a NEW publication
 * attributed to a reviewer identity that is structurally not the producer.
 *
 * WHAT A MACHINE MAY REASONABLY LET THROUGH. The interesting judgement is not
 * "publish or not" but "which candidates still need a person":
 *
 *   deterministic identity outcomes  — duplicate, alias, related — assert no
 *                                      new meaning. Published at the tier their
 *                                      knowledge kind grades to.
 *   new_concept, no review raised    — a plain new statement. Same.
 *   approval_requested/review_required
 *                                    — published at Tier B whatever the kind
 *                                      grades to. A normative statement needs
 *                                      to be ATTRIBUTED and revocable, not
 *                                      gate-kept: holding it would leave
 *                                      orientation empty while the statement
 *                                      stayed true anyway.
 *   conflict_or_ambiguous            — held. Two sources disagree.
 *   discussion_required              — held. A human explicitly asked to talk.
 *
 * The last two are the whole reason the review flag exists. A machine guessing
 * between conflicting evidence, or overriding an explicit request to discuss,
 * is exactly the failure the flag was raised to prevent — so those publish
 * nothing and surface for a person instead.
 *
 * CLASSIFICATION OUTRANKS REVIEW KIND. A conflict stays held even when the
 * producer asked only for approval: the disagreement is a property of the
 * evidence, not of what was requested.
 *
 * THE TIER PICKS THE REVIEWER, NOT THE OTHER WAY AROUND. `evaluateAuthority`
 * admits `host` only at Tier A: an automatic host reviewer at Tier B is refused
 * `insufficient_clearance:B:host`. So the bridge decides the tier from the
 * candidate and then derives the only clearance that tier accepts, rather than
 * choosing the two independently and emitting a pair the authority law rejects.
 *
 * ponytail: this module decides. It does not read the database, write a
 * publication, resolve truth, or compile a capsule.
 */
import type {
  ActorClearance,
  AuthorityActor,
  DecisionTier,
} from '../lifecycle/decision-authority.js';

export const K3_PUBLICATION_BRIDGE_CONTRACT = 'knowledge_publication_bridge/v1' as const;

/**
 * Fixed reviewer identities.
 *
 * Constants rather than values derived from the candidate, because the
 * publications table CHECKs `reviewer_id <> producer_id`: a derived reviewer
 * could collide with a producer name and fail at the database instead of at
 * this boundary. Both are outside the `job_*`/`kcap_*`/lease-id shapes any
 * producer can hold, so the inequality holds structurally.
 */
export const REVIEWER_HOST_ID = 'nous:k3-bridge:host' as const;
export const REVIEWER_DELEGATE_ID = 'nous:k3-bridge:delegate' as const;

/** Why a candidate was held. Closed set: each maps to a distinct next action. */
export type HeldReason =
  | 'conflict_or_ambiguous'
  | 'discussion_required'
  | 'tier_c_human_required'
  | 'unknown_classification'
  | 'malformed_candidate';

export type BridgeDecision =
  | {
    disposition: 'publish';
    reviewerId: string;
    reviewerClearance: ActorClearance;
    tier: DecisionTier;
  }
  | { disposition: 'awaiting_review'; reason: HeldReason };

export type BridgeCandidate = {
  classification: string;
  requiresReview: boolean;
  reviewKind: string | null;
  reviewReason: string | null;
  knowledgeKind: string;
  producerId: string;
  decisionTier?: DecisionTier | null;
};

/**
 * Knowledge kinds that carry project meaning rather than a mechanical choice.
 *
 * S5 grades Tier A as implementation detail that "normally remains
 * implementation/Git history rather than durable decision authority", and
 * `durableAuthorityFor` in publication.ts turns exactly that into
 * `durable_authority = false`. A driver, constraint, or requirement published
 * at Tier A would therefore be recorded and then not count — so the kind, not
 * the review flag, decides the floor.
 */
const MEANING_BEARING_KINDS: ReadonlySet<string> = new Set([
  'architecture_driver',
  'constraint',
  'requirement',
  'acceptance_obligation',
  'workflow_rule',
  'risk',
  'capability',
]);

/** Identity outcomes that assert no new meaning and need no reviewer. */
const DETERMINISTIC_CLASSES: ReadonlySet<string> = new Set([
  'exact_duplicate',
  'alias_candidate',
  'related_distinct',
]);

/** Review kinds a delegate may attribute rather than escalate. */
const DELEGABLE_REVIEW_KINDS: ReadonlySet<string> = new Set([
  'approval_requested',
  'review_required',
]);

function tierFor(knowledgeKind: string): DecisionTier {
  return MEANING_BEARING_KINDS.has(knowledgeKind) ? 'B' : 'A';
}

/**
 * The tiers this bridge may delegate. Exactly A and B, and no wider: Tier C is
 * "explicit authorized approval required", which `evaluateAuthority` enforces by
 * refusing every automatic actor. Listing C here would not grant it — the
 * automatic check runs first — but it would state a claim this bridge has no
 * business making.
 */
const DELEGATED_TIERS: readonly DecisionTier[] = ['A', 'B'];

/**
 * Build a publish decision whose reviewer is the one the tier actually admits.
 *
 * `RATIFY_CLEARANCES` in decision-authority.ts admits `host` at Tier A only. A
 * meaning-bearing kind therefore cannot be published by the host lane at all,
 * and the fix is not to downgrade its tier — that would set
 * `durable_authority = false` and record project meaning as implementation
 * history. It is to attribute it to the delegate, which is the identity a
 * person can later find and revoke.
 */
function publishAt(tier: DecisionTier): BridgeDecision {
  return tier === 'A'
    ? { disposition: 'publish', reviewerId: REVIEWER_HOST_ID, reviewerClearance: 'host', tier }
    : { disposition: 'publish', reviewerId: REVIEWER_DELEGATE_ID, reviewerClearance: 'delegate', tier };
}

/**
 * The exact actor the persistence layer hands `publishKnowledgeVersion`.
 *
 * Exported so the authority gate can be exercised against the same value
 * production sends rather than a re-derived lookalike: a test that rebuilt the
 * actor itself could pass while the real call was refused.
 */
export function reviewerActorFor(decision: BridgeDecision): AuthorityActor {
  if (decision.disposition !== 'publish') {
    throw new Error('reviewerActorFor requires a publish decision');
  }
  return {
    actorId: decision.reviewerId,
    clearance: decision.reviewerClearance,
    // The bridge IS automatic and says so. A publication claiming to be a human
    // decision would misreport provenance in the surface a person consults to
    // revoke it — and would falsely satisfy the Tier C human-in-the-loop rule.
    automatic: true,
    llmBacked: false,
    // Delegation is exactly its explicit list; an absent list delegates nothing.
    delegatedTiers: decision.reviewerClearance === 'delegate' ? DELEGATED_TIERS : undefined,
  };
}

function held(reason: HeldReason): BridgeDecision {
  return { disposition: 'awaiting_review', reason };
}

function validCandidate(value: unknown): value is BridgeCandidate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const tierValid = item.decisionTier === undefined
    || item.decisionTier === null
    || item.decisionTier === 'A'
    || item.decisionTier === 'B'
    || item.decisionTier === 'C';
  return typeof item.classification === 'string'
    && typeof item.requiresReview === 'boolean'
    && (item.reviewKind === null || typeof item.reviewKind === 'string')
    && (item.reviewReason === null || typeof item.reviewReason === 'string')
    && typeof item.knowledgeKind === 'string'
    && typeof item.producerId === 'string'
    && tierValid;
}

/**
 * Decide what happens to one admitted candidate.
 *
 * Ordering is deliberate and the branches are mutually exclusive:
 * malformed → conflict → Tier C human gate → explicit discussion →
 * deterministic → delegable review → plain new concept → unknown. Every
 * fall-through lands on a HOLD, so a class this bridge does not recognise is
 * never published by default.
 */
export function dispositionForCandidate(candidate: unknown): BridgeDecision {
  if (!validCandidate(candidate)) return held('malformed_candidate');

  // A producer wearing a reviewer identity would satisfy every gate here and
  // then violate `reviewer_id <> producer_id` at the database, turning a
  // policy question into an insert error. Refuse it at the boundary instead:
  // no legitimate K2 lease holder is named after this bridge.
  if (
    candidate.producerId === REVIEWER_HOST_ID
    || candidate.producerId === REVIEWER_DELEGATE_ID
  ) return held('malformed_candidate');

  // Conflict first: evidence-level disagreement outranks whatever review kind
  // the producer happened to raise.
  if (candidate.classification === 'conflict_or_ambiguous') {
    return held('conflict_or_ambiguous');
  }

  // Tier C stays strictly human-gated regardless of calibrated probability.
  if (candidate.decisionTier === 'C') {
    return held('tier_c_human_required');
  }

  // An explicit request to talk is never satisfied by publishing.
  if (candidate.reviewKind === 'discussion_required') {
    return held('discussion_required');
  }

  if (DETERMINISTIC_CLASSES.has(candidate.classification)) {
    return publishAt(tierFor(candidate.knowledgeKind));
  }

  if (candidate.classification === 'new_concept') {
    if (candidate.requiresReview && candidate.reviewKind !== null) {
      if (!DELEGABLE_REVIEW_KINDS.has(candidate.reviewKind)) {
        return held('discussion_required');
      }
      // Tier B unconditionally: a statement someone asked to have reviewed is
      // project meaning by the asking, whatever its kind grades to.
      return publishAt('B');
    }
    return publishAt(tierFor(candidate.knowledgeKind));
  }

  return held('unknown_classification');
}
