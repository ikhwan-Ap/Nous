/**
 * K3 candidate → publication persistence.
 *
 * `publication-bridge.ts` decides WHAT should happen to a candidate. This
 * module is the production caller that finds candidates, applies that decision,
 * and writes the resulting publications. Together they are the seam that never
 * existed between K3-A admission and K3-B publication.
 *
 * SELECTION. A candidate is eligible when its admitted version has no
 * publication yet. The anti-join against `knowledge_publications` is what makes
 * the pass idempotent: a candidate already published simply stops being
 * selected, so re-running is inert rather than duplicating. `publishKnowledgeVersion`
 * is separately idempotent on its derived publication id, so a crash between
 * selection and insert cannot double-publish either.
 *
 * PRODUCER IDENTITY IS READ, NOT INVENTED. `knowledge_publications` CHECKs
 * `reviewer_id <> producer_id`, which only means something if the producer is
 * the real one. A fabricated producer would satisfy the CHECK while destroying
 * the very separation it encodes.
 *
 * It comes from `knowledge_capsule_identity.lease_id`, NOT from
 * `knowledge_jobs.lease_holder_id`. The jobs column is a LIVE lease: it is
 * cleared when the job completes, so by the time a candidate is publishable its
 * producer has already gone null and every completed job would be unjoinable.
 * The capsule row is the durable provenance record of the run that actually
 * produced this statement, and it is also the semantically right answer — the
 * capsule is what proposed the version, not the job envelope around it.
 *
 * BOUNDED, AND HELD CANDIDATES COST NOTHING. The pass takes a limit and orders
 * by `recorded_at` so a large backlog drains deterministically across runs.
 * A held candidate is counted and skipped, never retried in a tight loop:
 * holding is a stable outcome awaiting a person, not a transient failure.
 *
 * NO NEW AUTHORITY LAW. Every gate that decides whether a publication is legal
 * — version admitted, required targets present, no composition cycle, governing
 * decision active, project identity consistent — already lives inside
 * `publishKnowledgeVersion`'s single statement. This module adds none of its
 * own; it supplies a candidate and records what that statement answered.
 *
 * ponytail: selection, producer lookup, and the publish call. This module does
 * not classify, resolve truth, reconcile freshness, or compile a capsule.
 */
import {
  dispositionForCandidate,
  reviewerActorFor,
  type BridgeDecision,
  type HeldReason,
} from './publication-bridge.js';
import { publishKnowledgeVersion } from './publication.js';

export const K3_BRIDGE_PERSISTENCE_CONTRACT = 'knowledge_publication_bridge_persistence/v1' as const;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export type BridgeRunSummary = {
  ok: true;
  examined: number;
  published: number;
  held: number;
  failed: number;
  /** Held candidates, so a caller can surface what is awaiting a person. */
  awaiting: readonly { knowledgeId: string; versionNo: number; reason: HeldReason }[];
};

export type BridgeRunFailure = {
  ok: false;
  error: 'invalid_bridge_input' | 'bridge_failed';
};

/**
 * Candidates whose admitted version has no publication yet.
 *
 * The join to `knowledge_records` supplies `knowledge_kind`, which grades the
 * publication tier; the join to `knowledge_capsule_identity` supplies the
 * durable producer. Both are inner joins on purpose: a candidate whose record
 * or capsule row is missing is a broken chain that must not be published on a
 * guessed identity.
 *
 * The capsule is matched on its full identity — project, job, operation, AND
 * capsule id — because the receipt names the exact capsule its version came
 * from. Matching on less could attribute a statement to a different run of the
 * same job.
 */
const SELECT_UNPUBLISHED_CANDIDATES_SQL = `
  SELECT r.knowledge_id,
         r.version_no,
         r.operation_id,
         r.job_id,
         r.classification,
         r.requires_review,
         r.review_kind,
         r.review_reason,
         r.governing_decision_ids,
         k.knowledge_kind,
         c.lease_id AS producer_id
    FROM knowledge_candidate_receipts r
    JOIN knowledge_records k ON k.knowledge_id = r.knowledge_id
    JOIN knowledge_capsule_identity c
      ON c.project_id = r.project_id
     AND c.job_id = r.job_id
     AND c.operation_id = r.operation_id
     AND c.capsule_id = r.capsule_id
   WHERE r.project_id = $1::uuid
     AND c.lease_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM knowledge_publications p
        WHERE p.knowledge_id = r.knowledge_id
          AND p.version_no = r.version_no
     )
   ORDER BY r.recorded_at ASC, r.knowledge_id ASC
   LIMIT $2::int
`;

function boundedLimit(value: unknown): number {
  const limit = typeof value === 'number' && Number.isSafeInteger(value) ? value : DEFAULT_LIMIT;
  return Math.max(1, Math.min(limit, MAX_LIMIT));
}

/**
 * Publish every eligible candidate the decision rules allow.
 *
 * `projectSlug` is passed alongside the UUID rather than derived because
 * `publishKnowledgeVersion` writes the E5 dependency edge into
 * `decision_dependency_edges`, whose `project_id` is TEXT and slug-keyed. The
 * two identifier spaces genuinely differ, and writing a UUID there would create
 * edges no E5 reader could find.
 */
export async function publishPendingCandidates(
  client: QueryClient,
  input: { projectId: string; projectSlug: string; limit?: number },
): Promise<BridgeRunSummary | BridgeRunFailure> {
  if (
    !input
    || typeof input.projectId !== 'string' || !UUID_RE.test(input.projectId)
    || typeof input.projectSlug !== 'string' || !SLUG_RE.test(input.projectSlug)
  ) return { ok: false, error: 'invalid_bridge_input' };

  const limit = boundedLimit(input.limit);

  let rows: any[];
  try {
    const selected = await client.query(SELECT_UNPUBLISHED_CANDIDATES_SQL, [input.projectId, limit]);
    rows = selected.rows ?? [];
  } catch {
    return { ok: false, error: 'bridge_failed' };
  }

  let published = 0;
  let held = 0;
  let failed = 0;
  const awaiting: { knowledgeId: string; versionNo: number; reason: HeldReason }[] = [];

  for (const row of rows) {
    const knowledgeId = String(row.knowledge_id);
    const versionNo = Number(row.version_no);

    const decision: BridgeDecision = dispositionForCandidate({
      classification: String(row.classification),
      requiresReview: row.requires_review === true,
      reviewKind: row.review_kind === null || row.review_kind === undefined
        ? null
        : String(row.review_kind),
      reviewReason: row.review_reason === null || row.review_reason === undefined
        ? null
        : String(row.review_reason),
      knowledgeKind: String(row.knowledge_kind),
      producerId: String(row.producer_id),
    });

    if (decision.disposition === 'awaiting_review') {
      held += 1;
      awaiting.push({ knowledgeId, versionNo, reason: decision.reason });
      continue;
    }

    // The governing decision is optional. Only the FIRST is carried: the
    // publication column holds one governing decision, and picking the first
    // recorded keeps the choice deterministic across reruns rather than
    // depending on array order at publish time.
    const governing = Array.isArray(row.governing_decision_ids) && row.governing_decision_ids.length > 0
      ? String(row.governing_decision_ids[0])
      : null;

    let outcome;
    try {
      outcome = await publishKnowledgeVersion(client, {
        projectId: input.projectId,
        knowledgeId,
        versionNo,
        tier: decision.tier,
        // Built by the decision module, not assembled here: the reviewer's
        // clearance and delegation must be the ones the authority gate was
        // proven against, not a second lookalike that could drift from it.
        reviewer: reviewerActorFor(decision),
        producerId: String(row.producer_id),
        governingDecisionId: governing,
        // Relations are not synthesised here. A typed relation is a claim about
        // composition that only the producer can make; inventing one would
        // fabricate structure the candidate never asserted.
        relations: [],
        batchId: `kbatch_bridge_${input.projectSlug}`,
        operationId: String(row.operation_id),
      }, input.projectSlug);
    } catch {
      failed += 1;
      continue;
    }

    if (outcome.ok) published += 1;
    else failed += 1;
  }

  return { ok: true, examined: rows.length, published, held, failed, awaiting };
}
