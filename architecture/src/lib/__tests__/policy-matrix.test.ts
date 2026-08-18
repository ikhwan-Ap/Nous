import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePolicy, formatPolicyAnswer, formatPolicySources, phase4Policies } from '../analysis/policy-matrix.js';

test('policy matrix has 13 entries P-001..P-013', () => {
  assert.equal(phase4Policies.length, 13);
  assert.equal(phase4Policies[0].id, 'P-001');
  assert.equal(phase4Policies[12].id, 'P-013');
});

test('enabling runtime and auto-fix is BLOCKED', () => {
  const result = evaluatePolicy('enable phase 4 runtime and autonomous auto-fix');
  assert.equal(result.verdict, 'BLOCKED');
  assert.equal(result.runtimeEnabled, false);
  assert.ok(result.matchedPolicies.some((p) => p.id === 'P-003'));
  assert.ok(result.blockedOperations.length > 0);
});

test('read-only evaluation passes', () => {
  const result = evaluatePolicy('read-only audit RBAC permission plan');
  assert.equal(result.verdict, 'PASS_READ_ONLY');
  assert.ok(result.matchedPolicies.some((p) => p.id === 'P-005'));
  assert.equal(result.blockedOperations.length, 0);
});

test('mixed intent: execution verb dominates read-only words', () => {
  const result = evaluatePolicy('audit lalu ubah permission cashier');
  assert.equal(result.verdict, 'NEEDS_PM_APPROVAL');
});

test('execution intent without read-only needs PM approval', () => {
  const result = evaluatePolicy('migrate subscription entitlement schema');
  assert.equal(result.verdict, 'NEEDS_PM_APPROVAL');
});

test('stock cutover is BLOCKED', () => {
  const result = evaluatePolicy('stock final cutover remove Product.stock dual-write');
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.matchedPolicies.some((p) => p.id === 'P-009'));
});

test('empty action is BLOCKED', () => {
  const result = evaluatePolicy('');
  assert.equal(result.verdict, 'BLOCKED');
});

test('formatPolicyAnswer always reports NOT_ENABLED runtime', () => {
  const result = evaluatePolicy('read-only audit tenant scope');
  const text = formatPolicyAnswer('read-only audit tenant scope', result);
  assert.match(text, /Runtime {2}: NOT_ENABLED/);
  assert.match(text, /Verdict {2}: PASS_READ_ONLY/);
});

test('formatPolicySources with explicit slug emits project-specific citations', () => {
  const result = evaluatePolicy('read-only audit RBAC permission plan');
  const text = formatPolicySources('read-only audit RBAC permission plan', result, 'alpha-project');
  assert.match(text, /projects\/alpha-project\/business_flow_briefs\/rbac-permission\.md/);
  assert.doesNotMatch(text, /my-monorepo/);
});

test('formatPolicySources without slug omits project citations and notes missing binding', () => {
  const result = evaluatePolicy('read-only audit RBAC permission plan');
  const text = formatPolicySources('read-only audit RBAC permission plan', result);
  assert.doesNotMatch(text, /projects\//);
  assert.match(text, /Project-specific citations omitted: no active project binding/);
});

test('formatPolicySources ignores invalid slug like a path traversal attempt', () => {
  const result = evaluatePolicy('read-only audit RBAC permission plan');
  const text = formatPolicySources('read-only audit RBAC permission plan', result, '../evil');
  assert.doesNotMatch(text, /projects\//);
  assert.match(text, /Project-specific citations omitted: no active project binding/);
});

test('formatPolicySources always includes generic governance docs', () => {
  const result = evaluatePolicy('read-only audit RBAC permission plan');
  const withSlug = formatPolicySources('read-only audit RBAC permission plan', result, 'alpha-project');
  const withoutSlug = formatPolicySources('read-only audit RBAC permission plan', result);
  for (const text of [withSlug, withoutSlug]) {
    assert.match(text, /PHASE_4_RISK_POLICY_MATRIX_DRAFT\.md/);
    assert.match(text, /NOUS_MISSION_BOUNDARY\.md/);
  }
});
