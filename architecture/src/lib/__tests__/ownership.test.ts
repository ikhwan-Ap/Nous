import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveOwnership, formatOwnershipBlock } from '../tools/ownership.js';

test('resolveOwnership classifies RBAC change as high-risk PM gated work', () => {
  const result = resolveOwnership('tolong ubah permission cashier dan role owner', 'rbac');
  assert.equal(result.intentKind, 'change');
  assert.equal(result.riskLevel, 'high');
  assert.ok(result.policies.includes('P-005'));
  assert.equal(result.pmGateRequired, true);
  assert.ok(result.ownerRoles.some((role) => role.includes('Architect')));
  assert.ok(result.reviewChain.includes('Risk'));
});

test('resolveOwnership keeps RBAC listing as read-only question', () => {
  const result = resolveOwnership('list role rbac yang ada saat ini', 'rbac');
  assert.equal(result.intentKind, 'question');
  assert.equal(result.riskLevel, 'high');
  assert.ok(result.policies.includes('P-005'));
  assert.equal(result.pmGateRequired, false);
  assert.equal(result.blocked, false);
});

test('resolveOwnership blocks final decision mutation by default', () => {
  const result = resolveOwnership('update FINAL_DECISIONS.md untuk approve cutover', 'governance');
  assert.equal(result.intentKind, 'change');
  assert.equal(result.blocked, true);
  assert.equal(result.pmGateRequired, true);
  assert.match(result.blockedReason || '', /blocked by default|forbidden/i);
});

test('formatOwnershipBlock exposes owner and gate', () => {
  const block = formatOwnershipBlock(resolveOwnership('implement tenant branch scope change', 'tenant'));
  assert.match(block, /OWNERSHIP & GATE/);
  assert.match(block, /PM gate\s+: YA/);
  assert.match(block, /Review\s+:/);
});
