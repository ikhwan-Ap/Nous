// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Bounded read-only K3 knowledge overview reader (US-22).
 *
 * Exposes project-scoped publication counts (by tier) plus held candidates
 * awaiting human review (e.g. `discussion_required` / `conflict_or_ambiguous`),
 * strictly metadata-only:
 *   - NEVER selects statement text (`normalized_statement`), display labels
 *     (`display_label`), lookup keys (`normalized_local_key`), paths, or secrets.
 *   - Validates every returned field against closed K3 vocabularies before
 *     emitting it, so even a malformed row cannot smuggle raw prose.
 *   - Derives hold disposition from `publication-bridge.ts` (`dispositionForCandidate`)
 *     so this read surface shares the single K3 hold law.
 */
import { withNousEventClient } from '../events/store.js';
import type { DecisionTier } from '../lifecycle/decision-authority.js';
import {
  resolveRegisteredLifecycleProjectId,
  type ProjectIdentityEnv,
} from '../lifecycle/project-identity.js';
import { ADMISSION_CLASSES, type AdmissionClass } from './admission-types.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind } from './contracts.js';
import { dispositionForCandidate, type HeldReason } from './publication-bridge.js';
import {
  REVIEW_REQUEST_KINDS,
  REVIEW_REQUEST_REASONS,
  type ReviewRequestKind,
  type ReviewRequestReason,
} from './result-validation.js';

export const K3_OVERVIEW_CONTRACT_VERSION = 'knowledge_k3_overview/v1' as const;
export const K3_OVERVIEW_HELD_LIMIT = 50;

const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const KNOWLEDGE_KIND_SET = new Set<string>(KNOWLEDGE_KINDS);
const ADMISSION_CLASS_SET = new Set<string>(ADMISSION_CLASSES);
const REVIEW_KIND_SET = new Set<string>(REVIEW_REQUEST_KINDS);
const REVIEW_REASON_SET = new Set<string>(REVIEW_REQUEST_REASONS);

/** Same meaning-bearing knowledge kinds that grade to Tier B in publication-bridge.ts. */
const MEANING_BEARING_KINDS: ReadonlySet<string> = new Set([
  'architecture_driver',
  'constraint',
  'requirement',
  'acceptance_obligation',
  'workflow_rule',
  'risk',
  'capability',
]);

export type PublishedTierCounts = {
  A: number;
  B: number;
  C: number;
};

export type HeldKnowledgeCandidate = {
  knowledgeId: string;
  versionNo: number;
  knowledgeKind: KnowledgeKind;
  tier: DecisionTier;
  classification: AdmissionClass;
  reviewKind: ReviewRequestKind | null;
  reviewReason: ReviewRequestReason | null;
  holdReason: HeldReason;
  recordedAt: string | null;
};

export type KnowledgeK3OverviewUnavailableReason =
  | 'project_identity_unmapped'
  | 'database_unavailable'
  | 'knowledge_schema_unavailable'
  | 'knowledge_overview_read_failed';

export type KnowledgeK3OverviewResult =
  | {
      state: 'ready';
      contractVersion: typeof K3_OVERVIEW_CONTRACT_VERSION;
      projectSlug: string;
      projectId: string;
      publishedCount: number;
      publishedByTier: PublishedTierCounts;
      heldCount: number;
      discussionRequiredCount: number;
      heldCandidates: HeldKnowledgeCandidate[];
      limit: number;
      truncated: boolean;
    }
  | {
      state: 'unavailable';
      contractVersion: typeof K3_OVERVIEW_CONTRACT_VERSION;
      reason: KnowledgeK3OverviewUnavailableReason;
      publishedCount: null;
      publishedByTier: null;
      heldCount: null;
      discussionRequiredCount: null;
      heldCandidates: [];
      limit: number;
      truncated: false;
    };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type ReadKnowledgeK3OverviewDeps = {
  databaseUrl?: string;
  client?: QueryClient;
  resolveProjectId?: (slug: string) => string | null;
  env?: ProjectIdentityEnv;
};

export type RawHeldCandidateRow = {
  knowledge_id: unknown;
  version_no: unknown;
  knowledge_kind: unknown;
  classification: unknown;
  requires_review: unknown;
  review_kind: unknown;
  review_reason: unknown;
  recorded_at?: unknown;
};

const SELECT_PUBLISHED_BY_TIER_SQL = `
  SELECT tier, COUNT(*)::int AS cnt
    FROM (
      SELECT DISTINCT ON (knowledge_id) knowledge_id, tier
        FROM knowledge_publications
       WHERE project_id = $1::uuid
       ORDER BY knowledge_id ASC, version_no DESC, published_at DESC
    ) latest
   GROUP BY tier
`;

const HELD_VERSIONS_CTE = `
  WITH held_versions AS (
    SELECT DISTINCT ON (r.knowledge_id, r.version_no)
           r.knowledge_id,
           r.version_no,
           r.classification,
           r.requires_review,
           r.review_kind,
           r.review_reason,
           r.recorded_at,
           k.knowledge_kind
      FROM knowledge_candidate_receipts r
      JOIN knowledge_records k
        ON k.knowledge_id = r.knowledge_id
       AND k.project_id = r.project_id
     WHERE r.project_id = $1::uuid
       AND NOT EXISTS (
         SELECT 1 FROM knowledge_publications p
          WHERE p.project_id = r.project_id
            AND p.knowledge_id = r.knowledge_id
            AND p.version_no = r.version_no
       )
       AND (
         r.classification = 'conflict_or_ambiguous'
         OR r.review_kind = 'discussion_required'
         OR (
           r.requires_review = true
           AND r.review_kind IS NOT NULL
           AND r.review_kind NOT IN ('approval_requested', 'review_required')
         )
       )
     ORDER BY r.knowledge_id ASC, r.version_no DESC, r.recorded_at DESC
  )
`;

const SELECT_HELD_COUNTS_SQL = `
  ${HELD_VERSIONS_CTE}
  SELECT COUNT(*)::int AS held_count,
         COUNT(*) FILTER (WHERE review_kind = 'discussion_required')::int AS discussion_required_count
    FROM held_versions
`;

const SELECT_HELD_CANDIDATES_SQL = `
  ${HELD_VERSIONS_CTE}
  SELECT knowledge_id,
         version_no,
         knowledge_kind,
         classification,
         requires_review,
         review_kind,
         review_reason,
         recorded_at
    FROM held_versions
   ORDER BY recorded_at DESC, knowledge_id ASC, version_no DESC
   LIMIT $2::int
`;

function unavailable(reason: KnowledgeK3OverviewUnavailableReason): KnowledgeK3OverviewResult {
  return {
    state: 'unavailable',
    contractVersion: K3_OVERVIEW_CONTRACT_VERSION,
    reason,
    publishedCount: null,
    publishedByTier: null,
    heldCount: null,
    discussionRequiredCount: null,
    heldCandidates: [],
    limit: K3_OVERVIEW_HELD_LIMIT,
    truncated: false,
  };
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function nonNegInt(value: unknown): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

function isMissingRelationError(err: unknown): boolean {
  if (err && typeof err === 'object' && (err as { code?: unknown }).code === '42P01') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /relation ".+" does not exist/i.test(msg);
}

/**
 * Pure closed-vocabulary sanitizer for one held candidate row.
 * Returns `null` for any row whose fields fall outside the closed K3 schemas
 * or whose bridge disposition is not `awaiting_review`.
 */
export function sanitizeHeldCandidateRow(row: RawHeldCandidateRow): HeldKnowledgeCandidate | null {
  if (typeof row.knowledge_id !== 'string' || !KNOWLEDGE_ID_RE.test(row.knowledge_id)) {
    return null;
  }
  const versionNo = Number(row.version_no);
  if (!Number.isSafeInteger(versionNo) || versionNo < 1 || versionNo > 10_000) {
    return null;
  }
  if (typeof row.knowledge_kind !== 'string' || !KNOWLEDGE_KIND_SET.has(row.knowledge_kind)) {
    return null;
  }
  if (typeof row.classification !== 'string' || !ADMISSION_CLASS_SET.has(row.classification)) {
    return null;
  }

  const requiresReview = row.requires_review === true;
  const reviewKind: ReviewRequestKind | null =
    typeof row.review_kind === 'string' && REVIEW_KIND_SET.has(row.review_kind)
      ? (row.review_kind as ReviewRequestKind)
      : null;
  const reviewReason: ReviewRequestReason | null =
    typeof row.review_reason === 'string' && REVIEW_REASON_SET.has(row.review_reason)
      ? (row.review_reason as ReviewRequestReason)
      : null;

  const decision = dispositionForCandidate({
    classification: row.classification,
    requiresReview,
    reviewKind,
    reviewReason,
    knowledgeKind: row.knowledge_kind,
    producerId: 'k3-overview-reader',
  });
  if (decision.disposition !== 'awaiting_review') {
    return null;
  }

  const tier: DecisionTier =
    MEANING_BEARING_KINDS.has(row.knowledge_kind) || requiresReview ? 'B' : 'A';

  return {
    knowledgeId: row.knowledge_id,
    versionNo,
    knowledgeKind: row.knowledge_kind as KnowledgeKind,
    tier,
    classification: row.classification as AdmissionClass,
    reviewKind,
    reviewReason,
    holdReason: decision.reason,
    recordedAt: toIso(row.recorded_at),
  };
}

/**
 * Pure projection helper from raw SQL query rows to the bounded K3 overview.
 * Exported for deterministic unit testing without PostgreSQL.
 */
export function buildKnowledgeK3Overview(input: {
  projectSlug: string;
  projectId: string;
  publishedTierRows: readonly { tier?: unknown; cnt?: unknown }[];
  heldCountRow?: { held_count?: unknown; discussion_required_count?: unknown } | null;
  heldRows: readonly RawHeldCandidateRow[];
  limit?: number;
}): KnowledgeK3OverviewResult {
  const limit = Math.max(
    1,
    Math.min(
      K3_OVERVIEW_HELD_LIMIT,
      typeof input.limit === 'number' && Number.isSafeInteger(input.limit)
        ? input.limit
        : K3_OVERVIEW_HELD_LIMIT,
    ),
  );

  const publishedByTier: PublishedTierCounts = { A: 0, B: 0, C: 0 };
  for (const row of input.publishedTierRows) {
    const count = nonNegInt(row.cnt);
    if (row.tier === 'A') publishedByTier.A += count;
    else if (row.tier === 'B') publishedByTier.B += count;
    else if (row.tier === 'C') publishedByTier.C += count;
  }
  const publishedCount = publishedByTier.A + publishedByTier.B + publishedByTier.C;

  const heldCandidates: HeldKnowledgeCandidate[] = [];
  for (const row of input.heldRows) {
    if (heldCandidates.length >= limit) break;
    const clean = sanitizeHeldCandidateRow(row);
    if (clean) heldCandidates.push(clean);
  }

  const rawHeldCount = nonNegInt(input.heldCountRow?.held_count);
  const rawDiscussionCount = nonNegInt(input.heldCountRow?.discussion_required_count);
  const heldCount = Math.max(rawHeldCount, heldCandidates.length);
  const discussionRequiredCount = Math.min(
    heldCount,
    Math.max(
      rawDiscussionCount,
      heldCandidates.filter((c) => c.reviewKind === 'discussion_required').length,
    ),
  );

  return {
    state: 'ready',
    contractVersion: K3_OVERVIEW_CONTRACT_VERSION,
    projectSlug: input.projectSlug,
    projectId: input.projectId,
    publishedCount,
    publishedByTier,
    heldCount,
    discussionRequiredCount,
    heldCandidates,
    limit,
    truncated: heldCount > heldCandidates.length,
  };
}

async function queryOverviewWithClient(
  client: QueryClient,
  projectSlug: string,
  deps: ReadKnowledgeK3OverviewDeps,
): Promise<KnowledgeK3OverviewResult> {
  const projectId = deps.resolveProjectId
    ? deps.resolveProjectId(projectSlug)
    : await resolveRegisteredLifecycleProjectId(projectSlug, client, deps.env ?? process.env);

  if (!projectId) {
    return unavailable('project_identity_unmapped');
  }

  try {
    const [tierRes, heldCountRes, heldRowsRes] = await Promise.all([
      client.query(SELECT_PUBLISHED_BY_TIER_SQL, [projectId]),
      client.query(SELECT_HELD_COUNTS_SQL, [projectId]),
      client.query(SELECT_HELD_CANDIDATES_SQL, [projectId, K3_OVERVIEW_HELD_LIMIT]),
    ]);

    return buildKnowledgeK3Overview({
      projectSlug,
      projectId,
      publishedTierRows: tierRes.rows ?? [],
      heldCountRow: heldCountRes.rows?.[0] ?? null,
      heldRows: (heldRowsRes.rows ?? []) as RawHeldCandidateRow[],
      limit: K3_OVERVIEW_HELD_LIMIT,
    });
  } catch (err) {
    if (isMissingRelationError(err)) {
      return unavailable('knowledge_schema_unavailable');
    }
    return unavailable('knowledge_overview_read_failed');
  }
}

export async function readKnowledgeK3Overview(
  input: { projectSlug: string },
  deps: ReadKnowledgeK3OverviewDeps = {},
): Promise<KnowledgeK3OverviewResult> {
  if (deps.resolveProjectId) {
    const injected = deps.resolveProjectId(input.projectSlug);
    if (!injected) {
      return unavailable('project_identity_unmapped');
    }
  }

  if (deps.client) {
    return queryOverviewWithClient(deps.client, input.projectSlug, deps);
  }

  const outcome = await withNousEventClient(
    (client) => queryOverviewWithClient(client, input.projectSlug, deps),
    deps.databaseUrl,
  );
  if (!outcome.ok) {
    return unavailable('database_unavailable');
  }
  return outcome.value;
}
