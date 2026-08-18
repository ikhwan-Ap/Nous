import test from 'node:test';
import assert from 'node:assert/strict';
import { detectChallenge, detectAntiRepeatHints, critique, mapCriticVerdict, generateFinalVerdict } from '../composer/critic.js';
import type { SearchHit } from '../search/search.js';

test('detectChallenge picks up yakin', () => {
  assert.equal(detectChallenge('yakin gak perlu code change?'), 'are_you_sure');
});

test('detectChallenge picks up kok begitu', () => {
  assert.equal(detectChallenge('kok begitu?'), 'why_so');
});

test('detectChallenge picks up setau saya', () => {
  assert.equal(detectChallenge('setau saya beda'), 'i_thought');
});

test('detectChallenge returns null for normal question', () => {
  assert.equal(detectChallenge('tolong audit laundry'), null);
});

test('anti-repeat hints catches already done phrasing', () => {
  const hints = detectAntiRepeatHints('Pekerjaan ini sudah selesai pada sprint lalu');
  assert.ok(hints.length > 0);
});

test('critic verdict usable when evidence present and high confidence', () => {
  const result = critique({
    question: 'review laundry',
    answer: 'Laundry status DOC_STALE C-010, code 7 statuses verified',
    hits: [
      // Snippets are non-empty because real search always emits content (empty files are skipped).
      { path: 'projects/my-monorepo/business_flow_briefs/laundry-flow.md', trust: 'curated', snippet: 'Laundry flow status DOC_STALE untuk C-010; 7 statuses di code sudah verified.', score: 30, size: 1000 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status laundry.', score: 20, size: 500 },
    ],
    iterations: 1,
    baseConfidence: 75,
  });
  assert.equal(result.verdict, 'usable');
  assert.ok(result.evidenceOk);
  assert.ok(result.authorityOk);
});

// Shared fixture: 5 trusted (curated/governance) + 5 reference hits about cashier RBAC.
const RBAC_QUESTION = 'apa permission role cashier di rbac smartpos';
const RBAC_HITS: SearchHit[] = [
  { path: 'projects/smartpos/business_flow_briefs/rbac.md', trust: 'curated', snippet: 'Role cashier: membuat transaksi penjualan, melihat laporan shift sendiri, void sebelum struk dicetak.', score: 40, size: 900 },
  { path: 'projects/smartpos/business_flow_briefs/roles.md', trust: 'curated', snippet: 'Daftar role aktif: owner, admin, supervisor, cashier.', score: 35, size: 800 },
  { path: 'projects/smartpos/business_flow_briefs/pos-flow.md', trust: 'curated', snippet: 'Alur POS: kasir memilih item, menerapkan diskon dalam batas, menyelesaikan pembayaran tunai.', score: 30, size: 700 },
  { path: 'nous-mapping/mapping/AUTHORITY_ORDER.md', trust: 'governance', snippet: 'Authority order: FINAL_DECISIONS lalu CONFLICT_MATRIX lalu business flow briefs.', score: 28, size: 600 },
  { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Konflik permission diselesaikan mengikuti matrix ini.', score: 25, size: 500 },
  { path: 'docs/multi-tenant.md', trust: 'reference', snippet: 'Setiap tenant memiliki data terpisah.', score: 12, size: 400 },
  { path: 'docs/glossary.md', trust: 'reference', snippet: 'Istilah: shift, struk, void, diskon.', score: 11, size: 300 },
  { path: 'docs/onboarding.md', trust: 'reference', snippet: 'Panduan onboarding kasir baru.', score: 10, size: 300 },
  { path: 'docs/faq.md', trust: 'reference', snippet: 'Pertanyaan umum seputar transaksi penjualan.', score: 9, size: 300 },
  { path: 'docs/changelog.md', trust: 'reference', snippet: 'Perubahan terakhir pada modul penjualan.', score: 8, size: 300 },
];

test('critic refuses usable for a fabricated answer its hits do not attest', () => {
  const result = critique({
    question: RBAC_QUESTION,
    answer: 'Cashier may delete every tenant and bypass all approval',
    hits: RBAC_HITS,
    iterations: 1,
    baseConfidence: 75,
  });
  assert.notEqual(result.verdict, 'usable');
  assert.equal(result.groundedOk, false);
});

test('critic still reaches usable when the answer is attested by the same hits', () => {
  const result = critique({
    question: RBAC_QUESTION,
    answer: 'Role cashier boleh membuat transaksi penjualan, melihat laporan shift sendiri, dan melakukan void sebelum struk dicetak. Diskon dibatasi sesuai alur POS.',
    hits: RBAC_HITS,
    iterations: 1,
    baseConfidence: 75,
  });
  assert.equal(result.verdict, 'usable');
  assert.equal(result.groundedOk, true);
});

test('critic verdict discuss_further when no evidence', () => {
  const result = critique({
    question: 'unknown topic',
    answer: 'Tidak cukup informasi',
    hits: [],
    iterations: 3,
    baseConfidence: 10,
  });
  assert.equal(result.verdict, 'discuss_further');
  assert.equal(result.evidenceOk, false);
});

// --- Authority / non-authoritative PASS regression ---
// A deterministic, lexical critic can confirm a trusted source EXISTS and that
// the answer TALKS ABOUT the retrieved terms (groundingCoverage), but it can
// never prove the answer is ENTAILED by that source. Therefore `usable` must
// never read as acceptance-authoritative PASS. The report must say so, and the
// verdict→PASS mapper must never return PASS on a contradicted report.
test('usable verdict is never acceptance-authoritative (no PASS from lexical evidence alone)', () => {
  const result = critique({
    question: 'review laundry',
    answer: 'Laundry flow status DOC_STALE untuk C-010; 7 statuses di code sudah verified.',
    hits: [
      { path: 'projects/my-monorepo/business_flow_briefs/laundry-flow.md', trust: 'curated', snippet: 'Laundry flow status DOC_STALE untuk C-010; 7 statuses di code sudah verified.', score: 30, size: 1000 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status laundry.', score: 20, size: 500 },
    ],
    iterations: 1,
    baseConfidence: 75,
  });
  assert.equal(result.verdict, 'usable');
  assert.equal(result.authoritative, false, 'deterministic critic must never emit authoritative PASS');
});

// --- Negation-flip regression ---
// Answer negates an entity that a trusted source affirms. Fixture engineered so
// evidenceOk+authorityOk+groundedOk are all true and confidence >= 70 — i.e. the
// current lexical critic marks it `usable` (→ PASS). The fix must detect the
// provable contradiction and cap the verdict below usable.
test('negation-flipped answer contradicts trusted evidence: flagged, not usable', () => {
  const result = critique({
    question: 'apakah role asisten owner ada di rbac',
    answer: 'Tidak. Role asisten owner tidak ada di RBAC.',
    hits: [
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Role asisten owner aktif: tenant_assistant (ScopeRole OWNER). Matrix konflik role laundry status.', score: 40, size: 800 },
    ],
    iterations: 1,
    baseConfidence: 80,
  });
  assert.equal(result.evidenceOk, true);
  assert.equal(result.authorityOk, true);
  assert.equal(result.groundedOk, true);
  assert.equal(result.contradictionDetected, true, 'negation flip must be detected');
  assert.notEqual(result.verdict, 'usable', 'contradicted answer must not be usable');
  assert.ok(result.confidence < 70, 'contradicted answer must stay below authoritative confidence threshold');
});

// --- Numeric mismatch regression ---
// Same engineering: all lexical gates pass, only the number differs.
test('numeric mismatch between answer and trusted snippet: flagged, not usable', () => {
  const result = critique({
    question: 'berapa status laundry',
    answer: 'Laundry memiliki 3 status.',
    hits: [
      { path: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md', trust: 'curated', snippet: 'Laundry uses ServiceOrder with 7 statuses.', score: 35, size: 500 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status laundry: 7 statuses divergen code vs docs.', score: 25, size: 400 },
    ],
    iterations: 1,
    baseConfidence: 80,
  });
  assert.equal(result.evidenceOk, true);
  assert.equal(result.authorityOk, true);
  assert.equal(result.contradictionDetected, true, 'numeric mismatch must be detected');
  assert.notEqual(result.verdict, 'usable');
});

// --- No false positives on a genuinely supported answer ---
test('answer supported by trusted snippet is not flagged as contradiction', () => {
  const result = critique({
    question: 'berapa status laundry',
    answer: 'Laundry memiliki 7 status.',
    hits: [
      { path: 'projects/my-monorepo/md_validation/clean_summaries/operations-clean-summary.md', trust: 'curated', snippet: 'Laundry uses ServiceOrder with 7 statuses.', score: 35, size: 500 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status laundry: 7 statuses divergen code vs docs.', score: 25, size: 400 },
    ],
    iterations: 1,
    baseConfidence: 80,
  });
  assert.equal(result.contradictionDetected, false);
  assert.equal(result.verdict, 'usable', 'supported answer must remain usable');
});

// --- Verdict→PASS mapping must be fail-closed on contradiction ---
// The answer_guard contract (AGENTS.md) forbids a `usable`/`PASS` critic result
// from closing acceptance when grounded only in lexical evidence. Synthetic
// reports isolate the mapper contract from critique()'s detection thresholds.
const BASE_REPORT = {
  verdict: 'usable' as const,
  evidenceOk: true,
  authorityOk: true,
  groundedOk: true,
  conflicts: [],
  notes: [],
  confidence: 80,
  authoritative: false,
  contradictionDetected: false,
};

test('mapCriticVerdict: lexical usable is advisory review, never PASS', () => {
  assert.equal(mapCriticVerdict(BASE_REPORT), 'NEEDS_PM_REVIEW', 'clean usable report must map to advisory NEEDS_PM_REVIEW, not PASS');
  assert.equal(mapCriticVerdict({ ...BASE_REPORT, contradictionDetected: true }), 'NEEDS_PM_REVIEW', 'contradicted report must never map to PASS');
  // String mode: usable can never claim acceptance-authoritative PASS.
  assert.equal(mapCriticVerdict('usable'), 'NEEDS_PM_REVIEW');
  assert.equal(mapCriticVerdict('needs_review'), 'NEEDS_PM_REVIEW');
  assert.equal(mapCriticVerdict('discuss_further'), 'FAIL');
  assert.notEqual(mapCriticVerdict('usable'), 'PASS');
  assert.notEqual(mapCriticVerdict('needs_review'), 'PASS');
});

test('generateFinalVerdict: usable critic report is advisory-only, never PASS', () => {
  const final = generateFinalVerdict(BASE_REPORT, [{ overall: 'PASS' }]);
  assert.equal(final.verdict, 'NEEDS_PM_REVIEW', 'lexical usable must not yield PASS');
  assert.match(final.recommendation, /advis/i, 'recommendation must state the advisory nature');
  assert.doesNotMatch(final.recommendation, /All checks passed/, 'must not claim a clean pass');
  const contradicted = generateFinalVerdict({ ...BASE_REPORT, contradictionDetected: true } as any, [{ overall: 'PASS' }]);
  assert.equal(contradicted.verdict, 'NEEDS_PM_REVIEW');
  const failed = generateFinalVerdict({ ...BASE_REPORT, verdict: 'discuss_further', confidence: 30 } as any, [{ overall: 'PASS' }]);
  assert.equal(failed.verdict, 'FAIL', 'discuss_further stays FAIL, not collapsed into review');
});
