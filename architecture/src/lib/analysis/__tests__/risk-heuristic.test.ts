import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPathRisk, tagUnknownSensitive } from '../risk-heuristic.js';

test('assessPathRisk classifies generic technical risk paths', () => {
  assert.deepEqual(assessPathRisk('src/auth/guard.ts'), {
    domain: 'authorization',
    riskLevel: 'high',
    reason: 'Path matches authorization heuristic: src/auth/guard.ts',
  });
  assert.equal(assessPathRisk('src/tenant/isolation.ts').riskLevel, 'critical');
  assert.equal(assessPathRisk('db/schema.sql').riskLevel, 'high');
  assert.equal(assessPathRisk('ops/cutover.ts').riskLevel, 'high');
  assert.equal(assessPathRisk('src/features/payment.ts').riskLevel, null);
  assert.equal(assessPathRisk('src/features/catalog.ts').riskLevel, null);
});

test('tagUnknownSensitive returns only matching paths', () => {
  const tags = tagUnknownSensitive(['src/auth/guard.ts', 'src/features/catalog.ts']);
  assert.deepEqual(tags, [{
    path: 'src/auth/guard.ts',
    tag: 'risk_candidate:authorization',
    domain: 'authorization',
    riskLevel: 'high',
  }]);
});
