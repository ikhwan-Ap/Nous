import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getTaskIndex, summarizeTaskIndex, isTaskQuery, formatTaskAnswer } from '../tools/task-source.js';

function makeFixture(): { hermesRoot: string; monorepoRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'hermes-task-test-'));
  const hermesRoot = join(root, 'hermes');
  const monorepoRoot = join(root, 'my-monorepo');
  mkdirSync(hermesRoot, { recursive: true });
  mkdirSync(monorepoRoot, { recursive: true });
  // Hermes TASK_LEDGER
  writeFileSync(join(hermesRoot, 'TASK_LEDGER.md'), `# Task Ledger\n\n| ID | Task | Status |\n|---|---|---|\n| T-001 | Bootstrap framework | verified |\n| T-002 | Add new lib | planned |\n| T-003 | Cancelled item | cancelled |\n`);
  // SmartPOS final_agent/tasks
  const tasksDir = join(monorepoRoot, 'final_agent', 'tasks');
  mkdirSync(tasksDir, { recursive: true });
  const t1 = join(tasksDir, 'T100-foo'); mkdirSync(t1); writeFileSync(join(t1, 'status.txt'), 'DONE - reviewed by agent-1'); writeFileSync(join(t1, 'spec.md'), '# Foo\nspec body');
  const t2 = join(tasksDir, 'T101-bar'); mkdirSync(t2); writeFileSync(join(t2, 'status.txt'), 'PARTIAL - in progress'); writeFileSync(join(t2, 'qa.md'), '# Bar\nqa body');
  const t3 = join(tasksDir, 'T102-baz'); mkdirSync(t3); writeFileSync(join(t3, 'status.txt'), 'BACKLOG - planned'); writeFileSync(join(t3, 'spec.md'), '# Baz\nspec body');
  const t4 = join(tasksDir, 'T103-dangling'); mkdirSync(t4); // no status.txt, no spec
  return { hermesRoot, monorepoRoot };
}

test('isTaskQuery detects task-related questions', () => {
  for (const q of ['task aktif', 'mapping task', 'cek backlog sekarang', 'status sprint', 'mission progress']) {
    assert.equal(isTaskQuery(q), true, `expected task query: ${q}`);
  }
  assert.equal(isTaskQuery('apa itu javascript debounce'), false);
});

test('getTaskIndex parses Hermes ledger and SmartPOS task dirs', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  assert.equal(idx.hermes.length, 3);
  assert.equal(idx.smartpos.length, 4);
  const summary = summarizeTaskIndex(idx);
  assert.equal(summary.hermes.completed + summary.hermes.in_progress + summary.hermes.planned + summary.hermes.cancelled + summary.hermes.unknown, 3);
  assert.equal(summary.smartpos.completed, 1);
  assert.equal(summary.smartpos.in_progress, 1);
  assert.equal(summary.smartpos.planned, 1);
  assert.equal(summary.smartposDangling.length, 1);
});

test('Hermes tasks default willHermesDoIt=false (assistant posture)', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  for (const r of idx.hermes) assert.equal(r.willHermesDoIt, false);
  for (const r of idx.smartpos) assert.equal(r.willHermesDoIt, false);
});

test('formatTaskAnswer separates Hermes vs SmartPOS layers', () => {
  const fx = makeFixture();
  const idx = getTaskIndex(fx);
  const out = formatTaskAnswer({ question: 'task aktif', index: idx, compact: true });
  assert.match(out, /Hermes \(membangun framework\)/);
  assert.match(out, /SmartPOS \(produk Anda\)/);
  assert.match(out, /asisten/i);
});
