import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readDiffState, diffRiskSummary } from '../reporting/diff-awareness.js';

test('readDiffState returns available=false for non-git directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-diff-'));
  writeFileSync(join(root, 'foo.md'), 'x');
  const state = readDiffState(root);
  assert.equal(state.available, false);
});

test('readDiffState on Hermes repo returns branch + recent commits', () => {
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
      { path: 'apps/backend/src/auth/role.ts', status: 'M', riskTags: ['P-005'] },
      { path: 'apps/backend/prisma/schema.prisma', status: 'M', riskTags: ['MIGRATION'] },
      { path: 'docs/x.md', status: 'M', riskTags: [] },
    ],
    untracked: [],
    recentCommits: [],
  });
  assert.ok(summary.includes('P-005'));
  assert.ok(summary.includes('MIGRATION'));
});
