/**
 * The asynchronous K2 path has no opening.
 *
 * `dispatch` refuses before recording anything when no adapter is bound, and
 * `validateDeliveredResult` refuses with `capsule_not_dispatched` when no
 * identity was recorded. Both refusals are correct in isolation, and together
 * they close the only door the architecture actually permits: the host runs the
 * semantic work OUTSIDE Nous and submits the result back. Nous never owns the
 * agent loop, so `dispatch`'s in-process adapter can never be that door.
 *
 * What is missing is a way to durably record "this exact capsule was handed to
 * the host" WITHOUT Nous calling a model. That is `handOffCapsuleToHost`: it
 * performs precisely the identity half of `dispatch` — derive, fence, record —
 * and then stops, returning the bounded request the host is to execute.
 *
 * WHY IT MAY NOT SHORTCUT THE GRADER. The handoff returns no proposals and
 * grades nothing. Its entire output is the same `BoundedHostDispatchRequest`
 * the in-process adapter would have received, so a result arriving minutes or
 * a restart later is matched against what Nous actually sent, by the same
 * `validateDeliveredResult` fence, with no second definition of a valid
 * dispatch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K2_TRANSPORT_CONTRACT_VERSION,
  createK2TransportService,
  type CapsuleIdentityRecord,
  type ExpectedCapsuleRef,
  type K2DispatchRequest,
  type K2TransportPersistence,
  type LeasedKnowledgeJob,
  type StoredCapsuleIdentity,
} from '../k2-transport.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';
import { classifyK1Eligibility, type HostDispatchIntent } from '../eligibility.js';

const NOW = Date.parse('2026-08-24T12:00:00.000Z');
const FUTURE = '2026-08-24T12:05:00.000Z';
const PAST = '2026-08-24T11:55:00.000Z';

function intent(projectId = 'project-1', evidenceId = 'evidence-1'): HostDispatchIntent {
  const decision = classifyK1Eligibility({
    metadata: {
      projectId, evidenceId, contentDigest: 'a'.repeat(64), sizeBytes: 512,
      sourceClass: 'architecture', schemaVersion: 1,
    },
    recheck: {
      outcome: 'verified', projectId, evidenceId, contentDigest: 'a'.repeat(64), sizeBytes: 512,
      sourceClass: 'architecture', containmentOk: true, available: true, digestOk: true, classOk: true,
    },
  });
  if (!decision.eligible) throw new Error('fixture intent must be eligible');
  return decision.hostDispatchIntent;
}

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

const lease = (overrides: Partial<LeasedKnowledgeJob> = {}): LeasedKnowledgeJob => ({
  jobId: intent().jobId,
  projectId: 'project-1',
  leaseId: 'lease-1',
  attempt: 1,
  leaseExpiresAt: FUTURE,
  state: 'leased',
  ...overrides,
});

const request = (overrides: Partial<K2DispatchRequest> = {}): K2DispatchRequest => ({
  projectSlug: 'project-one',
  lease: lease(),
  hostDispatchIntent: intent(),
  binding,
  operationIdempotencyKey: 'op-key-1',
  ...overrides,
});

function expectedCapsule(input: K2DispatchRequest = request()): SemanticCapsule {
  const built = buildSemanticCapsule({
    projectSlug: input.projectSlug,
    hostDispatchIntent: input.hostDispatchIntent,
    binding: input.binding,
    operationIdempotencyKey: input.operationIdempotencyKey,
  });
  if (!built.ok) throw new Error('fixture capsule must build');
  return built.value;
}

function structuredResult(capsule: SemanticCapsule): Record<string, unknown> {
  return {
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    jobId: capsule.source.jobId,
    projectId: capsule.projectId,
    evidenceId: capsule.source.evidenceId,
    sourceDigest: capsule.source.contentDigest,
    proposals: [{
      proposalId: 'proposal-1',
      knowledgeKind: 'constraint',
      deltaClass: 'stated',
      statement: 'Duplicate fraud reports are rejected within twenty four hours.',
      dependencies: [],
      governingDecisionIds: [],
    }],
  };
}

function refKey(ref: ExpectedCapsuleRef | CapsuleIdentityRecord): string {
  return `${ref.projectId}|${ref.jobId}|${ref.operationIdempotencyKey}`;
}

type FakePersistence = K2TransportPersistence & {
  rows: Map<string, StoredCapsuleIdentity>;
  recorded: CapsuleIdentityRecord[];
};

function persistence(): FakePersistence {
  const rows = new Map<string, StoredCapsuleIdentity>();
  const recorded: CapsuleIdentityRecord[] = [];
  return {
    rows,
    recorded,
    async readExpectedCapsule(ref) {
      return rows.get(refKey(ref)) ?? null;
    },
    async recordCapsuleIdentity(identity) {
      recorded.push(identity);
      const key = refKey(identity);
      const existing = rows.get(key);
      if (existing) return { status: 'duplicate', stored: existing };
      const stored: StoredCapsuleIdentity = {
        projectId: identity.projectId,
        jobId: identity.jobId,
        leaseId: identity.leaseId,
        attempt: identity.attempt,
        operationIdempotencyKey: identity.operationIdempotencyKey,
        capsuleId: identity.capsuleId,
        capsuleDigest: identity.capsuleDigest,
      };
      rows.set(key, stored);
      return { status: 'recorded', stored };
    },
  };
}

/** No adapter is passed anywhere in this file: that is the whole point. */
const service = (p: K2TransportPersistence) =>
  createK2TransportService({ persistence: p, now: () => NOW });

test('a handoff records capsule identity with no adapter bound', async () => {
  // `dispatch` returns `unavailable` here and writes nothing. The handoff must
  // reach the durable write instead, because the host — not Nous — will run the
  // semantic work.
  const p = persistence();
  const outcome = await service(p).handOffCapsuleToHost(request());

  assert.equal(outcome.status, 'handed_off');
  if (outcome.status !== 'handed_off') return;
  assert.equal(p.recorded.length, 1);
  assert.equal(p.recorded[0].capsuleId, expectedCapsule().capsuleId);
});

test('the handed-off request is the same bounded request an adapter would receive', async () => {
  // If the handoff invented its own request shape, the host would execute one
  // contract while `validateDeliveredResult` graded against another.
  const p = persistence();
  const outcome = await service(p).handOffCapsuleToHost(request());

  assert.equal(outcome.status, 'handed_off');
  if (outcome.status !== 'handed_off') return;
  const capsule = expectedCapsule();
  assert.equal(outcome.request.contractVersion, K2_TRANSPORT_CONTRACT_VERSION);
  assert.equal(outcome.request.capsuleId, capsule.capsuleId);
  assert.equal(outcome.request.capsuleDigest, capsule.capsuleDigest);
  assert.equal(outcome.request.jobId, capsule.source.jobId);
  assert.equal(outcome.request.leaseId, 'lease-1');
  assert.equal(outcome.request.attempt, 1);
  assert.deepEqual(outcome.request.capsule, capsule);
  assert.equal(outcome.request.resultContract.proposalSchemaVersion, PROPOSAL_SCHEMA_VERSION);
});

test('a result submitted after a handoff is graded, not refused', async () => {
  // This is the requirement the whole module exists for: before the handoff
  // existed, this exact sequence failed `capsule_not_dispatched` and the
  // asynchronous path could never produce a single proposal.
  const p = persistence();
  const svc = service(p);
  const handoff = await svc.handOffCapsuleToHost(request());
  assert.equal(handoff.status, 'handed_off');
  if (handoff.status !== 'handed_off') return;

  const graded = await svc.validateDeliveredResult({
    ...request(),
    result: structuredResult(handoff.request.capsule),
  });

  assert.equal(graded.status, 'validated');
  if (graded.status !== 'validated') return;
  assert.equal(graded.result.proposals.length, 1);
  assert.equal(
    graded.result.proposals[0].statement,
    'Duplicate fraud reports are rejected within twenty four hours.',
  );
});

test('a repeated handoff is inert rather than a second dispatch', async () => {
  // A crashed or retried lane must not durably assert two dispatches for one
  // operation; the recorded identity is authoritative and is not overwritten.
  const p = persistence();
  const svc = service(p);
  const first = await svc.handOffCapsuleToHost(request());
  const second = await svc.handOffCapsuleToHost(request());

  assert.equal(first.status, 'handed_off');
  assert.equal(second.status, 'handed_off');
  if (first.status !== 'handed_off' || second.status !== 'handed_off') return;
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(p.rows.size, 1);
  assert.equal(second.request.capsuleId, first.request.capsuleId);
});

test('an expired lease is refused before any identity is recorded', async () => {
  // The handoff must not be a weaker door than `dispatch`. A stale lane that
  // recorded a dispatch would let a superseded attempt admit results later.
  const p = persistence();
  const outcome = await service(p).handOffCapsuleToHost(
    request({ lease: lease({ leaseExpiresAt: PAST }) }),
  );

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'lease_not_current');
  assert.equal(p.recorded.length, 0);
});

test('a lease from another project is refused before any identity is recorded', async () => {
  const p = persistence();
  const outcome = await service(p).handOffCapsuleToHost(
    request({ lease: lease({ projectId: 'project-2' }) }),
  );

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'project_mismatch');
  assert.equal(p.recorded.length, 0);
});

test('a handoff whose identity write fails records no dispatch', async () => {
  // A persistence failure must not return a request the host would execute:
  // the result could never be matched back, and the work would be wasted.
  const p = persistence();
  const failing: K2TransportPersistence = {
    readExpectedCapsule: p.readExpectedCapsule,
    async recordCapsuleIdentity() { throw new Error('connection lost'); },
  };
  const outcome = await service(failing).handOffCapsuleToHost(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'persistence_failed');
  // The thrown message may carry a connection string and must not survive.
  assert.ok(!JSON.stringify(outcome.errors).includes('connection lost'));
});
