import test from 'node:test';
import assert from 'node:assert/strict';
import { isRuntimeEnabled, isAutonomousAllowed, runtimeLabel, runtimeMode, runtimeStateSummary } from '../core/runtime-state.js';

test('isRuntimeEnabled accepts true/1/yes (case-insensitive)', () => {
  for (const v of ['true', 'TRUE', '1', 'yes', 'YES']) assert.equal(isRuntimeEnabled(v), true);
  for (const v of ['', 'false', '0', 'no', 'undefined']) assert.equal(isRuntimeEnabled(v), false);
});

test('runtimeLabel reflects flag', () => {
  assert.equal(runtimeLabel(true), 'ENABLED');
  assert.equal(runtimeLabel(false), 'NOT_ENABLED');
});

test('runtimeMode reflects flag', () => {
  assert.equal(runtimeMode(true), 'analysis_with_policy');
  assert.equal(runtimeMode(false), 'analysis_only_read_only');
});

test('isAutonomousAllowed defaults false even when runtime enabled (P-003 still BLOCKED by separate flag)', () => {
  assert.equal(isAutonomousAllowed(''), false);
  assert.equal(isAutonomousAllowed('true'), true);
});

test('runtimeStateSummary keeps writeAccess=false until executor wiring (A8 deferred)', () => {
  const s = runtimeStateSummary();
  assert.equal(s.writeAccess, false);
});
