import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as reconcileModule from '../../tools/reconcile.js';
import { reconcileHighRisk, classifyHighRisk } from '../../tools/reconcile.js';
import type { SearchHit } from '../search.js';

const RECONCILE_SOURCE = readFileSync(
  join(process.cwd(), 'architecture/src/lib/tools/reconcile.ts'),
  'utf8',
);

function hit(path: string, snippet: string): SearchHit {
  return { path, trust: 'reference', score: 100, size: snippet.length, snippet };
}

function projectWithPermission(permission: string): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-reconcile-'));
  const source = join(root, 'packages', 'api', 'src');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'guard.ts'), `requirePermission('${permission}')`);
  return root;
}

test('classifyHighRisk uses generic technical defaults', () => {
  assert.equal(classifyHighRisk('review authorization guard'), 'authorization');
  assert.equal(classifyHighRisk('check cross-context isolation'), 'isolation');
  assert.equal(classifyHighRisk('review schema migration cutover'), 'data');
  assert.equal(classifyHighRisk('inspect notification webhook'), 'notification');
  assert.equal(classifyHighRisk('review billing workflow'), null);
  assert.equal(classifyHighRisk('explain javascript debounce'), null);
});

/** Legacy 3-arg shape, so this file compiles before and after the params drop. */
const classifyLegacy = classifyHighRisk as unknown as (
  question: string,
  nousRoot?: string,
  projectSlug?: string,
) => string | null;

function profileWithHighRiskDomains(domains: unknown): { root: string; slug: string } {
  const root = mkdtempSync(join(tmpdir(), 'nous-reconcile-profile-'));
  const slug = 'commerce';
  const runtime = join(root, 'projects', slug, 'runtime');
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'profile.json'), JSON.stringify({ highRiskDomains: domains }));
  return { root, slug };
}

test('project profile highRiskDomains no longer changes classification', () => {
  const { root, slug } = profileWithHighRiskDomains({ commerce: '\\b(billing|refund)\\b' });
  // Previously 'commerce'; classification is now static-defaults only.
  assert.equal(classifyLegacy('review billing workflow', root, slug), null);
  // A default domain still classifies, proving defaults are what remain in force.
  assert.equal(classifyLegacy('review authorization guard', root, slug), 'authorization');
});

test('a profile cannot redefine or suppress a built-in default domain', () => {
  const { root, slug } = profileWithHighRiskDomains({ authorization: '\\b(nothing_matches_here)\\b' });
  assert.equal(classifyLegacy('review authorization guard', root, slug), 'authorization');
});

test('reconcile builds no RegExp from profile data and loads no profile file', () => {
  assert.doesNotMatch(RECONCILE_SOURCE, /new RegExp/);
  assert.doesNotMatch(RECONCILE_SOURCE, /highRiskDomains/);
  assert.doesNotMatch(RECONCILE_SOURCE, /profile\.json/);
  assert.doesNotMatch(RECONCILE_SOURCE, /readFileSync|existsSync/);
  assert.doesNotMatch(RECONCILE_SOURCE, /from 'node:fs'|from 'node:path'/);
});

test('reconcileHighRisk no longer accepts nousRoot or projectSlug inputs', () => {
  assert.doesNotMatch(RECONCILE_SOURCE, /nousRoot/);
  assert.doesNotMatch(RECONCILE_SOURCE, /projectSlug/);
});

test('formatReconcileDetail is not exported: it has zero live callers', () => {
  assert.equal(
    'formatReconcileDetail' in reconcileModule,
    false,
    'formatReconcileDetail has no live caller and must not remain exported',
  );
  assert.doesNotMatch(RECONCILE_SOURCE, /formatReconcileDetail/);
});

test('ReconcileVerdict declares only verdicts the reconciler can emit', () => {
  // STALE and NEEDS_EVIDENCE were never assigned by reconcileHighRisk; a
  // narrowed union stops callers from switching on impossible states.
  const verdictLine = RECONCILE_SOURCE
    .split('\n')
    .find((line) => line.includes('export type ReconcileVerdict'));
  assert.ok(verdictLine, 'ReconcileVerdict declaration must exist');
  assert.doesNotMatch(verdictLine!, /'STALE'/);
  assert.doesNotMatch(verdictLine!, /'NEEDS_EVIDENCE'/);
});

test('the private high-risk vocabulary freezes its table and each matcher', () => {
  assert.match(
    RECONCILE_SOURCE,
    /Object\.freeze\(Object\.fromEntries\(Object\.entries\([\s\S]*?Object\.freeze\(\{ test: \(value: string\) => pattern\.test\(value\) \}\)/,
    'the private table must expose only frozen closure matchers, not mutable RegExp objects',
  );
  assert.equal(classifyHighRisk('review authorization guard'), 'authorization');
  assert.equal(classifyHighRisk('review billing workflow'), null);
});

test('reconcile source freezes its high-risk vocabulary declaration', () => {
  const declaration = RECONCILE_SOURCE.split('\n')
    .find((line) => line.includes('DEFAULT_HIGH_RISK_HINTS') && line.includes('='));
  assert.ok(declaration, 'DEFAULT_HIGH_RISK_HINTS declaration must exist');
  assert.match(
    declaration!,
    /Object\.freeze|as const/,
    'DEFAULT_HIGH_RISK_HINTS must be frozen or a const assertion, not a plain mutable object literal',
  );
});

test('classifyHighRisk returns the first matching domain deterministically', () => {
  // A question hitting several domains must resolve the same way on every call.
  const multi = 'review authorization permission and schema migration cutover';
  const first = classifyHighRisk(multi);
  assert.equal(first, 'authorization');
  for (let i = 0; i < 5; i += 1) {
    assert.equal(classifyHighRisk(multi), first, 'classification must be deterministic');
  }
});

test('reconcile confirms permission claims against project code', () => {
  const summary = reconcileHighRisk({
    question: 'review authorization permission',
    hits: [hit('docs/access.md', 'The current guard requires records.read permission.')],
    monorepoRoot: projectWithPermission('records.read'),
  });
  assert.equal(summary.applies, true);
  assert.equal(summary.claims[0]?.value, 'records.read');
  assert.equal(summary.claims[0]?.verdict, 'CONFIRMED_BY_CODE');
});

test('reconcile marks absent current permission claims as conflicts', () => {
  const summary = reconcileHighRisk({
    question: 'review authorization permission',
    hits: [hit('docs/access.md', 'The current guard requires records.delete permission.')],
    monorepoRoot: projectWithPermission('records.read'),
  });
  assert.equal(summary.claims[0]?.verdict, 'CONFLICT_MD_VS_CODE');
});

test('reconcile ignores non-sensitive questions', () => {
  const summary = reconcileHighRisk({
    question: 'explain javascript debounce',
    hits: [hit('docs/notes.md', 'debounce throttle')],
    monorepoRoot: projectWithPermission('records.read'),
  });
  assert.equal(summary.applies, false);
});
