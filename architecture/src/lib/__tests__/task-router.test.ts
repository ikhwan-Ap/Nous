import test from 'node:test';
import assert from 'node:assert/strict';
import { routeTask } from '../tools/task-router.js';
import type { MissionClassification } from '../tools/mission-classifier.js';
import type { SearchHit } from '../search/search.js';

function mission(over: Partial<MissionClassification> = {}): MissionClassification {
  return {
    category: 'smartpos_analysis',
    verdict: 'ALLOW_READ_ONLY',
    responsePosture: 'answer',
    postureReason: 'plain',
    reasons: [],
    matchedBoundary: [],
    pmActivationRequired: false,
    projectSlug: 'my-monorepo',
    ...over,
  };
}

function hits(n: number, score = 100): SearchHit[] {
  const out: SearchHit[] = [];
  for (let i = 0; i < n; i++) out.push({ path: `p/${i}.md`, trust: 'curated', snippet: 'x', score, size: 100 });
  return out;
}

test('routeTask: memory hit serves cache', () => {
  const r = routeTask({ userInput: 'cek RBAC', mission: mission(), evidence: [], memoryHit: true, memoryConfidence: 90 });
  assert.equal(r.complexity, 'memory');
  assert.equal(r.primaryRole, null);
  assert.equal(r.verdict, 'auto_answer');
});

test('routeTask: BLOCKED execution returns blocked verdict, route ready', () => {
  const r = routeTask({ userInput: 'kerjakan C-016', mission: mission({ verdict: 'BLOCKED', responsePosture: 'ask_decision', pmActivationRequired: true }), evidence: [], memoryHit: false });
  assert.equal(r.complexity, 'execution');
  assert.equal(r.primaryRole, 'architect');
  assert.equal(r.verdict, 'blocked');
});

test('routeTask: NEEDS_PM_ACTIVATION still routes execution but verdict needs_pm_review', () => {
  const r = routeTask({ userInput: 'apply schema migration', mission: mission({ verdict: 'NEEDS_PM_ACTIVATION', responsePosture: 'handoff', pmActivationRequired: true }), evidence: [], memoryHit: false });
  assert.equal(r.complexity, 'execution');
  assert.equal(r.verdict, 'needs_pm_review');
});

test('routeTask: deep reasoning routes to architect', () => {
  const r = routeTask({ userInput: 'rancang arsitektur multi-tenant baru untuk SmartPOS', mission: mission({ responsePosture: 'insight' }), evidence: hits(2), memoryHit: false });
  assert.equal(r.complexity, 'high');
  assert.equal(r.primaryRole, 'architect');
});

test('routeTask: short read-only with sparse evidence -> light_simple', () => {
  const r = routeTask({ userInput: 'cek RBAC cashier', mission: mission(), evidence: hits(2), memoryHit: false });
  assert.equal(r.complexity, 'simple');
  assert.equal(r.primaryRole, 'light_simple');
});

test('routeTask: short read-only with rich evidence -> light_rag', () => {
  const r = routeTask({ userInput: 'cek RBAC cashier role permission', mission: mission(), evidence: hits(5, 200), memoryHit: false });
  assert.equal(r.complexity, 'light_rag');
  assert.equal(r.primaryRole, 'light_rag');
});

test('routeTask: default falls to medium planner', () => {
  const longInput = 'review stock migration plan: bagaimana dampak ke laundry dan restoran kalau dijalankan minggu depan dengan tetap menjaga backward-compat dan PM gate'.repeat(2);
  const r = routeTask({ userInput: longInput, mission: mission(), evidence: hits(4, 80), memoryHit: false });
  assert.equal(r.complexity, 'medium');
  assert.equal(r.primaryRole, 'planner');
});
