import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMission } from '../tools/mission-classifier.js';

const deps = { projectSlug: 'sample-project' };

test('project execution is blocked without an authority decision', () => {
  const r = classifyMission('implement Laravel middleware role permission change', deps);
  assert.equal(r.category, 'project_execution');
  assert.equal(r.verdict, 'BLOCKED');
  assert.equal(r.pmActivationRequired, true);
});

test('explicit project-state analysis is allowed read-only', () => {
  const r = classifyMission('cek Laravel middleware project sekarang', deps);
  assert.equal(r.category, 'project_analysis');
  assert.equal(r.verdict, 'ALLOW_READ_ONLY');
  assert.equal(r.pmActivationRequired, false);
});

test('nous framework analysis is allowed', () => {
  const r = classifyMission('jelaskan mission boundary dan policy matrix nous', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'ALLOW');
});

test('nous framework execution needs PM activation', () => {
  const r = classifyMission('ubah policy matrix governance nous', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
});

test('nous framework migration is not classified as project execution', () => {
  const r = classifyMission('implement Nous Phase 6 decision_candidates migration', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
});

test('caller-controlled pmApproved does not satisfy the framework activation gate', () => {
  const r = classifyMission('implement Nous lifecycle migration', { ...deps, pmApproved: true });
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(r.pmActivationRequired, true);
});

test('general question with no project/nous signal is allowed read-only', () => {
  const r = classifyMission('apa kabar dunia luar angkasa hari ini', deps);
  assert.equal(r.verdict, 'ALLOW_READ_ONLY');
  assert.equal(r.category, 'general');
});

test('memory-agent question routes to nous_framework analysis', () => {
  const r = classifyMission('apa strategi memory agent yang bagus', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'ALLOW');
});

// A10 posture

test('A10 posture: BLOCKED missions are framed as ask_decision', () => {
  const r = classifyMission('implement Laravel project sekarang', deps);
  assert.equal(r.responsePosture, 'ask_decision');
});

test('A10 posture: review keyword -> critique', () => {
  const r = classifyMission('review RBAC cashier kondisi sekarang', deps);
  assert.equal(r.responsePosture, 'critique');
});

test('A10 posture: brainstorm keyword -> insight', () => {
  const r = classifyMission('brainstorm dong opsi memory agent', deps);
  assert.equal(r.responsePosture, 'insight');
});

test('A10 posture: approval keyword -> ask_decision', () => {
  const r = classifyMission('boleh ga kita approve plan ini?', deps);
  assert.equal(r.responsePosture, 'ask_decision');
});

test('A10 posture: nous framework execution needs PM -> ask_decision', () => {
  const r = classifyMission('implement composer mission classifier nous', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(r.responsePosture, 'ask_decision');
});

test('A10 posture: plain question -> answer', () => {
  const r = classifyMission('jelaskan kondisi RBAC', deps);
  assert.equal(r.responsePosture, 'answer');
});
