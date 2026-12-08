/**
 * K4 truth resolution — bounded facade over the K3 current-publication resolver.
 *
 * `NOUS_MASTER_PLAN.md` 6.1 (historically 9.1) ratifies the surface this module implements:
 *
 *   "Truth resolution returns `answered | qualified | drift | conflict |
 *    unknown | unavailable` plus canonical target, live implementation when
 *    inspectable, provenance/version, freshness, and next revalidation/
 *    reconciliation action. `answer_guard` remains advisory and is not renamed
 *    into this resolver."
 *
 * SCOPE OF THIS SLICE — narrower than that sentence.
 *
 * Five of the six ratified elements are served here: outcome, canonical target,
 * provenance/version, freshness, and next revalidation/reconciliation action.
 *
 * The sixth — "live implementation when inspectable" — is DEFERRED and is not
 * a field on `TruthAnswer`. `resolveCurrentKnowledge` exposes no live
 * implementation observation: its `ResolvedKnowledge` surface carries the
 * published statement, provenance, and durable freshness only. The
 * implementation FACET exists upstream in `computeKnowledgeFreshness`, but the
 * resolver collapses its projection to a single `usableState` and does not
 * return the per-facet detail, so the observation is not reachable through the
 * surface this facade wraps. Synthesizing one here would mean inspecting live
 * code from a knowledge resolver, which is a different authority. A consumer
 * therefore learns THAT intent and implementation disagree (`outcome: 'drift'`)
 * but not what the implementation currently does; that reporting needs a K3
 * surface change and is out of scope for this slice.
 *
 * WHAT THIS IS NOT
 *
 * This is a projection, not a second authority. It opens no connection of its
 * own, holds no policy the K3 resolver does not already hold, and can only make
 * a K3 verdict WORSE or equal — never better. Everything it reports is derived
 * from `resolveCurrentKnowledge`, which remains the single place where durable
 * rows are interpreted. Two consequences follow, and both are asserted by tests:
 *
 *   - `answered` is reachable ONLY from K3 `usableState === 'current'`. No
 *     refusal, no degraded state, and no combination of them can widen into an
 *     answer. This is the authority-broadening boundary.
 *
 *   - Every refusal fails closed. A malformed request, an unreadable store, and
 *     a transport error are all `unavailable`; they are never confused with
 *     `unknown`, which means the store answered and nothing is established.
 *
 * WHY COLLAPSE AT ALL
 *
 * K3 reports ten usable states; a consumer branching on ten states re-implements
 * K3's severity law at every call site, and the copies drift. The six ratified
 * outcomes are the CONSUMER contract. The collapse is lossless in the direction
 * that matters: `freshnessState`, `resolverReason`, and `nextAction` carry the
 * exact K3 detail alongside the outcome, so a `stale` record and a `revoked` one
 * are both `unknown` for branching while remaining distinguishable for display.
 *
 * No PASS/usable vocabulary is introduced. `answered` states that a current
 * published record was found — it is not a verdict that an obligation passed,
 * and `blocksAcceptance` is preserved verbatim from K3 rather than recomputed.
 */

import {
  resolveCurrentKnowledge,
  type ResolutionError,
  type ResolvedKnowledge,
} from './resolution.js';
import type { AssertionClass, KnowledgeKind } from './contracts.js';
import type { ActorClearance, DecisionTier } from '../lifecycle/decision-authority.js';
import { NEXT_ACTIONS, type NextAction, type UsableState } from './freshness.js';

export const K4_TRUTH_RESOLUTION_CONTRACT = 'knowledge_truth_resolution/v1' as const;

/**
 * The closed outcome vocabulary, in the ratified order. A caller branches on
 * these and never parses text.
 *
 * - `answered`    a current published record is the project's established answer;
 * - `qualified`   usable only in recorded scope; never PASS;
 * - `drift`       normative intent stands, verified implementation differs;
 * - `conflict`    applicable meaning cannot be reconciled deterministically;
 * - `unknown`     nothing current is established — absent, retired, or pending;
 * - `unavailable` trustworthy state could not be obtained at all.
 */
export const TRUTH_OUTCOMES = [
  'answered', 'qualified', 'drift', 'conflict', 'unknown', 'unavailable',
] as const;
export type TruthOutcome = (typeof TRUTH_OUTCOMES)[number];

/** The EXACT serialized surfaces, frozen. Asserted both ways by the suite. */
export const TRUTH_ANSWER_KEYS = [
  'contractVersion', 'outcome', 'target', 'provenance', 'freshnessState',
  'resolverReason', 'nextAction', 'blocksAcceptance', 'refusal',
] as const;
export type TruthAnswerKey = (typeof TRUTH_ANSWER_KEYS)[number];

export const TRUTH_TARGET_KEYS = [
  'projectId', 'knowledgeId', 'contextId', 'knowledgeKind', 'normalizedLocalKey',
  'displayLabel', 'normalizedStatement', 'assertionClass',
] as const;
export type TruthTargetKey = (typeof TRUTH_TARGET_KEYS)[number];

export const TRUTH_PROVENANCE_KEYS = [
  'publicationId', 'versionNo', 'tier', 'reviewerId', 'reviewerClearance',
  'durableAuthority', 'governingDecisionId', 'batchId', 'statementDigest',
  'sourceDigest', 'unpublishedVersionsAhead', 'conflictRelationsDeclared',
] as const;
export type TruthProvenanceKey = (typeof TRUTH_PROVENANCE_KEYS)[number];

/** The canonical target: WHAT was asked about, and what the project states. */
export type TruthTarget = {
  projectId: string;
  knowledgeId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedLocalKey: string;
  displayLabel: string;
  normalizedStatement: string;
  assertionClass: AssertionClass;
};

/** Provenance and version: WHO established it, under what review, from what source. */
export type TruthProvenance = {
  publicationId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  durableAuthority: boolean;
  governingDecisionId: string | null;
  batchId: string;
  statementDigest: string;
  sourceDigest: string;
  unpublishedVersionsAhead: number;
  conflictRelationsDeclared: number;
};

export type TruthAnswer = {
  contractVersion: typeof K4_TRUTH_RESOLUTION_CONTRACT;
  outcome: TruthOutcome;
  /** Null exactly when no record was resolved; a refusal never fabricates one. */
  target: TruthTarget | null;
  provenance: TruthProvenance | null;
  /** The K3 state verbatim. Null on refusal, where no record was interpreted. */
  freshnessState: UsableState | null;
  /** The K3 closed reason verbatim. Null on refusal. */
  resolverReason: ResolvedKnowledge['reason'] | null;
  /** The next revalidation/reconciliation action, from K3's closed vocabulary. */
  nextAction: NextAction;
  /** Preserved from K3, never recomputed. True for everything but `answered`. */
  blocksAcceptance: boolean;
  /** The K3 refusal code when the resolver refused; null when it resolved. */
  refusal: ResolutionError | null;
};

type QueryClient = Parameters<typeof resolveCurrentKnowledge>[0];

/**
 * K3 usable state → ratified outcome.
 *
 * Total over `USABLE_STATES`: the `Record` type makes a newly added state a
 * compile error here rather than an undefined outcome at a call site.
 *
 * `current` is the ONLY key mapping to `answered`. `stale`, `review_required`,
 * `reconciliation_pending`, `superseded`, and `revoked` all collapse to
 * `unknown` because none of them is a current establishment — the distinction
 * between "never established", "retired", and "pending re-review" is preserved
 * in `freshnessState`/`nextAction`, not flattened into a confident answer.
 */
const OUTCOME_BY_FRESHNESS: Record<UsableState, TruthOutcome> = {
  current: 'answered',
  qualified: 'qualified',
  implementation_drift: 'drift',
  conflict: 'conflict',
  unavailable: 'unavailable',
  stale: 'unknown',
  review_required: 'unknown',
  reconciliation_pending: 'unknown',
  superseded: 'unknown',
  revoked: 'unknown',
};

/**
 * Look one key up in a closed table, failing closed on anything off-vocabulary.
 *
 * These tables are object literals, so their prototype chain carries
 * `constructor`, `toString`, `__proto__`, and friends. A plain `table[key]`
 * would return a FUNCTION for `'constructor'` and the Object prototype for
 * `'__proto__'` — neither is a member of the closed vocabulary, and both would
 * escape into an answer as though they were. The exported helpers are reachable
 * from JavaScript callers and from unvalidated durable strings, where the
 * TypeScript parameter type is not enforcement.
 *
 * `Object.hasOwn` restricts the lookup to OWN keys, so inherited members miss.
 * The result is then checked against the fallback's own vocabulary before being
 * returned, which also covers a table whose own value was somehow off-list.
 */
function closedLookup<T extends string>(
  table: Record<string, T>,
  key: unknown,
  vocabulary: readonly T[],
  fallback: T,
): T {
  if (typeof key !== 'string' || !Object.hasOwn(table, key)) return fallback;
  const value = table[key];
  return (vocabulary as readonly string[]).includes(value) ? value : fallback;
}

/**
 * Map a K3 freshness state to its outcome.
 *
 * Off-vocabulary input resolves to `unavailable` rather than throwing: a
 * consumer whose whole purpose is deterministic fallback cannot fall back from
 * an exception, and `unavailable` is the honest reading of "this state could not
 * be interpreted". It is never `answered`.
 */
export function truthOutcomeForFreshness(state: UsableState): TruthOutcome {
  return closedLookup(OUTCOME_BY_FRESHNESS, state, TRUTH_OUTCOMES, 'unavailable');
}

/**
 * K3 refusal → ratified outcome. Every entry fails closed.
 *
 * The split is between two genuinely different facts:
 *
 *   `unknown`     the store ANSWERED and nothing current is established. The
 *                 question was well formed; the project simply has no current
 *                 published record for it.
 *
 *   `unavailable` trustworthy state could not be obtained. The question was
 *                 malformed, scoped across projects, backed by missing
 *                 dependency state, or the read itself failed. Reporting these
 *                 as `unknown` would let an infrastructure outage read as
 *                 "the project has not established this", which is exactly the
 *                 silent degradation the lane exists to prevent.
 */
const OUTCOME_BY_REFUSAL: Record<ResolutionError, TruthOutcome> = {
  not_found: 'unknown',
  no_current_publication: 'unknown',
  ambiguous_publication_authority: 'conflict',
  dependency_state_missing: 'unavailable',
  resolution_failed: 'unavailable',
  invalid_resolution_request: 'unavailable',
  project_identity_mismatch: 'unavailable',
};

export function truthOutcomeForRefusal(error: ResolutionError): TruthOutcome {
  return closedLookup(OUTCOME_BY_REFUSAL, error, TRUTH_OUTCOMES, 'unavailable');
}

/**
 * The next revalidation/reconciliation action for a K3 state.
 *
 * Mirrors `freshness.ts`'s own `NEXT_ACTION` table, which is module-private
 * there. The values are re-stated rather than re-derived, and the suite asserts
 * every one is a member of the exported `NEXT_ACTIONS` vocabulary and that only
 * `current` yields `none`, so a divergence from that table fails a test.
 */
const NEXT_ACTION_BY_FRESHNESS: Record<UsableState, NextAction> = {
  current: 'none',
  qualified: 'confirm_qualified_scope',
  stale: 'revalidate_dependencies',
  conflict: 'resolve_conflict',
  implementation_drift: 'open_drift_reconciliation',
  unavailable: 'restore_required_dependency',
  superseded: 'review_supersession',
  revoked: 'review_revocation',
  review_required: 'schedule_review',
  reconciliation_pending: 'complete_reconciliation',
};

/**
 * The next action for a K3 state. Off-vocabulary input falls back to
 * `schedule_review` — an uninterpretable state is a human-review question.
 */
export function nextActionForFreshness(state: UsableState): NextAction {
  return closedLookup(NEXT_ACTION_BY_FRESHNESS, state, NEXT_ACTIONS, 'schedule_review');
}

/**
 * The next action for a refusal, where no record was interpreted.
 *
 * Every value comes from K3's closed `NEXT_ACTIONS` vocabulary — this lane
 * invents no action of its own. The assignments are semantic, not a default:
 *
 *   `schedule_review`             nothing current is established. The question
 *                                 was well formed and the store answered; what
 *                                 is missing is a reviewed record, so review is
 *                                 genuinely the next act.
 *
 *   `resolve_conflict`            two authority tuples disagree. Identical to
 *                                 the action a `conflict` record would carry.
 *
 *   `restore_required_dependency` durable dependency state is missing or the
 *                                 read failed. Something that must be present
 *                                 to answer is absent, which is exactly what
 *                                 this action names.
 *
 * `invalid_resolution_request` and `project_identity_mismatch` are the awkward
 * pair, because neither is a dependency problem: the CALLER's question was
 * malformed or named two different projects, and no amount of restoring
 * dependencies or scheduling review would change the answer. `NEXT_ACTIONS` is
 * K3's closed vocabulary and contains no "correct the request" member, and this
 * slice does not own `freshness.ts` and so cannot add one.
 *
 * Of the ten available members, `schedule_review` is the least wrong: it directs
 * a human to look at the request, whereas `restore_required_dependency` asserts
 * a specific durable fault that demonstrably does not exist and would send an
 * operator to inspect healthy infrastructure. The OUTCOME still fails closed as
 * `unavailable`, and `refusal` carries the exact code, so a consumer that needs
 * to distinguish a bad request from a broken store reads `refusal` — the next
 * action is guidance, never the discriminator.
 *
 * Recorded as a ceiling: a precise `correct_request` action needs a K3
 * vocabulary change and is deliberately not made here.
 */
const NEXT_ACTION_BY_REFUSAL: Record<ResolutionError, NextAction> = {
  not_found: 'schedule_review',
  no_current_publication: 'schedule_review',
  ambiguous_publication_authority: 'resolve_conflict',
  dependency_state_missing: 'restore_required_dependency',
  resolution_failed: 'restore_required_dependency',
  invalid_resolution_request: 'schedule_review',
  project_identity_mismatch: 'schedule_review',
};

/**
 * The next revalidation/reconciliation action for a K3 refusal.
 *
 * Exported so the refusal path is testable in isolation, exactly as the two
 * freshness helpers are. Off-vocabulary input falls back to `schedule_review`:
 * an uninterpretable refusal is a human-review question, and unlike
 * `restore_required_dependency` it asserts no specific durable fault.
 */
export function nextActionForRefusal(error: ResolutionError): NextAction {
  return closedLookup(NEXT_ACTION_BY_REFUSAL, error, NEXT_ACTIONS, 'schedule_review');
}

/**
 * Resolve the project's current truth for one exactly-identified record.
 *
 * Read-only and total: it returns an answer for every input rather than
 * throwing, because a consumer that must fall back deterministically cannot do
 * so from an exception it did not expect.
 *
 * WHAT THE `catch` ACTUALLY COVERS — verified by probe, not assumed.
 *
 * It is NOT transport failure. `resolveCurrentKnowledge` awaits `client.query`
 * INSIDE its own `try`, so a synchronous throw, a returned rejected promise, and
 * a throwing `rows` getter are all already converted to
 * `{ ok: false, error: 'resolution_failed' }` before returning here. An earlier
 * revision of this comment claimed a rejecting client would escape; that was
 * wrong, and the probe disproved it.
 *
 * What genuinely escapes is a throw raised BEFORE that try block: K3 calls
 * `validateResolutionRequest(request)` as its first statement, outside any
 * `try`. A request object whose property getter throws — a Proxy, or an
 * accessor-backed object — propagates out of `resolveCurrentKnowledge`
 * uncaught. That path is real and is covered by a regression test.
 *
 * The `catch` is therefore narrow but load-bearing: it keeps a hostile or
 * exotic request object from turning a deterministic fallback into a crash.
 *
 * The identity, the durable interpretation, and the fail-closed refusals all
 * remain K3's. This function chooses no record, relaxes no gate, and never
 * reports a state better than the one K3 returned.
 */
export async function resolveProjectTruth(
  client: QueryClient,
  request: unknown,
): Promise<TruthAnswer> {
  let resolution;
  try {
    resolution = await resolveCurrentKnowledge(client, request);
  } catch {
    // Indistinguishable from any other unreadable state on purpose: server
    // detail never reaches a consumer.
    resolution = { ok: false, error: 'resolution_failed' } as const;
  }

  if (!resolution.ok) {
    return {
      contractVersion: K4_TRUTH_RESOLUTION_CONTRACT,
      outcome: truthOutcomeForRefusal(resolution.error),
      target: null,
      provenance: null,
      freshnessState: null,
      resolverReason: null,
      nextAction: nextActionForRefusal(resolution.error),
      // A refusal never closes an obligation.
      blocksAcceptance: true,
      refusal: resolution.error,
    };
  }

  const resolved = resolution.resolved;
  return {
    contractVersion: K4_TRUTH_RESOLUTION_CONTRACT,
    outcome: truthOutcomeForFreshness(resolved.usableState),
    target: {
      projectId: resolved.projectId,
      knowledgeId: resolved.knowledgeId,
      contextId: resolved.contextId,
      knowledgeKind: resolved.knowledgeKind,
      normalizedLocalKey: resolved.normalizedLocalKey,
      displayLabel: resolved.displayLabel,
      normalizedStatement: resolved.normalizedStatement,
      assertionClass: resolved.assertionClass,
    },
    provenance: {
      publicationId: resolved.publicationId,
      versionNo: resolved.versionNo,
      tier: resolved.tier,
      reviewerId: resolved.reviewerId,
      reviewerClearance: resolved.reviewerClearance,
      durableAuthority: resolved.durableAuthority,
      governingDecisionId: resolved.governingDecisionId,
      batchId: resolved.batchId,
      statementDigest: resolved.statementDigest,
      sourceDigest: resolved.sourceDigest,
      unpublishedVersionsAhead: resolved.unpublishedVersionsAhead,
      conflictRelationsDeclared: resolved.conflictRelationsDeclared,
    },
    freshnessState: resolved.usableState,
    resolverReason: resolved.reason,
    nextAction: nextActionForFreshness(resolved.usableState),
    // Preserved verbatim from K3 rather than recomputed from the outcome.
    blocksAcceptance: resolved.blocksAcceptance,
    refusal: null,
  };
}
