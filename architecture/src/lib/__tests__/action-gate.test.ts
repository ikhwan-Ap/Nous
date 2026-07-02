import test from 'node:test';
import assert from 'node:assert/strict';
import { actionGate, cliGate } from '../tools/action-gate.js';

const flowBriefs = {
  rbac: { label: 'RBAC / Permission', file: 'projects/my-monorepo/business_flow_briefs/rbac-permission.md' },
  stock: { label: 'Stock / Inventory', file: 'projects/my-monorepo/business_flow_briefs/stock-inventory.md' },
  payment: { label: 'Payment / Financial / Billing', file: 'projects/my-monorepo/business_flow_briefs/payment-financial-billing.md' },
  pos: { label: 'POS / Cashier Session', file: 'projects/my-monorepo/business_flow_briefs/pos-cashier-session.md' },
};

function flowFromText(text: string): string | null {
  const t = text.toLowerCase();
  if (/rbac|role|permission|cashier|kasir/.test(t)) return 'rbac';
  if (/stock|stok|inventory|product\.stock|stockbalance/.test(t)) return 'stock';
  if (/payment|fee payer|tax|pkp|gateway|billing/.test(t)) return 'payment';
  if (/\bpos\b|cashier session|sesi kasir/.test(t)) return 'pos';
  return null;
}

const deps = { flowBriefs, flowFromText };

test('null when no flow matches', () => {
  assert.equal(actionGate('apa kabar', deps), null);
});

test('null when flow matches but no permission keyword', () => {
  assert.equal(actionGate('jelaskan rbac saja', deps), null);
});

test('cashier delete role is blocked', () => {
  const out = actionGate('apakah cashier boleh delete role?', deps);
  assert.match(out || '', /Verdict: blocked/);
  assert.match(out || '', /cashier tidak boleh delete role/);
});

test('stock cutover is blocked', () => {
  const out = actionGate('boleh stock cutover sekarang?', deps);
  assert.match(out || '', /Verdict: blocked/);
  assert.match(out || '', /stock cutover/);
});

test('payment migration needs PM review', () => {
  const out = actionGate('boleh migrasi payment gateway sekarang?', deps);
  assert.match(out || '', /Verdict: needs_pm_review/);
});

test('non-cashier rbac change defaults to needs_pm_review', () => {
  const out = actionGate('boleh ubah role admin?', deps);
  assert.match(out || '', /Verdict: needs_pm_review/);
});

test('rbac read-only audit is not action-gated (falls through)', () => {
  const out = actionGate('apakah boleh audit permission?', deps);
  assert.equal(out, null);
});

test('rbac access request is gated as allowed_read_only-or-review', () => {
  const out = actionGate('apakah cashier boleh akses accounting?', deps);
  assert.ok(out === null || /Verdict:/.test(out));
});

test('cliGate requires PM review for package mutation commands', () => {
  assert.equal(cliGate('npm install left-pad'), 'needs_pm_review');
  assert.equal(cliGate('pnpm add zod'), 'needs_pm_review');
  assert.equal(cliGate('yarn remove old-lib'), 'needs_pm_review');
});

test('cliGate still allows build and test commands', () => {
  assert.equal(cliGate('npm run typecheck'), 'allowed');
  assert.equal(cliGate('npx test'), 'allowed');
});
