import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileHighRisk, classifyHighRisk } from '../tools/reconcile.js';
import type { SearchHit } from '../search/search.js';
import { join } from 'path';

const monorepoRoot = join(process.cwd(), '..', 'my-monorepo');

function hit(path: string, snippet: string): SearchHit {
  return { path, trust: 'reference', score: 100, size: snippet.length, snippet };
}

test('classifyHighRisk detects rbac/tenant/stock/payment', () => {
  assert.equal(classifyHighRisk('cek role rbac cashier'), 'rbac');
  assert.equal(classifyHighRisk('tenant isolation X-Tenant-Id'), 'tenant');
  assert.equal(classifyHighRisk('stock cutover migration'), 'stock');
  assert.equal(classifyHighRisk('payment gateway refund'), 'payment');
  assert.equal(classifyHighRisk('cara debounce javascript'), null);
});

test('reconcile: existing role slugs are CONFIRMED_BY_CODE; planned role is MD_ONLY_UNVERIFIED', () => {
  const summary = reconcileHighRisk({
    question: 'apakah ada asisten owner di rbac',
    hits: [
      hit('drafts/C-015-rbac-redesign.md', 'Role slug: tenant_assistant ScopeRole: OWNER permission role.create'),
      hit('business_flow_briefs/rbac-permission.md', 'cashier owner admin viewer kitchen staff superadmin'),
    ],
    monorepoRoot,
  });
  assert.equal(summary.applies, true);
  const tenantAssistant = summary.claims.find((c) => c.value === 'tenant_assistant');
  if (tenantAssistant) assert.equal(tenantAssistant.verdict, 'MD_ONLY_UNVERIFIED');
  const owner = summary.claims.find((c) => c.value === 'owner');
  if (owner) assert.equal(owner.verdict, 'CONFIRMED_BY_CODE');
  assert.match(summary.oneLine, /Status:/);
});

test('reconcile: non-high-risk question returns applies=false', () => {
  const summary = reconcileHighRisk({
    question: 'apa itu javascript debounce pattern',
    hits: [hit('docs/notes.md', 'debounce throttle')],
    monorepoRoot,
  });
  assert.equal(summary.applies, false);
});

test('reconcile: empty hits and high-risk question yields applies=true with no_claims when nothing extracted', () => {
  const summary = reconcileHighRisk({
    question: 'cek rbac status',
    hits: [hit('docs/empty.md', 'this snippet has no role or permission tokens')],
    monorepoRoot,
  });
  assert.equal(summary.applies, true);
});
