import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTokenBurnSummaryQuery, closeWorkspaceStatePool, generateSessionToken } from '../conversation/workspace-state.js';

test('generateSessionToken uses a long unpredictable hex suffix', () => {
  const a = generateSessionToken('n8n', 'user@example.com');
  const b = generateSessionToken('n8n', 'user@example.com');
  assert.notEqual(a, b);
  assert.match(a, /^n8n-userexamplecom-[a-z0-9]+-[a-f0-9]{32}$/);
});

test('buildTokenBurnSummaryQuery parameterizes project slug and clamps days', () => {
  const injected = "x' OR true --";
  const q = buildTokenBurnSummaryQuery(injected, 9999);
  assert.equal(q.values[0], 365);
  assert.equal(q.values[1], injected);
  assert.match(q.text, /p\.slug = \$2/);
  assert.doesNotMatch(q.text, /OR true/);
  assert.doesNotMatch(q.text, /9999/);
});

test('buildTokenBurnSummaryQuery works without project filter', () => {
  const q = buildTokenBurnSummaryQuery(undefined, 0);
  assert.deepEqual(q.values, [1]);
  assert.doesNotMatch(q.text, /p\.slug =/);
});

test('closeWorkspaceStatePool is safe without an active pool', async () => {
  await closeWorkspaceStatePool();
});
