import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStructuredContext, estimateTokens, extractSymbolOutline, createContextSections } from '../context/context-builder.js';

test('estimateTokens accounts for words, punctuation, and multibyte text', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('function test() { return 1; }') >= 8);
  assert.ok(estimateTokens('tenant isolasi cabang') >= 3);
});

test('buildStructuredContext preserves priority and records omitted sections', () => {
  const out = buildStructuredContext([
    { type: 'snippet', source: 'low.md', content: 'x '.repeat(200), tokens: 200, priority: 4, canSummarize: false },
    { type: 'authority', source: 'policy.md', content: 'policy', tokens: 2, priority: 1, canSummarize: false },
  ], { maxInputTokens: 10, maxContextChars: 1000 });
  assert.equal(out.included[0].source, 'policy.md');
  assert.ok(out.omitted.some((o) => o.source === 'low.md'));
});

test('extractSymbolOutline extracts imports, exports, and declarations', () => {
  const outline = extractSymbolOutline("import x from 'x';\nexport function run() {}\nclass Foo {}", 'a.ts');
  assert.match(outline, /L1: import/);
  assert.match(outline, /function run/);
  assert.match(outline, /class Foo/);
});

test('createContextSections returns trimmed context without throwing for missing repo map', () => {
  const out = createContextSections(
    [{ path: 'policy.md', content: 'policy authority' }],
    'Z:/path/that/does/not/exist',
    [{ path: 'src/a.ts', snippet: 'export function a() {}' }],
    [{ path: 'note.md', snippet: 'note snippet' }],
    { maxInputTokens: 1000, maxContextChars: 4000 },
  );
  assert.ok(out.context.length > 0);
  assert.ok(out.included.length > 0);
});
