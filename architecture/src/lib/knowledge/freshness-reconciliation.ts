/**
 * K3-F — durable freshness reconciliation.
 *
 * `freshness.ts` is pure and says so: it "cannot authenticate caller-supplied
 * decisions", so a normative record can never become acceptance-current from a
 * public authority fact. That made truthful freshness unreachable in durable
 * state — the facets existed as a contract with nothing to feed them facts the
 * caller could not fabricate. This module is that missing consumer.
 *
 * IT DERIVES NOTHING ITSELF. Every verdict comes from `computeKnowledgeFreshness`
 * unchanged. This module's only job is to read facts from rows a caller cannot
 * write — E5's `decision_dependency_edges` and `decision_authority_store`,
 * `knowledge_relations`, `knowledge_lineage_edges`, `knowledge_aliases` — map
 * them into that function's input, and persist the projection it returns.
 * Re-implementing the severity ladder here would create a second, driftable copy
 * of the same law and is exactly what this module refuses to do.
 *
 * NO SECOND DEPENDENCY GRAPH, AND NO NEW WORKER. Blast radius still belongs to
 * E5: this pass READS the edge state its worker wrote and never writes one. It
 * owns no cursor table — the durable `reconciled_at` watermark on the state row
 * it already maintains IS the resume position, so a crash mid-batch leaves
 * earlier rows correctly reconciled and later rows simply not yet updated.
 * Restart-safety is a property of per-row idempotent upserts, not of a lock.
 *
 * IT NEVER REACTIVATES STALE AUTHORITY. The pass issues no UPDATE or INSERT
 * against `decision_dependency_edges` at all. Once E5's worker marks an edge
 * `stale_requires_revalidation`, nothing here can move it back — the silent
 * under-invalidation the whole lane exists to prevent.
 *
 * PARENT SUMMARIES GO STALE, AND STAY STALE. `composition_digest` is a digest
 * over the CURRENT (child id, version, statement digest) triples reachable
 * through `composed_of`. When a child publishes a new version the recomputed
 * digest differs from the stored one and the parent is reported `stale` for
 * regeneration — S3's requirement met by comparing two digests rather than by
 * building a second dependency graph.
 *
 * The stored digest is a PRESERVED BASELINE, not a running snapshot. Writing the
 * freshly-computed digest on every pass would destroy the evidence the next pass
 * needs: the detecting pass would store the new digest, and the following pass
 * would compare it against itself and report the parent current again. A verdict
 * that survives one pass and then silently heals is worse than never staling,
 * because anything polling the state sees `current`. The baseline therefore moves
 * only when the PARENT is regenerated — a new parent version — which is the act
 * that actually re-establishes the summary against its children.
 *
 * That baseline is DERIVED, never trusted from the projection. The batch
 * statement reconstructs the composition as of the parent's anchor publication
 * from append-only publications and versions, so deleting the freshness rows and
 * rebuilding reproduces the same verdict rather than laundering a stale parent
 * into `current`. The anchor is the FIRST publication of the parent's current
 * version: publication identity hashes the operation id, so the SAME version can
 * be re-ratified under a new operation and mint a later row, and anchoring on
 * that row would let a re-ratification that rewrote nothing rebaseline the
 * summary. Re-ratification is not regeneration; only a new version rebaselines.
 *
 * SYNONYMS ARE NOT AMBIGUITY. Several accepted terms naming one record is
 * ordinary vocabulary. Ambiguity is one TERM naming several records, and the
 * partial unique index on accepted aliases makes that unrepresentable, so it is
 * refused at write time rather than reported here.
 *
 * NO RAW SINK. Every persisted value is a closed enumerated facet, a digest, a
 * bounded count, a boolean, or a timestamp.
 */

import { createHash } from 'node:crypto';
import {
  K3_FRESHNESS_CONTRACT_VERSION,
  computeKnowledgeFreshness,
  deriveKnowledgeAssertionModality,
  type ImplementationFact,
  type RecordLineageState,
  type SourceDependencyFact,
  type GoverningAuthorityFact,
  type TerminologyFact,
} from './freshness.js';
import { ASSERTION_CLASSES, type AssertionClass } from './contracts.js';
import { STALE_REQUIRES_REVALIDATION } from '../lifecycle/invalidation.js';

export const K3_RECONCILIATION_CONTRACT = 'knowledge_reconciliation/v1' as const;

/** The EXACT durable column surface, frozen and asserted by the logic suite. */
export const KNOWLEDGE_FRESHNESS_STATE_COLUMNS = [
  'project_id', 'knowledge_id', 'version_no',
  'source_facet', 'authority_facet', 'implementation_facet', 'terminology_facet',
  'usable_state', 'reason_code', 'blocks_acceptance',
  'dependency_digest', 'composition_digest', 'child_count',
  'reconciliation_cursor_version', 'contract_version', 'reconciled_at',
] as const;

/** One bounded reconciliation batch. A caller asks for a window, never a scan. */
export const RECONCILIATION_BATCH_MAX = 256;

export type ReconciliationError =
  | 'invalid_reconciliation_request'
  | 'corrupt_durable_row'
  | 'reconciliation_failed';

export type ReconciliationOutcome =
  | { ok: true; reconciled: number; truncated: boolean; degraded: number }
  | { ok: false; error: ReconciliationError };

export type CompositionChild = {
  knowledgeId: string;
  versionNo: number;
  statementDigest: string;
};

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_MAX = 10_000;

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
 * Digest the CURRENT composition of one parent.
 *
 * Canonically ordered by child id, so the digest describes the composition
 * rather than the row order a plan happened to return. Length-prefixed segments
 * so a field boundary cannot be forged by moving the split.
 *
 * Returns null for a record that composes nothing. That is deliberately distinct
 * from a digest over an empty list: "this record has no children" and "this
 * record's children hash to X" are different facts, and collapsing them would
 * make a record that LOST its last child look unchanged.
 */
export function deriveCompositionDigest(children: readonly CompositionChild[]): string | null {
  if (children.length === 0) return null;
  const part = (value: string): string => `${value.length}:${value}`;
  const ordered = [...children].sort((left, right) => (left.knowledgeId < right.knowledgeId ? -1 : 1));
  const key = ordered
    .map((child) => [part(child.knowledgeId), part(String(child.versionNo)), part(child.statementDigest)].join('|'))
    .join('||');
  return createHash('sha256').update(`${part(K3_RECONCILIATION_CONTRACT)}||${key}`, 'utf8').digest('hex');
}

export type DerivedFreshnessFacts = {
  knowledgeId: string;
  versionNo: number;
  /** The composition of this record as it stands RIGHT NOW. */
  compositionDigest: string | null;
  /**
   * The digest to actually WRITE as the baseline — deliberately distinct from
   * `compositionDigest`.
   *
   * Persisting the freshly-computed digest on every pass destroys the very
   * evidence the next pass needs: the detecting pass would store the new digest,
   * and the pass after it would compare that digest against itself, find them
   * equal, and report a stale summary as current again. A verdict that survives
   * exactly one pass and then silently heals is worse than never staling, since
   * anything polling the state sees `current`.
   *
   * So the baseline moves only when the PARENT is regenerated — a new parent
   * version — which is the act that genuinely re-establishes the summary against
   * its children. Until then this holds the ORIGINAL baseline and the stale
   * verdict persists unchanged across arbitrarily many passes.
   *
   * Production rows reach that outcome by DERIVATION, not by preservation. The
   * batch statement supplies `baseline_child_facts`, the composition as of the
   * parent's anchor publication, rebuilt from append-only publications and
   * versions; the disposable projection row is never the authority, so a full
   * rebuild reconstructs the same verdict instead of ratifying it. Because the
   * anchor is the FIRST publication of the parent's current version, re-ratifying
   * an unchanged version leaves the derived baseline exactly where it was, and
   * only a new version moves it. Legacy direct logic inputs omit that field and
   * retain the stored-row preservation path, which reaches the same law by the
   * `parentRegenerated` cursor comparison below.
   */
  persistedCompositionDigest: string | null;
  childCount: number;
  input: Parameters<typeof computeKnowledgeFreshness>[0];
};

/**
 * Turn one durable row into `computeKnowledgeFreshness` input.
 *
 * Every fact here is read from a row the caller cannot fabricate. A row that
 * fails any shape check is CORRUPT durable state, not a record with unusual
 * freshness, and it fails closed rather than reconciling to `current` — the one
 * failure mode that would be worse than not reconciling at all.
 */
export function deriveFreshnessFacts(
  row: unknown,
  projectId: string,
): { ok: true; value: DerivedFreshnessFacts } | { ok: false } {
  if (!row || typeof row !== 'object') return { ok: false };
  const record = row as Record<string, unknown>;

  const knowledgeId = text(record.knowledge_id);
  const versionNo = versionNumber(record.version_no);
  const assertionClass = record.assertion_class;
  const sourceDigest = text(record.source_digest);
  const lineageState = record.lineage_state;

  if (!knowledgeId || !KNOWLEDGE_ID_RE.test(knowledgeId)) return { ok: false };
  if (versionNo === null) return { ok: false };
  if (typeof assertionClass !== 'string' || !(ASSERTION_CLASSES as readonly string[]).includes(assertionClass)) {
    return { ok: false };
  }
  if (!sourceDigest || !SHA256_RE.test(sourceDigest)) return { ok: false };
  if (lineageState !== 'active' && lineageState !== 'superseded' && lineageState !== 'revoked') {
    return { ok: false };
  }

  const governingDecisionId = record.governing_decision_id === null || record.governing_decision_id === undefined
    ? null
    : text(record.governing_decision_id);
  if (record.governing_decision_id !== null && record.governing_decision_id !== undefined
    && (!governingDecisionId || !ID_RE.test(governingDecisionId))) {
    return { ok: false };
  }

  const childCount = toCount(record.child_count);
  const parseChildFacts = (value: unknown): CompositionChild[] | null => {
    if (!Array.isArray(value)) return null;
    const children: CompositionChild[] = [];
    for (const fact of value) {
      if (typeof fact !== 'string') return null;
      // `know_<32 hex>:<version>:<64 hex>` — split from the RIGHT so a colon
      // could never be smuggled through an identity segment.
      const lastColon = fact.lastIndexOf(':');
      const midColon = fact.lastIndexOf(':', lastColon - 1);
      if (lastColon < 0 || midColon < 0) return null;
      const childId = fact.slice(0, midColon);
      const childVersion = Number(fact.slice(midColon + 1, lastColon));
      const childDigest = fact.slice(lastColon + 1);
      if (!KNOWLEDGE_ID_RE.test(childId) || !SHA256_RE.test(childDigest)) return null;
      if (!Number.isSafeInteger(childVersion) || childVersion < 1 || childVersion > VERSION_MAX) return null;
      children.push({ knowledgeId: childId, versionNo: childVersion, statementDigest: childDigest });
    }
    return children;
  };

  // The composition digest arrives one of two ways, and both are the SAME law.
  // The batch statement returns `child_facts` — the raw (id, version, statement
  // digest) triples — and hashing happens here through `deriveCompositionDigest`
  // so the rule lives in exactly one place. A caller may also supply an
  // already-derived `composition_digest` directly, which is what the logic suite
  // exercises. Facts win when both are present: they are the fresher reading.
  let compositionDigest: string | null;
  if (Array.isArray(record.child_facts)) {
    const children = parseChildFacts(record.child_facts);
    if (children === null) return { ok: false };
    compositionDigest = deriveCompositionDigest(children);
  } else if (record.composition_digest === null || record.composition_digest === undefined) {
    compositionDigest = null;
  } else {
    compositionDigest = text(record.composition_digest);
  }
  if (compositionDigest !== null && !SHA256_RE.test(compositionDigest)) return { ok: false };

  // `baseline_child_facts` is reconstructed from immutable publication/version
  // rows. Its PRESENCE (including a deliberate null for no published children)
  // distinguishes a production rebuild from legacy direct logic inputs that only
  // exercise the stored projection fallback.
  const hasDerivedBaseline = Object.prototype.hasOwnProperty.call(record, 'baseline_child_facts');
  let derivedBaselineDigest: string | null = null;
  if (hasDerivedBaseline && record.baseline_child_facts !== null) {
    const baselineChildren = parseChildFacts(record.baseline_child_facts);
    if (baselineChildren === null) return { ok: false };
    derivedBaselineDigest = deriveCompositionDigest(baselineChildren);
  }
  const storedCompositionDigest = record.stored_composition_digest === null || record.stored_composition_digest === undefined
    ? null
    : text(record.stored_composition_digest);
  if (storedCompositionDigest !== null && !SHA256_RE.test(storedCompositionDigest)) return { ok: false };
  // The parent version the stored baseline was captured against. Absent on a
  // first-ever pass, which is not a rebaseline decision at all.
  const storedCursorVersion = record.stored_cursor_version === null || record.stored_cursor_version === undefined
    ? null
    : versionNumber(record.stored_cursor_version);
  if (record.stored_cursor_version !== null && record.stored_cursor_version !== undefined
    && storedCursorVersion === null) {
    return { ok: false };
  }
  // THE BASELINE IS DERIVED AUTHORITY, NEVER PROJECTION HISTORY.
  //
  // Production rows carry the composition at the current parent publication,
  // reconstructed from append-only publications and versions. That value wins
  // even when the disposable freshness row is absent, making a full rebuild
  // equivalent to incremental reconciliation and preventing rebuild-as-ratifier.
  // Legacy direct logic inputs omit `baseline_child_facts`; they retain the old
  // stored-row fallback so focused tests can exercise transition mechanics.
  const firstPass = storedCompositionDigest === null;
  const parentRegenerated = !hasDerivedBaseline
    && !firstPass
    && storedCursorVersion !== null
    && versionNo > storedCursorVersion;
  const persistedCompositionDigest = hasDerivedBaseline
    ? derivedBaselineDigest
    : firstPass || parentRegenerated
      ? compositionDigest
      : storedCompositionDigest;

  // --- SOURCE facet ---
  // The record's own anchor is a required dependency and matches by
  // construction: it is the digest the admitted version was derived over.
  const sourceDependencies: SourceDependencyFact[] = [
    { dependencyId: `${knowledgeId}.source`, role: 'required', outcome: 'matches', anchorDigest: sourceDigest },
  ];
  // PARENT-SUMMARY STALENESS. A stored digest that no longer matches the current
  // one means a child changed under this parent: the summary is stale for
  // regeneration and must never stay silently current. A FIRST pass (no stored
  // digest) is not a change — reporting it stale would make every new parent
  // spuriously degraded and train a reader to ignore the state.
  //
  // Because the baseline is PRESERVED above until the parent is regenerated,
  // this comparison keeps returning `changed` on every subsequent pass, so a
  // staled summary stays staled rather than healing itself. `parentRegenerated`
  // is the release: the parent has been rewritten against its current children,
  // so the summary genuinely describes them again.
  const comparisonBaseline = hasDerivedBaseline
    ? derivedBaselineDigest
    : storedCompositionDigest;
  const compositionChanged = hasDerivedBaseline
    ? compositionDigest !== comparisonBaseline
    : compositionDigest !== null
      && comparisonBaseline !== null
      && compositionDigest !== comparisonBaseline;
  if (!parentRegenerated && compositionChanged) {
    sourceDependencies.push({
      dependencyId: `${knowledgeId}.composition`,
      role: 'required',
      outcome: 'changed',
      // The dependency contract requires a digest. A null current composition
      // means the parent lost every child; bind that absence to the immutable
      // baseline rather than suppressing the degradation.
      anchorDigest: compositionDigest ?? comparisonBaseline ?? sourceDigest,
    });
  }

  // --- AUTHORITY facet ---
  const governingAuthorities: GoverningAuthorityFact[] = [];
  if (governingDecisionId !== null) {
    const edgeFound = toCount(record.edge_found) > 0;
    const edgeState = text(record.edge_state);
    const authorityFound = toCount(record.authority_found) > 0;
    const authorityState = text(record.authority_state);

    // The publication statement writes the E5 edge in the SAME statement as the
    // publication. Its absence means durable dependency state is untrustworthy —
    // pending, never current, and never silently unconstrained.
    const state = !edgeFound
      ? 'pending'
      : edgeState === STALE_REQUIRES_REVALIDATION
        ? 'superseded'
        : !authorityFound
          ? 'missing'
          : authorityState === 'active'
            ? 'active'
            : 'superseded';
    governingAuthorities.push({
      decisionId: governingDecisionId,
      decisionVersion: 1,
      // `corroborating` when E5 has not ingested the decision yet, so absence
      // qualifies rather than states: publication deliberately does not gate on
      // prior ingestion, and a hard stale here would make freshness depend on
      // worker scheduling.
      role: state === 'missing' ? 'corroborating' : 'required',
      state,
    });
  }

  // --- TERMINOLOGY facet ---
  // SYNONYMS ARE NOT AMBIGUITY, and the direction of the relation is the whole
  // point. Several accepted terms naming ONE record ("Settlement Period",
  // "Settlement Window") is ordinary, well-documented vocabulary. Ambiguity is
  // the opposite: one TERM resolving to several records, which is what S2
  // requires to fail closed.
  //
  // That case cannot be represented here. `uq_knowledge_aliases_accepted` is a
  // partial unique index on (project, context, kind, normalized_term) WHERE
  // review_state = 'accepted', so a scoped term has at most one accepted target
  // and a conflicting second acceptance is refused by the database at write
  // time — before any freshness pass runs. While that index holds, a count of
  // aliases-per-target can never witness ambiguity, so reporting it from this
  // number was structurally impossible to be right: it only ever fired on
  // records that were correctly documented, marking them `conflict` and
  // unusable.
  //
  // The logic suite pins the index's presence in the batch statement so that if
  // the structural guarantee is ever dropped, this derivation is revisited
  // rather than silently becoming a false negative.
  const terminology: TerminologyFact[] = [];
  const acceptedAliases = toCount(record.accepted_aliases);
  if (acceptedAliases > 0) {
    terminology.push({ conceptId: `${knowledgeId}.terminology`, outcome: 'canonical' });
  }

  // --- IMPLEMENTATION facet ---
  // K3 owns NO implementation observer, and the distinction between the two
  // available silences is load-bearing.
  //
  // `unverified` means "alignment was in question and could not be established"
  // and freshness.ts scores it `qualified`. Reporting it here would assert that
  // this lane attempted a live check and failed — it did not — and because no
  // K3 record ever carries an implementation observation, EVERY record would
  // then be permanently `qualified`. A degraded state that is universal and
  // unfixable is one a reader learns to ignore, which is how a real drift signal
  // would later be missed.
  //
  // `not_applicable` states the truthful thing: this lane makes no implementation
  // claim at all. S4 scopes the facet to "implementation alignment WHEN
  // applicable", and a glossary term, requirement, or open question has no
  // implementation to align to. When a drift observer exists it supplies a real
  // observation and this facet starts carrying weight — without retroactively
  // reinterpreting every record reconciled before it.
  //
  // A declared `conflicts_with` relation is the one contradiction K3 CAN see
  // durably, and it is reported as such rather than softened.
  const implementation: ImplementationFact = toCount(record.conflict_relations) > 0
    ? { observation: 'contradicts', evidenceId: null }
    : { observation: 'not_applicable', evidenceId: null };

  return {
    ok: true,
    value: {
      knowledgeId,
      versionNo,
      compositionDigest,
      persistedCompositionDigest,
      childCount,
      input: {
        contractVersion: K3_FRESHNESS_CONTRACT_VERSION,
        projectId,
        recordId: knowledgeId,
        recordVersion: versionNo,
        assertionClass: deriveKnowledgeAssertionModality(assertionClass as AssertionClass, governingDecisionId !== null),
        lineageState: lineageState as RecordLineageState,
        reviewDue: false,
        sourceDependencies,
        governingAuthorities,
        terminology,
        implementation,
      },
    },
  };
}

/**
 * Select one bounded reconciliation batch.
 *
 * Ordered by the durable `reconciled_at` watermark with a NULLS FIRST left join,
 * so never-reconciled records are visited before already-reconciled ones and a
 * resumed pass makes forward progress without a private cursor table. Ties break
 * on `knowledge_id` so the order is total and a restart cannot oscillate.
 *
 * The composition digest is computed IN SQL over current `composed_of` children
 * — the same `knowledge_relations` table publication writes, walked through the
 * reverse index that already exists for exactly this "what depends on this
 * record" lookup. No second graph, and no per-record round trip.
 *
 * The BASELINE composition is reconstructed the same way, but as of the parent's
 * anchor publication: `baseline_children` pins each child to the version that
 * was published as of that instant. The anchor is the FIRST publication of the
 * parent's current version, so a re-ratification of an unchanged version cannot
 * move it — see the `current_pub` comment.
 *
 * CEILING — WALL-CLOCK ORDERING. Baseline membership is decided by comparing
 * `(published_at, publication_id)` tuples, and `published_at` is
 * `clock_timestamp()`, which is NOT monotonic. If the system clock steps
 * backwards, a child published AFTER the parent anchor can carry a
 * `published_at` at or below it, be admitted into the baseline, and therefore
 * never stale its parent. This lane cannot close that: the schema has no
 * monotonic ordering column, `publication_id` is a SHA-derived hash and orders
 * arbitrarily rather than temporally, and adding a sequence would be a schema
 * change. Closure requires a monotonic ordering column introduced under a
 * separate migration gate; until then this is a KNOWN, DOCUMENTED ceiling, not
 * a property this statement claims to hold.
 *
 * Every parameter carries an explicit cast, for the same reason the sibling
 * statements do.
 */
export const SELECT_RECONCILIATION_BATCH_SQL = `
  WITH published AS (
    SELECT p.knowledge_id,
           max(p.version_no) AS version_no
      FROM knowledge_publications p
     WHERE p.project_id = $1::uuid
     GROUP BY p.knowledge_id
  ),
  current_pub AS (
    -- The anchor is the FIRST publication of the record's current version, not
    -- the newest. Publication identity hashes (project, knowledge, version,
    -- operation) and the publish statement only refuses an EXACT identity
    -- retry, so the SAME version can be re-ratified under a new operation id
    -- and mint a second, later publication row. Anchoring on the newest row
    -- would drag the composition baseline forward past a child that changed in
    -- between, and a stale parent would return to current on a re-ratification
    -- that rewrote nothing — producer/reviewer self-PASS by the back door.
    -- Only a genuinely NEW parent version rebaselines, so the anchor is pinned
    -- to when this version was first ratified and cannot move afterwards.
    SELECT DISTINCT ON (p.knowledge_id)
           p.knowledge_id, p.version_no, p.governing_decision_id,
           p.publication_id, p.published_at
      FROM knowledge_publications p
      JOIN published ON published.knowledge_id = p.knowledge_id
                    AND published.version_no = p.version_no
     WHERE p.project_id = $1::uuid
     ORDER BY p.knowledge_id, p.published_at ASC, p.publication_id ASC
  ),
  lineage AS (
    SELECT e.predecessor_id,
           bool_or(e.intent_kind = 'revocation') AS revoked,
           bool_or(e.intent_kind <> 'revocation') AS superseded
      FROM knowledge_lineage_edges e
     WHERE e.project_id = $1::uuid
     GROUP BY e.predecessor_id
  ),
  children AS (
    SELECT kr.source_knowledge_id,
           count(*) AS child_count,
           -- The CHILD FACTS, not a digest. Hashing happens in TypeScript via
           -- deriveCompositionDigest, for two reasons. pgcrypto's digest() is an
           -- extension this acceptance cluster does not install, so hashing here
           -- would make the lane depend on a server extension rather than on
           -- schema. And the digest law would then exist twice — once in SQL and
           -- once in TypeScript — where the copy that drifts silently stops
           -- detecting a changed child. One implementation, unit-tested.
           array_agg(
             kr.target_knowledge_id || ':' || cv.version_no::text || ':' || cv.statement_digest
             ORDER BY kr.target_knowledge_id
           ) AS child_facts
      FROM knowledge_relations kr
      JOIN current_pub cp ON cp.knowledge_id = kr.target_knowledge_id
      JOIN knowledge_record_versions cv
        ON cv.knowledge_id = kr.target_knowledge_id
       AND cv.version_no = cp.version_no
       AND cv.project_id = $1::uuid
     WHERE kr.project_id = $1::uuid
       AND kr.relation_type = 'composed_of'
     GROUP BY kr.source_knowledge_id
  ),
  baseline_children AS (
    SELECT parent.knowledge_id AS source_knowledge_id,
           array_agg(
             kr.target_knowledge_id || ':' || child_pub.version_no::text || ':' || child_version.statement_digest
             ORDER BY kr.target_knowledge_id
           ) AS child_facts
      FROM current_pub parent
      JOIN knowledge_relations kr
        ON kr.project_id = $1::uuid
       AND kr.source_knowledge_id = parent.knowledge_id
       AND kr.relation_type = 'composed_of'
      JOIN LATERAL (
        SELECT p.version_no
          FROM knowledge_publications p
         WHERE p.project_id = $1::uuid
           AND p.knowledge_id = kr.target_knowledge_id
           AND (p.published_at, p.publication_id) <= (parent.published_at, parent.publication_id)
         ORDER BY p.version_no DESC, p.published_at DESC, p.publication_id DESC
         LIMIT 1
      ) child_pub ON TRUE
      JOIN knowledge_record_versions child_version
        ON child_version.project_id = $1::uuid
       AND child_version.knowledge_id = kr.target_knowledge_id
       AND child_version.version_no = child_pub.version_no
     GROUP BY parent.knowledge_id
  ),
  conflicts AS (
    SELECT r.knowledge_id, count(*) AS n
      FROM knowledge_records r
      JOIN knowledge_relations kr
        ON kr.project_id = $1::uuid
       AND kr.relation_type = 'conflicts_with'
       AND (kr.source_knowledge_id = r.knowledge_id OR kr.target_knowledge_id = r.knowledge_id)
     WHERE r.project_id = $1::uuid
     GROUP BY r.knowledge_id
  ),
  aliases AS (
    -- ACCEPTED synonyms naming this record. NOT an ambiguity count: several
    -- terms meaning one record is ordinary vocabulary, and the reverse — one
    -- term meaning several records — is refused outright by the partial unique
    -- index uq_knowledge_aliases_accepted, so it cannot appear in any project.
    SELECT a.target_knowledge_id, count(*) AS n
      FROM knowledge_aliases a
     WHERE a.project_id = $1::uuid
       AND a.review_state = 'accepted'
     GROUP BY a.target_knowledge_id
  )
  SELECT cp.knowledge_id,
         cp.version_no,
         cp.governing_decision_id,
         v.assertion_class,
         v.source_digest,
         CASE WHEN l.revoked THEN 'revoked'
              WHEN l.superseded THEN 'superseded'
              ELSE 'active' END AS lineage_state,
         COALESCE(ch.child_count, 0) AS child_count,
         ch.child_facts AS child_facts,
         bc.child_facts AS baseline_child_facts,
         fs.composition_digest AS stored_composition_digest,
         -- The parent version the stored baseline was captured against. It is
         -- what separates "a child moved under an unchanged parent" (stale, and
         -- it must STAY stale) from "this parent was regenerated" (rebaseline).
         fs.reconciliation_cursor_version AS stored_cursor_version,
         COALESCE(cf.n, 0) AS conflict_relations,
         COALESCE(al.n, 0) AS accepted_aliases,
         (SELECT count(*) FROM decision_dependency_edges e
           WHERE e.project_id = $2::text
             AND e.dependent_kind = 'knowledge'
             AND e.dependent_id = cp.knowledge_id
             AND e.decision_id = cp.governing_decision_id) AS edge_found,
         (SELECT e.state FROM decision_dependency_edges e
           WHERE e.project_id = $2::text
             AND e.dependent_kind = 'knowledge'
             AND e.dependent_id = cp.knowledge_id
             AND e.decision_id = cp.governing_decision_id) AS edge_state,
         (SELECT count(*) FROM decision_authority_store d
           WHERE d.project_id = $2::text
             AND d.decision_id = cp.governing_decision_id) AS authority_found,
         (SELECT d.state FROM decision_authority_store d
           WHERE d.project_id = $2::text
             AND d.decision_id = cp.governing_decision_id) AS authority_state
    FROM current_pub cp
    JOIN knowledge_record_versions v
      ON v.knowledge_id = cp.knowledge_id
     AND v.version_no = cp.version_no
     AND v.project_id = $1::uuid
    LEFT JOIN lineage l ON l.predecessor_id = cp.knowledge_id
    LEFT JOIN children ch ON ch.source_knowledge_id = cp.knowledge_id
    LEFT JOIN baseline_children bc ON bc.source_knowledge_id = cp.knowledge_id
    LEFT JOIN conflicts cf ON cf.knowledge_id = cp.knowledge_id
    LEFT JOIN aliases al ON al.target_knowledge_id = cp.knowledge_id
    LEFT JOIN knowledge_freshness_state fs
      ON fs.knowledge_id = cp.knowledge_id AND fs.project_id = $1::uuid
   ORDER BY fs.reconciled_at ASC NULLS FIRST, cp.knowledge_id
   LIMIT $3::int
`;

/**
 * Persist one record's derived freshness. Idempotent by construction.
 *
 * An upsert rather than an append: freshness is a PROJECTION of current
 * dependency state, not a history of what it once was. History lives in the
 * immutable publication and lineage tables; keeping a row per pass here would
 * grow without bound and record nothing a re-derivation could not reproduce.
 *
 * It writes ONLY `knowledge_freshness_state`. There is deliberately no UPDATE or
 * INSERT against `decision_dependency_edges` anywhere in this statement: edge
 * state belongs to E5's worker, and a pass that could restore an edge to
 * `active` would silently un-invalidate a record E5 had correctly staled.
 */
export const RECONCILE_KNOWLEDGE_FRESHNESS_SQL = `
  INSERT INTO knowledge_freshness_state (
    project_id, knowledge_id, version_no,
    source_facet, authority_facet, implementation_facet, terminology_facet,
    usable_state, reason_code, blocks_acceptance,
    dependency_digest, composition_digest, child_count,
    reconciliation_cursor_version, contract_version, reconciled_at
  )
  VALUES (
    $1::uuid, $2::text, $3::int,
    $4::text, $5::text, $6::text, $7::text,
    $8::text, $9::text, $10::boolean,
    $11::text, $12::text, $13::int,
    $3::int, $14::text, clock_timestamp()
  )
  ON CONFLICT (project_id, knowledge_id) DO UPDATE SET
    version_no = EXCLUDED.version_no,
    source_facet = EXCLUDED.source_facet,
    authority_facet = EXCLUDED.authority_facet,
    implementation_facet = EXCLUDED.implementation_facet,
    terminology_facet = EXCLUDED.terminology_facet,
    usable_state = EXCLUDED.usable_state,
    reason_code = EXCLUDED.reason_code,
    blocks_acceptance = EXCLUDED.blocks_acceptance,
    dependency_digest = EXCLUDED.dependency_digest,
    composition_digest = EXCLUDED.composition_digest,
    child_count = EXCLUDED.child_count,
    reconciliation_cursor_version = EXCLUDED.reconciliation_cursor_version,
    contract_version = EXCLUDED.contract_version,
    reconciled_at = clock_timestamp()
  RETURNING 1 AS written
`;

export type ReconciliationRequest = {
  projectId: string;
  projectSlug: string;
  limit?: number;
};

/**
 * Run one bounded, restart-safe reconciliation pass.
 *
 * Bounded: the batch is clamped to `RECONCILIATION_BATCH_MAX` regardless of what
 * the caller asks for, and a full batch is DISCLOSED as `truncated` rather than
 * being reported as a completed sweep.
 *
 * Restart-safe: each record is one idempotent upsert, and the pass resumes from
 * the durable `reconciled_at` watermark it already maintains. A crash leaves no
 * half-written state and no lost cursor.
 *
 * Fail-closed: one corrupt durable row HALTS the pass. Skipping it would leave a
 * record whose freshness is unknown carrying whatever state it had before —
 * possibly `current` — which is the one outcome worse than not reconciling.
 */
export async function reconcileKnowledgeFreshness(
  client: QueryClient,
  request: unknown,
): Promise<ReconciliationOutcome> {
  if (!request || typeof request !== 'object') return { ok: false, error: 'invalid_reconciliation_request' };
  const { projectId, projectSlug, limit } = request as ReconciliationRequest;
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    return { ok: false, error: 'invalid_reconciliation_request' };
  }
  if (typeof projectSlug !== 'string' || !ID_RE.test(projectSlug)) {
    return { ok: false, error: 'invalid_reconciliation_request' };
  }
  const bounded = Number.isSafeInteger(limit)
    ? Math.min(Math.max(limit as number, 1), RECONCILIATION_BATCH_MAX)
    : RECONCILIATION_BATCH_MAX;

  try {
    const batch = await client.query(SELECT_RECONCILIATION_BATCH_SQL, [projectId, projectSlug, bounded]);
    const rows = batch.rows ?? [];

    let reconciled = 0;
    let degraded = 0;
    for (const row of rows) {
      const facts = deriveFreshnessFacts(row, projectId);
      if (!facts.ok) return { ok: false, error: 'corrupt_durable_row' };

      const result = computeKnowledgeFreshness(facts.value.input);
      // A refusal from the pure contract on facts this module built is a bug in
      // the mapping, not a freshness verdict. It must not be persisted.
      if (!result.ok) return { ok: false, error: 'corrupt_durable_row' };
      const projection = result.projection;
      if (projection.usableState !== 'current') degraded += 1;

      await client.query(RECONCILE_KNOWLEDGE_FRESHNESS_SQL, [
        projectId,
        facts.value.knowledgeId,
        facts.value.versionNo,
        projection.facets.source.state,
        projection.facets.authority.state,
        projection.facets.implementation.state,
        projection.facets.terminology.state,
        projection.usableState,
        // The reason of the WORST facet, as a closed code. `nextAction` is
        // derivable from the state and is not persisted twice.
        projection.facets.source.state === projection.usableState
          ? projection.facets.source.reason
          : projection.facets.authority.state === projection.usableState
            ? projection.facets.authority.reason
            : projection.facets.terminology.state === projection.usableState
              ? projection.facets.terminology.reason
              : projection.facets.implementation.reason,
        projection.blocksAcceptance,
        projection.dependencyDigest,
        // The PRESERVED baseline, not the freshly-computed digest. Writing the
        // latter would make the next pass compare it against itself and report
        // a staled parent summary as current again.
        facts.value.persistedCompositionDigest,
        facts.value.childCount,
        K3_RECONCILIATION_CONTRACT,
      ]);
      reconciled += 1;
    }

    return { ok: true, reconciled, truncated: rows.length >= bounded, degraded };
  } catch {
    return { ok: false, error: 'reconciliation_failed' };
  }
}
