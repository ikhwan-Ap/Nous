// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Tests for the read-only K3 Knowledge Overview card on `/evidence` (US-22):
 *  - Decoder accepts valid ready & unavailable responses and rejects malformed ones
 *    without fabricating zero counts.
 *  - Candidate validation strips invalid IDs, unknown tiers/kinds/reasons, and
 *    ignores unexpected raw-text fields.
 *  - Component source is strictly read-only (no mutating HTTP methods or buttons,
 *    no raw error messages, no duplicate `<h1>`, resets on `activeProject` change,
 *    and uses only vendored MaterialSymbol icons).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodeKnowledgeOverview,
  describeUnavailableReason,
  formatHoldReason,
  formatReviewReason,
  holdReasonVariant,
  tierBadgeVariant,
} from './knowledge-overview-model';
import { DASH } from './evidence-model';
import { MATERIAL_SYMBOLS } from '../../components/shared/MaterialSymbol';

const CARD_SOURCE = readFileSync(join(import.meta.dirname, 'KnowledgeOverviewCard.tsx'), 'utf8');
const PAGE_SOURCE = readFileSync(join(import.meta.dirname, 'index.tsx'), 'utf8');

test('decodeKnowledgeOverview decodes a ready K3 payload with published counts and held candidates', () => {
  const view = decodeKnowledgeOverview({
    state: 'ready',
    contractVersion: 'knowledge_k3_overview/v1',
    projectSlug: 'nous',
    projectId: '00000000-0000-4000-8000-000000000001',
    publishedCount: 7,
    publishedByTier: { A: 2, B: 4, C: 1 },
    heldCount: 2,
    discussionRequiredCount: 1,
    limit: 50,
    truncated: false,
    heldCandidates: [
      {
        knowledgeId: 'know_0123456789abcdef0123456789abcdef',
        versionNo: 2,
        knowledgeKind: 'constraint',
        tier: 'B',
        classification: 'new_concept',
        reviewKind: 'discussion_required',
        reviewReason: 'normative_choice',
        holdReason: 'discussion_required',
        recordedAt: '2026-12-08T10:00:00.000Z',
        // Unexpected raw-text fields must be ignored.
        normalizedStatement: 'RAW_PROSE_MUST_NOT_PASS',
        displayLabel: 'RAW_LABEL_MUST_NOT_PASS',
      },
      {
        knowledgeId: 'know_fedcba9876543210fedcba9876543210',
        versionNo: 1,
        knowledgeKind: 'glossary_term',
        tier: 'A',
        classification: 'conflict_or_ambiguous',
        reviewKind: null,
        reviewReason: null,
        holdReason: 'conflict_or_ambiguous',
        recordedAt: null,
      },
    ],
  });

  assert.equal(view.state, 'ready');
  assert.equal(view.publishedCount, 7);
  assert.deepEqual(view.publishedByTier, { A: 2, B: 4, C: 1 });
  assert.equal(view.heldCount, 2);
  assert.equal(view.discussionRequiredCount, 1);
  assert.equal(view.truncated, false);
  assert.equal(view.heldCandidates.length, 2);

  const first = view.heldCandidates[0];
  assert.equal(first.versionLabel, 'v2');
  assert.equal(first.tier, 'B');
  assert.equal(first.tierVariant, 'warning');
  assert.equal(first.holdReasonLabel, 'Discussion required');
  assert.equal(first.reviewReasonLabel, 'Normative choice');
  assert.equal(JSON.stringify(view).includes('RAW_PROSE_MUST_NOT_PASS'), false);
  assert.equal(JSON.stringify(view).includes('RAW_LABEL_MUST_NOT_PASS'), false);

  const second = view.heldCandidates[1];
  assert.equal(second.holdReasonLabel, 'Conflict / ambiguous');
  assert.equal(second.holdReasonVariant, 'danger');
  assert.equal(second.reviewReasonLabel, null);
  assert.equal(second.recordedLabel, DASH);
});

test('decodeKnowledgeOverview drops malformed candidate rows and flags truncation when heldCount exceeds rows', () => {
  const view = decodeKnowledgeOverview({
    state: 'ready',
    projectSlug: 'nous',
    publishedCount: 0,
    publishedByTier: { A: 0, B: 0, C: 0 },
    heldCount: 3,
    discussionRequiredCount: 2,
    limit: 50,
    truncated: false,
    heldCandidates: [
      {
        knowledgeId: 'not-a-valid-know-id',
        versionNo: 1,
        knowledgeKind: 'constraint',
        tier: 'B',
        holdReason: 'discussion_required',
      },
      {
        knowledgeId: 'know_11111111111111111111111111111111',
        versionNo: 1,
        knowledgeKind: 'constraint',
        tier: 'Z',
        holdReason: 'discussion_required',
      },
      {
        knowledgeId: 'know_22222222222222222222222222222222',
        versionNo: 1,
        knowledgeKind: 'constraint',
        tier: 'B',
        holdReason: 'discussion_required',
        reviewReason: 'unlisted_raw_text',
      },
    ],
  });

  assert.equal(view.state, 'ready');
  assert.equal(view.heldCandidates.length, 1);
  assert.equal(view.heldCandidates[0].reviewReasonLabel, null);
  assert.equal(view.truncated, true);
});

test('decodeKnowledgeOverview treats unavailable, empty {}, and malformed payloads honestly without fake zeros', () => {
  const dbDown = decodeKnowledgeOverview({
    state: 'unavailable',
    reason: 'database_unavailable',
    publishedCount: null,
  });
  assert.equal(dbDown.state, 'unavailable');
  assert.equal(dbDown.reason, 'database_unavailable');
  assert.match(dbDown.message, /PostgreSQL/i);

  for (const bad of [null, undefined, {}, [], { state: 'ready' }, { state: 'ready', projectSlug: 'nous', publishedCount: -1 }]) {
    const decoded = decodeKnowledgeOverview(bad);
    assert.equal(decoded.state, 'unavailable', `malformed payload ${JSON.stringify(bad)} must decode as unavailable`);
  }
});

test('formatters map closed tiers, hold reasons, and unavailable codes cleanly', () => {
  assert.equal(tierBadgeVariant('A'), 'info');
  assert.equal(tierBadgeVariant('B'), 'warning');
  assert.equal(tierBadgeVariant('C'), 'danger');
  assert.equal(tierBadgeVariant('other'), 'neutral');

  assert.equal(holdReasonVariant('discussion_required'), 'warning');
  assert.equal(holdReasonVariant('conflict_or_ambiguous'), 'danger');
  assert.equal(holdReasonVariant('tier_c_human_required'), 'danger');
  assert.equal(holdReasonVariant('unknown'), 'neutral');

  assert.equal(formatHoldReason('discussion_required'), 'Discussion required');
  assert.equal(formatReviewReason('high_impact'), 'High impact');
  assert.equal(formatReviewReason('freeform prose'), null);
  assert.match(describeUnavailableReason('unbound_session'), /session/i);
  assert.match(describeUnavailableReason('never_seen_code'), /not currently available/i);
});

test('KnowledgeOverviewCard is strictly read-only, project-scoped, and wired into /evidence', () => {
  assert.match(PAGE_SOURCE, /KnowledgeOverviewCard/, '/evidence page must render KnowledgeOverviewCard');
  assert.match(CARD_SOURCE, /withProjectSlug\('\/api\/knowledge\/overview',\s*activeProject\)/);
  assert.match(CARD_SOURCE, /useEffect\(\(\)\s*=>\s*\{[^}]*setState\(\{\s*status:\s*'loading'\s*\}\);[^}]*\},\s*\[activeProject\]\);/);

  // Zero mutation methods or review/approval actions.
  assert.doesNotMatch(CARD_SOURCE, /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/);
  assert.doesNotMatch(CARD_SOURCE, />\s*(?:Publish|Approve|Ratify|Reject|Promote|Delete|Archive)\s*</i);

  // Zero raw error leakage, zero duplicate <h1>, zero PASS claims.
  assert.doesNotMatch(CARD_SOURCE, /err\.message|error\.message/);
  assert.match(CARD_SOURCE, /describeApiFailure/);
  assert.equal((CARD_SOURCE.match(/<h1[\s>]/g) ?? []).length, 0);
  assert.doesNotMatch(CARD_SOURCE, /\bPASS\b/);

  // All MaterialSymbol icon names used in the card must exist in the vendored set.
  const icons = [...CARD_SOURCE.matchAll(/<MaterialSymbol[\s\S]*?name="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(icons.length > 0);
  const vendored = Object.keys(MATERIAL_SYMBOLS);
  for (const icon of icons) {
    assert.ok(vendored.includes(icon), `icon "${icon}" must be vendored in MATERIAL_SYMBOLS`);
  }
});
