import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getTaskIndex, summarizeTaskIndex, isTaskQuery, formatTaskAnswer } from '../tools/task-source.js';

function makeFixture(): { nousRoot: string; monorepoRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'nous-task-test-'));
  const nousRoot = join(root, 'nous');
  const monorepoRoot = join(root, 'my-monorepo');
  mkdirSync(nousRoot, { recursive: true });
  mkdirSync(monorepoRoot, { recursive: true });
  writeFileSync(join(nousRoot, 'TASK_LEDGER.md'), `# Task Ledger\n\n| ID | Task | Status |\n|---|---|---|\n| T-001 | Bootstrap framework | verified |\n| T-002 | Add new lib | planned |\n| T-003 | Cancelled item | cancelled |\n`);
  const tasksDir = join(monorepoRoot, 'final_agent', 'tasks');
  mkdirSync(tasksDir, { recursive: true });
  const t1 = join(tasksDir, 'T100-foo'); mkdirSync(t1); writeFileSync(join(t1, 'status.txt'), 'DONE - reviewed by agent-1'); writeFileSync(join(t1, 'spec.md'), '# Foo\nspec body');
  const t2 = join(tasksDir, 'T101-bar'); mkdirSync(t2); writeFileSync(join(t2, 'status.txt'), 'PARTIAL - in progress'); writeFileSync(join(t2, 'qa.md'), '# Bar\nqa body');
  const t3 = join(tasksDir, 'T102-baz'); mkdirSync(t3); writeFileSync(join(t3, 'status.txt'), 'BACKLOG - planned'); writeFileSync(join(t3, 'spec.md'), '# Baz\nspec body');
  const t4 = join(tasksDir, 'T103-dangling'); mkdirSync(t4);
  return { nousRoot, monorepoRoot };
}

test('isTaskQuery detects task-related questions', () => {
  for (const q of ['task aktif', 'mapping task', 'cek backlog sekarang', 'status sprint', 'mission progress']) {
    assert.equal(isTaskQuery(q), true, `expected task query: ${q}`);
  }
  assert.equal(isTaskQuery('apa itu javascript debounce'), false);
});

test('getTaskIndex parses project task dirs only (no root ledger)', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  assert.equal(idx.nous.length, 0);
  assert.equal(idx.project.length, 4);
  const summary = summarizeTaskIndex(idx);
  assert.equal(summary.nous.completed + summary.nous.in_progress + summary.nous.planned + summary.nous.cancelled + summary.nous.unknown, 0);
  assert.equal(summary.project.completed, 1);
  assert.equal(summary.project.in_progress, 1);
  assert.equal(summary.project.planned, 1);
  assert.equal(summary.projectDangling.length, 1);
});

test('Nous tasks default willNousDoIt=false (assistant posture)', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  for (const r of idx.nous) assert.equal(r.willNousDoIt, false);
  for (const r of idx.project) assert.equal(r.willNousDoIt, false);
});

test('formatTaskAnswer separates Nous vs Project layers', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  const out = formatTaskAnswer({ question: 'task aktif', index: idx, compact: true });
  assert.match(out, /Nous \(membangun framework\)/);
  assert.match(out, /Project/);
  assert.match(out, /asisten/i);
});
