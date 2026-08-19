import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { reconcileHighRisk, classifyHighRisk } from '../../tools/reconcile.js';
import type { SearchHit } from '../search.js';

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

test('classifyHighRisk accepts project-configured domain hints', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-reconcile-profile-'));
  const runtime = join(root, 'projects', 'commerce', 'runtime');
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'profile.json'), JSON.stringify({
    highRiskDomains: { commerce: '\\b(billing|refund)\\b' },
  }));

  assert.equal(classifyHighRisk('review billing workflow', root, 'commerce'), 'commerce');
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
