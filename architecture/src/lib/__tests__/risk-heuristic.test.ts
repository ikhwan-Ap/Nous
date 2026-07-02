import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPathRisk, assessTextRisk, comprehensiveRiskAssessment, HIGH_RISK_ZONES, tagUnknownSensitive } from '../analysis/risk-heuristic.js';

test('assessPathRisk marks known high-risk zone', () => {
  const r = assessPathRisk('apps/backend/src/payment/gateway.ts');
  assert.equal(r.domain, 'known_zone');
  assert.equal(r.riskLevel, 'high');
  assert.equal(r.policyGate, 'P-001');
});

test('tagUnknownSensitive marks unknown sensitive paths only', () => {
  const tags = tagUnknownSensitive(['packages/foo/auth-helper.ts', HIGH_RISK_ZONES[0] + 'guard.ts']);
  assert.equal(tags.length, 1);
  assert.equal(tags[0].domain, 'rbac');
  assert.equal(tags[0].policyGate, 'P-005');
});

test('assessTextRisk detects tenant and stock domains', () => {
  const matches = assessTextRisk('cek tenant isolation dan stock cutover');
  assert.ok(matches.some((m) => m.domain === 'tenant'));
  assert.ok(matches.some((m) => m.domain === 'stock'));
});

test('comprehensiveRiskAssessment returns highest detected risk', () => {
  const r = comprehensiveRiskAssessment(['src/tenant/context.ts'], 'payment gateway');
  assert.equal(r.overallRisk, 'critical');
  assert.ok(r.unknownSensitive.length > 0 || r.textMatches.length > 0);
});
