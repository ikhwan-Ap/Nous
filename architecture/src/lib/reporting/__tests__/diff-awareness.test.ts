import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readDiffState, diffRiskSummary, classifyDiffLoop, diffLoopFeedbackDetail, diffLoopFeedbackInput } from '../diff-awareness.js';

function stagedRepo(paths: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-diff-risk-'));
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  for (const path of paths) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), 'x');
  }
  execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
  return root;
}

test('readDiffState returns available=false for non-git directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-diff-'));
  writeFileSync(join(root, 'foo.md'), 'x');
  const state = readDiffState(root);
  assert.equal(state.available, false);
});

test('readDiffState on Nous repo returns branch + recent commits', () => {
  const state = readDiffState(process.cwd());
  if (!state.available) return;
  assert.equal(typeof state.branch, 'string');
  assert.ok(Array.isArray(state.modified));
  assert.ok(Array.isArray(state.recentCommits));
});

test('diffRiskSummary tags risk paths', () => {
  const summary = diffRiskSummary({
    available: true,
    branch: 'main',
    modified: [
      { path: 'src/auth/guard.ts', status: 'M', riskTags: ['AUTHORIZATION'] },
      { path: 'db/schema.sql', status: 'M', riskTags: ['DATA'] },
      { path: 'docs/x.md', status: 'M', riskTags: [] },
    ],
    untracked: [],
    recentCommits: [],
  });
  assert.ok(summary.includes('AUTHORIZATION'));
  assert.ok(summary.includes('DATA'));
});

test('readDiffState applies generic path risk defaults only', () => {
  const state = readDiffState(stagedRepo([
    'db/cutover.sql',
    'src/payment.ts',
    'final_decision/note.md',
  ]));
  const byPath = new Map(state.modified.map((entry) => [entry.path, entry.riskTags]));

  assert.deepEqual(byPath.get('db/cutover.sql'), ['DATA']);
  assert.deepEqual(byPath.get('src/payment.ts'), []);
  assert.deepEqual(byPath.get('final_decision/note.md'), []);
});

test('classifyDiffLoop maps clean tree to confirmation feedback', () => {
  const result = classifyDiffLoop({ available: true, branch: 'main', modified: [], untracked: [], recentCommits: [] });
  assert.equal(result.kind, 'clean');
  assert.equal(result.feedbackType, 'confirmation');
  assert.equal(result.signal, 'diff_clean');
});

test('classifyDiffLoop maps ordinary source changes to adjustment feedback', () => {
  const result = classifyDiffLoop({
    available: true,
    branch: 'main',
    modified: [{ path: 'src/app.ts', status: 'M', riskTags: [] }],
    untracked: [],
    recentCommits: [],
  });
  assert.equal(result.kind, 'adjustment');
  assert.equal(result.feedbackType, 'correction');
  assert.equal(result.signal, 'diff_adjustment');
});

test('classifyDiffLoop maps high-risk or destructive changes to revisi feedback', () => {
  const result = classifyDiffLoop({
    available: true,
    branch: 'main',
    modified: [{ path: 'db/schema.sql', status: 'M', riskTags: ['DATA'] }],
    untracked: [],
    recentCommits: [],
  });
  assert.equal(result.kind, 'revisi');
  assert.equal(result.feedbackType, 'challenge');
  assert.equal(result.signal, 'diff_revisi');
  assert.match(diffLoopFeedbackDetail(result), /DATA/);
  assert.deepEqual(diffLoopFeedbackInput('briefing result', result), {
    question: 'briefing result',
    feedbackType: 'challenge',
    signal: 'diff_revisi',
    detail: diffLoopFeedbackDetail(result),
  });
});
