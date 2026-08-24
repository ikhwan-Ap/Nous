import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K1_ELIGIBILITY_CONTRACT_VERSION,
  classifyK1Eligibility,
  type AcceptedEvidenceMetadata,
  type EvidenceRecheckReceipt,
} from '../eligibility.js';

const metadata = (overrides: Partial<AcceptedEvidenceMetadata> = {}): AcceptedEvidenceMetadata => ({
  projectId: 'project-1',
  evidenceId: 'evidence-1',
  contentDigest: 'a'.repeat(64),
  sizeBytes: 512,
  sourceClass: 'architecture',
  schemaVersion: 1,
  ...overrides,
});

const receipt = (
  overrides: Partial<EvidenceRecheckReceipt> = {},
): EvidenceRecheckReceipt => ({
  outcome: 'verified',
  projectId: 'project-1',
  evidenceId: 'evidence-1',
  contentDigest: 'a'.repeat(64),
  sizeBytes: 512,
  sourceClass: 'architecture',
  containmentOk: true,
  available: true,
  digestOk: true,
  classOk: true,
  ...overrides,
});

test('returns a bounded typed host-dispatch intent only for a current matching verified recheck', () => {
  const result = classifyK1Eligibility({ metadata: metadata(), recheck: receipt() });

  assert.equal(result.eligible, true);
  if (!result.eligible) return;
  assert.equal(result.contractVersion, K1_ELIGIBILITY_CONTRACT_VERSION);
  assert.match(result.hostDispatchIntent.intentId, /^knowledge_dispatch_[0-9a-f]{32}$/);
  assert.match(result.hostDispatchIntent.jobId, /^job_[0-9a-f]{32}$/);
  assert.deepEqual(result.hostDispatchIntent, {
    contractVersion: K1_ELIGIBILITY_CONTRACT_VERSION,
    intentId: result.hostDispatchIntent.intentId,
    jobId: result.hostDispatchIntent.jobId,
    projectId: 'project-1',
    evidenceId: 'evidence-1',
    contentDigest: 'a'.repeat(64),
    sizeBytes: 512,
    sourceClass: 'architecture',
    schemaVersion: 1,
  });
  assert.equal('sourceBody' in result.hostDispatchIntent, false);
  assert.equal('prompt' in result.hostDispatchIntent, false);
  assert.equal('transcript' in result.hostDispatchIntent, false);
  assert.equal('model' in result.hostDispatchIntent, false);
});

test('keeps K1 host-dispatch identity stable for an exact replay and separates each bound source identity', () => {
  const first = classifyK1Eligibility({ metadata: metadata(), recheck: receipt() });
  const replay = classifyK1Eligibility({ metadata: metadata(), recheck: receipt() });
  assert.equal(first.eligible && replay.eligible, true);
  if (!first.eligible || !replay.eligible) return;
  assert.equal(replay.hostDispatchIntent.intentId, first.hostDispatchIntent.intentId);
  assert.equal(replay.hostDispatchIntent.jobId, first.hostDispatchIntent.jobId);

  const identities = new Set<string>();
  for (const changes of [
    {},
    { projectId: 'project-2' },
    { evidenceId: 'evidence-2' },
    { contentDigest: 'b'.repeat(64) },
    { sourceClass: 'ratified_decision' as const },
  ]) {
    const changedMetadata = metadata(changes);
    const changedReceipt = receipt(changes);
    const result = classifyK1Eligibility({ metadata: changedMetadata, recheck: changedReceipt });
    assert.equal(result.eligible, true, JSON.stringify(changes));
    if (result.eligible) identities.add(result.hostDispatchIntent.intentId);
  }
  assert.equal(identities.size, 5);
});

test('refuses every non-positive source recheck without a host-dispatch intent', () => {
  for (const recheck of [
    receipt({ outcome: 'ineligible' }),
    receipt({ outcome: 'unavailable', available: false }),
    receipt({ outcome: 'stale' }),
    receipt({ outcome: 'mismatch', digestOk: false }),
    receipt({ outcome: 'failed' }),
    receipt({ containmentOk: false }),
    receipt({ available: false }),
    receipt({ digestOk: false }),
    receipt({ classOk: false }),
  ]) {
    const result = classifyK1Eligibility({ metadata: metadata(), recheck });
    assert.equal(result.eligible, false, JSON.stringify(recheck));
    if (!result.eligible) assert.equal(result.hostDispatchIntent, null);
  }
});

test('refuses a receipt whose accepted project, evidence, digest, size, or class differs', () => {
  for (const changes of [
    { projectId: 'project-2' },
    { evidenceId: 'evidence-2' },
    { contentDigest: 'b'.repeat(64) },
    { sizeBytes: 513 },
    { sourceClass: 'ratified_decision' as const },
  ]) {
    const result = classifyK1Eligibility({ metadata: metadata(), recheck: receipt(changes) });
    assert.equal(result.eligible, false, JSON.stringify(changes));
    if (!result.eligible) {
      assert.equal(result.reason, 'recheck_identity_mismatch');
      assert.equal(result.hostDispatchIntent, null);
    }
  }
});

test('rejects undeclared source metadata instead of accepting raw bodies or provider fields', () => {
  const rawMetadata = {
    ...metadata(),
    sourceBody: 'private document body',
  };
  const providerReceipt = {
    ...receipt(),
    model: 'provider-owned-model',
  };
  for (const input of [
    { metadata: rawMetadata, recheck: receipt() },
    { metadata: metadata(), recheck: providerReceipt },
  ]) {
    const result = classifyK1Eligibility(input);
    assert.equal(result.eligible, false);
    if (!result.eligible) {
      assert.equal(result.reason, 'input_invalid');
      assert.equal(result.hostDispatchIntent, null);
    }
  }
});

test('rejects ineligible class and non-canonical evidence identity before it can form an intent', () => {
  for (const changedMetadata of [
    metadata({ sourceClass: 'discovery_checkpoint' as never }),
    metadata({ contentDigest: 'A'.repeat(64) }),
    metadata({ contentDigest: 'a'.repeat(63) }),
    metadata({ sizeBytes: -1 }),
    metadata({ schemaVersion: 2 as never }),
  ]) {
    const result = classifyK1Eligibility({ metadata: changedMetadata, recheck: receipt() });
    assert.equal(result.eligible, false);
    if (!result.eligible) assert.equal(result.hostDispatchIntent, null);
  }
});
