// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Pure view model for the read-only K3 Knowledge Overview card on `/evidence`.
 *
 * Mirrors `evidence-model.ts` honesty rules:
 *  - Unavailable or malformed responses never collapse into fake zero counts.
 *  - Every candidate field is validated against closed K3 shapes so raw prose,
 *    paths, or unexpected keys cannot render even if an upstream payload drifts.
 *  - No approval, ratification, publication, or PASS vocabulary is introduced.
 */

import type { SolidBadgeVariant } from '@/components/shared/SolidBadge';
import { DASH, formatDate, shortId } from './evidence-model';

const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const TIERS = new Set(['A', 'B', 'C'] as const);

const HOLD_REASON_LABELS: Record<string, string> = {
  discussion_required: 'Discussion required',
  conflict_or_ambiguous: 'Conflict / ambiguous',
  tier_c_human_required: 'Tier C human required',
  unknown_classification: 'Unknown classification',
  malformed_candidate: 'Malformed candidate',
};

const REVIEW_REASON_LABELS: Record<string, string> = {
  ambiguous_meaning: 'Ambiguous meaning',
  conflicting_evidence: 'Conflicting evidence',
  insufficient_context: 'Insufficient context',
  normative_choice: 'Normative choice',
  high_impact: 'High impact',
};

const UNAVAILABLE_REASON_MESSAGES: Record<string, string> = {
  project_identity_unmapped: 'Project identity is not mapped in the lifecycle database.',
  database_unavailable: 'PostgreSQL is not connected for this session.',
  knowledge_schema_unavailable: 'K3 knowledge tables are not initialized in this database.',
  knowledge_overview_unconfigured: 'K3 knowledge overview reader is not configured on this server.',
  knowledge_overview_read_failed: 'K3 knowledge overview could not be read from the database.',
  unbound_session: 'An active session binding is required to read project knowledge state.',
  invalid_project_slug: 'Invalid project identifier.',
  unknown_project: 'Project is not registered on this server.',
  active_project_mismatch: 'Knowledge overview is locked to the active project.',
};

export type KnowledgeTier = 'A' | 'B' | 'C';

export interface HeldCandidateCardRow {
  knowledgeId: string;
  shortId: string;
  versionLabel: string;
  knowledgeKind: string;
  tier: KnowledgeTier;
  tierVariant: SolidBadgeVariant;
  holdReason: string;
  holdReasonLabel: string;
  holdReasonVariant: SolidBadgeVariant;
  reviewReasonLabel: string | null;
  recordedLabel: string;
}

export interface KnowledgeOverviewReadyView {
  state: 'ready';
  projectSlug: string;
  publishedCount: number;
  publishedByTier: { A: number; B: number; C: number };
  heldCount: number;
  discussionRequiredCount: number;
  heldCandidates: HeldCandidateCardRow[];
  limit: number;
  truncated: boolean;
}

export interface KnowledgeOverviewUnavailableView {
  state: 'unavailable';
  reason: string;
  message: string;
}

export type KnowledgeOverviewView =
  | KnowledgeOverviewReadyView
  | KnowledgeOverviewUnavailableView;

function nonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function tierBadgeVariant(tier: string): SolidBadgeVariant {
  if (tier === 'C') return 'danger';
  if (tier === 'B') return 'warning';
  if (tier === 'A') return 'info';
  return 'neutral';
}

export function holdReasonVariant(reason: string): SolidBadgeVariant {
  if (reason === 'conflict_or_ambiguous' || reason === 'tier_c_human_required') return 'danger';
  if (reason === 'discussion_required') return 'warning';
  return 'neutral';
}

export function formatHoldReason(reason: string): string {
  return HOLD_REASON_LABELS[reason] ?? 'Held for review';
}

export function formatReviewReason(reason: string | null | undefined): string | null {
  if (typeof reason !== 'string') return null;
  return REVIEW_REASON_LABELS[reason] ?? null;
}

export function describeUnavailableReason(reason: string | null | undefined): string {
  if (typeof reason === 'string' && reason in UNAVAILABLE_REASON_MESSAGES) {
    return UNAVAILABLE_REASON_MESSAGES[reason];
  }
  return 'K3 knowledge overview is not currently available.';
}

function decodeHeldCandidate(raw: unknown): HeldCandidateCardRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.knowledgeId !== 'string' || !KNOWLEDGE_ID_RE.test(item.knowledgeId)) return null;
  const versionNo = nonNegInt(item.versionNo);
  if (versionNo === null || versionNo < 1 || versionNo > 10_000) return null;
  if (typeof item.tier !== 'string' || !TIERS.has(item.tier as KnowledgeTier)) return null;
  if (typeof item.knowledgeKind !== 'string' || !/^[a-z][a-z0-9_]{0,48}$/.test(item.knowledgeKind)) {
    return null;
  }
  if (typeof item.holdReason !== 'string' || !(item.holdReason in HOLD_REASON_LABELS)) return null;

  const reviewReasonLabel = formatReviewReason(
    typeof item.reviewReason === 'string' ? item.reviewReason : null,
  );
  const recordedLabel = typeof item.recordedAt === 'string' ? formatDate(item.recordedAt) : DASH;

  return {
    knowledgeId: item.knowledgeId,
    shortId: shortId(item.knowledgeId, 16),
    versionLabel: `v${versionNo}`,
    knowledgeKind: item.knowledgeKind,
    tier: item.tier as KnowledgeTier,
    tierVariant: tierBadgeVariant(item.tier),
    holdReason: item.holdReason,
    holdReasonLabel: formatHoldReason(item.holdReason),
    holdReasonVariant: holdReasonVariant(item.holdReason),
    reviewReasonLabel,
    recordedLabel,
  };
}

/**
 * Decode an API response from `GET /api/knowledge/overview` into a safe view.
 * Malformed or empty payloads collapse defensively to `unavailable` rather than
 * fabricating zero counts or throwing inside React render.
 */
export function decodeKnowledgeOverview(raw: unknown): KnowledgeOverviewView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      state: 'unavailable',
      reason: 'invalid_payload',
      message: describeUnavailableReason('invalid_payload'),
    };
  }
  const data = raw as Record<string, unknown>;
  if (data.state === 'unavailable') {
    const reason = typeof data.reason === 'string' ? data.reason : 'unknown';
    return {
      state: 'unavailable',
      reason,
      message: describeUnavailableReason(reason),
    };
  }
  if (data.state !== 'ready' || typeof data.projectSlug !== 'string') {
    return {
      state: 'unavailable',
      reason: 'invalid_payload',
      message: describeUnavailableReason('invalid_payload'),
    };
  }

  const publishedCount = nonNegInt(data.publishedCount);
  const heldCount = nonNegInt(data.heldCount);
  const discussionRequiredCount = nonNegInt(data.discussionRequiredCount);
  const limit = nonNegInt(data.limit);
  const tiersRaw = data.publishedByTier;
  if (
    publishedCount === null
    || heldCount === null
    || discussionRequiredCount === null
    || limit === null
    || !tiersRaw
    || typeof tiersRaw !== 'object'
    || Array.isArray(tiersRaw)
    || !Array.isArray(data.heldCandidates)
  ) {
    return {
      state: 'unavailable',
      reason: 'invalid_payload',
      message: describeUnavailableReason('invalid_payload'),
    };
  }

  const tiers = tiersRaw as Record<string, unknown>;
  const tierA = nonNegInt(tiers.A);
  const tierB = nonNegInt(tiers.B);
  const tierC = nonNegInt(tiers.C);
  if (tierA === null || tierB === null || tierC === null) {
    return {
      state: 'unavailable',
      reason: 'invalid_payload',
      message: describeUnavailableReason('invalid_payload'),
    };
  }

  const heldCandidates = data.heldCandidates
    .map(decodeHeldCandidate)
    .filter((row): row is HeldCandidateCardRow => row !== null);

  return {
    state: 'ready',
    projectSlug: data.projectSlug,
    publishedCount,
    publishedByTier: { A: tierA, B: tierB, C: tierC },
    heldCount,
    discussionRequiredCount,
    heldCandidates,
    limit,
    truncated: data.truncated === true || heldCount > heldCandidates.length,
  };
}
