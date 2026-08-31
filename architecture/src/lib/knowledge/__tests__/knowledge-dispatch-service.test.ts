import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createKnowledgeDispatchService,
  deriveCandidateDisplayLabel,
  type ClaimedKnowledgeDispatch,
  type KnowledgeDispatchRuntimeDependencies,
} from '../knowledge-dispatch-service.js';
import { deriveKnowledgeJobIdentity } from '../contracts.js';
import { classifyK1Eligibility } from '../eligibility.js';
import { buildSemanticCapsule } from '../semantic-capsule.js';
import { validateSemanticResult } from '../result-validation.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);
const ANCHOR = 'b'.repeat(64);
const DEPENDENCY = 'c'.repeat(64);

function claimed(): ClaimedKnowledgeDispatch {
  const identity = deriveKnowledgeJobIdentity({
    projectId: PROJECT_ID,
    evidenceId: 'binding-1',
    contentDigest: DIGEST,
    sizeBytes: 42,
    sourceClass: 'architecture',
    schemaVersion: 1,
  });
  assert.ok(identity.ok);
  return {
    projectId: PROJECT_ID,
    projectSlug: 'nous',
    artifactId: 'art_1234',
    job: {
      jobId: identity.value.jobId,
      evidenceId: 'binding-1',
      contentDigest: DIGEST,
      sizeBytes: 42,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    lease: {
      jobId: identity.value.jobId,
      projectId: PROJECT_ID,
      leaseId: 'claude-mcp-instance-1',
      attempt: 1,
      leaseEpoch: 2,
      generation: 1,
      leaseExpiresAt: '2099-01-01T00:00:00.000Z',
      state: 'leased',
    },
    binding: {
      claimId: 'claim-1',
      criterionId: 'criterion-1',
      proofRole: 'review_proof',
      anchorSelectedDigest: ANCHOR,
      dependencyFingerprint: DEPENDENCY,
      inspectorVersion: 'inspector-1',
      runnerVersion: 'runner-1',
      contractVersion: 'evidence-binding-v1',
    },
  };
}

function capsuleFor(value = claimed()) {
  const metadata = {
    projectId: value.projectId,
    evidenceId: value.job.evidenceId,
    contentDigest: value.job.contentDigest,
    sizeBytes: value.job.sizeBytes,
    sourceClass: value.job.sourceClass,
    schemaVersion: 1 as const,
  };
  const decision = classifyK1Eligibility({
    metadata,
    recheck: {
      outcome: 'verified',
      projectId: metadata.projectId,
      evidenceId: metadata.evidenceId,
      contentDigest: metadata.contentDigest,
      sizeBytes: metadata.sizeBytes,
      sourceClass: metadata.sourceClass,
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  assert.ok(decision.eligible);
  const built = buildSemanticCapsule({
    projectSlug: value.projectSlug,
    hostDispatchIntent: decision.hostDispatchIntent,
    binding: value.binding,
    operationIdempotencyKey: decision.hostDispatchIntent.intentId,
  });
  assert.ok(built.ok);
  return built.value;
}

function semanticResult(capsule = capsuleFor()) {
  return {
    proposalSchemaVersion: 2,
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    jobId: capsule.source.jobId,
    projectId: capsule.projectId,
    evidenceId: capsule.source.evidenceId,
    sourceDigest: capsule.source.contentDigest,
    proposals: [{
      proposalId: 'proposal-1',
      knowledgeKind: 'architecture_driver',
      deltaClass: 'stated',
      statement: 'The host owns the model and tool execution loop.',
      dependencies: ['evidence-1'],
      governingDecisionIds: ['DEC-001'],
      reviewRequest: {
        kind: 'approval_requested',
        reason: 'normative_choice',
      },
    }],
  };
}

function runtime(overrides: Partial<KnowledgeDispatchRuntimeDependencies> = {}) {
  const claim = claimed();
  const capsule = capsuleFor(claim);
  const calls: string[] = [];
  const deps: KnowledgeDispatchRuntimeDependencies = {
    claimNext: async () => {
      calls.push('claimNext');
      return claim;
    },
    handOff: async () => {
      calls.push('handOff');
      return {
        status: 'handed_off',
        contractVersion: 'k2_transport/v1',
        replayed: false,
        request: {
          contractVersion: 'k2_transport/v1',
          capsuleId: capsule.capsuleId,
          capsuleDigest: capsule.capsuleDigest,
          jobId: capsule.source.jobId,
          projectId: capsule.projectId,
          leaseId: claim.lease.leaseId,
          attempt: claim.lease.attempt,
          operationIdempotencyKey: capsule.operationIdempotencyKey,
          capsule,
          resultContract: {
            proposalSchemaVersion: 2,
            maxResultBytes: 64 * 1024,
          },
        },
      };
    },
    restore: async () => {
      calls.push('restore');
      return claim;
    },
    validate: async (_dispatch, result) => {
      calls.push('validate');
      const validated = validateSemanticResult(result, capsule);
      assert.ok(validated.ok);
      return {
        status: 'validated',
        contractVersion: 'k2_transport/v1',
        capsuleId: capsule.capsuleId,
        capsuleDigest: capsule.capsuleDigest,
        jobId: capsule.source.jobId,
        projectId: capsule.projectId,
        attempt: claim.lease.attempt,
        replayed: true,
        result: validated.value,
      };
    },
    readNeighborhood: async () => {
      calls.push('readNeighborhood');
      return [];
    },
    admit: async (candidate) => {
      calls.push('admit');
      return {
        ok: true,
        status: 'recorded',
        identity: {
          knowledgeId: `know_${'3'.repeat(32)}`,
          projectId: candidate.projectId,
          contextId: candidate.contextId,
          knowledgeKind: candidate.knowledgeKind,
          normalizedLocalKey: candidate.localKey,
          schemaVersion: 1,
          identityContractVersion: 'knowledge_canonical_identity/v1',
        },
        stored: {
          knowledgeId: `know_${'3'.repeat(32)}`,
          versionNo: 1,
          statementDigest: 'd'.repeat(64),
          jobId: candidate.jobId,
          operationId: candidate.operationId,
          capsuleId: candidate.capsuleId,
          sourceDigest: DIGEST,
        },
      };
    },
    recordCandidate: async (receipt) => {
      calls.push('recordCandidate');
      assert.equal(receipt.reviewRequest?.kind, 'approval_requested');
      assert.equal(receipt.requiresReview, true);
      assert.equal(receipt.authorityGranted, false);
      assert.deepEqual(receipt.dependencies, ['evidence-1']);
      assert.deepEqual(receipt.governingDecisionIds, ['DEC-001']);
      return { ok: true, status: 'recorded' };
    },
    complete: async () => {
      calls.push('complete');
      return { ok: true, state: 'completed' };
    },
    ...overrides,
  };
  return { deps, calls, claim, capsule };
}

test('candidate display label is statement-derived, bounded, and proposal-id independent', () => {
  const statement = 'The host owns the model and tool execution loop.';
  const first = deriveCandidateDisplayLabel({
    ...semanticResult().proposals[0],
    proposalId: 'producer-local-1',
  } as never);
  const second = deriveCandidateDisplayLabel({
    ...semanticResult().proposals[0],
    proposalId: 'producer-local-2',
  } as never);
  assert.equal(first, statement);
  assert.equal(second, statement);
  assert.ok(Buffer.byteLength(first, 'utf8') <= 200);
});

test('claim hands one server-scoped K1 lease to the already-running host', async () => {
  const { deps, calls, claim, capsule } = runtime();
  const service = createKnowledgeDispatchService(deps);

  const result = await service.claim('nous');
  assert.equal(result.status, 'claimed');
  assert.deepEqual(calls, ['claimNext', 'handOff']);
  if (result.status !== 'claimed') return;
  assert.equal(result.dispatch.capsuleId, capsule.capsuleId);
  assert.deepEqual(result.source, {
    artifactId: claim.artifactId,
    evidenceId: claim.job.evidenceId,
    contentDigest: DIGEST,
    sizeBytes: 42,
  });
  assert.equal('path' in result.source, false);
  assert.equal('body' in result.source, false);
});

test('submit validates, classifies, admits, preserves attention, then completes', async () => {
  const { deps, calls, capsule } = runtime();
  const service = createKnowledgeDispatchService(deps);

  const result = await service.submit('nous', {
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    result: semanticResult(capsule),
  });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(calls, [
    'restore', 'validate', 'readNeighborhood', 'admit',
    'recordCandidate', 'complete',
  ]);
  if (result.status !== 'accepted') return;
  assert.equal(result.admitted.length, 1);
  assert.equal(result.admitted[0]?.authorityGranted, false);
  assert.equal(result.admitted[0]?.requiresReview, true);
});

test('submit never completes when candidate persistence fails', async () => {
  const { deps, calls, capsule } = runtime({
    recordCandidate: async () => {
      calls.push('recordCandidate');
      return { ok: false, error: 'record_failed' };
    },
  });
  const service = createKnowledgeDispatchService(deps);

  const result = await service.submit('nous', {
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    result: semanticResult(capsule),
  });
  assert.deepEqual(result, { status: 'rejected', reason: 'candidate_persistence_failed' });
  assert.equal(calls.includes('complete'), false);
});

test('submit rejects a caller capsule mismatch before validation', async () => {
  const { deps, calls, capsule } = runtime();
  const service = createKnowledgeDispatchService(deps);

  const result = await service.submit('nous', {
    capsuleId: `kcap_${'9'.repeat(32)}`,
    capsuleDigest: capsule.capsuleDigest,
    result: semanticResult(capsule),
  });
  assert.deepEqual(result, { status: 'rejected', reason: 'dispatch_not_found' });
  assert.deepEqual(calls, ['restore']);
});
