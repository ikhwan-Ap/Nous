/**
 * K3→K4 — exact current published-version resolution.
 *
 * K3-A made a statement DURABLE. K3-B made a reviewed version PUBLISHED. Neither
 * answered the question every K4 consumer must ask first: *of everything this
 * project has ever asserted under this identity, what is current authority right
 * now?* That is this module, and it is the last K3 gap before bounded
 * consumption can begin.
 *
 * AUTHORITY FIRST, AND ONLY AUTHORITY. DEFINITION_OF_DONE K4 opens with "Task
 * capsules retrieve exact project/task/authority links first". So the resolver
 * starts from `knowledge_publications` — the reviewed act — and treats
 * `knowledge_record_versions` as history to be COUNTED, never as a fallback to
 * be served. An admitted version with no publication is a recorded assertion
 * that nobody accepted; serving it would be exactly the producer self-PASS the
 * publication table exists to prevent. When the newest admitted version is ahead
 * of the newest published one, the gap is DISCLOSED as
 * `unpublishedVersionsAhead` rather than silently closed in either direction.
 *
 * EXACT IDENTITY, NEVER SIMILARITY. A request names project, context, kind, and
 * local key, and the identity is derived through `deriveCanonicalKnowledgeIdentity`
 * — the same derivation admission used, unchanged. KNOWLEDGE_AND_DECISIONS_SPEC
 * S2: "Edit distance, fuzzy hashes, embeddings, LLM confidence, similar table
 * names, and similar descriptions cannot deduplicate, alias, merge, or establish
 * authority." There is no neighborhood scan, no ranking, and no fallback lookup
 * here: a key that does not normalize to a stored identity is `not_found`, not
 * the nearest concept.
 *
 * FRESHNESS IS READ, NEVER ASSUMED. `freshness.ts` is a PURE contract over
 * caller-supplied facts and says so: it "cannot authenticate caller-supplied
 * decisions". This resolver is the durable half of the same law. It reads the
 * governing decision's state from E5's own `decision_dependency_edges` and
 * `decision_authority_store` — rows a caller cannot fabricate — and refuses to
 * report `current` when either says otherwise. It reuses `freshness.ts`'s
 * `UsableState` vocabulary rather than inventing a second one, so a consumer
 * branches on the same states everywhere.
 *
 * ABSENCE IS NOT CURRENCY. Three distinct silences are distinguished rather than
 * collapsed:
 *
 *   no publication         → `no_current_publication`. Refused.
 *   a governing decision
 *   with NO E5 edge        → `dependency_state_missing`. Refused, because
 *                            `publishKnowledgeVersion` writes that edge in the
 *                            SAME statement as the publication. Its absence
 *                            means durable dependency state is untrustworthy,
 *                            not that the record is unconstrained.
 *   an edge but no
 *   authority row          → `qualified` / `governing_authority_unverified`.
 *                            E5 may simply not have ingested the decision yet;
 *                            publication deliberately does not gate on prior
 *                            ingestion. So this is disclosed as unverified —
 *                            never `current`, and never a hard refusal that
 *                            would make resolution depend on worker scheduling.
 *
 * AMBIGUITY FAILS CLOSED. S1: "Ambiguous resolutions fail closed". Two
 * publications may legitimately exist for one version — a genuinely new review
 * is a new operation — but if they DISAGREE about tier, reviewer clearance,
 * durable authority, or governing decision, there is no deterministic way to
 * choose, and `ambiguous_publication_authority` refuses. Agreeing duplicates
 * resolve normally, ordered by `publication_id` so the answer never depends on a
 * wall clock that is not monotonic across sessions.
 *
 * READ-ONLY, AND NO SECOND GRAPH. Two SELECT statements. No INSERT, UPDATE,
 * DELETE, or DDL, no new table, no new cursor, no new worker, and no parallel
 * knowledge dependency graph: the E5 rows read here are the ones
 * `2026-09-06_knowledge_publication.sql` already wires with `dependent_kind =
 * 'knowledge'`. This slice adds no migration at all.
 *
 * NO RAW BODIES. The projection carries the bounded `normalized_statement` and
 * `display_label` that the version table already CHECKs to 1,000 and 200 bytes,
 * plus identities and digests. There is no prompt, transcript, model output,
 * stdout, stderr, source body, or path anywhere in the selected columns, and
 * `RESOLVED_KNOWLEDGE_KEYS` freezes the serialized surface so one cannot be
 * added without failing a test.
 *
 * Ceiling: this resolves ONE record's current authority and lists its immutable
 * publication history. It does not compile a capsule, budget a context, rank a
 * neighborhood, traverse composition, or serve orientation — those are K4/K5
 * and none is built here.
 */

import {
  deriveCanonicalKnowledgeIdentity,
  type CanonicalKnowledgeIdentity,
} from './canonical-identity.js';
import { ASSERTION_CLASSES, KNOWLEDGE_KINDS, type AssertionClass, type KnowledgeKind } from './contracts.js';
import { USABLE_STATES, USABLE_STATE_SEVERITY, type UsableState } from './freshness.js';
import { ACTOR_CLEARANCES, DECISION_TIERS, type ActorClearance, type DecisionTier } from '../lifecycle/decision-authority.js';
import { STALE_REQUIRES_REVALIDATION } from '../lifecycle/invalidation.js';

export const K3_RESOLUTION_CONTRACT = 'knowledge_resolution/v1' as const;

/**
 * The bound on one history page. Immutable history stays queryable, but a
 * consumer asks for a bounded window rather than an unbounded scan — the same
 * posture every other K3 surface takes toward caller-supplied counts.
 */
export const RESOLUTION_HISTORY_MAX = 64;

/**
 * The EXACT serialized surface of a resolved record, frozen.
 *
 * Asserted both ways by the logic suite, so a new field — in particular a raw
 * body, prompt, transcript, or model output — cannot appear in a resolver
 * response without failing a test first.
 */
export const RESOLVED_KNOWLEDGE_KEYS = [
  'contractVersion', 'projectId', 'knowledgeId', 'contextId', 'knowledgeKind',
  'normalizedLocalKey', 'publicationId', 'versionNo', 'tier', 'reviewerId',
  'reviewerClearance', 'durableAuthority', 'governingDecisionId', 'batchId',
  'normalizedStatement', 'displayLabel', 'assertionClass', 'statementDigest',
  'sourceDigest', 'usableState', 'authoritative', 'blocksAcceptance', 'reason',
  'unpublishedVersionsAhead', 'conflictRelationsDeclared',
] as const;
export type ResolvedKnowledgeKey = (typeof RESOLVED_KNOWLEDGE_KEYS)[number];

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

/** Closed refusal vocabulary. Every one of these fails closed. */
export type ResolutionError =
  | 'invalid_resolution_request'
  /**
   * The caller's UUID and slug do not name the same registered project.
   *
   * Distinct from `not_found`, which means "this project has no such record".
   * Here the question itself was malformed, and answering it would mean reading
   * knowledge from one project and freshness from another.
   */
  | 'project_identity_mismatch'
  | 'not_found'
  | 'no_current_publication'
  | 'ambiguous_publication_authority'
  | 'dependency_state_missing'
  | 'resolution_failed';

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

export type ResolvedKnowledge = {
  contractVersion: typeof K3_RESOLUTION_CONTRACT;
  projectId: string;
  knowledgeId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedLocalKey: string;
  publicationId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  durableAuthority: boolean;
  governingDecisionId: string | null;
  batchId: string;
  normalizedStatement: string;
  displayLabel: string;
  assertionClass: AssertionClass;
  statementDigest: string;
  sourceDigest: string;
  usableState: UsableState;
  /** True only when this record may be consumed as current project authority. */
  authoritative: boolean;
  blocksAcceptance: boolean;
  reason: ResolutionReason;
  /** Admitted versions newer than the published one. Disclosed, never served. */
  unpublishedVersionsAhead: number;
  conflictRelationsDeclared: number;
};

export type KnowledgeResolution =
  | { ok: true; resolved: ResolvedKnowledge }
  | { ok: false; error: ResolutionError };

export type PublicationHistoryEntry = {
  publicationId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  durableAuthority: boolean;
  governingDecisionId: string | null;
  batchId: string;
};

export type PublicationHistory =
  | { ok: true; publications: readonly PublicationHistoryEntry[] }
  | { ok: false; error: ResolutionError };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLICATION_ID_RE = /^kpub_[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_MAX = 10_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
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
 * The whole resolution, as ONE read-only statement.
 *
 * Chained CTEs over a single snapshot, for the same reason the admission and
 * publication statements are single statements: the injected client may be a
 * pooled `pg.Pool` where each `query()` checks out a DIFFERENT connection, so
 * separate queries could observe different snapshots and report a publication
 * against dependency state that had already moved. One statement means every
 * gate below describes the same instant.
 *
 *   record     EXISTENCE, scoped to project AND context. The context is matched
 *              in SQL rather than trusted from the derived id, so a caller that
 *              somehow presented a foreign identity still cannot read across a
 *              context boundary.
 *
 *   admitted   the HISTORY WATERMARK — the newest admitted version, published or
 *              not. It is counted, never served: it exists so the resolver can
 *              disclose how far ahead unpublished work is.
 *
 *   top        the newest PUBLISHED version. This is the currency decision, and
 *              it is made on `version_no` — a dense integer assigned under the
 *              identity row's lock — rather than on `published_at`, because
 *              clock_timestamp() is not monotonic across sessions and two
 *              publications in the same millisecond would otherwise be unordered.
 *
 *   variants   the AMBIGUITY probe. Counts DISTINCT authority tuples among the
 *              publications of the top version. Two publications of one version
 *              are legitimate — a genuinely new review is a new operation — but
 *              two that DISAGREE about tier, clearance, durable authority, or
 *              governing decision cannot be reconciled deterministically, and
 *              the caller refuses rather than picking one.
 *
 *   current    the chosen publication: the top version, ordered by
 *              `publication_id` so agreeing duplicates yield a stable answer
 *              that does not depend on insertion order or a timestamp.
 *
 *   version    the STATEMENT that publication accepted, joined on the exact
 *              (knowledge_id, version_no) the publication names.
 *
 *   edge/auth  the DURABLE FRESHNESS state, read from E5's own tables. Note the
 *              identifier spaces genuinely differ: knowledge tables key by the
 *              lifecycle UUID, `decision_dependency_edges` and
 *              `decision_authority_store` key by TEXT slug. Passing both is what
 *              keeps this reading the SAME rows the publication statement wrote.
 *
 *   conflicts  declared `conflicts_with` edges touching this record, in EITHER
 *              direction. A published record that stands in an unresolved
 *              conflict cannot be current authority, and S1 requires that to
 *              fail closed rather than resolve to one side.
 *
 *              Both directions are load-bearing rather than defensive. A
 *              conflict is symmetric in MEANING — "A conflicts with B" and "B
 *              conflicts with A" describe one irreconcilable pair — but
 *              `knowledge_relations` stores one row per ORDERED pair, and
 *              `publishKnowledgeVersion` writes only the edges the publishing
 *              record declares. So when A's publication declares the conflict,
 *              no row has B as its source. Matching the source alone would let
 *              B resolve as `current` while A correctly refused: the same
 *              contradiction would be blocking or invisible depending on which
 *              side a consumer happened to ask about. The `OR` is inside the
 *              project-scoped predicate, so reaching the second direction costs
 *              no containment — both indexes on `knowledge_relations` are
 *              project-first, and the reverse one exists precisely for this
 *              "what depends on this record" lookup.
 *
 * Every parameter carries an explicit cast, for the same reason the admission and
 * publication statements do: a placeholder inside a CTE's SELECT list is not
 * type-inferred from a target column, and an uncast comparison against a `uuid`
 * would leave resolution to the server — which, in a statement whose job is to
 * find a live row, reads as "absent".
 */
export const RESOLVE_CURRENT_KNOWLEDGE_SQL = `
  WITH scope AS (
    SELECT p.id, p.slug
      FROM projects p
     WHERE p.id = $2::uuid
       AND p.slug = $4::text
  ),
  record AS (
    SELECT r.knowledge_id, r.context_id, r.knowledge_kind, r.normalized_local_key
      FROM knowledge_records r
     WHERE r.knowledge_id = $1::text
       AND r.project_id = $2::uuid
       AND r.context_id = $3::text
  ),
  admitted AS (
    SELECT max(v.version_no) AS max_version
      FROM knowledge_record_versions v, record
     WHERE v.knowledge_id = record.knowledge_id
       AND v.project_id = $2::uuid
  ),
  top AS (
    SELECT max(p.version_no) AS version_no
      FROM knowledge_publications p, record
     WHERE p.knowledge_id = record.knowledge_id
       AND p.project_id = $2::uuid
  ),
  variants AS (
    SELECT count(*) AS n
      FROM (
        SELECT DISTINCT p.tier, p.reviewer_clearance, p.durable_authority, p.governing_decision_id
          FROM knowledge_publications p, record, top
         WHERE p.knowledge_id = record.knowledge_id
           AND p.project_id = $2::uuid
           AND p.version_no = top.version_no
      ) AS distinct_authority
  ),
  current AS (
    -- contract_version is read because the durable_authority cross-check is
    -- pinned to the policy in force WHEN THE ROW WAS WRITTEN. Without it the
    -- reader could only apply the policy it was compiled with, which would
    -- silently restate history the moment that policy changed.
    SELECT p.publication_id, p.version_no, p.tier, p.reviewer_id, p.reviewer_clearance,
           p.durable_authority, p.governing_decision_id, p.batch_id, p.contract_version
      FROM knowledge_publications p, record, top
     WHERE p.knowledge_id = record.knowledge_id
       AND p.project_id = $2::uuid
       AND p.version_no = top.version_no
     ORDER BY publication_id
     LIMIT 1
  ),
  version AS (
    SELECT v.normalized_statement, v.display_label, v.assertion_class,
           v.statement_digest, v.source_digest
      FROM knowledge_record_versions v, record, current
     WHERE v.knowledge_id = record.knowledge_id
       AND v.project_id = $2::uuid
       AND v.version_no = current.version_no
  ),
  edge AS (
    -- Read through the PROVEN scope rather than the raw slug parameter. A
    -- mismatched pair would otherwise look for freshness in a project where no
    -- edge exists, find nothing, skip every dependency gate, and report a stale
    -- record as CURRENT: a failure that is both silent and fail-OPEN.
    SELECT e.state
      FROM decision_dependency_edges e, record, current, scope
     WHERE e.project_id = scope.slug
       AND e.dependent_kind = 'knowledge'
       AND e.dependent_id = record.knowledge_id
       AND e.decision_id = current.governing_decision_id
  ),
  auth AS (
    SELECT d.state
      FROM decision_authority_store d, current, scope
     WHERE d.project_id = scope.slug
       AND d.decision_id = current.governing_decision_id
  ),
  conflicts AS (
    SELECT count(*) AS n
      FROM knowledge_relations kr, record
     WHERE kr.project_id = $2::uuid
       AND kr.relation_type = 'conflicts_with'
       AND (kr.source_knowledge_id = record.knowledge_id
            OR kr.target_knowledge_id = record.knowledge_id)
  ),
  freshness AS (
    -- The PERSISTED projection. Reconciliation sees facts this statement
    -- structurally cannot — above all parent-summary staleness, which is
    -- derived from a preserved composition baseline rather than from anything
    -- readable here. Ignoring it would let a parent be recorded stale and
    -- served as current at the same time.
    SELECT f.usable_state
      FROM knowledge_freshness_state f, record
     WHERE f.project_id = $2::uuid
       AND f.knowledge_id = record.knowledge_id
  ),
  lineage AS (
    -- DURABLE RETIREMENT, read from the SAME append-only table K3-D writes and
    -- reduced exactly as the reconciliation lane reduces it: revocation
    -- outranks supersession. No second notion of "historical" is introduced.
    -- A record named as a PREDECESSOR has been retired by that act; a successor
    -- is the replacement and stays current.
    SELECT bool_or(e.intent_kind = 'revocation') AS revoked,
           bool_or(e.intent_kind <> 'revocation') AS superseded
      FROM knowledge_lineage_edges e, record
     WHERE e.project_id = $2::uuid
       AND e.predecessor_id = record.knowledge_id
  )
  SELECT
    (SELECT count(*) FROM scope) AS scope_found,
    (SELECT count(*) FROM record) AS record_found,
    (SELECT max_version FROM admitted) AS max_admitted_version,
    (SELECT n FROM variants) AS authority_variants,
    (SELECT count(*) FROM edge) AS edge_found,
    (SELECT state FROM edge) AS edge_state,
    (SELECT count(*) FROM auth) AS authority_found,
    (SELECT state FROM auth) AS authority_state,
    (SELECT n FROM conflicts) AS conflict_relations,
    (SELECT CASE WHEN revoked THEN 'revoked'
                 WHEN superseded THEN 'superseded'
                 ELSE 'active' END FROM lineage) AS lineage_state,
    (SELECT usable_state FROM freshness) AS freshness_usable_state,
    record.context_id, record.knowledge_kind, record.normalized_local_key,
    current.publication_id, current.version_no, current.tier, current.reviewer_id,
    current.reviewer_clearance, current.durable_authority, current.governing_decision_id,
    current.batch_id, current.contract_version,
    version.normalized_statement, version.display_label, version.assertion_class,
    version.statement_digest, version.source_digest
  FROM (SELECT 1) AS anchor
  LEFT JOIN record ON true
  LEFT JOIN current ON true
  LEFT JOIN version ON true
`;

/**
 * Immutable publication history for one record, newest first.
 *
 * S2 requires a merge to never "delete source records" and a wrong merge to be
 * corrected "not by restoring overwritten rows"; the publication table is
 * append-only and trigger-protected to match. So history is not merely
 * incidentally still present — it is the audit surface, and it stays queryable
 * behind whatever the resolver currently chooses. Bounded, because a consumer
 * asks for a window rather than an unbounded scan.
 */
export const KNOWLEDGE_PUBLICATION_HISTORY_SQL = `
  SELECT p.publication_id, p.version_no, p.tier, p.reviewer_id, p.reviewer_clearance,
         p.durable_authority, p.governing_decision_id, p.batch_id, p.contract_version
    FROM knowledge_publications p
    JOIN knowledge_records r
      ON r.knowledge_id = p.knowledge_id AND r.project_id = p.project_id
   WHERE p.knowledge_id = $1::text
     AND p.project_id = $2::uuid
     AND r.context_id = $3::text
   ORDER BY p.version_no DESC, p.publication_id
   LIMIT $4::int
`;

function toCount(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return 0;
}

function versionNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed)) return null;
  return parsed >= 1 && parsed <= VERSION_MAX ? parsed : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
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
function interpret(facts: {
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

/**
 * Resolve the current published authority for one exactly-identified record.
 *
 * Read-only and fail-closed. Every refusal is a closed code; a database error is
 * indistinguishable from an unexplained non-resolution on purpose, so server
 * detail never reaches a consumer.
 *
 * `projectSlug` is required alongside the UUID rather than derived, for exactly
 * the reason `publishKnowledgeVersion` requires it: the E5 tables key by TEXT
 * slug while every knowledge table keys by the lifecycle UUID. Reading the E5
 * rows under the wrong identifier would find nothing and report a stale record
 * as current — the silent under-invalidation the whole lane exists to prevent.
 */
export async function resolveCurrentKnowledge(
  client: QueryClient,
  request: unknown,
): Promise<KnowledgeResolution> {
  const validated = validateResolutionRequest(request);
  if (!validated.ok) return { ok: false, error: 'invalid_resolution_request' };
  const identity = validated.value;

  let row: Record<string, unknown> | undefined;
  try {
    const result = await client.query(RESOLVE_CURRENT_KNOWLEDGE_SQL, [
      identity.knowledgeId,
      identity.projectId,
      identity.contextId,
      identity.projectSlug,
    ]);
    row = result.rows?.[0];
  } catch {
    return { ok: false, error: 'resolution_failed' };
  }
  // An empty result set is unexplained: the statement is LEFT JOINed from a
  // one-row anchor and must always return exactly one row.
  if (!row) return { ok: false, error: 'resolution_failed' };

  // Project identity FIRST. When the pair does not name one project, the
  // freshness CTEs below read a namespace the knowledge rows do not belong to,
  // so `not_found` would be the wrong answer and `current` would be a dangerous
  // one. The question is refused rather than answered from mixed scopes.
  if (toCount(row.scope_found) === 0) return { ok: false, error: 'project_identity_mismatch' };
  if (toCount(row.record_found) === 0) return { ok: false, error: 'not_found' };

  // The identity was derived from the request, but the CONTEXT and KIND are
  // re-read from the stored row and compared. A stored row that disagrees with
  // the derived identity is corrupt, not a resolution.
  if (row.context_id !== identity.contextId) return { ok: false, error: 'resolution_failed' };
  if (row.knowledge_kind !== identity.knowledgeKind) return { ok: false, error: 'resolution_failed' };
  if (row.normalized_local_key !== identity.normalizedLocalKey) return { ok: false, error: 'resolution_failed' };

  const publicationId = text(row.publication_id);
  // AUTHORITY FIRST: no reviewed publication means no authority, regardless of
  // how many versions were admitted. An admitted version is never a fallback.
  if (!publicationId) return { ok: false, error: 'no_current_publication' };

  if (toCount(row.authority_variants) > 1) {
    return { ok: false, error: 'ambiguous_publication_authority' };
  }

  const versionNo = versionNumber(row.version_no);
  const tier = row.tier;
  const clearance = row.reviewer_clearance;
  const assertionClass = row.assertion_class;
  const reviewerId = text(row.reviewer_id);
  const batchId = text(row.batch_id);
  const normalizedStatement = text(row.normalized_statement);
  const displayLabel = text(row.display_label);
  const statementDigest = text(row.statement_digest);
  const sourceDigest = text(row.source_digest);
  const governingDecisionId = row.governing_decision_id === null || row.governing_decision_id === undefined
    ? null
    : text(row.governing_decision_id);

  // A row failing any of these is corrupt durable state, not partial authority.
  if (
    !PUBLICATION_ID_RE.test(publicationId)
    || versionNo === null
    || !member(DECISION_TIERS, tier)
    || !member(ACTOR_CLEARANCES, clearance)
    || !member(ASSERTION_CLASSES, assertionClass)
    || typeof row.durable_authority !== 'boolean'
    || !reviewerId || !ID_RE.test(reviewerId)
    || !batchId || !ID_RE.test(batchId)
    || !normalizedStatement || !displayLabel
    || !statementDigest || !SHA256_RE.test(statementDigest)
    || !sourceDigest || !SHA256_RE.test(sourceDigest)
    || (row.governing_decision_id !== null && row.governing_decision_id !== undefined
      && (!governingDecisionId || !ID_RE.test(governingDecisionId)))
  ) {
    return { ok: false, error: 'resolution_failed' };
  }

  // Tier and durable_authority are not independent: publication derives the
  // second from the first. A row where they disagree was not written by that
  // policy and is corrupt, whichever way it disagrees.
  //
  // Judged under the policy recorded on the ROW, not the one this reader was
  // compiled with. An unknown contract version fails closed: a row written by a
  // policy this reader does not implement can be neither trusted at face value
  // nor declared corrupt on the strength of a rule that was not in force.
  if (!durableAuthorityMatchesPolicy(row.contract_version, tier, row.durable_authority)) {
    return { ok: false, error: 'resolution_failed' };
  }

  // `publishKnowledgeVersion` writes the E5 edge in the SAME statement as the
  // publication whenever a decision governs the record. So a governing decision
  // with NO edge means durable dependency state cannot be trusted at all — that
  // fails closed rather than being read as "unconstrained".
  if (governingDecisionId !== null && toCount(row.edge_found) === 0) {
    return { ok: false, error: 'dependency_state_missing' };
  }

  // Durable retirement. NULL means no lineage act names this record, which is
  // an ordinary active record and not a missing fact. Any value outside the
  // closed set is corrupt durable state and fails closed rather than being
  // silently read as active — the fail-OPEN direction, since it would serve a
  // retired record as current.
  const rawLineage = row.lineage_state === null || row.lineage_state === undefined
    ? 'active'
    : row.lineage_state;
  if (rawLineage !== 'active' && rawLineage !== 'superseded' && rawLineage !== 'revoked') {
    return { ok: false, error: 'resolution_failed' };
  }

  // The PERSISTED projection. NULL means no reconciliation pass has visited the
  // record yet, which is not a degraded state — reporting it so would make every
  // newly published record spuriously stale until a worker ran. A value outside
  // the closed vocabulary is corrupt and fails closed.
  const persistedFreshness = row.freshness_usable_state === null || row.freshness_usable_state === undefined
    ? null
    : row.freshness_usable_state;
  if (persistedFreshness !== null
    && !(USABLE_STATES as readonly unknown[]).includes(persistedFreshness)) {
    return { ok: false, error: 'resolution_failed' };
  }

  const verdict = interpret({
    conflictRelations: toCount(row.conflict_relations),
    edgeState: text(row.edge_state),
    authorityFound: toCount(row.authority_found) > 0,
    authorityState: text(row.authority_state),
    governingDecisionId,
    tier,
    assertionClass,
    lineageState: rawLineage,
  });

  // COMBINE, taking the WORSE of the two. Neither source is authoritative over
  // the other: the projection sees derived composition staleness this statement
  // cannot, while this statement sees live dependency state that may have moved
  // since the last pass. Taking the worse is the only combination that cannot
  // report a degraded record as healthy in either direction, and it ranks by the
  // SAME ladder freshness.ts uses rather than a second copy of it.
  //
  // The resolver's own REASON is kept whenever it is the worse verdict; when the
  // projection is worse, the reason is the projection's own closed code for that
  // state, never invented prose.
  const usableState = persistedFreshness !== null
    && USABLE_STATE_SEVERITY[persistedFreshness as UsableState] > USABLE_STATE_SEVERITY[verdict.usableState]
    ? persistedFreshness as UsableState
    : verdict.usableState;
  const authoritative = verdict.authoritative && usableState === verdict.usableState;

  const maxAdmitted = toCount(row.max_admitted_version);
  return {
    ok: true,
    resolved: {
      contractVersion: K3_RESOLUTION_CONTRACT,
      projectId: identity.projectId,
      knowledgeId: identity.knowledgeId,
      contextId: identity.contextId,
      knowledgeKind: identity.knowledgeKind,
      normalizedLocalKey: identity.normalizedLocalKey,
      publicationId,
      versionNo,
      tier,
      reviewerId,
      reviewerClearance: clearance,
      durableAuthority: row.durable_authority,
      governingDecisionId,
      batchId,
      normalizedStatement,
      displayLabel,
      assertionClass,
      statementDigest,
      sourceDigest,
      usableState,
      authoritative,
      // Anything that is not `current` blocks acceptance, the same rule
      // freshness.ts applies to its own projection.
      blocksAcceptance: usableState !== 'current',
      reason: usableState === verdict.usableState
        ? verdict.reason
        : 'persisted_freshness_degraded',
      unpublishedVersionsAhead: Math.max(0, maxAdmitted - versionNo),
      conflictRelationsDeclared: toCount(row.conflict_relations),
    },
  };
}

/**
 * List one record's immutable publication history, newest first.
 *
 * Separate from resolution on purpose: a consumer that needs current authority
 * must not pay for history, and a consumer auditing lineage must not have to
 * re-derive which publication the resolver chose. Both read the same append-only
 * table; neither can write it.
 */
export async function listKnowledgePublicationHistory(
  client: QueryClient,
  request: unknown,
  limit: number = RESOLUTION_HISTORY_MAX,
): Promise<PublicationHistory> {
  const validated = validateResolutionRequest(request);
  if (!validated.ok) return { ok: false, error: 'invalid_resolution_request' };
  const identity = validated.value;

  // Clamped rather than refused: a caller asking for more than the ceiling gets
  // the ceiling, and one asking for nonsense gets one row. An unbounded or
  // negative LIMIT never reaches the server.
  const bounded = Number.isSafeInteger(limit)
    ? Math.min(Math.max(limit, 1), RESOLUTION_HISTORY_MAX)
    : RESOLUTION_HISTORY_MAX;

  try {
    const result = await client.query(KNOWLEDGE_PUBLICATION_HISTORY_SQL, [
      identity.knowledgeId,
      identity.projectId,
      identity.contextId,
      bounded,
    ]);

    const publications: PublicationHistoryEntry[] = [];
    for (const row of result.rows ?? []) {
      const publicationId = text(row.publication_id);
      const versionNo = versionNumber(row.version_no);
      const tier = row.tier;
      const clearance = row.reviewer_clearance;
      const reviewerId = text(row.reviewer_id);
      const batchId = text(row.batch_id);
      const governingDecisionId = row.governing_decision_id === null || row.governing_decision_id === undefined
        ? null
        : text(row.governing_decision_id);
      // One corrupt row fails the WHOLE listing. A partially-decodable audit
      // trail read as complete would be worse than no answer.
      if (
        !publicationId || !PUBLICATION_ID_RE.test(publicationId)
        || versionNo === null
        || !member(DECISION_TIERS, tier)
        || !member(ACTOR_CLEARANCES, clearance)
        || typeof row.durable_authority !== 'boolean'
        // The same tier/durable_authority consistency the resolver requires,
        // judged under the contract recorded on the row. An audit trail is
        // exactly where a row that could not have been written by the policy it
        // claims must not be presented as history.
        || !durableAuthorityMatchesPolicy(row.contract_version, tier, row.durable_authority)
        || !reviewerId || !ID_RE.test(reviewerId)
        || !batchId || !ID_RE.test(batchId)
        || (row.governing_decision_id !== null && row.governing_decision_id !== undefined
          && (!governingDecisionId || !ID_RE.test(governingDecisionId)))
      ) {
        return { ok: false, error: 'resolution_failed' };
      }
      publications.push({
        publicationId,
        versionNo,
        tier,
        reviewerId,
        reviewerClearance: clearance,
        durableAuthority: row.durable_authority,
        governingDecisionId,
        batchId,
      });
    }
    return { ok: true, publications };
  } catch {
    return { ok: false, error: 'resolution_failed' };
  }
}
