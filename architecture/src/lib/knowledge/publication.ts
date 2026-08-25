/**
 * K3-B — reviewed publication, typed composition, and E5 dependency wiring.
 *
 * K3-A made a statement DURABLE. It did not make it PUBLISHED. That gap is the
 * one this module closes, and the distinction is the whole point:
 *
 *   an admitted version   is a recorded assertion. It says "this was asserted,
 *                         under this provenance, at this time". Nothing more.
 *   a publication         is accepted meaning. DEFINITION_OF_DONE K3 opens with
 *                         "Validated candidates remain non-authoritative until
 *                         deterministic publication rules or explicit lifecycle
 *                         review/ratification accept the applicable record
 *                         class" — so publication is a SEPARATE, reviewed,
 *                         append-only act against a version that already exists.
 *
 * Collapsing the two would mean a K2 worker's output became project authority
 * the moment it was written, which is exactly the producer self-PASS the same
 * section forbids: "Producer, proposer, inspector, reviewer, promotion
 * transaction, and acceptance evaluator cannot collapse into producer self-PASS."
 *
 * AUTHORITY IS BORROWED, NOT REINVENTED. The tier/clearance gate is
 * `evaluateAuthority` from `lifecycle/decision-authority.js`, unchanged. A
 * second copy of the Tier A/B/C rules living here would be a second authority
 * law that could drift from the first, and KNOWLEDGE_AND_DECISIONS_SPEC S5 has
 * exactly one. So this module imports the gate and adds only what publication
 * needs on top: which tier a knowledge record class is graded at.
 *
 * COMPOSITION STORES REFERENCES, NEVER BODIES. S3: "Composition uses typed
 * relations and stable child IDs rather than copying child bodies." A relation
 * row is four identities and two flags. There is no column a child statement
 * could be copied into, which is what keeps a parent summary a projection over
 * current child IDs rather than a stale snapshot of what they once said.
 *
 * ONE DEPENDENCY GRAPH. E5 already owns `decision_dependency_edges` with the
 * kinds `plan|checkpoint|capsule|decision|evidence`. Knowledge is added as a
 * SIXTH KIND on that same table rather than as a parallel knowledge-only graph.
 * A second graph would mean a revoked decision invalidated its plan dependents
 * through one traversal and its knowledge dependents through another, with two
 * cursors, two quarantine paths, and two chances to disagree about blast
 * radius. The existing worker, its bounded resumable traversal, its dead-letter
 * quarantine, and its settled xid8 watermark all apply unchanged.
 *
 * REQUIRED-REFERENCE ATOMICITY. S3: "A record and any required subject/target/
 * parent relation publish together or not at all; no dangling edge may
 * survive." A required target that does not exist refuses the WHOLE
 * publication; an optional one that does not exist is simply not written, and
 * the publication stands. Both decisions are made inside the single statement,
 * against rows the caller cannot fabricate.
 *
 * ponytail: publication, typed relations, and the E5 edge. This module does not
 * resolve, project, compile a capsule, render, or run the reconciliation
 * worker. The remaining K3 ceiling is that a publication records WHO ratified
 * and WHAT it depends on, while the bounded reconciliation pass that consumes
 * those edges belongs to the invalidation lane that already exists.
 */

import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  evaluateAuthority,
  type ActorClearance,
  type DecisionTier,
} from '../lifecycle/decision-authority.js';
import type { KnowledgeError, KnowledgeResult } from './contracts.js';

export const K3_PUBLICATION_CONTRACT = 'knowledge_publication/v1' as const;

/**
 * The EXACT durable columns, frozen. The acceptance suite asserts the APPLIED
 * tables against these lists both ways, so a new column cannot appear in
 * PostgreSQL without failing here first.
 */
export const KNOWLEDGE_PUBLICATION_COLUMNS = [
  'publication_id', 'project_id', 'knowledge_id', 'version_no',
  'tier', 'reviewer_id', 'reviewer_clearance', 'producer_id',
  'durable_authority', 'governing_decision_id',
  'batch_id', 'operation_id', 'contract_version', 'published_at',
] as const;

export const KNOWLEDGE_RELATION_COLUMNS = [
  'project_id', 'publication_id', 'source_knowledge_id',
  'relation_type', 'target_knowledge_id', 'required', 'created_at',
] as const;

/**
 * The closed typed-relation vocabulary.
 *
 * Deliberately COMPOSITION only. S2's admission classes map here directly —
 * `alias_of` for a reviewed `alias_candidate`, `related_distinct` for
 * `related_distinct`, `conflicts_with` for `conflict_or_ambiguous` — and
 * `composed_of` carries S3's parent/child structure.
 *
 * What is absent is as load-bearing as what is present: no `merged_into`, no
 * `supersedes`, no `split_from`. Those are LINEAGE, they change which record is
 * current, and `lineage.ts` already owns them as reviewed intents. Admitting a
 * lineage verb as an ordinary composition edge would let a relation quietly
 * retire a record without any of the lineage review that act requires.
 */
export const RELATION_TYPES = [
  'alias_of',
  'composed_of',
  'conflicts_with',
  'related_distinct',
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

/**
 * S3's trust-boundary cap on relations per publication. A parent with hundreds
 * of children is legitimate; declaring hundreds of edges in ONE reviewed act is
 * not, because a reviewer cannot meaningfully ratify what they cannot read.
 * Overflow is an explicit refusal with a continuation-shaped code, never a
 * silent truncation that would publish a partial dependent graph.
 */
export const RELATIONS_MAX_PER_PUBLICATION = 32;

/** The E5 dependent kind knowledge publications register under. */
export const KNOWLEDGE_DEPENDENT_KIND = 'knowledge' as const;

export type PublicationRelation = {
  relationType: RelationType;
  targetKnowledgeId: string;
  /**
   * S3's atomicity split. A `required` target must exist or the whole
   * publication is refused; an optional one is best-effort and its absence
   * never blocks an independently valid record.
   */
  required: boolean;
};

export type PublicationReviewer = {
  actorId: string;
  clearance: ActorClearance;
  automatic: boolean;
  llmBacked: boolean;
  delegatedTiers?: readonly DecisionTier[];
};

export type KnowledgePublicationCandidate = {
  projectId: string;
  knowledgeId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewer: PublicationReviewer;
  producerId: string;
  /** The active decision this record rests on, when one governs it. */
  governingDecisionId: string | null;
  relations: readonly PublicationRelation[];
  batchId: string;
  operationId: string;
};

export type ValidatedPublication = {
  contractVersion: typeof K3_PUBLICATION_CONTRACT;
  publicationId: string;
  projectId: string;
  knowledgeId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  producerId: string;
  durableAuthority: boolean;
  governingDecisionId: string | null;
  relations: readonly PublicationRelation[];
  /** The subset that must resolve or the publication is refused. */
  requiredTargets: readonly string[];
  batchId: string;
  operationId: string;
};

const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/** Mirrors `knowledge_record_versions.version_no`'s own CHECK. */
const VERSION_MAX = 10_000;

/**
 * Raw-sink value guards, identical in posture to `canonical-identity.ts`:
 * forbidden content is REFUSED rather than stripped, so a caller can never
 * believe it published text that was silently dropped.
 */
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b)/i;
const MACHINE_PATH_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasForbiddenText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value) && !hasForbiddenText(value);
}

/**
 * Derive the stable identity of one publication act.
 *
 * `kpub_<32 hex>` over a canonical length-prefixed serialization, the same
 * `length:value` + `|` scheme as knowledge job, capsule, and record identity,
 * so no two field splits can collide (`ab|c` vs `a|bc`).
 *
 * The OPERATION is inside the hash, which is what makes an exact retry inert:
 * the same reviewer publishing the same version under the same operation
 * derives the same id and collides with the primary key rather than appending a
 * second publication. A genuinely new review of the same version is a different
 * operation and is therefore a different, legitimately additional, act.
 *
 * The reviewer is NOT inside the hash. Two reviewers ratifying the same version
 * under the same operation id is a caller bug, not two publications, and
 * folding the reviewer in would silently turn it into two rows.
 */
export function derivePublicationId(
  projectId: string,
  knowledgeId: string,
  versionNo: number,
  operationId: string,
): string {
  const version = String(versionNo);
  const key = [
    `${projectId.length}:${projectId}`,
    `${knowledgeId.length}:${knowledgeId}`,
    `${version.length}:${version}`,
    `${operationId.length}:${operationId}`,
  ].join('|');
  return `kpub_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`;
}

/**
 * Whether a publication at this tier mints durable authority.
 *
 * Mirrors S5 exactly: a Tier A mechanical choice "normally remains
 * implementation/Git history rather than durable decision authority". Tier B
 * and C publications are project meaning and are durable. The flag is recorded
 * on the row rather than recomputed by readers, so a later tier-policy change
 * cannot retroactively restate what a past publication claimed.
 */
function durableAuthorityFor(tier: DecisionTier): boolean {
  return tier !== 'A';
}

function validateRelations(
  raw: unknown,
  sourceKnowledgeId: string,
): KnowledgeResult<{ relations: PublicationRelation[]; requiredTargets: string[] }> {
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype) {
    return fail([error('K3_RELATIONS_INVALID', 'relations', 'relations must be a plain array')]);
  }
  if (raw.length > RELATIONS_MAX_PER_PUBLICATION) {
    return fail([error(
      'K3_RELATION_COUNT_EXCEEDED',
      'relations',
      `a publication may declare at most ${RELATIONS_MAX_PER_PUBLICATION} typed relations`,
    )]);
  }

  const relations: PublicationRelation[] = [];
  const requiredTargets: string[] = [];
  // Keyed on (type, target): the SAME target under two DIFFERENT types is a
  // legitimate pair — "related to X" and "conflicts with X" are distinct
  // assertions — while the same edge twice is a caller bug.
  const seen = new Set<string>();

  for (let index = 0; index < raw.length; index += 1) {
    const field = `relations[${index}]`;
    const entry = raw[index];
    if (!isPlainRecord(entry)) {
      return fail([error('K3_RELATION_INVALID', field, 'relation must be a plain record')]);
    }
    const { relationType, targetKnowledgeId, required } = entry;
    if (!(RELATION_TYPES as readonly unknown[]).includes(relationType)) {
      return fail([error('K3_RELATION_TYPE_UNKNOWN', `${field}.relationType`, 'unknown relation type')]);
    }
    if (typeof targetKnowledgeId !== 'string' || !KNOWLEDGE_ID_RE.test(targetKnowledgeId)) {
      return fail([error('K3_RELATION_TARGET_INVALID', `${field}.targetKnowledgeId`, 'target must be a canonical knowledge identity')]);
    }
    if (typeof required !== 'boolean') {
      return fail([error('K3_RELATION_REQUIRED_INVALID', `${field}.required`, 'required must be a boolean')]);
    }
    // A record composed of, aliasing, or conflicting with ITSELF is a
    // degenerate one-node cycle. Caught here so the statement never has to.
    if (targetKnowledgeId === sourceKnowledgeId) {
      return fail([error('K3_RELATION_SELF_REFERENCE', `${field}.targetKnowledgeId`, 'a record cannot relate to itself')]);
    }
    const key = `${relationType}\0${targetKnowledgeId}`;
    if (seen.has(key)) {
      return fail([error('K3_RELATION_DUPLICATE', field, 'the same typed edge is declared twice')]);
    }
    seen.add(key);

    const relation: PublicationRelation = {
      relationType: relationType as RelationType,
      targetKnowledgeId,
      required,
    };
    relations.push(relation);
    if (required) requiredTargets.push(targetKnowledgeId);
  }

  return { ok: true, value: { relations, requiredTargets } };
}

/**
 * The complete pure gate over one publication candidate.
 *
 * Pure and total: no I/O, no clock, no randomness. A candidate that fails here
 * never reaches a statement, so a malformed or unauthorized publication costs
 * no database round trip and can leave no partial state.
 *
 * Denial precedence is deliberate. Shape is checked before authority, because
 * `evaluateAuthority` cannot meaningfully judge an actor whose id is not even
 * an identity; and authority is checked before relations, because an
 * unauthorized reviewer's edges are moot regardless of their shape.
 */
export function validatePublicationCandidate(
  input: unknown,
): KnowledgeResult<ValidatedPublication> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_PUBLICATION_INPUT_INVALID', undefined, 'candidate must be a plain object')]);
  }

  const errors: KnowledgeError[] = [];
  const {
    projectId, knowledgeId, versionNo, tier, reviewer, producerId,
    governingDecisionId, batchId, operationId,
  } = input;

  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    errors.push(error('K3_PROJECT_ID_INVALID', 'projectId', 'projectId must be a lifecycle UUID'));
  }
  if (typeof knowledgeId !== 'string' || !KNOWLEDGE_ID_RE.test(knowledgeId)) {
    errors.push(error('K3_KNOWLEDGE_ID_INVALID', 'knowledgeId', 'knowledgeId must be a canonical knowledge identity'));
  }
  if (
    typeof versionNo !== 'number' || !Number.isSafeInteger(versionNo)
    || versionNo < 1 || versionNo > VERSION_MAX
  ) {
    errors.push(error('K3_VERSION_NO_INVALID', 'versionNo', 'versionNo must be a dense version within bounds'));
  }
  if (!validId(batchId)) {
    errors.push(error('K3_BATCH_ID_INVALID', 'batchId', 'batchId must be a bounded identity'));
  }
  if (!validId(operationId)) {
    errors.push(error('K3_OPERATION_ID_INVALID', 'operationId', 'operationId must be a bounded identity'));
  }
  if (!validId(producerId)) {
    errors.push(error('K3_PRODUCER_ID_INVALID', 'producerId', 'producerId must be a bounded identity'));
  }
  // A governing decision is an IDENTITY into the decision authority, never a
  // sentence of rationale. S5: knowledge "references active decision IDs/
  // versions rather than duplicating their full rationale".
  if (governingDecisionId !== null && !validId(governingDecisionId)) {
    errors.push(error('K3_GOVERNING_DECISION_INVALID', 'governingDecisionId', 'governing decision must be a bounded identity or null'));
  }
  if (!isPlainRecord(reviewer)) {
    errors.push(error('K3_REVIEWER_INVALID', 'reviewer', 'reviewer must be a plain record'));
  }
  if (errors.length > 0) return fail(errors);

  // The authority gate is E5/D's, not a second copy. It owns LLM refusal,
  // producer self-PASS refusal, clearance eligibility, delegation scope, and
  // the Tier C human-in-the-loop rule; a `ratify` act is what a publication is.
  const authority = evaluateAuthority({
    act: 'ratify',
    tier: tier as DecisionTier,
    actor: reviewer as PublicationReviewer,
    producerId: producerId as string,
  });
  if (!authority.ok) {
    return fail([error('K3_PUBLICATION_AUTHORITY_DENIED', 'reviewer', authority.error)]);
  }

  const related = validateRelations(input.relations, knowledgeId as string);
  if (!related.ok) return related;

  const reviewerRecord = reviewer as PublicationReviewer;
  return {
    ok: true,
    value: {
      contractVersion: K3_PUBLICATION_CONTRACT,
      publicationId: derivePublicationId(
        projectId as string, knowledgeId as string, versionNo as number, operationId as string,
      ),
      projectId: projectId as string,
      knowledgeId: knowledgeId as string,
      versionNo: versionNo as number,
      tier: tier as DecisionTier,
      reviewerId: reviewerRecord.actorId,
      reviewerClearance: reviewerRecord.clearance,
      producerId: producerId as string,
      // Recorded from the tier policy, NOT from `authority.durableAuthority`:
      // that flag answers "does this ACT mint authority" for the generic gate,
      // while the row must record what a KNOWLEDGE publication at this tier is.
      // They agree today by construction and are asserted to agree in tests.
      durableAuthority: durableAuthorityFor(tier as DecisionTier),
      governingDecisionId: (governingDecisionId as string | null) ?? null,
      relations: related.value.relations,
      requiredTargets: related.value.requiredTargets,
      batchId: batchId as string,
      operationId: operationId as string,
    },
  };
}

// ============================================================
// Durable publication
// ============================================================

/** Closed rejection vocabulary. A caller branches on these; it never parses text. */
export type PublicationError =
  | 'invalid_publication_candidate'
  /**
   * The caller's UUID and slug do not name the same registered project.
   *
   * Distinct from `invalid_publication_candidate` because both halves may be
   * individually well-formed and each may name a real project — the fault is
   * the PAIRING. Collapsing it into the generic code would hide the one failure
   * whose consequence is a dependency edge written into another project's
   * namespace, where no reader of the real project can ever find it.
   */
  | 'project_identity_mismatch'
  | 'version_not_admitted'
  | 'required_reference_missing'
  | 'composition_cycle'
  | 'governing_decision_inactive'
  | 'publication_failed';

export type StoredPublication = {
  publicationId: string;
  knowledgeId: string;
  versionNo: number;
  tier: DecisionTier;
  reviewerId: string;
  durableAuthority: boolean;
  relationsWritten: number;
};

export type PublicationOutcome =
  | { ok: true; status: 'published' | 'duplicate'; stored: StoredPublication }
  | { ok: false; error: PublicationError };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

/**
 * The whole publication, as ONE atomic statement.
 *
 * Chained CTEs rather than a hand-rolled transaction, for the same reason
 * `ADMIT_KNOWLEDGE_VERSION_SQL` is one statement: the injected client may be a
 * pooled `pg.Pool`, where each `query()` checks out a DIFFERENT connection, so
 * a BEGIN/COMMIT issued from application code would silently span connections
 * and guarantee nothing. Atomicity as a property of the statement holds for a
 * pool, a dedicated client, and a transaction client alike.
 *
 *   version    the ADMISSION gate, and it comes FIRST because everything else
 *              is gated on it. DEFINITION_OF_DONE K3 requires a published
 *              record to be "provenance-linked"; a publication naming a version
 *              that was never admitted would be authority resting on nothing.
 *              Matched on (knowledge_id, version_no, project_id), so it cannot
 *              borrow another project's statement. `knowledge_id` is PROJECTED
 *              from here, never taken from the caller.
 *
 *   required   the REQUIRED-REFERENCE gate. S3: "A record and any required
 *              subject/target/parent relation publish together or not at all;
 *              no dangling edge may survive." Every required target is unnested
 *              from one array parameter and LEFT JOINed against
 *              `knowledge_records` in the SAME project; a single unresolved
 *              target makes this CTE non-empty and gates the entire insert off.
 *              Optional targets are deliberately NOT here — an absent optional
 *              target simply writes no edge, which is what lets "a deferred
 *              optional rule does not block an independently valid entity" hold.
 *
 *   cycle      the COMPOSITION ACYCLICITY gate, and it must be RECURSIVE
 *              because the interesting cycle is not in the batch. Intra-batch
 *              self-reference is already refused by validation, but A composed
 *              of B, published earlier, plus B composed of A, published now,
 *              forms a cycle only STORED state can reveal. The walk starts at
 *              each proposed `composed_of` target and follows stored
 *              `composed_of` edges; reaching the source means this publication
 *              would close a loop. Depth-capped so an already-cyclic store
 *              cannot spin, and project-scoped at every hop.
 *
 *   inactive   the GOVERNING-AUTHORITY gate. E5's `decision_authority_store`
 *              marks a superseded predecessor `superseded`, so a row that
 *              EXISTS and is not `active` is positive proof the decision no
 *              longer governs anything. Publishing against it would rest new
 *              authority on withdrawn authority.
 *
 *              Absence is deliberately NOT proof. A decision the invalidation
 *              lane has not ingested yet simply has no row, and refusing on
 *              absence would make publication depend on worker scheduling and
 *              would invent a pre-registration requirement the spec does not
 *              state — S5 has knowledge REFERENCE decision ids, not gate on
 *              their prior ingestion. So the CTE selects only existing
 *              non-active rows: proof refuses, silence does not.
 *
 *              The comparison is `<> 'active'` rather than `= 'superseded'` so
 *              that any state later added to that CHECK (revoked, expired) is
 *              treated as inactive by default rather than silently admitted.
 *
 *   priorpub   whether THIS publication identity already exists. An exact retry
 *              collides on the primary key, so it could never insert — but the
 *              probe is hoisted here so the statement can tell an inert retry
 *              from a refused gate, rather than leaving both to look alike.
 *
 *   publish    the SINGLE decision: insert only if the version was admitted,
 *              every required target resolved, no cycle would close, and this
 *              operation has not already been answered. `ON CONFLICT DO
 *              NOTHING` is defence in depth behind that decision, not the
 *              decision itself.
 *
 *   rel        the typed edges, each gated on `publish` having actually
 *              inserted. An optional edge whose target does not exist is
 *              DROPPED by the inner EXISTS rather than refused — the optional
 *              half of the atomicity rule. A required edge cannot reach here
 *              unresolved; `required` already gated it.
 *
 *   e5         the E5 dependency edge, in the SAME statement. This is the reuse
 *              the lane rests on: `decision_dependency_edges` is E5's existing
 *              table and `'knowledge'` is a kind this slice's migration adds to
 *              its CHECK. When the governing decision is later superseded or
 *              revoked, E5's existing worker — bounded resumable traversal,
 *              quarantine, settled xid8 watermark — marks this edge
 *              `stale_requires_revalidation` with no knowledge-specific code at
 *              all. No edge is written when no decision governs the record: a
 *              dependency on nothing is not a dependency.
 *
 *              The conflict action is DO NOTHING, and that is load-bearing
 *              rather than incidental. `DO UPDATE SET state = 'active'` would
 *              let a later publication RESURRECT an edge the E5 worker had
 *              already marked `stale_requires_revalidation`. Once the worker's
 *              cursor has passed the supersession event, nothing ever marks
 *              that edge stale again — so the dependent would read as current
 *              forever, which is precisely the silent under-invalidation this
 *              lane exists to prevent. Edge STATE belongs to the invalidation
 *              worker; publication may only ever create the edge, never restate
 *              its currency. The `inactive` gate above is what refuses the
 *              publication outright in the case that matters, and DO NOTHING is
 *              the defence in depth behind it for any edge already stale for a
 *              reason this statement cannot see.
 *
 * All CTEs read ONE snapshot, so the gates describe the state the publication
 * is decided against and cannot observe their own writes.
 *
 * EVERY parameter carries an explicit cast, for the same reason the admission
 * statement does: placeholders inside a CTE's SELECT list are not type-inferred
 * from target columns, and an uncast comparison against a `uuid` would leave
 * resolution to the server — which, in a statement whose job is to match a live
 * version row, would read as "never admitted".
 */
export const PUBLISH_KNOWLEDGE_VERSION_SQL = `
  WITH scope AS (
    SELECT p.id, p.slug
      FROM projects p
     WHERE p.id = $2::uuid
       AND p.slug = $19::text
  ),
  version AS (
    SELECT v.knowledge_id, v.version_no
      FROM knowledge_record_versions v
     WHERE v.knowledge_id = $1::text
       AND v.version_no = $3::int
       AND v.project_id = $2::uuid
  ),
  required AS (
    SELECT t.target AS missing
      FROM unnest($10::text[]) AS t(target)
      LEFT JOIN knowledge_records r
        ON r.knowledge_id = t.target AND r.project_id = $2::uuid
     WHERE r.knowledge_id IS NULL
  ),
  cycle AS (
    WITH RECURSIVE walk(node, depth) AS (
      SELECT c.target, 1 FROM unnest($11::text[]) AS c(target)
      UNION ALL
      SELECT kr.target_knowledge_id, walk.depth + 1
        FROM knowledge_relations kr
        JOIN walk ON kr.source_knowledge_id = walk.node
       WHERE kr.project_id = $2::uuid
         AND kr.relation_type = 'composed_of'
         AND walk.depth < 64
    )
    SELECT 1 AS found FROM walk WHERE walk.node = $1::text LIMIT 1
  ),
  inactive AS (
    -- Read through the PROVEN scope for the same reason the E5 write uses it: a
    -- foreign slug here would look at another project's authority rows, so a
    -- decision genuinely superseded in THIS project could read as unconstrained
    -- and publish against withdrawn authority.
    SELECT 1 AS proven
      FROM decision_authority_store d, scope
     WHERE d.project_id = scope.slug
       AND d.decision_id = $9::text
       AND d.state <> 'active'
  ),
  priorpub AS (
    SELECT 1 AS answered
      FROM knowledge_publications p
     WHERE p.publication_id = $12::text AND p.project_id = $2::uuid
  ),
  publishable AS (
    SELECT 1 AS go
      FROM version, scope
     WHERE NOT EXISTS (SELECT 1 FROM required)
       AND NOT EXISTS (SELECT 1 FROM cycle)
       AND NOT EXISTS (SELECT 1 FROM inactive)
       AND NOT EXISTS (SELECT 1 FROM priorpub)
  ),
  publish AS (
    INSERT INTO knowledge_publications (
      publication_id, project_id, knowledge_id, version_no,
      tier, reviewer_id, reviewer_clearance, producer_id,
      durable_authority, governing_decision_id,
      batch_id, operation_id, contract_version, published_at
    )
    SELECT $12::text, $2::uuid, version.knowledge_id, version.version_no,
           $4::text, $5::text, $6::text, $7::text,
           $8::boolean, $9::text,
           $13::text, $14::text, $15::text, clock_timestamp()
      FROM version, publishable
    ON CONFLICT (publication_id) DO NOTHING
    RETURNING publication_id, knowledge_id, version_no, tier, reviewer_id, durable_authority
  ),
  rel AS (
    INSERT INTO knowledge_relations (
      project_id, publication_id, source_knowledge_id,
      relation_type, target_knowledge_id, required, created_at
    )
    SELECT $2::uuid, publish.publication_id, publish.knowledge_id,
           edge.relation_type, edge.target_knowledge_id, edge.required,
           clock_timestamp()
      FROM publish,
           unnest($16::text[], $17::text[], $18::boolean[])
             AS edge(relation_type, target_knowledge_id, required)
     WHERE EXISTS (
       SELECT 1 FROM knowledge_records r
        WHERE r.knowledge_id = edge.target_knowledge_id AND r.project_id = $2::uuid
     )
    ON CONFLICT (project_id, source_knowledge_id, relation_type, target_knowledge_id)
      DO NOTHING
    RETURNING 1 AS written
  ),
  e5 AS (
    INSERT INTO decision_dependency_edges (
      project_id, dependent_kind, dependent_id, decision_id, state, updated_at
    )
    -- The DERIVED slug, not the raw caller parameter. The scope CTE proved this
    -- slug and the UUID above name one project, so the E5 edge can no longer
    -- land in a namespace the knowledge rows do not belong to.
    SELECT scope.slug, 'knowledge', publish.knowledge_id, $9::text, 'active', NOW()
      FROM publish, scope
     WHERE $9::text IS NOT NULL
    ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id)
      DO NOTHING
    RETURNING 1 AS wired
  )
  SELECT
    (SELECT count(*) FROM scope) AS scope_found,
    (SELECT count(*) FROM version) AS version_found,
    (SELECT count(*) FROM required) AS required_missing,
    (SELECT count(*) FROM cycle) AS cycle_found,
    (SELECT count(*) FROM inactive) AS authority_inactive,
    (SELECT count(*) FROM priorpub) AS prior_publication,
    (SELECT count(*) FROM rel) AS relations_written,
    (SELECT count(*) FROM e5) AS dependency_edges_written,
    publish.publication_id, publish.knowledge_id, publish.version_no,
    publish.tier, publish.reviewer_id, publish.durable_authority
  FROM (SELECT 1) AS anchor
  LEFT JOIN publish ON true
`;

function toCount(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return 0;
}

/**
 * Publish one reviewed version, its typed relations, and its E5 dependency
 * edge — atomically, or not at all.
 *
 * Idempotent on the OPERATION. An exact retry writes nothing and reports
 * `duplicate`, because the publication identity is derived from
 * (project, knowledge, version, operation) and collides with the primary key.
 * Nothing here RATIFIES: `validatePublicationCandidate` already established
 * that the reviewer holds the authority this act requires, and this function
 * refuses to run at all without it.
 *
 * `projectSlug` is passed EXPLICITLY alongside the UUID rather than derived,
 * because the two identifier spaces genuinely differ:
 * `decision_dependency_edges.project_id` is TEXT and its existing rows are
 * keyed by slug, while every knowledge table keys by the lifecycle UUID.
 * Writing a UUID into the E5 column would create edges no existing E5 reader
 * could ever find — a silent under-invalidation, which is the exact failure the
 * whole lane exists to prevent.
 *
 * Refusal codes are read from the gate COUNTS in the order the gates apply, so
 * a candidate failing two is reported as the more specific failure. The
 * ordering matters to a caller: an unadmitted version is a sequencing bug, a
 * missing required reference is a batch that must be completed first, and a
 * cycle is a composition error a reviewer must resolve.
 */
export async function publishKnowledgeVersion(
  client: QueryClient,
  candidate: unknown,
  projectSlug: string,
): Promise<PublicationOutcome> {
  const validated = validatePublicationCandidate(candidate);
  if (!validated.ok) return { ok: false, error: 'invalid_publication_candidate' };
  if (!validId(projectSlug)) return { ok: false, error: 'invalid_publication_candidate' };
  const value = validated.value;
  const edges = value.relations;

  try {
    const result = await client.query(PUBLISH_KNOWLEDGE_VERSION_SQL, [
      value.knowledgeId,
      value.projectId,
      value.versionNo,
      value.tier,
      value.reviewerId,
      value.reviewerClearance,
      value.producerId,
      value.durableAuthority,
      value.governingDecisionId,
      value.requiredTargets,
      edges.filter((edge) => edge.relationType === 'composed_of').map((edge) => edge.targetKnowledgeId),
      value.publicationId,
      value.batchId,
      value.operationId,
      value.contractVersion,
      edges.map((edge) => edge.relationType),
      edges.map((edge) => edge.targetKnowledgeId),
      edges.map((edge) => edge.required),
      projectSlug,
    ]);

    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'publication_failed' };

    if (row.publication_id) {
      return {
        ok: true,
        status: 'published',
        stored: {
          publicationId: String(row.publication_id),
          knowledgeId: String(row.knowledge_id),
          versionNo: toCount(row.version_no),
          tier: String(row.tier) as DecisionTier,
          reviewerId: String(row.reviewer_id),
          durableAuthority: row.durable_authority === true,
          relationsWritten: toCount(row.relations_written),
        },
      };
    }

    // Nothing was inserted. Report WHICH gate refused, most specific first.
    // Project identity comes FIRST: when the pair does not name one project,
    // every other gate below was evaluated against rows that may belong to a
    // different project, so their verdicts are not meaningful.
    if (toCount(row.scope_found) === 0) return { ok: false, error: 'project_identity_mismatch' };
    if (toCount(row.version_found) === 0) return { ok: false, error: 'version_not_admitted' };
    if (toCount(row.required_missing) > 0) return { ok: false, error: 'required_reference_missing' };
    if (toCount(row.cycle_found) > 0) return { ok: false, error: 'composition_cycle' };
    if (toCount(row.authority_inactive) > 0) return { ok: false, error: 'governing_decision_inactive' };
    if (toCount(row.prior_publication) > 0) {
      // An exact retry of the same operation. Inert by design: the derived
      // identity already exists, so nothing was written and nothing changed.
      return {
        ok: true,
        status: 'duplicate',
        stored: {
          publicationId: value.publicationId,
          knowledgeId: value.knowledgeId,
          versionNo: value.versionNo,
          tier: value.tier,
          reviewerId: value.reviewerId,
          durableAuthority: value.durableAuthority,
          relationsWritten: 0,
        },
      };
    }
    // Fail closed: an unexplained non-publication must never read as success.
    return { ok: false, error: 'publication_failed' };
  } catch {
    return { ok: false, error: 'publication_failed' };
  }
}
