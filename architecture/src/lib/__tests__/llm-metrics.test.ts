import test from 'node:test';
import assert from 'node:assert/strict';
import { recordLlmMetric, getLlmMetricsSummary, clearLlmMetricsForTest } from '../server/llm-metrics.js';

test('llm-metrics: aggregates by role with avg latency and error rate', () => {
  clearLlmMetricsForTest();
  recordLlmMetric({ role: 'planner', model: 'Planner', provider: '9router_local', inputTokensEst: 1000, outputLength: 500, latencyMs: 800, status: 'ok', escalationHops: 0, at: new Date().toISOString() });
  recordLlmMetric({ role: 'planner', model: 'Planner', provider: '9router_local', inputTokensEst: 1200, outputLength: 600, latencyMs: 1200, status: 'ok', escalationHops: 0, at: new Date().toISOString() });
  recordLlmMetric({ role: 'planner', model: 'Planner', provider: '9router_local', inputTokensEst: 800, outputLength: 0, latencyMs: 30000, status: 'timeout', escalationHops: 1, at: new Date().toISOString() });
  const s = getLlmMetricsSummary();
  assert.equal(s.total, 3);
  assert.equal(s.byRole.planner.count, 3);
  assert.equal(s.byRole.planner.avgLatencyMs, Math.round((800 + 1200 + 30000) / 3));
  assert.ok(s.byRole.planner.errorRate > 30);
  assert.equal(s.byStatus.ok, 2);
  assert.equal(s.byStatus.timeout, 1);
});

test('llm-metrics: recent buffer trims old entries above 500', () => {
  clearLlmMetricsForTest();
  for (let i = 0; i < 520; i++) {
    recordLlmMetric({ role: 'rag', model: 'm', provider: 'p', inputTokensEst: 1, outputLength: 1, latencyMs: 1, status: 'ok', escalationHops: 0, at: new Date().toISOString() });
  }
  assert.equal(getLlmMetricsSummary().total, 500);
});
