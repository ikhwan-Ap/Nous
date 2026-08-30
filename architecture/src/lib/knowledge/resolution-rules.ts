/**
 * K3→K4 resolution — pure request validation and durable-signal interpretation.
 *
 * Split out of `resolution.ts`, which owns the SQL and the two I/O functions
 * that execute it. Nothing here opens a connection, reads a row, or writes
 * anything: `validateResolutionRequest` derives identity from caller input,
 * `durableAuthorityMatchesPolicy` and `interpret` translate durable facts a
 * caller already supplied into a verdict. `resolution.ts` imports all three
 * back to use against live rows; this module never imports from it.
 */

import {
  deriveCanonicalKnowledgeIdentity,
  type CanonicalKnowledgeIdentity,
} from './canonical-identity.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind, type AssertionClass } from './contracts.js';
import { STALE_REQUIRES_REVALIDATION } from '../lifecycle/invalidation.js';
import type { DecisionTier } from '../lifecycle/decision-authority.js';
import type { UsableState } from './freshness.js';

/** Closed reason vocabulary. A caller branches on these; it never parses text. */
export const RESOLUTION_REASONS = [
  'publication_authority_active',
  'governing_decision_stale_requires_revalidation',
  'required_authority_superseded',
  'governing_authority_unverified',
  'conflicting_record_relation_declared',
  'tier_a_not_durable_authority',
  'unknown_assertion_requires_resolution',
  // K3-D retirement. A record made historical by an immutable lineage act is
  // still readable — history is the audit surface — but it is never current.
  'record_superseded_by_lineage',
  'record_revoked_by_lineage',
  // The persisted projection was WORSE than anything visible from live rows —
  // in practice parent-summary staleness, which is derived from a preserved
  // composition baseline the resolver cannot see. The projection's own facets
  // carry the detail; this reason says which source decided.
  'persisted_freshness_degraded',
] as const;
export type ResolutionReason = (typeof RESOLUTION_REASONS)[number];

export type KnowledgeResolutionRequest = {
  projectId: string;
  /** The E5 identifier space: `decision_dependency_edges.project_id` is TEXT slug. */
  projectSlug: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  localKey: string;
};

export type ValidatedResolutionRequest = CanonicalKnowledgeIdentity & {
  projectSlug: string;
};

export const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Validate a resolution request and derive its exact canonical identity.
 *
 * Pure and total: no I/O, no clock, no randomness. The identity comes from
 * `deriveCanonicalKnowledgeIdentity` unchanged — the SAME function admission
 * used — so a lookup and the record it finds can never disagree about what the
 * identity of a (project, context, kind, key) tuple is. Re-deriving it here with
 * a second normalization law would be the one way this resolver could silently
 * fail to find a record that exists.
 */
export function validateResolutionRequest(
  input: unknown,
): { ok: true; value: ValidatedResolutionRequest } | { ok: false } {
  if (!isPlainRecord(input)) return { ok: false };

  const { projectId, projectSlug, contextId, knowledgeKind, localKey } = input;
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) return { ok: false };
  if (typeof projectSlug !== 'string' || !ID_RE.test(projectSlug)) return { ok: false };
  if (!member(KNOWLEDGE_KINDS, knowledgeKind)) return { ok: false };

  // The identity derivation owns context/local-key shape, the normalization law,
  // the byte bounds, and the raw/secret/path refusal. Duplicating any of those
  // here would create a second, driftable copy of the same law.
  const identity = deriveCanonicalKnowledgeIdentity({
    projectId,
    contextId: contextId as string,
    knowledgeKind,
    localKey: localKey as string,
  });
  if (!identity.ok) return { ok: false };

  return { ok: true, value: { ...identity.value, projectSlug } };
}

/**
 * The tier-to-durable-authority policy, keyed by the contract version that
 * recorded it.
 *
 * `publication.ts` RECORDS `durable_authority` from the tier policy rather than
 * letting a caller supply it: S5 keeps a Tier A mechanical choice out of durable
 * authority, while Tier B and C publications are project meaning and are
 * durable. So the two fields are not independent facts about a publication — one
 * is derived from the other, and a stored row where they disagree cannot have
 * been written by that policy.
 *
 * Such a row is CORRUPT, not a publication with unusual authority, and it is
 * refused in both directions. Refusing only the over-claim (Tier A asserting
 * durable authority) would leave the under-claim readable, and a Tier B record
 * silently reported as non-durable would understate authority a reviewer
 * actually granted — a quieter failure, but the same class of misreport.
 *
 * This resolves a real tension between two correct rules. The publication
 * migration says `durable_authority` is "RECORDED rather than recomputed by
 * readers" so "a later tier-policy change must not retroactively restate what a
 * past publication claimed". The cross-check above says a row whose flag
 * disagrees with the tier policy "cannot have been written by that policy" and
 * is corrupt. Both hold — but only if "the policy" means the policy in force
 * WHEN THE ROW WAS WRITTEN, not whatever policy the reader compiles with.
 *
 * Without the version key, the two rules collide the moment the policy changes:
 * every historical row would suddenly read as corrupt, and the migration's
 * promise that a past publication keeps its own claim would be broken by the
 * reader rather than by any writer. Pinning the check to the row's own
 * `contract_version` is what lets the flag be both trusted as history and
 * validated as self-consistent.
 *
 * An UNKNOWN contract version fails closed in both directions. A row written by
 * a future policy this reader does not implement cannot be judged — neither
 * accepted at face value nor declared corrupt on the strength of a rule that was
 * not in force. Refusing is the only truthful answer, and it is what keeps a
 * forward-rolled writer from being silently misread by an older reader.
 */
export const KNOWLEDGE_TIER_POLICY_VERSIONS: Record<string, (tier: DecisionTier) => boolean> = {
  // v1: S5 keeps a Tier A mechanical choice out of durable decision authority;
  // Tier B and C publications are project meaning and are durable.
  'knowledge_publication/v1': (tier) => tier !== 'A',
};

/**
 * Whether a stored row's `durable_authority` agrees with the policy that was in
 * force under its own recorded contract version.
 *
 * Returns false for an unknown contract version, so an unrecognized policy is
 * refused rather than validated against today's rules.
 */
export function durableAuthorityMatchesPolicy(
  contractVersion: unknown,
  tier: DecisionTier,
  durableAuthority: boolean,
): boolean {
  if (typeof contractVersion !== 'string') return false;
  const policy = Object.hasOwn(KNOWLEDGE_TIER_POLICY_VERSIONS, contractVersion)
    ? KNOWLEDGE_TIER_POLICY_VERSIONS[contractVersion]
    : undefined;
  if (!policy) return false;
  return durableAuthority === policy(tier);
}

/**
 * Interpret one durable row into a usable state.
 *
 * Ordered by severity, most severe first, so a record failing several checks is
 * reported as the WORST rather than the first — a consumer must never see
 * `qualified` on a record that is also in conflict. The order mirrors
 * `freshness.ts`'s severity ladder rather than inventing a second ranking:
 * conflict outranks stale, stale outranks review_required, review_required
 * outranks qualified.
 *
 * Nothing here is a policy the caller can influence. Every input is a durable
 * row the caller cannot fabricate.
 */
export function interpret(facts: {
  conflictRelations: number;
  edgeState: string | null;
  authorityFound: boolean;
  authorityState: string | null;
  governingDecisionId: string | null;
  tier: DecisionTier;
  assertionClass: AssertionClass;
  lineageState: 'active' | 'superseded' | 'revoked';
}): { usableState: UsableState; reason: ResolutionReason; authoritative: boolean } {
  // 0. RETIREMENT OUTRANKS EVERYTHING. A record made historical by an immutable
  //    lineage act is not a record with degraded freshness — it is a record that
  //    is no longer the answer, and no later fact can restore it. `freshness.ts`
  //    ranks lineage above every facet for the same reason; the resolver would
  //    otherwise keep serving a superseded record as `current`, which would make
  //    the retirement recorded and simultaneously ineffective on the one path a
  //    consumer actually reads.
  if (facts.lineageState === 'revoked') {
    return { usableState: 'revoked', reason: 'record_revoked_by_lineage', authoritative: false };
  }
  if (facts.lineageState === 'superseded') {
    return { usableState: 'superseded', reason: 'record_superseded_by_lineage', authoritative: false };
  }

  // 1. Conflict. S1: simultaneously applicable meaning that cannot be
  //    reconciled deterministically fails closed.
  if (facts.conflictRelations > 0) {
    return {
      usableState: 'conflict',
      reason: 'conflicting_record_relation_declared',
      authoritative: false,
    };
  }

  if (facts.governingDecisionId !== null) {
    // 2. The E5 worker's own verdict. It has already traversed the dependency
    //    graph and marked this edge; that mark outranks anything derived here.
    if (facts.edgeState === STALE_REQUIRES_REVALIDATION) {
      return {
        usableState: 'stale',
        reason: 'governing_decision_stale_requires_revalidation',
        authoritative: false,
      };
    }
    // 3. A decision row that EXISTS and is not active is positive proof the
    //    decision no longer governs. `!== 'active'` rather than `=== 'superseded'`
    //    so any state later added to that CHECK is treated as inactive by
    //    default rather than silently admitted as current.
    if (facts.authorityFound && facts.authorityState !== 'active') {
      return {
        usableState: 'stale',
        reason: 'required_authority_superseded',
        authoritative: false,
      };
    }
    // 4. Absence is NOT proof of supersession — E5 may not have ingested the
    //    decision yet, and publication deliberately does not gate on prior
    //    ingestion. But it is not proof of currency either, so it is disclosed.
    if (!facts.authorityFound) {
      return {
        usableState: 'qualified',
        reason: 'governing_authority_unverified',
        authoritative: false,
      };
    }
  }

  // 5. An unresolved assertion cannot be consumed as fact. S3: "Uncertain
  //    discussion cannot be flattened into a current fact."
  if (facts.assertionClass === 'unknown') {
    return {
      usableState: 'review_required',
      reason: 'unknown_assertion_requires_resolution',
      authoritative: false,
    };
  }

  // 6. S5: a Tier A mechanical choice "normally remains implementation/Git
  //    history rather than durable decision authority". It was genuinely
  //    reviewed, so it is not stale — but it is not project authority.
  if (facts.tier === 'A') {
    return {
      usableState: 'qualified',
      reason: 'tier_a_not_durable_authority',
      authoritative: false,
    };
  }

  return {
    usableState: 'current',
    reason: 'publication_authority_active',
    authoritative: true,
  };
}
