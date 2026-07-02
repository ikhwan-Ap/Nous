import test from 'node:test';
import assert from 'node:assert/strict';
import { determineEscalationTier, formatEscalationResult, getEscalationVerdict, shouldEscalateToPm } from '../analysis/escalation-tier.js';

test('determineEscalationTier hard-blocks policy violations', () => {
  const r = determineEscalationTier({
    missingLineRef: false,
    formatError: false,
    evidenceConfidence: 90,
    authorityConflict: false,
    policyViolated: ['P-005'],
    writeIntent: false,
    pmActivated: true,
    retryCount: 0,
  });
  assert.equal(r.tier, 3);
  assert.equal(getEscalationVerdict(r.tier), 'BLOCKED');
  assert.equal(shouldEscalateToPm(r.tier), true);
});

test('determineEscalationTier blocks write intent without PM activation', () => {
  const r = determineEscalationTier({
    missingLineRef: false,
    formatError: false,
    evidenceConfidence: 90,
    authorityConflict: false,
    policyViolated: [],
    writeIntent: true,
    pmActivated: false,
    retryCount: 0,
  });
  assert.equal(r.tier, 3);
});

test('determineEscalationTier uses self-repair for missing line reference', () => {
  const r = determineEscalationTier({
    missingLineRef: true,
    formatError: false,
    evidenceConfidence: 90,
    authorityConflict: false,
    policyViolated: [],
    writeIntent: false,
    pmActivated: true,
    retryCount: 0,
  });
  assert.equal(r.tier, 0);
  assert.equal(r.canRetry, true);
});

test('formatEscalationResult includes tier and action', () => {
  const text = formatEscalationResult({ tier: 1, action: 'DISCUSS_FURTHER', pmRequired: false, canRetry: false, maxRetries: 0, reason: 'test' });
  assert.match(text, /Tier 1/);
  assert.match(text, /DISCUSS_FURTHER/);
});
