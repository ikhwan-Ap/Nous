import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMission } from '../mission-classifier.js';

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

test('general question with no project/nous signal is allowed read-only', () => {
  const r = classifyMission('apa kabar dunia luar angkasa hari ini', deps);
  assert.equal(r.verdict, 'ALLOW_READ_ONLY');
  assert.equal(r.category, 'general');
});

test('memory lifecycle question is Nous framework analysis', () => {
  const r = classifyMission('apa strategi memory lifecycle yang bagus', deps);
  assert.equal(r.category, 'nous_framework');
  assert.equal(r.verdict, 'ALLOW');
});
