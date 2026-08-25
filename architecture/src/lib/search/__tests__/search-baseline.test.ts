import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { aggregateConfidence, buildContext, codeSearchSources, searchSources, type TrustLabel } from '../search.js';
import { getCodeIndex } from '../code-index.js';
import { buildMdIndex } from '../md-index.js';
import { critique } from '../critic.js';

/**
 * Task #434 S0 baseline lock.
 *
 * These are characterization tests: they pin the *observable* search behavior that
 * exists today so a defaults-extraction refactor can be proven behavior-identical.
 * The exact numbers below are not designed targets — they are recorded outputs of
 * the current scoring pipeline. If a later stage intentionally tunes a default,
 * these expectations must be updated deliberately, never silently.
 */

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function baseName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? path;
}

test('baseline: ranking prefers distinct-term coverage over raw repetition', () => {
  const root = tempRoot('nous-baseline-rank-');
  writeFileSync(join(root, 'alpha.md'), '# Alpha\n\nzebraflux appears once here.\n');
  writeFileSync(join(root, 'beta.md'), '# Beta\n\nzebraflux zebraflux zebraflux zebraflux zebraflux repeated many times.\n');
  writeFileSync(join(root, 'gamma.md'), '# Gamma\n\nzebraflux and quarkline both present in one focused doc.\n');

  const hits = searchSources('zebraflux quarkline', [{ label: 'docs', trust: 'reference', root }], 10);

  assert.deepEqual(hits.map((hit) => baseName(hit.path)), ['gamma.md', 'beta.md', 'alpha.md']);
  assert.equal(hits[0].score, 49);
  assert.equal(hits[1].score, 14.73118610589875);
  assert.equal(hits[2].score, 4);
});

test('baseline: trust weighting multiplies identical content deterministically', () => {
  const root = tempRoot('nous-baseline-trust-');
  writeFileSync(join(root, 'same.md'), 'omegatrace omegatrace signal here\n');
  const scoreFor = (trust: TrustLabel) => searchSources('omegatrace signal', [{ label: 'x', trust, root }], 3)[0]?.score;

  assert.equal(scoreFor('canonical'), 61.58351921631243);
  assert.equal(scoreFor('code'), 60.10665703762841);
  assert.equal(scoreFor('curated'), 57.15293268026036);
  assert.equal(scoreFor('governance'), 57.15293268026036);
  assert.equal(scoreFor('reference'), 49.76862178684024);
  assert.equal(scoreFor('unverified'), 45.33803525078817);
});

test('baseline: source priority is relevance-gated, not an unconditional override', () => {
  const root = tempRoot('nous-baseline-priority-');
  writeFileSync(join(root, 'one.md'), 'deltawing only single term\n');
  writeFileSync(join(root, 'two.md'), 'deltawing and vectorpad two terms\n');

  const hits = searchSources('deltawing vectorpad', [{ label: 'p', trust: 'reference', root, priority: 100 }], 5);

  assert.deepEqual(hits.map((hit) => baseName(hit.path)), ['two.md', 'one.md']);
  assert.equal(hits[0].score, 1056);
  assert.equal(hits[1].score, 1049);
});

test('baseline: tokenization drops stopwords and out-of-range token lengths', () => {
  const root = tempRoot('nous-baseline-tokens-');
  writeFileSync(join(root, 'doc.md'), 'review status current active report body\n');

  assert.equal(searchSources('review status', [{ label: 'x', trust: 'reference', root }], 5).length, 0);
  assert.equal(searchSources('ab cd', [{ label: 'x', trust: 'reference', root }], 5).length, 0);
  assert.equal(searchSources('report', [{ label: 'x', trust: 'reference', root }], 5).length, 1);
});

test('baseline: the minimum token length boundary is exactly 3 characters', () => {
  const root = tempRoot('nous-baseline-minlen-');
  writeFileSync(join(root, 'doc.md'), 'xyz alpha body\n');

  // A 3-char term is searchable; a 2-char term is discarded before scoring.
  assert.equal(searchSources('xyz', [{ label: 'x', trust: 'reference', root }], 5).length, 1);
  assert.equal(searchSources('xy', [{ label: 'x', trust: 'reference', root }], 5).length, 0);
});

test('baseline: the maximum token length boundary is exactly 40 characters', () => {
  const root = tempRoot('nous-baseline-maxlen-');
  const term40 = 'a'.repeat(40);
  const term41 = 'b'.repeat(41);
  writeFileSync(join(root, 'doc.md'), `${term40} ${term41} body\n`);

  assert.equal(searchSources(term40, [{ label: 'x', trust: 'reference', root }], 5).length, 1);
  assert.equal(searchSources(term41, [{ label: 'x', trust: 'reference', root }], 5).length, 0);
});

test('baseline: at most 12 query terms are scored', () => {
  const root = tempRoot('nous-baseline-maxterms-');
  const terms = Array.from({ length: 13 }, (_, index) => `term${index}aa`);
  // Only the 13th term appears in the document, so a hit proves term 13 was scored.
  writeFileSync(join(root, 'doc.md'), `${terms[12]} body\n`);

  assert.equal(searchSources(terms.join(' '), [{ label: 'x', trust: 'reference', root }], 5).length, 0);
  assert.equal(searchSources(terms.slice(12).join(' '), [{ label: 'x', trust: 'reference', root }], 5).length, 1);
});

test('baseline: conservative Indonesian prefix stripping still matches the root form', () => {
  const root = tempRoot('nous-baseline-stem-');
  writeFileSync(join(root, 'prefix.md'), 'dokumen ini laporkan hasil audit.\n');

  const hits = searchSources('melaporkan', [{ label: 'x', trust: 'reference', root }], 5);

  assert.deepEqual(hits.map((hit) => baseName(hit.path)), ['prefix.md']);
});

test('baseline: aggregateConfidence and buildContext formatting are unchanged', () => {
  assert.equal(aggregateConfidence([
    { path: 'a.md', trust: 'governance', snippet: '', score: 40, size: 10 },
    { path: 'b.md', trust: 'reference', snippet: '', score: 10, size: 10 },
  ]), 28);
  assert.equal(
    buildContext([{ path: 'a.md', trust: 'curated', snippet: 'hello', score: 1.25, size: 5 }]),
    '### a.md (trust=curated, score=1.3)\nhello\n',
  );
});

test('baseline: critic thresholds and fail-closed invariants are unchanged', () => {
  const hits = [{ path: 'docs/authority_order.md', trust: 'governance' as const, snippet: 'nous authority order governance evidence retrieval', score: 60, size: 100 }];
  const report = critique({
    question: 'authority order',
    answer: 'nous authority order governance evidence retrieval',
    hits,
    iterations: 0,
    baseConfidence: 70,
  });

  assert.equal(report.verdict, 'usable');
  assert.equal(report.confidence, 75);
  assert.equal(report.authoritative, false);
  assert.equal(report.contradictionDetected, false);

  const unsupported = critique({ question: 'q', answer: 'completely unrelated fabricated wording', hits: [], iterations: 0, baseConfidence: 70 });
  assert.equal(unsupported.verdict, 'discuss_further');
  assert.equal(unsupported.confidence, 30);
  assert.equal(unsupported.authoritative, false);
});

/**
 * Traversal divergence is INTENTIONAL and per-index. Retrieval search, the symbol
 * index, and the markdown index deliberately exclude different directory sets and
 * different file extensions because they answer different questions. These tests
 * lock the current, differing behavior so an extraction cannot silently flatten
 * the three sets into one.
 */

test('baseline: retrieval search skips archive/tests/logs but still walks vendor', () => {
  const root = tempRoot('nous-baseline-skip-search-');
  for (const dir of ['vendor', 'archive', '__tests__', 'logs', 'coverage', 'generated', 'src']) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'g.ts'), `requirePermission('zed.read') // helixmark\n`);
  }

  const hits = searchSources('helixmark zed read', codeSearchSources({ nousRoot: root, monorepoRoot: root, projectSlug: 'demo' }), 50);
  const dirs = hits.map((hit) => hit.path.replace(/\\/g, '/').split('/').slice(-2, -1)[0]).sort();

  assert.deepEqual(dirs, ['src', 'vendor']);
});

test('baseline: symbol index skips vendor but still walks archive/tests/logs', () => {
  const root = tempRoot('nous-baseline-skip-code-');
  for (const dir of ['vendor', 'archive', '__tests__', 'logs', 'coverage', 'generated', 'src']) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'g.ts'), `requirePermission('zed.read')\n`);
  }

  const dirs = getCodeIndex(root).symbols
    .filter((symbol) => symbol.kind === 'permission')
    .map((symbol) => symbol.source.split('/')[0])
    .sort();

  assert.deepEqual(dirs, ['__tests__', 'archive', 'logs', 'src']);
});

test('baseline: markdown index only ignores the universal build/vcs directories', () => {
  const nousRoot = tempRoot('nous-baseline-md-out-');
  const projectRoot = tempRoot('nous-baseline-md-in-');
  for (const dir of ['archive', '__tests__', 'vendor', 'logs', 'coverage', 'guides']) {
    mkdirSync(join(projectRoot, 'Nous', dir), { recursive: true });
    writeFileSync(join(projectRoot, 'Nous', dir, 'n.md'), '# N\n');
  }

  const index = buildMdIndex({ nousRoot, projectSlug: 'demo', projectRoot, write: false });
  const dirs = index.entries.map((entry) => entry.path.split('/')[1]).sort();

  assert.deepEqual(dirs, ['__tests__', 'archive', 'coverage', 'guides', 'logs', 'vendor']);
});

test('baseline: retrieval indexes .sql/.json while the symbol index indexes .mjs/.cjs', () => {
  const root = tempRoot('nous-baseline-ext-');
  mkdirSync(join(root, 'x'), { recursive: true });
  writeFileSync(join(root, 'x', 'a.mjs'), `requirePermission('mjs.read') // helixmark records\n`);
  writeFileSync(join(root, 'x', 'b.cjs'), `requirePermission('cjs.read') // helixmark records\n`);
  writeFileSync(join(root, 'x', 'c.sql'), `-- helixmark select from records\n`);
  writeFileSync(join(root, 'x', 'd.json'), `{"note":"helixmark records"}\n`);

  const retrieved = searchSources('helixmark records', codeSearchSources({ nousRoot: root, monorepoRoot: root, projectSlug: 'demo' }), 50)
    .map((hit) => baseName(hit.path))
    .sort();
  const indexed = getCodeIndex(root).symbols
    .filter((symbol) => symbol.kind === 'permission')
    .map((symbol) => symbol.value)
    .sort();

  assert.deepEqual(retrieved, ['c.sql', 'd.json']);
  assert.deepEqual(indexed, ['cjs.read', 'mjs.read']);
});

test('baseline: traversal depth limits are unchanged for each walker', () => {
  const root = tempRoot('nous-baseline-depth-');
  let cursor = root;
  for (let level = 1; level <= 9; level += 1) {
    cursor = join(cursor, `d${level}`);
    mkdirSync(cursor, { recursive: true });
    writeFileSync(join(cursor, `f${level}.ts`), `// helixmark depth${level} marker\n`);
  }

  const codeDepth = searchSources('helixmark marker', codeSearchSources({ nousRoot: root, monorepoRoot: root, projectSlug: 'demo' }), 50);
  const defaultDepth = searchSources('helixmark marker', [{ label: 'x', trust: 'reference', root, extensions: ['.ts'] }], 50);

  assert.equal(codeDepth.length, 6);
  assert.equal(defaultDepth.length, 4);
  assert.equal(getCodeIndex(root).fileCount, 6);
});
