import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveKnowledgeJobIdentity } from '../contracts.js';
import type { AcceptedEvidenceMetadata, EvidenceRecheckReceipt } from '../eligibility.js';
import {
  KNOWLEDGE_JOB_CONTRACT_VERSION,
  KNOWLEDGE_JOB_STATES,
  planKnowledgeJobEnqueue,
  planKnowledgeJobCompletion,
  planKnowledgeJobLeaseAcquire,
  isKnowledgeJobRow,
} from '../job-persistence.js';

// ---------------------------------------------------------------------------
// Fixtures. Identities mirror the real columns exactly: project_id is a UUID,
// evidence_id is the `evb_` binding identity promoteVerifiedArtifact derives,
// and job_id comes from deriveKnowledgeJobIdentity rather than a literal — so a
// test cannot pass by agreeing with a value this module invented for itself.
// ---------------------------------------------------------------------------

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';
const BINDING = `evb_${'0'.repeat(32)}`;
const DIGEST = 'a'.repeat(64);
const OTHER_DIGEST = 'b'.repeat(64);
const SIZE = 512;

const metadata = (overrides: Partial<AcceptedEvidenceMetadata> = {}): AcceptedEvidenceMetadata => ({
  projectId: PROJECT,
  evidenceId: BINDING,
  contentDigest: DIGEST,
  sizeBytes: SIZE,
  sourceClass: 'architecture',
  schemaVersion: 1,
  ...overrides,
});

const verified = (over: Partial<EvidenceRecheckReceipt> = {}): EvidenceRecheckReceipt => ({
  outcome: 'verified',
  projectId: PROJECT,
  evidenceId: BINDING,
  contentDigest: DIGEST,
  sizeBytes: SIZE,
  sourceClass: 'architecture',
  containmentOk: true,
  available: true,
  digestOk: true,
  classOk: true,
  ...over,
});

const jobIdFor = (meta: AcceptedEvidenceMetadata): string => {
  const derived = deriveKnowledgeJobIdentity({
    projectId: meta.projectId,
    evidenceId: meta.evidenceId,
    contentDigest: meta.contentDigest,
    sizeBytes: meta.sizeBytes,
    sourceClass: meta.sourceClass,
    schemaVersion: meta.schemaVersion,
  });
  assert.ok(derived.ok);
  return derived.value.jobId;
};

// ---------------------------------------------------------------------------
// Enqueue is gated on recheck + eligibility
// ---------------------------------------------------------------------------

test('an eligible verified source enqueues one durable job at the derived identity', () => {
  const meta = metadata();
  const plan = planKnowledgeJobEnqueue({ metadata: meta, recheck: verified() });

  assert.equal(plan.enqueue, true);
  assert.ok(plan.enqueue);
  assert.equal(plan.contractVersion, KNOWLEDGE_JOB_CONTRACT_VERSION);
  // Identity is the FROZEN K1 job identity, not a new scheme invented here.
  assert.equal(plan.row.jobId, jobIdFor(meta));
  assert.equal(plan.row.projectId, PROJECT);
  assert.equal(plan.row.evidenceId, BINDING);
  assert.equal(plan.row.contentDigest, DIGEST);
  assert.equal(plan.row.sizeBytes, SIZE);
  assert.equal(plan.row.sourceClass, 'architecture');
  assert.equal(plan.row.state, 'pending');
  // A fresh job holds no lease and has consumed no attempt.
  assert.equal(plan.row.leaseHolderId, null);
  assert.equal(plan.row.leaseEpoch, 0);
  assert.equal(plan.row.generation, 1);
});

test('a bounded dispatch intent accompanies the enqueue and names no model or provider', () => {
  const plan = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });

  assert.ok(plan.enqueue);
  const intent = plan.hostDispatchIntent;
  assert.ok(intent);
  assert.equal(intent.jobId, plan.row.jobId);
  // The intent carries source identity only. Any provider/model/tool/prompt
  // field here would be Nous choosing execution policy, which K1 must not do.
  assert.deepEqual(
    Object.keys(intent).sort(),
    ['contentDigest', 'contractVersion', 'evidenceId', 'intentId', 'jobId',
      'projectId', 'schemaVersion', 'sizeBytes', 'sourceClass'].sort(),
  );
});

for (const outcome of ['ineligible', 'unavailable', 'stale', 'mismatch', 'failed'] as const) {
  test(`a ${outcome} recheck creates no row and no dispatch`, () => {
    const plan = planKnowledgeJobEnqueue({
      metadata: metadata(),
      recheck: verified({ outcome, digestOk: false }),
    });

    assert.equal(plan.enqueue, false);
    assert.ok(!plan.enqueue);
    // "No row" is the load-bearing claim: an ineligible source must not reach
    // durable state at all, not merely be marked rejected after insertion.
    assert.equal('row' in plan, false);
    assert.equal(plan.hostDispatchIntent, null);
    assert.equal(plan.reason, 'recheck_not_verified');
  });
}

test('a positive-looking recheck for a DIFFERENT source creates no row', () => {
  const plan = planKnowledgeJobEnqueue({
    metadata: metadata(),
    recheck: verified({ contentDigest: OTHER_DIGEST }),
  });

  assert.equal(plan.enqueue, false);
  assert.ok(!plan.enqueue);
  assert.equal('row' in plan, false);
  assert.equal(plan.reason, 'recheck_identity_mismatch');
});

test('an ineligible source class creates no row', () => {
  const plan = planKnowledgeJobEnqueue({
    // `greenfield_discovery` is a v1 DISCOVERY class, deliberately disjoint from
    // the eligible K1 canonical evidence classes.
    metadata: metadata({ sourceClass: 'greenfield_discovery' as never }),
    recheck: verified({ sourceClass: 'greenfield_discovery' as never }),
  });

  assert.equal(plan.enqueue, false);
  assert.ok(!plan.enqueue);
  assert.equal('row' in plan, false);
  assert.equal(plan.reason, 'input_invalid');
});

test('a recheck naming another project creates no row even when otherwise verified', () => {
  const plan = planKnowledgeJobEnqueue({
    metadata: metadata(),
    recheck: verified({ projectId: OTHER_PROJECT }),
  });

  assert.equal(plan.enqueue, false);
  assert.ok(!plan.enqueue);
  assert.equal('row' in plan, false);
  assert.equal(plan.reason, 'recheck_identity_mismatch');
});

// ---------------------------------------------------------------------------
// Identity stability: exact retry vs changed evidence
// ---------------------------------------------------------------------------

test('an exact retry derives the identical job identity, so the insert dedupes', () => {
  const first = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });
  const second = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });

  assert.ok(first.enqueue && second.enqueue);
  assert.equal(first.row.jobId, second.row.jobId);
  assert.equal(first.hostDispatchIntent?.intentId, second.hostDispatchIntent?.intentId);
});

test('changed evidence bytes create a NEW job identity rather than reusing the old row', () => {
  const first = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });
  const changed = metadata({ contentDigest: OTHER_DIGEST });
  const second = planKnowledgeJobEnqueue({
    metadata: changed,
    recheck: verified({ contentDigest: OTHER_DIGEST }),
  });

  assert.ok(first.enqueue && second.enqueue);
  assert.notEqual(first.row.jobId, second.row.jobId);
  assert.equal(second.row.jobId, jobIdFor(changed));
});

test('a changed byte size alone creates a new job identity', () => {
  const first = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });
  const second = planKnowledgeJobEnqueue({
    metadata: metadata({ sizeBytes: SIZE + 1 }),
    recheck: verified({ sizeBytes: SIZE + 1 }),
  });

  assert.ok(first.enqueue && second.enqueue);
  assert.notEqual(first.row.jobId, second.row.jobId);
});

test('a different evidence binding for identical bytes is still a distinct job', () => {
  const first = planKnowledgeJobEnqueue({ metadata: metadata(), recheck: verified() });
  const otherBinding = `evb_${'1'.repeat(32)}`;
  const second = planKnowledgeJobEnqueue({
    metadata: metadata({ evidenceId: otherBinding }),
    recheck: verified({ evidenceId: otherBinding }),
  });

  assert.ok(first.enqueue && second.enqueue);
  assert.notEqual(first.row.jobId, second.row.jobId);
});

// ---------------------------------------------------------------------------
// Lease fencing
// ---------------------------------------------------------------------------

const storedRow = (over: Record<string, unknown> = {}) => ({
  job_id: jobIdFor(metadata()),
  project_id: PROJECT,
  evidence_id: BINDING,
  content_digest: DIGEST,
  size_bytes: String(SIZE),
  source_class: 'architecture',
  schema_version: 1,
  state: 'pending',
  generation: 1,
  lease_holder_id: null,
  lease_epoch: 0,
  lease_expires_at: null,
  lease_live: false,
  attempts: 0,
  ...over,
});

test('a free job admits one holder and bumps the epoch', () => {
  const plan = planKnowledgeJobLeaseAcquire({
    row: storedRow(),
    holderId: 'worker-a',
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
  });

  assert.equal(plan.ok, true);
  assert.ok(plan.ok);
  assert.equal(plan.nextLeaseEpoch, 1);
});

test('a LIVE lease held by another worker is refused', () => {
  const plan = planKnowledgeJobLeaseAcquire({
    row: storedRow({ lease_holder_id: 'worker-a', lease_epoch: 1, lease_live: true, state: 'leased' }),
    holderId: 'worker-b',
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'lease_held');
});

test('an EXPIRED lease is takeable and the epoch advances past the dead holder', () => {
  const plan = planKnowledgeJobLeaseAcquire({
    row: storedRow({ lease_holder_id: 'worker-a', lease_epoch: 3, lease_live: false, state: 'leased' }),
    holderId: 'worker-b',
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
  });

  assert.equal(plan.ok, true);
  assert.ok(plan.ok);
  // Monotonic: the dead holder's epoch 3 can never complete after this.
  assert.equal(plan.nextLeaseEpoch, 4);
});

test('a cross-project claim on a real job id is refused before any lease is granted', () => {
  const plan = planKnowledgeJobLeaseAcquire({
    row: storedRow(),
    holderId: 'worker-a',
    projectId: OTHER_PROJECT,
    jobId: jobIdFor(metadata()),
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'cross_project');
});

test('a terminal job is never re-leased', () => {
  const plan = planKnowledgeJobLeaseAcquire({
    row: storedRow({ state: 'completed' }),
    holderId: 'worker-a',
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'job_not_claimable');
});

// ---------------------------------------------------------------------------
// Completion fencing: a stale lease can never complete
// ---------------------------------------------------------------------------

test('the current holder at the current epoch may complete', () => {
  const plan = planKnowledgeJobCompletion({
    row: storedRow({ state: 'leased', lease_holder_id: 'worker-a', lease_epoch: 2, lease_live: true }),
    holderId: 'worker-a',
    leaseEpoch: 2,
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
    outcome: 'completed',
  });

  assert.equal(plan.ok, true);
});

test('a STALE epoch cannot complete a job another worker has taken over', () => {
  const plan = planKnowledgeJobCompletion({
    // The row moved on to epoch 3 under worker-b; worker-a still believes it is 2.
    row: storedRow({ state: 'leased', lease_holder_id: 'worker-b', lease_epoch: 3, lease_live: true }),
    holderId: 'worker-a',
    leaseEpoch: 2,
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
    outcome: 'completed',
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'lease_stale');
});

test('the right holder at a stale epoch still cannot complete', () => {
  const plan = planKnowledgeJobCompletion({
    row: storedRow({ state: 'leased', lease_holder_id: 'worker-a', lease_epoch: 4, lease_live: true }),
    holderId: 'worker-a',
    leaseEpoch: 2,
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
    outcome: 'completed',
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'lease_stale');
});

test('an EXPIRED lease cannot complete even at the matching epoch', () => {
  const plan = planKnowledgeJobCompletion({
    row: storedRow({ state: 'leased', lease_holder_id: 'worker-a', lease_epoch: 2, lease_live: false }),
    holderId: 'worker-a',
    leaseEpoch: 2,
    projectId: PROJECT,
    jobId: jobIdFor(metadata()),
    outcome: 'completed',
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'lease_stale');
});

test('a cross-project completion is refused even with a matching holder and epoch', () => {
  const plan = planKnowledgeJobCompletion({
    row: storedRow({ state: 'leased', lease_holder_id: 'worker-a', lease_epoch: 2, lease_live: true }),
    holderId: 'worker-a',
    leaseEpoch: 2,
    projectId: OTHER_PROJECT,
    jobId: jobIdFor(metadata()),
    outcome: 'completed',
  });

  assert.equal(plan.ok, false);
  assert.ok(!plan.ok);
  assert.equal(plan.error, 'cross_project');
});

// ---------------------------------------------------------------------------
// Row shape / raw-sink refusal
// ---------------------------------------------------------------------------

test('every declared job state is a bounded closed identifier', () => {
  assert.deepEqual([...KNOWLEDGE_JOB_STATES].sort(), ['completed', 'failed', 'leased', 'pending'].sort());
});

test('a stored row carrying a raw sink column is refused rather than normalized', () => {
  for (const sink of ['prompt', 'transcript', 'stdout', 'stderr', 'source_body', 'model_response']) {
    assert.equal(isKnowledgeJobRow({ ...storedRow(), [sink]: 'x' }), false, sink);
  }
});

test('a row whose job_id is not the derived identity for its own fields is refused', () => {
  assert.equal(isKnowledgeJobRow(storedRow({ job_id: `job_${'9'.repeat(32)}` })), false);
  assert.equal(isKnowledgeJobRow(storedRow()), true);
});

test('size_bytes arriving as a BIGINT string is accepted, but a NaN is not', () => {
  assert.equal(isKnowledgeJobRow(storedRow({ size_bytes: String(SIZE) })), true);
  assert.equal(isKnowledgeJobRow(storedRow({ size_bytes: 'not-a-number' })), false);
});
