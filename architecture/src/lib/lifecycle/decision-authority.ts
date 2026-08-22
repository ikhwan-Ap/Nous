/**
 * Task 366 — Decision authority eligibility and premise invalidation (pure logic).
 *
 * Free of any database I/O and of any second decision graph: dependency
 * traversal is delegated to `invalidation.ts`, whose vocabulary
 * (`DecisionDependentKind`, `STALE_REQUIRES_REVALIDATION`) this module reuses.
 * It owns only the rules that module does not:
 *
 *  - Who may act. Tier A ratifies and promotes; tier B promotes only; tier C
 *    holds no authority. An LLM-backed actor is never authority (core rule 4),
 *    and a producer never closes its own output (no self-PASS, core rule 3).
 *  - What a withdrawal means. Supersession redirects dependents at a named
 *    replacement; revocation withdraws the basis with nothing to revalidate
 *    against. Both mark dependents stale — neither deletes them.
 *  - What a changed premise touches. Only edges that explicitly declare that
 *    premise, never the transitive decision graph.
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

/** Ordered strongest-first. Eligibility is a lookup, never a comparison on tier order. */
export const AUTHORITY_TIERS = ['A', 'B', 'C'] as const;
export type AuthorityTier = (typeof AUTHORITY_TIERS)[number];

export const AUTHORITY_ACTS = ['promote', 'ratify'] as const;
export type AuthorityAct = (typeof AUTHORITY_ACTS)[number];

/**
 * Explicit eligibility table. Tier C is present with an empty set so that an
 * added tier must state its acts rather than inherit them.
 */
const TIER_ELIGIBILITY: Record<AuthorityTier, readonly AuthorityAct[]> = {
  A: ['promote', 'ratify'],
  B: ['promote'],
  C: [],
};

export type AuthorityActor = {
  actorId: string;
  tier: AuthorityTier;
  /** True when the actor's judgement originates from a model. Never authority. */
  llmBacked: boolean;
};

export type AuthorityDecision = { ok: true } | { ok: false; error: string };

/** A premise is one of the kinds a dependent can rest on — the same vocabulary, aliased not copied. */
export const PREMISE_KINDS = DECISION_DEPENDENT_KINDS;
export type PremiseKind = DecisionDependentKind;

/** A typed reference to the thing a dependent rests on. Kind is part of identity. */
export type PremiseRef = { kind: PremiseKind; id: string };

export type PremiseLink = {
  dependentKind: DecisionDependentKind;
  dependentId: string;
  premise: PremiseRef;
};

export const INVALIDATION_REASONS = ['superseded', 'revoked', 'premise_changed'] as const;
export type InvalidationReason = (typeof INVALIDATION_REASONS)[number];

/** A deterministic request to mark one dependent stale. Not a write. */
export type InvalidationIntent = {
  dependentKind: DecisionDependentKind;
  dependentId: string;
  state: typeof STALE_REQUIRES_REVALIDATION;
  reason: InvalidationReason;
  /** What changed. `decision` for a transition, the premise ref for a premise change. */
  cause: PremiseRef;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const MAX_PREMISE_LINKS = 500;

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/**
 * Single authority gate. Denial reasons are checked in a fixed order — LLM,
 * then self-PASS, then tier — so a caller gets one stable code, not whichever
 * check happened to run first.
 */
export function evaluateAuthority(input: {
  act: AuthorityAct;
  actor: AuthorityActor;
  /** Who produced the artifact under judgement. */
  producerId: string;
}): AuthorityDecision {
  if (!validId(input.actor?.actorId)) return { ok: false, error: 'invalid_actor_id' };
  if (!validId(input.producerId)) return { ok: false, error: 'invalid_producer_id' };
  if (typeof input.actor.llmBacked !== 'boolean') return { ok: false, error: 'invalid_actor_llm_flag' };
  if (!(AUTHORITY_TIERS as readonly string[]).includes(input.actor.tier)) return { ok: false, error: 'unknown_tier' };
  if (!(AUTHORITY_ACTS as readonly string[]).includes(input.act)) return { ok: false, error: 'unknown_act' };

  if (input.actor.llmBacked) return { ok: false, error: 'llm_authority_forbidden' };
  if (input.actor.actorId === input.producerId) return { ok: false, error: 'producer_self_authority' };
  if (!TIER_ELIGIBILITY[input.actor.tier].includes(input.act)) {
    return { ok: false, error: `tier_not_eligible:${input.actor.tier}:${input.act}` };
  }
  return { ok: true };
}

export const AUTHORITY_TRANSITIONS = ['supersede', 'revoke'] as const;
export type AuthorityTransition = (typeof AUTHORITY_TRANSITIONS)[number];

export type AuthorityTransitionEffect = {
  decisionId: string;
  /**
   * `revoked` has no representation in the worker's current authority CHECK
   * (`active`/`superseded`); this module leads the schema deliberately.
   * ponytail: pure state only — persisting `revoked` needs a migration the
   * task scope excludes; add when the invalidation worker consumes these intents.
   */
  nextState: 'superseded' | 'revoked';
  /**
   * The replacement authority. Set only by supersession. `null` under revocation
   * is the load-bearing difference: the basis is gone, not replaced, so dependents
   * have nothing to revalidate against and cannot be re-pointed at a successor.
   */
  supersededByDecisionId: string | null;
  intents: InvalidationIntent[];
};

export type AuthorityTransitionPlan =
  | { ok: true; effect: AuthorityTransitionEffect }
  | { ok: false; error: string };

/**
 * Plans a withdrawal of decision authority. Both transitions are `ratify` acts,
 * so tier C, LLM actors, and producers are refused before any blast radius is
 * computed. Dependents are resolved by the existing reachability traversal and
 * a traversal failure propagates: an under-invalidated set would leave stale
 * authority readable as current.
 *
 * ponytail: state transition + intents only; persistence, idempotency keys, and
 * event projection stay in the invalidation worker.
 */
export function planAuthorityTransition(input: {
  transition: AuthorityTransition;
  decisionId: string;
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

  const authorized = evaluateAuthority({ act: 'ratify', actor: input.actor, producerId: input.producerId });
  if (!authorized.ok) return authorized;

  const replacementId = input.replacementId ?? null;
  if (input.transition === 'supersede') {
    if (replacementId === null) return { ok: false, error: 'replacement_required' };
    if (!validId(replacementId)) return { ok: false, error: 'invalid_replacement_id' };
    if (replacementId === input.decisionId) return { ok: false, error: 'self_supersession' };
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

  const reachable = collectReachableDependents(input.edges, input.decisionId, input.bounds);
  if (!reachable.ok) return { ok: false, error: reachable.error };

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
  if (!(PREMISE_KINDS as readonly string[]).includes(input.changed?.kind)) {
    return { ok: false, error: 'invalid_premise_kind' };
  }
  if (!validId(input.changed.id)) return { ok: false, error: 'invalid_premise_id' };
  if (!Array.isArray(input.links)) return { ok: false, error: 'invalid_premise_links' };
  if (input.links.length > MAX_PREMISE_LINKS) return { ok: false, error: 'too_many_premise_links' };

  const matched: InvalidationIntent[] = [];
  const seen = new Set<string>();
  for (const link of input.links) {
    if (!(PREMISE_KINDS as readonly string[]).includes(link?.premise?.kind)) {
      return { ok: false, error: 'invalid_premise_kind' };
    }
    if (!validId(link.premise.id)) return { ok: false, error: 'invalid_premise_id' };
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(link.dependentKind)) {
      return { ok: false, error: 'invalid_dependent_kind' };
    }
    if (!validId(link.dependentId)) return { ok: false, error: 'invalid_dependent_id' };
    if (link.premise.kind !== input.changed.kind || link.premise.id !== input.changed.id) continue;

    const key = `${link.dependentKind}\0${link.dependentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push({
      dependentKind: link.dependentKind,
      dependentId: link.dependentId,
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
