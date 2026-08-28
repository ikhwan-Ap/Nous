import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNAL_RULES, matchRules, highestTier } from '../signal-rules.js';

test('SIGNAL_RULES and nested payloads are frozen against importer mutation', () => {
  assert.equal(Object.isFrozen(SIGNAL_RULES), true);
  assert.throws(() => (SIGNAL_RULES as unknown as unknown[]).push({}), TypeError);

  for (const rule of SIGNAL_RULES) {
    assert.equal(Object.isFrozen(rule), true, rule.id);
    assert.throws(() => {
      (rule as unknown as { tier: string }).tier = 'SIGNAL_CRITICAL';
    }, TypeError);
    if (rule.sizeCondition) {
      assert.equal(Object.isFrozen(rule.sizeCondition), true, rule.id);
      assert.throws(() => {
        (rule.sizeCondition as unknown as { max: number }).max = Number.MAX_SAFE_INTEGER;
      }, TypeError);
    }
  }
});

test('mutation attempts cannot escalate later signal classification', () => {
  const greeting = SIGNAL_RULES.find((rule) => rule.id === 'SR-001');
  assert.ok(greeting);
  assert.throws(() => {
    (greeting as unknown as { tier: string }).tier = 'SIGNAL_CRITICAL';
  }, TypeError);
  assert.equal('compile' in greeting.pattern, false, 'shared matchers expose no mutating RegExp API');
  assert.throws(() => {
    RegExp.prototype.compile.call(greeting.pattern, '.*', 'i');
  }, TypeError, 'RegExp internal slots must be unreachable from the shared matcher');
  assert.equal(highestTier(matchRules('halo', 4)), 'SIGNAL_LIGHT');
  assert.equal(highestTier(matchRules('resep nasi goreng', 17)), null);
});

test('representative fixed signal classification remains unchanged', () => {
  assert.equal(highestTier(matchRules('halo', 4)), 'SIGNAL_LIGHT');
  assert.equal(highestTier(matchRules('deploy to production now', 24)), 'SIGNAL_CRITICAL');
  assert.equal(highestTier(matchRules('prisma migrate', 14)), 'SIGNAL_CRITICAL');
  assert.equal(highestTier(matchRules('convert 8 select to shadcn', 26)), 'SIGNAL_MECHANICAL');
  assert.equal(highestTier(matchRules('resep nasi goreng', 17)), null);
});
