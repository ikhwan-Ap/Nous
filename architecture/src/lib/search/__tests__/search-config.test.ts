import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  SEARCH_TOKENIZATION,
  TERM_VARIANT_MORPHOLOGY,
  SNIPPET_SIZING,
  RETRIEVAL_TRAVERSAL,
  SYMBOL_INDEX_TRAVERSAL,
  MARKDOWN_INDEX_TRAVERSAL,
} from '../search-config.js';

/**
 * Task #434 S1.
 *
 * `search-config.ts` holds ADJUSTABLE, NON-AUTHORITY defaults only:
 * tokenization, morphology, snippet sizing, and traversal reach.
 *
 * It deliberately does NOT hold trust labels, trust weights, trust ranking,
 * score caps, confidence caps, retrieval blocking, or promoted-evidence gating.
 * Those are authority/security surfaces and stay in their owning modules.
 */

const groups = [
  ['SEARCH_TOKENIZATION', SEARCH_TOKENIZATION],
  ['TERM_VARIANT_MORPHOLOGY', TERM_VARIANT_MORPHOLOGY],
  ['SNIPPET_SIZING', SNIPPET_SIZING],
  ['RETRIEVAL_TRAVERSAL', RETRIEVAL_TRAVERSAL],
  ['SYMBOL_INDEX_TRAVERSAL', SYMBOL_INDEX_TRAVERSAL],
  ['MARKDOWN_INDEX_TRAVERSAL', MARKDOWN_INDEX_TRAVERSAL],
] as const;

test('every exported config group is frozen at the top level', () => {
  for (const [name, group] of groups) {
    assert.equal(Object.isFrozen(group), true, `${name} must be frozen`);
  }
});

test('every nested array inside a config group is frozen', () => {
  for (const [name, group] of groups) {
    for (const [key, value] of Object.entries(group)) {
      if (Array.isArray(value)) {
        assert.equal(Object.isFrozen(value), true, `${name}.${key} must be frozen`);
      }
    }
  }
});

test('config exports expose no mutable Set or Map (which freezing cannot protect)', () => {
  for (const [name, group] of groups) {
    for (const [key, value] of Object.entries(group)) {
      assert.equal(value instanceof Set, false, `${name}.${key} must not be a Set: Object.freeze does not block Set.add`);
      assert.equal(value instanceof Map, false, `${name}.${key} must not be a Map: Object.freeze does not block Map.set`);
    }
  }
});

test('mutating a frozen config group throws at runtime under ES module strict mode', () => {
  assert.throws(() => {
    (SEARCH_TOKENIZATION as { minTokenLength: number }).minTokenLength = 99;
  }, TypeError);
  assert.throws(() => {
    (SEARCH_TOKENIZATION.stopwords as string[]).push('injected');
  }, TypeError);
  assert.throws(() => {
    (RETRIEVAL_TRAVERSAL.skipDirectories as string[]).push('injected');
  }, TypeError);
});

test('tokenization defaults carry the exact values the baseline behavior depends on', () => {
  assert.equal(SEARCH_TOKENIZATION.minTokenLength, 3);
  assert.equal(SEARCH_TOKENIZATION.maxTokenLength, 40);
  assert.equal(SEARCH_TOKENIZATION.maxQueryTerms, 12);
  assert.equal(SEARCH_TOKENIZATION.stopwords.length, new Set(SEARCH_TOKENIZATION.stopwords).size, 'stopwords must not contain duplicates');
  for (const expected of ['review', 'status', 'nous', 'yang', 'the', 'current', 'active']) {
    assert.ok(SEARCH_TOKENIZATION.stopwords.includes(expected), `stopwords must retain "${expected}"`);
  }
});

test('term-variant morphology preserves the conservative stemming thresholds', () => {
  assert.equal(TERM_VARIANT_MORPHOLOGY.minSuffixTermLength, 5);
  assert.equal(TERM_VARIANT_MORPHOLOGY.minPrefixTermLength, 6);
  assert.equal(TERM_VARIANT_MORPHOLOGY.minStemLength, 4);
  assert.equal(TERM_VARIANT_MORPHOLOGY.minPrefixRootLength, 4);
  assert.deepEqual([...TERM_VARIANT_MORPHOLOGY.prefixes], ['meng', 'meny', 'mem', 'men', 'me', 'ber', 'di', 'peng', 'pen', 'pe', 'ter', 'ke', 'se']);
  assert.deepEqual([...TERM_VARIANT_MORPHOLOGY.suffixes], ['nya', 'kan', 'ing', 'ed', 'an', 'er', 's']);
});

test('snippet sizing defaults are unchanged', () => {
  assert.equal(SNIPPET_SIZING.defaultMaxChars, 340);
  assert.equal(SNIPPET_SIZING.maxCharsBeforeMatch, 240);
  assert.equal(SNIPPET_SIZING.beforeRatio, 0.35);
  assert.equal(SNIPPET_SIZING.minCharsAfterMatch, 220);
});

test('the three traversal profiles stay distinct: per-index differences are intentional', () => {
  const retrieval = new Set(RETRIEVAL_TRAVERSAL.skipDirectories);
  const symbol = new Set(SYMBOL_INDEX_TRAVERSAL.skipDirectories);
  const markdown = new Set(MARKDOWN_INDEX_TRAVERSAL.skipDirectories);

  // Shared universal build/VCS noise: safely reconciled across all three.
  for (const universal of ['node_modules', '.git', '.next', 'dist', 'build']) {
    assert.ok(retrieval.has(universal), `retrieval must skip ${universal}`);
    assert.ok(symbol.has(universal), `symbol index must skip ${universal}`);
    assert.ok(markdown.has(universal), `markdown index must skip ${universal}`);
  }

  // Retrieval suppresses low-signal prose/history noise; the symbol index must NOT,
  // because a permission defined under archive/ or __tests__/ is still a real symbol.
  for (const retrievalOnly of ['archive', '__tests__', 'logs']) {
    assert.ok(retrieval.has(retrievalOnly), `retrieval must skip ${retrievalOnly}`);
    assert.ok(!symbol.has(retrievalOnly), `symbol index must NOT skip ${retrievalOnly}`);
  }

  // The symbol index skips third-party vendor code; retrieval deliberately still reads it.
  assert.ok(symbol.has('vendor'), 'symbol index must skip vendor');
  assert.ok(!retrieval.has('vendor'), 'retrieval must NOT skip vendor');

  // The markdown index is a full inventory: it must stay the narrowest skip set.
  assert.ok(markdown.size < retrieval.size, 'markdown skip set must remain narrower than retrieval');
  assert.ok(markdown.size < symbol.size, 'markdown skip set must remain narrower than the symbol index');
  assert.ok(!markdown.has('archive'), 'markdown index must inventory archive/');
  assert.ok(!markdown.has('vendor'), 'markdown index must inventory vendor/');
});

test('traversal reach limits match the walkers they configure', () => {
  assert.equal(RETRIEVAL_TRAVERSAL.defaultMaxDepth, 4);
  assert.equal(RETRIEVAL_TRAVERSAL.codeMaxDepth, 6);
  assert.equal(RETRIEVAL_TRAVERSAL.defaultMaxFileSize, 200_000);
  assert.equal(RETRIEVAL_TRAVERSAL.codeMaxFileSize, 400_000);
  assert.equal(SYMBOL_INDEX_TRAVERSAL.maxDepth, 6);
  assert.equal(SYMBOL_INDEX_TRAVERSAL.maxFileSize, 600_000);
});

test('retrieval and symbol-index extension sets keep their intentional difference', () => {
  const retrieval = new Set(RETRIEVAL_TRAVERSAL.codeExtensions);
  const symbol = new Set(SYMBOL_INDEX_TRAVERSAL.extensions);

  for (const shared of ['.ts', '.tsx', '.js', '.jsx', '.php', '.prisma']) {
    assert.ok(retrieval.has(shared), `retrieval must read ${shared}`);
    assert.ok(symbol.has(shared), `symbol index must read ${shared}`);
  }
  // Retrieval reads data/query files as prose evidence; they define no symbols.
  assert.ok(retrieval.has('.sql') && retrieval.has('.json'), 'retrieval must read .sql and .json');
  assert.ok(!symbol.has('.sql') && !symbol.has('.json'), 'symbol index must not treat .sql/.json as symbol sources');
  // The symbol index parses module variants that retrieval does not rank.
  assert.ok(symbol.has('.mjs') && symbol.has('.cjs'), 'symbol index must read .mjs and .cjs');
  assert.ok(!retrieval.has('.mjs') && !retrieval.has('.cjs'), 'retrieval must not add .mjs/.cjs in this stage');
});

test('search-config holds no authority, trust, cap, or retrieval-blocking surface', () => {
  // Strip comments: the module intentionally *documents* the authority surfaces it
  // must never own. The guard is about executable code, not prose.
  const code = readFileSync(join(import.meta.dirname, '..', 'search-config.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const forbidden = [/TRUST_RANK/, /trustWeight/, /canonical/, /scoreCap/, /overallCap/, /retrieval_policy/, /authoritative/];
  for (const pattern of forbidden) {
    assert.equal(pattern.test(code), false, `search-config.ts must not define ${pattern} (authority/security surface)`);
  }
});
