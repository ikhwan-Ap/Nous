import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  K2_PREFILTER_CONTRACT_VERSION,
  K2_PREFILTER_MIN_SIGNAL_BYTES,
  prefilterSemanticCapsule,
} from '../k2-prefilter.js';
import { buildSemanticCapsule, type SemanticCapsule, type SemanticCapsuleBinding } from '../semantic-capsule.js';
import { classifyK1Eligibility } from '../eligibility.js';
import {
  createKnowledgeDispatchService,
  type ClaimedKnowledgeDispatch,
  type KnowledgeDispatchRuntimeDependencies,
} from '../knowledge-dispatch-service.js';
import { deriveKnowledgeJobIdentity } from '../contracts.js';

const EMPTY_SHA256 = createHash('sha256').update(Buffer.alloc(0)).digest('hex');

const binding: SemanticCapsuleBinding = {
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

function makeCapsule(sizeBytes = 128, digest = 'a'.repeat(64)): SemanticCapsule {
  const decision = classifyK1Eligibility({
    metadata: {
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId: 'evidence-1',
      contentDigest: digest,
      sizeBytes,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    recheck: {
      outcome: 'verified',
      projectId: '11111111-1111-4111-8111-111111111111',
      evidenceId: 'evidence-1',
      contentDigest: digest,
      sizeBytes,
      sourceClass: 'architecture',
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  assert.equal(decision.eligible, true);
  if (!decision.eligible) throw new Error('expected eligible intent');
  const built = buildSemanticCapsule({
    projectSlug: 'nous',
    hostDispatchIntent: decision.hostDispatchIntent,
    binding,
    operationIdempotencyKey: decision.hostDispatchIntent.intentId,
  });
  assert.equal(built.ok, true);
  if (!built.ok) throw new Error('expected valid capsule');
  return built.value;
}

test('prefilter admits intact, current, non-empty, above-threshold capsules', () => {
  const capsule = makeCapsule(K2_PREFILTER_MIN_SIGNAL_BYTES);
  const res = prefilterSemanticCapsule(capsule);
  assert.equal(res.eligible, true);
  assert.equal(res.contractVersion, K2_PREFILTER_CONTRACT_VERSION);
});

test('prefilter rejects tampered capsules, untrusted/stale evidence, empty content, duplicates, and low-signal capsules with 0 model calls', () => {
  const valid = makeCapsule(128);

  const tampered = { ...valid, capsuleDigest: 'f'.repeat(64) };
  const tamperedRes = prefilterSemanticCapsule(tampered);
  assert.equal(tamperedRes.eligible, false);
  if (!tamperedRes.eligible) {
    assert.equal(tamperedRes.noopReason, 'capsule_invalid');
    assert.equal(tamperedRes.noopReceipt.modelCalls, 0);
  }

  const staleRes = prefilterSemanticCapsule(valid, { freshness: 'stale' });
  assert.equal(staleRes.eligible, false);
  if (!staleRes.eligible) {
    assert.equal(staleRes.noopReason, 'untrusted_or_stale_evidence');
    assert.equal(staleRes.noopReceipt.modelCalls, 0);
  }

  const untrustedRes = prefilterSemanticCapsule(valid, { trustVerified: false });
  assert.equal(untrustedRes.eligible, false);
  if (!untrustedRes.eligible) {
    assert.equal(untrustedRes.noopReason, 'untrusted_or_stale_evidence');
  }

  const zeroBytes = makeCapsule(0, 'a'.repeat(64));
  const zeroRes = prefilterSemanticCapsule(zeroBytes);
  assert.equal(zeroRes.eligible, false);
  if (!zeroRes.eligible) {
    assert.equal(zeroRes.noopReason, 'empty_content');
    assert.equal(zeroRes.noopReceipt.modelCalls, 0);
  }

  const emptyDigest = makeCapsule(64, EMPTY_SHA256);
  const emptyDigestRes = prefilterSemanticCapsule(emptyDigest);
  assert.equal(emptyDigestRes.eligible, false);
  if (!emptyDigestRes.eligible) {
    assert.equal(emptyDigestRes.noopReason, 'empty_content');
  }

  const dupRes = prefilterSemanticCapsule(valid, { seenContentDigests: new Set([valid.source.contentDigest]) });
  assert.equal(dupRes.eligible, false);
  if (!dupRes.eligible) {
    assert.equal(dupRes.noopReason, 'duplicate_content_digest');
    assert.equal(dupRes.noopReceipt.modelCalls, 0);
  }

  const tiny = makeCapsule(K2_PREFILTER_MIN_SIGNAL_BYTES - 1);
  const tinyRes = prefilterSemanticCapsule(tiny);
  assert.equal(tinyRes.eligible, false);
  if (!tinyRes.eligible) {
    assert.equal(tinyRes.noopReason, 'low_signal_size');
    assert.equal(tinyRes.noopReceipt.modelCalls, 0);
  }
});

test('knowledge dispatch service settles prefilter-ineligible capsules locally with 0 model calls', async () => {
  const projectId = '11111111-1111-4111-8111-111111111111';
  const tinyDigest = 'd'.repeat(64);
  const tinyCapsule = makeCapsule(4, tinyDigest);
  const jobIdentity = deriveKnowledgeJobIdentity({
    projectId,
    evidenceId: 'binding-1',
    contentDigest: tinyDigest,
    sizeBytes: 4,
    sourceClass: 'architecture',
    schemaVersion: 1,
  });
  assert.equal(jobIdentity.ok, true);
  if (!jobIdentity.ok) return;

  const claim: ClaimedKnowledgeDispatch = {
    projectId,
    projectSlug: 'nous',
    artifactId: 'art_tiny',
    job: {
      jobId: jobIdentity.value.jobId,
      evidenceId: 'binding-1',
      contentDigest: tinyDigest,
      sizeBytes: 4,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    lease: {
      jobId: jobIdentity.value.jobId,
      projectId,
      leaseId: 'claude-mcp-instance-1',
      attempt: 1,
      leaseEpoch: 1,
      generation: 1,
      leaseExpiresAt: '2099-01-01T00:00:00.000Z',
      state: 'leased',
    },
    binding,
  };

  let dispatchSemanticCalls = 0;
  let completedCalls = 0;
  const deps: KnowledgeDispatchRuntimeDependencies = {
    claimNext: async () => claim,
    handOff: async () => ({
      status: 'handed_off',
      contractVersion: 'k2_transport/v1',
      replayed: false,
      request: {
        contractVersion: 'k2_transport/v1',
        capsuleId: tinyCapsule.capsuleId,
        capsuleDigest: tinyCapsule.capsuleDigest,
        jobId: tinyCapsule.source.jobId,
        projectId: tinyCapsule.projectId,
        leaseId: claim.lease.leaseId,
        attempt: 1,
        operationIdempotencyKey: tinyCapsule.operationIdempotencyKey,
        capsule: tinyCapsule,
        resultContract: { proposalSchemaVersion: 2, maxResultBytes: 65536 },
      },
    }),
    restore: async () => claim,
    validate: async () => {
      throw new Error('unexpected validate');
    },
    readNeighborhood: async () => [],
    admit: async () => {
      throw new Error('unexpected admit');
    },
    recordCandidate: async () => {
      throw new Error('unexpected recordCandidate');
    },
    complete: async () => {
      completedCalls += 1;
      return { ok: true, state: 'completed' };
    },
    dispatchSemantic: async () => {
      dispatchSemanticCalls += 1;
      return { status: 'unavailable', contractVersion: 'k2_transport/v1', reason: 'adapter_unavailable' };
    },
  };

  const service = createKnowledgeDispatchService(deps);
  const outcome = await service.claim('nous');
  assert.equal(outcome.status, 'claimed');
  assert.equal(dispatchSemanticCalls, 0);
  assert.equal(completedCalls, 1);
  if (outcome.status === 'claimed') {
    assert.equal(outcome.prefilterNoop?.noopReason, 'low_signal_size');
    assert.equal(outcome.prefilterNoop?.modelCalls, 0);
  }
});
