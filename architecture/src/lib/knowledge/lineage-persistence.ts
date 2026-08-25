/**
 * K3-D — durable lineage persistence.
 *
 * `lineage.ts` derives a PLAN and is explicit that it owns "no persistence,
 * route, dispatch, publication, or ratification path" and that `ratified` is
 * always false. That left K3's supersession/correction/revocation requirement
 * as intent with no durable end: nothing could actually make a record
 * historical, so `superseded` and `revoked` were unreachable states in a
 * vocabulary that named them. This module is that missing half.
 *
 * IT RATIFIES NOTHING ON ITS OWN. Authority comes from `evaluateAuthority` in
 * lifecycle/decision-authority.ts — the SAME gate publication uses — so an
 * LLM-backed actor, an automatic actor at an explicit-approval tier, and a
 * proposer reviewing its own plan are all refused before any SQL is built. The
 * database refuses the last one again via `ck_knowledge_lineage_no_self_ratify`,
 * because an adapter is application code and a future writer may not be this one.
 *
 * WHY LINEAGE IS NOT `knowledge_relations`. That table's own migration comment
 * excludes `merged_into`, `supersedes`, and `split_from` deliberately: those
 * "change which record is current, and admitting one as an ordinary relation
 * would let an edge quietly retire a record without the lineage review that act
 * requires". Reusing it here would break exactly the boundary it was built to
 * hold. Lineage gets its own append-only table with its own authority columns.
 *
 * NO SECOND DEPENDENCY GRAPH. This module writes lineage edges and reads
 * `knowledge_records`. It creates no cursor, no worker, and no parallel notion
 * of blast radius; E5's `decision_dependency_edges` remains the only dependency
 * graph, and `knowledge_relations` remains the only composition graph.
 *
 * NO RAW SINK. Every persisted field is an identity, a closed enumerated value,
 * a canonical bounded pointer, a digest, a boolean, or a timestamp. There is no
 * rationale prose column: the reason is a CODE from the frozen vocabulary.
 */

import { createHash } from 'node:crypto';
import type { KnowledgeError, KnowledgeResult } from './contracts.js';
import {
  K3_LINEAGE_INTENT_CONTRACT_VERSION,
  LINEAGE_MAX_OPERATIONS,
  buildLineagePlan,
  isCanonicalLineagePointer,
  type LineageIntent,
  type LineageIntentKind,
  type LineagePlan,
  type LineageReasonCode,
} from './lineage.js';
import {
  ACTOR_CLEARANCES,
  DECISION_TIERS,
  evaluateAuthority,
  type ActorClearance,
  type DecisionTier,
} from '../lifecycle/decision-authority.js';

export const K3_LINEAGE_PERSISTENCE_CONTRACT = 'knowledge_lineage/v1' as const;

/**
 * The EXACT durable column surface, frozen. Asserted by the logic suite and by
 * the acceptance harness guard, so a raw body, prompt, or rationale column
 * cannot be added to the table without failing a test first.
 */
export const KNOWLEDGE_LINEAGE_EDGE_COLUMNS = [
  'edge_id', 'project_id', 'plan_id', 'plan_digest', 'intent_kind', 'reason_code',
  'predecessor_id', 'successor_id', 'source_pointer', 'source_digest',
  'tier', 'reviewer_id', 'reviewer_clearance', 'proposer_id', 'durable_authority',
  'operation_id', 'contract_version', 'recorded_at',
] as const;

/** One durable lineage edge: exactly one (predecessor, successor) pair. */
export type LineageEdge = {
  edgeId: string;
  intentKind: LineageIntentKind;
  predecessorId: string;
  /** Null only for a revocation, which may have no replacement. */
  successorId: string | null;
  sourcePointer: string;
  sourceDigest: string;
};

export type ValidatedLineagePersistence = {
  contractVersion: typeof K3_LINEAGE_PERSISTENCE_CONTRACT;
  projectId: string;
  planId: string;
  planDigest: string;
  reasonCode: LineageReasonCode;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  proposerId: string;
  /** RECORDED from the tier policy, never accepted from the caller. */
  durableAuthority: boolean;
  operationId: string;
  edges: readonly LineageEdge[];
};

export type LineagePersistenceError =
  | 'invalid_lineage_request'
  | 'lineage_record_missing'
  | 'historical_record_revival'
  | 'project_slug_unknown'
  | 'lineage_persistence_failed';

export type StoredLineage = {
  planId: string;
  edgesWritten: number;
  edgeIds: readonly string[];
};

export type LineagePersistenceOutcome =
  | { ok: true; status: 'persisted' | 'duplicate'; stored: StoredLineage }
  | { ok: false; error: LineagePersistenceError };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const PLAN_ID_RE = /^k3lp_[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const POINTER_MAX_BYTES = 400;
/** One plan may fan out at most this many durable edges. */
export const LINEAGE_MAX_EDGES = LINEAGE_MAX_OPERATIONS * 16;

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

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Derive one durable lineage edge identity.
 *
 * Length-prefixed segments, the same `length:value` + `|` scheme as record,
 * publication, job, and capsule identity: no two distinct field splits can
 * produce the same key, so a boundary cannot be forged by moving the split.
 *
 * A NULL successor is encoded distinctly from an EMPTY one. A revocation has no
 * replacement, and collapsing "no successor" into "the empty-string successor"
 * would let a malformed non-revocation collide with a legitimate revocation.
 */
export function deriveLineageEdgeId(
  projectId: string,
  planId: string,
  intentKind: string,
  predecessorId: string,
  successorId: string | null,
  operationId: string,
): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(projectId),
    part(planId),
    part(intentKind),
    part(predecessorId),
    // The NUL-prefixed sentinel below is unreachable for a real id: the
    // knowledge grammar is hex, so no identity can collide with it.
    successorId === null ? '\u0000null' : part(successorId),
    part(operationId),
    part(K3_LINEAGE_PERSISTENCE_CONTRACT),
  ].join('|');
  return `kled_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`;
}

/**
 * S5: a Tier A mechanical choice "normally remains implementation/Git history
 * rather than durable decision authority". Recorded from the tier rather than
 * accepted from the caller, exactly as publication does it.
 */
function durableAuthorityFor(tier: DecisionTier): boolean {
  return tier !== 'A';
}

/** Expand one plan operation into its durable (predecessor, successor) pairs. */
function expand(operation: LineageIntent): Array<{ predecessorId: string; successorId: string | null }> {
  if (operation.kind === 'revocation') {
    return [{ predecessorId: operation.recordId, successorId: null }];
  }
  if (operation.kind === 'merge') {
    // One row per source, so S2's "a merge never deletes source records" holds:
    // each predecessor keeps its own immutable row naming what it became.
    return operation.predecessorIds.map((predecessorId) => ({
      predecessorId,
      successorId: operation.successorId,
    }));
  }
  if (operation.kind === 'split') {
    return operation.successorIds.map((successorId) => ({
      predecessorId: operation.predecessorId,
      successorId,
    }));
  }
  return [{ predecessorId: operation.predecessorId, successorId: operation.successorId }];
}

/**
 * Validate a lineage persistence request against a reviewed plan.
 *
 * Pure and total: no I/O, no clock, no randomness. It re-checks the plan's own
 * invariants rather than trusting them, because a `LineagePlan` is a structural
 * type a caller can fabricate without going through `buildLineagePlan`.
 *
 * The plan's `projectId` is bounded but NOT necessarily a UUID — `lineage.ts`
 * accepts the wider identity grammar. The knowledge tables key by the lifecycle
 * UUID, so it is re-validated here rather than assumed: an id that is bounded
 * but not a UUID must fail closed in application code, not as a cast error at
 * the server.
 */
export function validateLineagePersistence(input: unknown): KnowledgeResult<ValidatedLineagePersistence> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_LINEAGE_REQUEST_INVALID', undefined, 'request must be a plain object')]);
  }

  const plan = input.plan as LineagePlan | undefined;
  if (!isPlainRecord(plan)) {
    return fail([error('K3_LINEAGE_PLAN_INVALID', 'plan', 'plan must be a plain object')]);
  }
  if (plan.contractVersion !== K3_LINEAGE_INTENT_CONTRACT_VERSION) {
    return fail([error('K3_LINEAGE_CONTRACT_UNSUPPORTED', 'plan.contractVersion', 'unsupported lineage plan contract')]);
  }
  // A plan is a PROPOSAL. One that claims ratification is refused outright.
  if (plan.ratified !== false || !isPlainRecord(plan.authority) || plan.authority.ratified !== false) {
    return fail([error('K3_LINEAGE_PLAN_NOT_PROPOSAL', 'plan.ratified', 'a lineage plan cannot claim ratification')]);
  }
  if (typeof plan.projectId !== 'string' || !UUID_RE.test(plan.projectId)) {
    return fail([error('K3_LINEAGE_PROJECT_ID_INVALID', 'plan.projectId', 'projectId must be a lifecycle UUID')]);
  }
  if (typeof plan.planId !== 'string' || !PLAN_ID_RE.test(plan.planId)
    || typeof plan.planDigest !== 'string' || !SHA256_RE.test(plan.planDigest)) {
    return fail([error('K3_LINEAGE_PLAN_IDENTITY_INVALID', 'plan.planId', 'plan identity or digest is invalid')]);
  }
  if (!Array.isArray(plan.operations) || plan.operations.length === 0) {
    return fail([error('K3_LINEAGE_OPERATIONS_INVALID', 'plan.operations', 'a plan must carry at least one operation')]);
  }

  const reasonCode = plan.reasonCode;
  if (typeof reasonCode !== 'string') {
    return fail([error('K3_LINEAGE_REASON_CODE_INVALID', 'plan.reasonCode', 'reason code is invalid')]);
  }

  // THE FORGERY GATE. A `LineagePlan` is a structural type: a caller can hand
  // one to this function without `buildLineagePlan` ever having seen it, or take
  // a real plan and edit its operations afterwards. Every check below this point
  // inspects the body it was GIVEN, so on its own it would validate a forged
  // body perfectly — including bodies carrying a CYCLE or an in-plan REVIVAL,
  // which are refused only inside the builder and would otherwise land in an
  // immutable table that has no way to take them back.
  //
  // Rebuild the plan from its own declared body and require the canonical
  // identity AND digest to match. The digest covers the whole canonical body —
  // projectId, reasonCode, and every operation — so any edited field derives a
  // different digest. This is what makes the builder's causal rules binding here
  // rather than advisory: a body the builder would refuse cannot produce a
  // matching digest, because the rebuild fails outright.
  const rebuilt = buildLineagePlan({
    projectId: plan.projectId,
    reasonCode,
    operations: plan.operations,
  });
  if (!rebuilt.ok
    || rebuilt.value.planId !== plan.planId
    || rebuilt.value.planDigest !== plan.planDigest) {
    return fail([error(
      'K3_LINEAGE_PLAN_FORGED',
      'plan.planDigest',
      'plan body does not derive its claimed canonical identity',
    )]);
  }

  const tier = input.tier;
  const reviewerId = input.reviewerId;
  const reviewerClearance = input.reviewerClearance;
  const proposerId = input.proposerId;
  const operationId = input.operationId;

  if (!member(DECISION_TIERS, tier)) {
    return fail([error('K3_LINEAGE_TIER_INVALID', 'tier', 'tier is outside the closed vocabulary')]);
  }
  if (!member(ACTOR_CLEARANCES, reviewerClearance)) {
    return fail([error('K3_LINEAGE_CLEARANCE_INVALID', 'reviewerClearance', 'clearance is outside the closed vocabulary')]);
  }
  if (typeof reviewerId !== 'string' || !ID_RE.test(reviewerId)) {
    return fail([error('K3_LINEAGE_REVIEWER_INVALID', 'reviewerId', 'reviewer identity is invalid')]);
  }
  if (typeof proposerId !== 'string' || !ID_RE.test(proposerId)) {
    return fail([error('K3_LINEAGE_PROPOSER_INVALID', 'proposerId', 'proposer identity is invalid')]);
  }
  if (typeof operationId !== 'string' || !ID_RE.test(operationId)) {
    return fail([error('K3_LINEAGE_OPERATION_INVALID', 'operationId', 'operation identity is invalid')]);
  }

  // THE AUTHORITY GATE, shared with publication. It refuses an LLM-backed
  // reviewer, an automatic reviewer at an explicit-approval tier, and — the
  // rule that matters most here — a reviewer who is the proposer.
  const authorized = evaluateAuthority({
    act: 'ratify',
    tier,
    actor: {
      actorId: reviewerId,
      clearance: reviewerClearance,
      llmBacked: input.reviewerLlmBacked === true,
      automatic: input.reviewerAutomatic === true,
    },
    producerId: proposerId,
  });
  if (!authorized.ok) {
    const code = authorized.error === 'producer_self_authority'
      ? 'K3_LINEAGE_SELF_RATIFY'
      : 'K3_LINEAGE_AUTHORITY_INSUFFICIENT';
    return fail([error(code, 'reviewerId', authorized.error)]);
  }

  const edges: LineageEdge[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < plan.operations.length; index += 1) {
    const operation = plan.operations[index] as LineageIntent;
    if (!isPlainRecord(operation)) {
      return fail([error('K3_LINEAGE_OPERATION_MALFORMED', `plan.operations[${index}]`, 'operation must be a plain object')]);
    }
    const sourcePointer = operation.sourcePointer;
    const sourceDigest = operation.sourceDigest;
    if (!isCanonicalLineagePointer(sourcePointer) || Buffer.byteLength(sourcePointer, 'utf8') > POINTER_MAX_BYTES) {
      return fail([error('K3_LINEAGE_POINTER_INVALID', `plan.operations[${index}].sourcePointer`, 'source pointer must be a canonical bounded pointer')]);
    }
    if (typeof sourceDigest !== 'string' || !SHA256_RE.test(sourceDigest)) {
      return fail([error('K3_LINEAGE_SOURCE_DIGEST_INVALID', `plan.operations[${index}].sourceDigest`, 'source digest must be lowercase SHA-256')]);
    }

    for (const pair of expand(operation)) {
      // Durable lineage names KNOWLEDGE records. The pure plan accepts the
      // wider bounded grammar, so a foreign identity must fail closed here
      // rather than at the column CHECK.
      if (!KNOWLEDGE_ID_RE.test(pair.predecessorId)
        || (pair.successorId !== null && !KNOWLEDGE_ID_RE.test(pair.successorId))) {
        return fail([error('K3_LINEAGE_RECORD_ID_INVALID', `plan.operations[${index}]`, 'lineage must name canonical knowledge identities')]);
      }
      const edgeId = deriveLineageEdgeId(
        plan.projectId, plan.planId, operation.kind, pair.predecessorId, pair.successorId, operationId,
      );
      // Two operations expanding to the same pair would collide on the primary
      // key; refuse in application code so the caller sees which plan is wrong.
      if (seen.has(edgeId)) {
        return fail([error('K3_LINEAGE_DUPLICATE_EDGE', `plan.operations[${index}]`, 'plan expands to a duplicate lineage edge')]);
      }
      seen.add(edgeId);
      edges.push({
        edgeId,
        intentKind: operation.kind,
        predecessorId: pair.predecessorId,
        successorId: pair.successorId,
        sourcePointer,
        sourceDigest,
      });
    }
  }

  if (edges.length > LINEAGE_MAX_EDGES) {
    return fail([error('K3_LINEAGE_EDGE_COUNT_EXCEEDED', 'plan.operations', 'plan exceeds the durable edge ceiling')]);
  }

  return {
    ok: true,
    value: {
      contractVersion: K3_LINEAGE_PERSISTENCE_CONTRACT,
      projectId: plan.projectId,
      planId: plan.planId,
      planDigest: plan.planDigest,
      reasonCode: reasonCode as LineageReasonCode,
      tier,
      reviewerId,
      reviewerClearance,
      proposerId,
      durableAuthority: durableAuthorityFor(tier),
      operationId,
      edges,
    },
  };
}

/**
 * The whole lineage act, as ONE atomic statement.
 *
 * Chained CTEs rather than a hand-rolled transaction, for the same reason
 * admission, publication, and resolution are single statements: the injected
 * client may be a pooled `pg.Pool` where each `query()` checks out a DIFFERENT
 * connection, so a BEGIN/COMMIT issued from application code would silently span
 * connections and guarantee nothing.
 *
 *   scope      the PROJECT IDENTITY GATE, and it comes first because everything
 *              else is scoped by it. The slug is DERIVED here from `projects`
 *              rather than accepted as a parameter beside the UUID.
 *
 *              That is a deliberate correction of the seam publication and
 *              resolution left open: both take a UUID `projectId` AND a TEXT
 *              `projectSlug` from the caller and never prove the two name the
 *              same project. A mismatched pair writes knowledge rows under one
 *              project while reading or writing E5 rows under another — a
 *              silent cross-project leak that every project-filtered read would
 *              agree with. Deriving the slug inside the statement makes the
 *              mismatch unrepresentable rather than merely untested.
 *
 *   present    the RECORD EXISTENCE gate. Every predecessor and successor named
 *              by the plan must exist in THIS project. The FKs would refuse a
 *              dangling edge anyway, but a FK violation is an exception, not an
 *              answer: this CTE turns it into a closed error code the caller can
 *              branch on.
 *
 *   revived    the REVIVAL gate, and the reason this statement must read stored
 *              lineage rather than only the batch. `lineage.ts` already refuses
 *              revival WITHIN one plan, but a record made historical by an
 *              EARLIER, already-committed plan is invisible to it. Without this
 *              CTE, a second plan naming that record as a successor would
 *              quietly resurrect it — and since lineage is append-only, nothing
 *              would ever mark it historical again. Scoped to successors only:
 *              naming a historical record as a PREDECESSOR is legitimate (a
 *              superseded record may later be revoked), while naming one as a
 *              SUCCESSOR asserts it is current again.
 *
 *   priorop    whether THIS operation already wrote. An exact retry collides on
 *              the primary key and could never insert, but the probe is hoisted
 *              so the statement can tell an inert retry from a refused gate.
 *
 *   ins        the SINGLE decision: insert every edge only if the project
 *              resolved, every record exists, nothing would be revived, and this
 *              operation has not already been answered. `ON CONFLICT DO NOTHING`
 *              is defence in depth behind that decision, not the decision itself.
 *
 * Every parameter carries an explicit cast, for the same reason the sibling
 * statements do: a placeholder inside a CTE's SELECT list is not type-inferred
 * from a target column, and an uncast comparison against a `uuid` would leave
 * resolution to the server — which, in a statement whose job is to match live
 * rows, reads as "absent".
 */
export const PERSIST_KNOWLEDGE_LINEAGE_SQL = `
  WITH scope AS (
    SELECT p.id, p.slug
      FROM projects p
     WHERE p.id = $1::uuid
       AND p.slug = $2::text
  ),
  named AS (
    SELECT DISTINCT t.record_id
      FROM unnest($3::text[]) AS t(record_id)
     WHERE t.record_id IS NOT NULL
  ),
  present AS (
    SELECT named.record_id AS missing
      FROM named
      LEFT JOIN knowledge_records r
        ON r.knowledge_id = named.record_id AND r.project_id = $1::uuid
     WHERE r.knowledge_id IS NULL
  ),
  revived AS (
    SELECT DISTINCT s.successor_id AS record_id
      FROM unnest($4::text[]) AS s(successor_id)
      JOIN knowledge_lineage_edges e
        ON e.predecessor_id = s.successor_id
       AND e.project_id = $1::uuid
     WHERE s.successor_id IS NOT NULL
  ),
  priorop AS (
    SELECT 1 AS answered
      FROM knowledge_lineage_edges e
     WHERE e.project_id = $1::uuid
       AND e.operation_id = $5::text
       AND e.plan_id = $6::text
  ),
  writable AS (
    SELECT 1 AS go
      FROM scope
     WHERE NOT EXISTS (SELECT 1 FROM present)
       AND NOT EXISTS (SELECT 1 FROM revived)
       AND NOT EXISTS (SELECT 1 FROM priorop)
  ),
  ins AS (
    INSERT INTO knowledge_lineage_edges (
      edge_id, project_id, plan_id, plan_digest, intent_kind, reason_code,
      predecessor_id, successor_id, source_pointer, source_digest,
      tier, reviewer_id, reviewer_clearance, proposer_id, durable_authority,
      operation_id, contract_version, recorded_at
    )
    SELECT edge.edge_id, $1::uuid, $6::text, $7::text, edge.intent_kind, $8::text,
           edge.predecessor_id, edge.successor_id, edge.source_pointer, edge.source_digest,
           $9::text, $10::text, $11::text, $12::text, $13::boolean,
           $5::text, $14::text, clock_timestamp()
      FROM writable,
           unnest(
             $15::text[], $16::text[], $17::text[], $18::text[], $19::text[], $20::text[]
           ) AS edge(edge_id, intent_kind, predecessor_id, successor_id, source_pointer, source_digest)
    ON CONFLICT (edge_id) DO NOTHING
    RETURNING edge_id
  )
  SELECT
    (SELECT count(*) FROM scope) AS scope_found,
    (SELECT count(*) FROM present) AS missing_records,
    (SELECT count(*) FROM revived) AS revived_records,
    (SELECT count(*) FROM priorop) AS prior_operation,
    (SELECT count(*) FROM ins) AS edges_written,
    (SELECT array_agg(edge_id ORDER BY edge_id) FROM ins) AS written_ids
`;

function toCount(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return 0;
}

/**
 * Persist one reviewed lineage plan — atomically, or not at all.
 *
 * Idempotent on the OPERATION: an exact retry writes nothing and reports
 * `duplicate`, because every edge identity carries the operation and collides
 * with the primary key.
 *
 * `projectSlug` is passed and then PROVEN rather than trusted. It is checked
 * against `projects.slug` inside the statement, so a caller that supplies a slug
 * belonging to another project gets `project_slug_unknown` instead of silently
 * writing lineage in one namespace while a sibling lane reads another.
 */
export async function persistLineagePlan(
  client: QueryClient,
  request: unknown,
  projectSlug: string,
): Promise<LineagePersistenceOutcome> {
  const validated = validateLineagePersistence(request);
  if (!validated.ok) return { ok: false, error: 'invalid_lineage_request' };
  if (typeof projectSlug !== 'string' || !ID_RE.test(projectSlug)) {
    return { ok: false, error: 'invalid_lineage_request' };
  }
  const value = validated.value;
  const edges = value.edges;

  try {
    const result = await client.query(PERSIST_KNOWLEDGE_LINEAGE_SQL, [
      value.projectId,
      projectSlug,
      // Every named record, both endpoints, for the existence gate.
      [...new Set(edges.flatMap((edge) => (edge.successorId === null ? [edge.predecessorId] : [edge.predecessorId, edge.successorId])))],
      edges.map((edge) => edge.successorId).filter((id): id is string => id !== null),
      value.operationId,
      value.planId,
      value.planDigest,
      value.reasonCode,
      value.tier,
      value.reviewerId,
      value.reviewerClearance,
      value.proposerId,
      value.durableAuthority,
      K3_LINEAGE_PERSISTENCE_CONTRACT,
      edges.map((edge) => edge.edgeId),
      edges.map((edge) => edge.intentKind),
      edges.map((edge) => edge.predecessorId),
      edges.map((edge) => edge.successorId),
      edges.map((edge) => edge.sourcePointer),
      edges.map((edge) => edge.sourceDigest),
    ]);

    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'lineage_persistence_failed' };

    const written = toCount(row.edges_written);
    if (written > 0) {
      const ids = Array.isArray(row.written_ids) ? row.written_ids.map(String) : [];
      return { ok: true, status: 'persisted', stored: { planId: value.planId, edgesWritten: written, edgeIds: ids } };
    }

    // Nothing was inserted. Report WHICH gate refused, most specific first.
    if (toCount(row.missing_records) > 0) return { ok: false, error: 'lineage_record_missing' };
    if (toCount(row.revived_records) > 0) return { ok: false, error: 'historical_record_revival' };
    if (toCount(row.prior_operation) > 0) {
      return { ok: true, status: 'duplicate', stored: { planId: value.planId, edgesWritten: 0, edgeIds: [] } };
    }
    // `scope_found` is checked AFTER the gates above so a caller with a genuine
    // data problem is told about it rather than about the project lookup. It is
    // present in the row whether or not the fake client models it.
    if (row.scope_found !== undefined && toCount(row.scope_found) === 0) {
      return { ok: false, error: 'project_slug_unknown' };
    }
    // Fail closed: an unexplained non-write must never read as success.
    return { ok: false, error: 'lineage_persistence_failed' };
  } catch {
    return { ok: false, error: 'lineage_persistence_failed' };
  }
}
