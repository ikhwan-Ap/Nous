import test from 'node:test';
import assert from 'node:assert/strict';
import { critique } from '../critic.js';
import type { SearchHit } from '../search.js';

test('critic verdict usable when evidence present and high confidence', () => {
  const result = critique({
    question: 'review workflow',
    answer: 'Workflow status DOC_STALE REF-010, code 7 statuses verified',
    hits: [
      // Snippets are non-empty because real search always emits content (empty files are skipped).
      { path: 'projects/test-project/business_flow_briefs/workflow.md', trust: 'curated', snippet: 'Workflow flow status DOC_STALE untuk REF-010; 7 statuses di code sudah verified.', score: 30, size: 1000 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status workflow.', score: 20, size: 500 },
    ],
    iterations: 1,
    baseConfidence: 75,
  });
  assert.equal(result.verdict, 'usable');
  assert.ok(result.evidenceOk);
  assert.ok(result.authorityOk);
});

// Shared fixture: 5 trusted (curated/governance) + 5 reference hits about operator Access.
const ACCESS_QUESTION = 'apa permission role operator di access test-project';
const ACCESS_HITS: SearchHit[] = [
  { path: 'projects/test-project/business_flow_briefs/access.md', trust: 'curated', snippet: 'Role operator: membuat operasi aktivitas, melihat laporan sesi sendiri, void sebelum hasil dicetak.', score: 40, size: 900 },
  { path: 'projects/test-project/business_flow_briefs/roles.md', trust: 'curated', snippet: 'Daftar role aktif: owner, admin, supervisor, operator.', score: 35, size: 800 },
  { path: 'projects/test-project/business_flow_briefs/operation-flow.md', trust: 'curated', snippet: 'Alur operasi: operator memilih item, menerapkan batas dalam batas, menyelesaikan penyelesaian proses.', score: 30, size: 700 },
  { path: 'nous-mapping/mapping/AUTHORITY_ORDER.md', trust: 'governance', snippet: 'Authority order: FINAL_DECISIONS lalu CONFLICT_MATRIX lalu business flow briefs.', score: 28, size: 600 },
  { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Konflik permission diselesaikan mengikuti matrix ini.', score: 25, size: 500 },
  { path: 'docs/isolation.md', trust: 'reference', snippet: 'Setiap tenant memiliki data terpisah.', score: 12, size: 400 },
  { path: 'docs/glossary.md', trust: 'reference', snippet: 'Istilah: sesi, hasil, void, batas.', score: 11, size: 300 },
  { path: 'docs/onboarding.md', trust: 'reference', snippet: 'Panduan onboarding operator baru.', score: 10, size: 300 },
  { path: 'docs/faq.md', trust: 'reference', snippet: 'Pertanyaan umum seputar operasi aktivitas.', score: 9, size: 300 },
  { path: 'docs/changelog.md', trust: 'reference', snippet: 'Perubahan terakhir pada modul aktivitas.', score: 8, size: 300 },
];

test('critic refuses usable for a fabricated answer its hits do not attest', () => {
  const result = critique({
    question: ACCESS_QUESTION,
    answer: 'Operator may delete every tenant and bypass all approval',
    hits: ACCESS_HITS,
    iterations: 1,
    baseConfidence: 75,
  });
  assert.notEqual(result.verdict, 'usable');
  assert.equal(result.groundedOk, false);
});

test('critic still reaches usable when the answer is attested by the same hits', () => {
  const result = critique({
    question: ACCESS_QUESTION,
    answer: 'Role operator boleh membuat operasi aktivitas, melihat laporan sesi sendiri, dan melakukan void sebelum hasil dicetak. Diskon dibatasi sesuai alur POS.',
    hits: ACCESS_HITS,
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
    question: 'review workflow',
    answer: 'Workflow flow status DOC_STALE untuk REF-010; 7 statuses di code sudah verified.',
    hits: [
      { path: 'projects/test-project/business_flow_briefs/workflow.md', trust: 'curated', snippet: 'Workflow flow status DOC_STALE untuk REF-010; 7 statuses di code sudah verified.', score: 30, size: 1000 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status workflow.', score: 20, size: 500 },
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
    question: 'apakah role project operator ada di access',
    answer: 'Tidak. Role project operator tidak ada di Access.',
    hits: [
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Role project operator aktif: project_operator (scope project). Matrix konflik role workflow status.', score: 40, size: 800 },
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
    question: 'berapa status workflow',
    answer: 'Workflow memiliki 3 status.',
    hits: [
      { path: 'projects/test-project/md_validation/clean_summaries/operations-clean-summary.md', trust: 'curated', snippet: 'Workflow uses ServiceOrder with 7 statuses.', score: 35, size: 500 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status workflow: 7 statuses divergen code vs docs.', score: 25, size: 400 },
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
    question: 'berapa status workflow',
    answer: 'Workflow memiliki 7 status.',
    hits: [
      { path: 'projects/test-project/md_validation/clean_summaries/operations-clean-summary.md', trust: 'curated', snippet: 'Workflow uses ServiceOrder with 7 statuses.', score: 35, size: 500 },
      { path: 'nous-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: 'Matrix konflik status workflow: 7 statuses divergen code vs docs.', score: 25, size: 400 },
    ],
    iterations: 1,
    baseConfidence: 80,
  });
  assert.equal(result.contradictionDetected, false);
  assert.equal(result.verdict, 'usable', 'supported answer must remain usable');
});
