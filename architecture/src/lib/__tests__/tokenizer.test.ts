import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countTokens,
  getTokenBackend,
  trimContextByTokensDetailed,
  prioritizedTrimDetailed,
  __resetTokenizerForTests,
} from '../context/tokenizer.js';
import {
  estimateContextSize,
  requestContextCompaction,
  shouldAutoCompact,
  AUTO_COMPACT_TOKEN_THRESHOLD,
} from '../context/context-budget.js';
import { estimateTokens } from '../context/context-builder.js';
import { deriveContextIntegrity, shouldBlockAutoPromote } from '../context/context-integrity.js';

test('countTokens: BPE backend preferred when js-tiktoken loads', () => {
  __resetTokenizerForTests();
  const backend = getTokenBackend();
  assert.equal(backend, 'bpe', 'js-tiktoken should be installed and loadable');
  const code = 'function foo() { return 1; }';
  const bpe = countTokens(code);
  const heur = Math.ceil(code.length / 4);
  assert.equal(bpe, 9);
  assert.notEqual(bpe, heur);
  assert.ok(Math.abs(bpe - heur) / heur >= 0.2 || bpe !== heur);
});

test('countTokens / estimateTokens / estimateContextSize share BPE path', () => {
  __resetTokenizerForTests();
  const sample = 'const x = 1;\nexport function add(a, b) { return a + b; }\n';
  const n = countTokens(sample);
  assert.equal(estimateTokens(sample), Math.max(1, n));
  assert.equal(estimateContextSize(sample), n);
});

test('heuristic fallback still estimates when forced', () => {
  __resetTokenizerForTests({ forceHeuristic: true });
  assert.equal(getTokenBackend(), 'heuristic');
  const text = 'abcd'.repeat(10);
  assert.equal(countTokens(text), Math.ceil(text.length / 4));
  __resetTokenizerForTests();
});

test('trimContextByTokensDetailed: truncated=true with marker (honest)', () => {
  __resetTokenizerForTests();
  const detailed = trimContextByTokensDetailed(
    Array.from({ length: 80 }, (_, i) => `line ${i} token rich content`).join('\n'),
    10,
  );
  assert.equal(detailed.truncated, true);
  assert.match(detailed.text, /\[trimmed\]/);
  assert.ok(detailed.originalTokens > detailed.keptTokens);
  assert.ok((detailed.reasons || []).length > 0);
});

test('prioritizedTrimDetailed: drops low-priority sections with flags', () => {
  __resetTokenizerForTests();
  const sections = [
    '## Case Packet\nimportant decision',
    '## Scanned Files Evidence\n' + Array.from({ length: 120 }, (_, i) => `file evidence ${i}`).join('\n'),
    '## Memory Recall\nold notes ' + Array.from({ length: 80 }, (_, i) => `mem ${i}`).join(' '),
  ].join('\n\n');
  const prioritized = prioritizedTrimDetailed(sections, 40, 'important');
  assert.equal(prioritized.truncated, true);
  assert.match(prioritized.text, /Case Packet|important/i);
  assert.ok((prioritized.droppedSections || []).length > 0 || prioritized.text.includes('[trimmed]'));
  assert.ok((prioritized.reasons || []).some((r) => /priority|dropped/i.test(r)));
});

test('shouldAutoCompact uses token estimate threshold', () => {
  __resetTokenizerForTests({ forceHeuristic: true });
  assert.equal(shouldAutoCompact('tiny'), false);
  const large = 'x'.repeat((AUTO_COMPACT_TOKEN_THRESHOLD + 1) * 4);
  assert.equal(shouldAutoCompact(large), true);
  __resetTokenizerForTests();
});

test('requestContextCompaction: never silent drop — sets contextTruncated/degraded', () => {
  __resetTokenizerForTests();
  const big = [
    '## Authority\nmust keep',
    '## Repository Map\nmap data line with tokens',
    '## Noise Dump\n' + Array.from({ length: 300 }, (_, i) => `noise ${i} varied content alpha beta`).join('\n'),
  ].join('\n\n');
  const result = requestContextCompaction(big, {
    reason: 'unit-test budget',
    targetRatio: 0.15,
    preserve: ['Authority'],
  });
  assert.equal(result.compacted, true);
  assert.equal(result.contextTruncated, true);
  assert.equal(result.degraded, true);
  assert.match(result.text, /COMPACTED|contextTruncated/);
  assert.match(result.summary, /contextTruncated=true/);
  assert.ok(result.reasons.length > 0);
  assert.ok(result.originalTokens > result.compactedTokens);

  const integrity = deriveContextIntegrity(undefined, { packTrimmed: result.contextTruncated });
  assert.equal(integrity.contextTruncated, true);
  assert.equal(shouldBlockAutoPromote(integrity), true);
});
