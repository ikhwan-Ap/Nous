/**
 * Task 366 — Decision authority eligibility and premise invalidation (pure logic).
 *
 * Free of any database I/O and of any second decision graph: dependency
 * reachability is delegated to `invalidation.ts`, whose vocabulary
 * (`DecisionDependentKind`, `STALE_REQUIRES_REVALIDATION`) this module reuses.
 * It owns only the rules that module does not.
 *
 * Tier grades the *decision*, not the actor
 * (`docs/architecture/NOUS_KNOWLEDGE_AND_DECISIONS_SPEC.md` §5):
 *
 *   Tier A → bounded mechanical/local execution choice; the trusted host may
 *            choose inside frozen bounds, and it "normally remains
 *            implementation/Git history rather than durable decision authority".
 *   Tier B → project product/design decision; the user or an explicitly
 *            delegated authorized local reviewer ratifies.
 *   Tier C → high impact; explicit authorized approval required. "Auto mode,
 *            subagents, ordinary reviewers, and inferred delegation cannot
 *            bypass it."
 *
 * Authorization is therefore two independent axes: the decision's `tier` and
 * the actor's `clearance`. Holding the mechanical lane never confers authority
 * over a decision graded above it, and a Tier A choice never mints durable
 * authority. Per spec, "caller arguments cannot claim a role": a delegation is
 * only as wide as its explicit tier list, and an absent list grants nothing.
 *
 * Outputs are *intents*. Persisting them is the worker's job, not this module's.
 */

import {
  DECISION_DEPENDENT_KINDS,
  STALE_REQUIRES_REVALIDATION,
  collectReachableDependents,
  type DecisionDependencyEdge,
  type DecisionDependentKind,
  type DependencyTraversalBounds,
} from './invalidation.js';

/** Risk/authority class of the decision itself. Ordered lowest-impact first. */
export const DECISION_TIERS = ['A', 'B', 'C'] as const;
export type DecisionTier = (typeof DECISION_TIERS)[number];

/**
 * What the actor is authorized as, drawn from the spec's own wording: the
 * trusted `host`/implementer, an explicitly scoped `delegate` reviewer, or the
 * `user`. Not a rank — eligibility is a lookup, not a comparison.
 *
 * `host` here is the same concept as `Producer` `'host'` in
 * `lib/knowledge/contracts.ts`, and `llmBacked` below is the actor-side
 * analogue of its `'model'`. That module's `producer` grades a knowledge
 * *candidate*'s provenance; this grades the *actor* judging a decision. The
 * types are kept parallel rather than shared because no lifecycle/knowledge
 * import exists in either direction today, and adding one to borrow a
 * two-member union would couple the modules for no behavioural gain.
 */
export const ACTOR_CLEARANCES = ['host', 'delegate', 'user'] as const;
export type ActorClearance = (typeof ACTOR_CLEARANCES)[number];

export const AUTHORITY_ACTS = ['promote', 'ratify'] as const;
export type AuthorityAct = (typeof AUTHORITY_ACTS)[number];

export type AuthorityActor = {
  actorId: string;
  clearance: ActorClearance;
  /** Auto mode or a subagent: no human in the loop. Cannot satisfy Tier C. */
  automatic: boolean;
  /** True when the actor's judgement originates from a model. Never authority. */
  llmBacked: boolean;
  /**
   * Explicit, authority-class-scoped delegation. Meaningful only for the
   * `delegate` clearance; an absent or empty list delegates nothing, so
   * delegation can never be inferred.
   */
  delegatedTiers?: readonly DecisionTier[];
};

export type AuthorityDecision =
  | {
      ok: true;
      /**
       * Whether this act produces durable decision authority. False for a
       * proposal and for a Tier A mechanical choice, which stays implementation
       * history unless another record must depend on it.
       */
      durableAuthority: boolean;
    }
  | { ok: false; error: string };

/** A typed reference to the thing a dependent rests on. Kind is part of identity. */
export type PremiseRef = { kind: DecisionDependentKind; id: string };

export type PremiseLink = {
  dependentKind: DecisionDependentKind;
  dependentId: string;
  premise: PremiseRef;
};

export type InvalidationReason = 'superseded' | 'revoked' | 'premise_changed';

/** A deterministic request to mark one dependent stale. Not a write. */
export type InvalidationIntent = {
  dependentKind: DecisionDependentKind;
  dependentId: string;
  /**
   * The authority edge being invalidated. With `dependentKind`/`dependentId`
   * this completes the worker's edge primary key
   * `(project_id, dependent_kind, dependent_id, decision_id)`. Null when the
   * dependency is on a non-decision premise, which is not an authority edge.
   */
  decisionId: string | null;
  state: typeof STALE_REQUIRES_REVALIDATION;
  reason: InvalidationReason;
  /** The root that changed. Preserved unchanged across transitive hops. */
  cause: PremiseRef;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Mirrors `MAX_DEPENDENTS` in invalidation.ts, which caps the dependents a
 * single ratified-decision payload may declare. Applied here as the default
 * traversal cap so a withdrawal cannot exceed the blast radius the ingest path
 * would ever admit. Kept as a local literal because invalidation.ts does not
 * export its own.
 */
export const MAX_TRANSITION_DEPENDENTS = 200;

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/**
 * No repository-wide canonical-case contract exists for identifiers (ID_RE
 * accepts mixed case everywhere and no store normalizes), so identity
 * comparison folds case rather than trusting the caller's spelling — otherwise
 * `Worker-1` reviewing `worker-1` would slip past the self-PASS gate.
 * Deliberately narrower than a validation change: only equality normalizes,
 * the accepted id charset is untouched.
 *
 * ponytail: case-fold at comparison only; a repo-wide canonical id contract
 * would supersede this, add when one is ratified.
 */
function sameIdentity(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Which clearances may ratify a decision of each tier. Tier A admits the host
 * because it is a bounded mechanical choice; Tier C omits `host` entirely so no
 * automatic implementer lane can reach high-impact authority.
 */
const RATIFY_CLEARANCES: Record<DecisionTier, readonly ActorClearance[]> = {
  A: ['host', 'delegate', 'user'],
  B: ['delegate', 'user'],
  C: ['delegate', 'user'],
};

/** Tiers whose ratification requires a human in the loop. */
const EXPLICIT_APPROVAL_TIERS: readonly DecisionTier[] = ['C'];

/**
 * The single authority gate. Denial precedence is fixed — LLM, then self-PASS,
 * then clearance/delegation — so a caller gets one stable code rather than
 * whichever check happened to run first.
 *
 * Proposing (`promote`) is open to any validated non-LLM, non-producer actor at
 * any tier: a proposal is not a ratification and mints no authority.
 */
export function evaluateAuthority(input: {
  act: AuthorityAct;
  tier: DecisionTier;
  actor: AuthorityActor;
  /** Who produced the artifact under judgement. */
  producerId: string;
}): AuthorityDecision {
  const actor = input.actor;
  if (!validId(actor?.actorId)) return { ok: false, error: 'invalid_actor_id' };
  if (!validId(input.producerId)) return { ok: false, error: 'invalid_producer_id' };
  if (typeof actor.llmBacked !== 'boolean') return { ok: false, error: 'invalid_actor_llm_flag' };
  if (typeof actor.automatic !== 'boolean') return { ok: false, error: 'invalid_actor_automatic_flag' };
  if (!(DECISION_TIERS as readonly string[]).includes(input.tier)) return { ok: false, error: 'unknown_tier' };
  if (!(AUTHORITY_ACTS as readonly string[]).includes(input.act)) return { ok: false, error: 'unknown_act' };
  if (!(ACTOR_CLEARANCES as readonly string[]).includes(actor.clearance)) {
    return { ok: false, error: 'unknown_clearance' };
  }
  if (
    actor.delegatedTiers !== undefined
    && (!Array.isArray(actor.delegatedTiers)
      || actor.delegatedTiers.some((tier) => !(DECISION_TIERS as readonly string[]).includes(tier)))
  ) {
    return { ok: false, error: 'invalid_delegated_tiers' };
  }

  if (actor.llmBacked) return { ok: false, error: 'llm_authority_forbidden' };
  if (sameIdentity(actor.actorId, input.producerId)) return { ok: false, error: 'producer_self_authority' };

  if (input.act === 'promote') return { ok: true, durableAuthority: false };

  if (EXPLICIT_APPROVAL_TIERS.includes(input.tier) && actor.automatic) {
    return { ok: false, error: `automatic_actor_forbidden:${input.tier}` };
  }
  if (!RATIFY_CLEARANCES[input.tier].includes(actor.clearance)) {
    return { ok: false, error: `insufficient_clearance:${input.tier}:${actor.clearance}` };
  }
  // A delegation is exactly its explicit tier list; absent means nothing.
  if (actor.clearance === 'delegate' && !(actor.delegatedTiers ?? []).includes(input.tier)) {
    return { ok: false, error: `delegation_not_scoped:${input.tier}` };
  }

  // Tier A stays implementation/Git history rather than durable authority.
  return { ok: true, durableAuthority: input.tier !== 'A' };
}

export const AUTHORITY_TRANSITIONS = ['supersede', 'revoke'] as const;
export type AuthorityTransition = (typeof AUTHORITY_TRANSITIONS)[number];

export type AuthorityTransitionEffect = {
  decisionId: string;
  /**
   * `revoked` has no representation in the worker's current authority CHECK
   * (`active`/`superseded`); this module leads the schema deliberately.
   * ponytail: pure state only — persisting `revoked` needs a migration this
   * task excludes, add when the invalidation worker consumes these intents.
   */
  nextState: 'superseded' | 'revoked';
  /**
   * The replacement authority. Set only by supersession. Null under revocation
   * is the load-bearing difference: the basis is gone, not replaced, so
   * dependents have nothing to revalidate against.
   */
  supersededByDecisionId: string | null;
  intents: InvalidationIntent[];
};

export type AuthorityTransitionPlan =
  | { ok: true; effect: AuthorityTransitionEffect }
  | { ok: false; error: string };

/**
 * Plans a withdrawal of decision authority. Both transitions are `ratify` acts
 * on a decision of the given tier, so an under-cleared, automatic, LLM-backed,
 * or producer actor is refused before any blast radius is computed.
 *
 * Traversal is bounded by default at MAX_TRANSITION_DEPENDENTS. A caller may
 * tighten that cap but not raise it, and an exceeded bound is rejected rather
 * than truncated: a partial blast radius would leave stale authority readable
 * as current.
 *
 * ponytail: state transition + intents only; persistence, idempotency keys, and
 * event projection stay in the invalidation worker.
 */
export function planAuthorityTransition(input: {
  transition: AuthorityTransition;
  decisionId: string;
  tier: DecisionTier;
  replacementId?: string;
  edges: DecisionDependencyEdge[];
  actor: AuthorityActor;
  producerId: string;
  bounds?: DependencyTraversalBounds;
}): AuthorityTransitionPlan {
  if (!validId(input.decisionId)) return { ok: false, error: 'invalid_decision_id' };
  if (!(AUTHORITY_TRANSITIONS as readonly string[]).includes(input.transition)) {
    return { ok: false, error: 'unknown_transition' };
  }

  const authorized = evaluateAuthority({
    act: 'ratify',
    tier: input.tier,
    actor: input.actor,
    producerId: input.producerId,
  });
  if (!authorized.ok) return authorized;

  const replacementId = input.replacementId ?? null;
  if (input.transition === 'supersede') {
    if (replacementId === null) return { ok: false, error: 'replacement_required' };
    if (!validId(replacementId)) return { ok: false, error: 'invalid_replacement_id' };
    if (sameIdentity(replacementId, input.decisionId)) return { ok: false, error: 'self_supersession' };
  } else if (replacementId !== null) {
    return { ok: false, error: 'replacement_forbidden' };
  }

  // Validate edges before traversal. An unvalidated row would either throw
  // instead of returning a Result, or emit an intent the worker cannot persist;
  // an id outside ID_RE (notably one containing NUL) can also collide with the
  // traversal's dedup key and silently drop a distinct dependent.
  if (!Array.isArray(input.edges)) return { ok: false, error: 'invalid_edges' };
  for (const edge of input.edges) {
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(edge?.dependentKind)) {
      return { ok: false, error: 'invalid_dependent_kind' };
    }
    if (!validId(edge.dependentId)) return { ok: false, error: 'invalid_dependent_id' };
    if (!validId(edge.decisionId)) return { ok: false, error: 'invalid_decision_id' };
  }

  const requested = input.bounds?.maxNodes;
  if (requested !== undefined && requested > MAX_TRANSITION_DEPENDENTS) {
    return { ok: false, error: `traversal_bounds_exceed_cap:${MAX_TRANSITION_DEPENDENTS}` };
  }
  const bounds: DependencyTraversalBounds = {
    ...input.bounds,
    maxNodes: requested ?? MAX_TRANSITION_DEPENDENTS,
  };

  const reachable = collectReachableDependents(input.edges, input.decisionId, bounds);
  if (!reachable.ok) return { ok: false, error: reachable.error };

  // A replacement inside its own predecessor's blast radius would be installed
  // as the new authority and marked stale under it in the same transition.
  // Fail closed: the caller must pick a replacement outside the radius.
  if (replacementId !== null) {
    const conflicted = reachable.invalidated.some(
      (dependent) => dependent.dependentKind === 'decision' && sameIdentity(dependent.dependentId, replacementId),
    );
    if (conflicted) return { ok: false, error: `replacement_reachable_as_dependent:${replacementId}` };
  }

  const reason: InvalidationReason = input.transition === 'supersede' ? 'superseded' : 'revoked';
  const cause: PremiseRef = { kind: 'decision', id: input.decisionId };
  return {
    ok: true,
    effect: {
      decisionId: input.decisionId,
      nextState: input.transition === 'supersede' ? 'superseded' : 'revoked',
      supersededByDecisionId: replacementId,
      intents: reachable.invalidated.map((dependent) => ({
        dependentKind: dependent.dependentKind,
        dependentId: dependent.dependentId,
        // The edge's own authority, which is the transitive parent rather than
        // the root once traversal descends. Required to address the edge row.
        decisionId: dependent.decisionId,
        state: STALE_REQUIRES_REVALIDATION,
        reason,
        cause,
      })),
    },
  };
}

export type PremiseChangePlan =
  | { ok: true; intents: InvalidationIntent[] }
  | { ok: false; error: string };

/**
 * Plans invalidation for a changed premise. Matching is exact on (kind, id) over
 * *declared* links only — a changed premise never walks the decision dependency
 * graph. A dependent that did not declare the premise did not rest on it, and
 * invalidating it would be a guess.
 *
 * Requires no authority: observing that a premise changed is a fact, not a
 * ratification. The resulting revalidation is what needs authority.
 */
export function planPremiseChangeInvalidation(input: {
  links: PremiseLink[];
  changed: PremiseRef;
}): PremiseChangePlan {
  if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(input.changed?.kind)) {
    return { ok: false, error: 'invalid_premise_kind' };
  }
  if (!validId(input.changed.id)) return { ok: false, error: 'invalid_premise_id' };
  if (!Array.isArray(input.links)) return { ok: false, error: 'invalid_premise_links' };
  if (input.links.length > MAX_TRANSITION_DEPENDENTS) {
    return { ok: false, error: `too_many_premise_links:${MAX_TRANSITION_DEPENDENTS}` };
  }

  // A decision premise is an authority edge and carries its edge PK; any other
  // premise kind is not, so the intent addresses no edge row.
  const edgeAuthority = input.changed.kind === 'decision' ? input.changed.id : null;

  const matched: InvalidationIntent[] = [];
  const seen = new Set<string>();
  for (const link of input.links) {
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(link?.premise?.kind)) {
      return { ok: false, error: 'invalid_premise_kind' };
    }
    if (!validId(link.premise.id)) return { ok: false, error: 'invalid_premise_id' };
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(link.dependentKind)) {
      return { ok: false, error: 'invalid_dependent_kind' };
    }
    if (!validId(link.dependentId)) return { ok: false, error: 'invalid_dependent_id' };
    if (link.premise.kind !== input.changed.kind || link.premise.id !== input.changed.id) continue;

    // Safe to collapse: every intent here shares one premise, so duplicates
    // would differ in no field. The transition path must not dedupe this way,
    // since there the authority edge varies per dependent.
    const key = `${link.dependentKind}\0${link.dependentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push({
      dependentKind: link.dependentKind,
      dependentId: link.dependentId,
      decisionId: edgeAuthority,
      state: STALE_REQUIRES_REVALIDATION,
      reason: 'premise_changed',
      cause: { kind: input.changed.kind, id: input.changed.id },
    });
  }

  // Total order independent of input order. Raw code units, not localeCompare:
  // ids are ASCII by ID_RE, and a locale-independent compare keeps the ordering
  // deterministic across runtimes without a tie-break.
  matched.sort((left, right) =>
    (left.dependentKind < right.dependentKind ? -1 : left.dependentKind > right.dependentKind ? 1 : 0)
    || (left.dependentId < right.dependentId ? -1 : left.dependentId > right.dependentId ? 1 : 0),
  );
  return { ok: true, intents: matched };
}
