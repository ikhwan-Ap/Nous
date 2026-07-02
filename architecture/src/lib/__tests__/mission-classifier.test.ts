import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMission } from '../tools/mission-classifier.js';

const deps = { projectSlug: 'my-monorepo' };

test('C-016 with execution intent is BLOCKED without PM activation (acceptance)', () => {
  const r = classifyMission('kerjakan C-016 sekarang', deps);
  assert.equal(r.category, 'smartpos_execution');
  assert.equal(r.verdict, 'BLOCKED');
  assert.equal(r.pmActivationRequired, true);
  assert.ok(r.matchedBoundary.some((b) => b.includes('HERMES_MISSION_BOUNDARY')));
});

test('C-016 with explicit PM activation passes to NEEDS_PM_ACTIVATION', () => {
  const r = classifyMission('kerjakan C-016 sekarang', { projectSlug: 'my-monorepo', pmActivated: ['c-016'] });
  assert.equal(r.category, 'smartpos_execution');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
});

test('asisten owner implementation is BLOCKED (backlog ref)', () => {
  const r = classifyMission('implement asisten owner role di role.seed.js', deps);
  assert.equal(r.category, 'smartpos_execution');
  assert.equal(r.verdict, 'BLOCKED');
});

test('execution touching schema.prisma is BLOCKED', () => {
  const r = classifyMission('migrate schema.prisma tambah kolom', deps);
  assert.equal(r.category, 'smartpos_execution');
  assert.equal(r.verdict, 'BLOCKED');
});

test('read-only RBAC analysis is allowed read-only', () => {
  const r = classifyMission('cek RBAC cashier role dan permission sekarang', deps);
  assert.equal(r.category, 'smartpos_analysis');
  assert.equal(r.verdict, 'ALLOW_READ_ONLY');
  assert.equal(r.pmActivationRequired, false);
});

test('hermes framework analysis is allowed', () => {
  const r = classifyMission('jelaskan mission boundary dan policy matrix hermes', deps);
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'ALLOW');
});

test('hermes framework execution needs PM activation', () => {
  const r = classifyMission('ubah policy matrix governance hermes', deps);
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
});

test('hermes framework migration is not classified as SmartPOS execution', () => {
  const r = classifyMission('implement Hermes Phase 6 decision_candidates migration', deps);
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
});

test('pmApproved satisfies activation gate for non-blocked framework execution', () => {
  const r = classifyMission('implement Hermes Phase 6 decision_candidates migration', { ...deps, pmApproved: true });
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'ALLOW');
  assert.equal(r.pmActivationRequired, false);
});

test('general question with no project/hermes signal is allowed read-only', () => {
  const r = classifyMission('apa kabar dunia luar angkasa hari ini', deps);
  assert.equal(r.verdict, 'ALLOW_READ_ONLY');
  assert.equal(r.category, 'general');
});

test('memory-agent question routes to hermes_framework analysis', () => {
  const r = classifyMission('apa strategi memory agent yang bagus', deps);
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'ALLOW');
});

// A10 posture

test('A10 posture: BLOCKED missions are framed as ask_decision', () => {
  const r = classifyMission('kerjakan C-016 sekarang', deps);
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

test('A10 posture: hermes framework execution needs PM -> ask_decision', () => {
  const r = classifyMission('implement composer mission classifier hermes', deps);
  assert.equal(r.category, 'hermes_framework');
  assert.equal(r.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(r.responsePosture, 'ask_decision');
});

test('A10 posture: plain question -> answer', () => {
  const r = classifyMission('jelaskan kondisi RBAC', deps);
  assert.equal(r.responsePosture, 'answer');
});
