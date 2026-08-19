import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyIntentKind,
  formatOwnershipBlock,
  isReadOnlyIntent,
  resolveOwnership,
} from '../ownership.js';

test('resolveOwnership requires authority for mutation intent', () => {
  const result = resolveOwnership('ubah authorization guard', 'authorization');
  assert.equal(result.intentKind, 'change');
  assert.equal(result.riskLevel, 'high');
  assert.deepEqual(result.policies, []);
  assert.equal(result.pmGateRequired, true);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.reviewChain, ['Planner', 'Reviewer', 'Project authority']);
});

test('mutation signals take precedence over question phrasing', () => {
  const question = 'bagaimana cara ubah credential production?';
  assert.equal(classifyIntentKind(question), 'change');
  assert.equal(isReadOnlyIntent(question), false);
  assert.equal(resolveOwnership(question, 'authorization').blocked, true);
});

test('read-only intent requires a read signal without mutation', () => {
  for (const question of ['review repository', 'list authorization guards', 'cek status']) {
    assert.equal(isReadOnlyIntent(question), true, question);
  }
  assert.equal(isReadOnlyIntent('run something'), false);
});

test('resolveOwnership keeps listing as a read-only question', () => {
  const result = resolveOwnership('list authorization guards saat ini', 'authorization');
  assert.equal(result.intentKind, 'question');
  assert.equal(result.riskLevel, 'low');
  assert.equal(result.pmGateRequired, false);
  assert.equal(result.blocked, false);
  assert.deepEqual(result.ownerRoles, ['Current agent']);
});

test('resolveOwnership blocks authority record mutation by default', () => {
  const result = resolveOwnership('update authority record untuk approve migration', 'governance');
  assert.equal(result.intentKind, 'change');
  assert.equal(result.blocked, true);
  assert.equal(result.pmGateRequired, true);
  assert.match(result.blockedReason || '', /validated authority/i);
});

test('formatOwnershipBlock exposes owner and authority requirement', () => {
  const block = formatOwnershipBlock(resolveOwnership('implement isolation boundary change', 'isolation'));
  assert.match(block, /OWNERSHIP & GATE/);
  assert.match(block, /Authority\s+: required before execution/);
  assert.match(block, /Review\s+:/);
});
