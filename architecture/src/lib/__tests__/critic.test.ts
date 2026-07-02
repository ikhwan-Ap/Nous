import test from 'node:test';
import assert from 'node:assert/strict';
import { detectChallenge, detectAntiRepeatHints, critique } from '../composer/critic.js';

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
      { path: 'projects/my-monorepo/business_flow_briefs/laundry-flow.md', trust: 'curated', snippet: '', score: 30, size: 1000 },
      { path: 'hermes-mapping/mapping/CONFLICT_MATRIX.md', trust: 'governance', snippet: '', score: 20, size: 500 },
    ],
    iterations: 1,
    baseConfidence: 75,
  });
  assert.equal(result.verdict, 'usable');
  assert.ok(result.evidenceOk);
  assert.ok(result.authorityOk);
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
