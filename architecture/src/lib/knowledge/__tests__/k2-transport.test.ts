import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K2_TRANSPORT_CONTRACT_VERSION,
  K2_TRANSPORT_REJECTIONS,
  createK2TransportService,
  type BoundedHostDispatchRequest,
  type CapsuleIdentityRecord,
  type ExpectedCapsuleRef,
  type K2DispatchRequest,
  type K2SemanticAdapter,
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

/** A real K1 intent, derived through the frozen gate rather than hand-written. */
function intent(projectId = 'project-1', evidenceId = 'evidence-1'): HostDispatchIntent {
  const decision = classifyK1Eligibility({
    metadata: { projectId, evidenceId, contentDigest: 'a'.repeat(64), sizeBytes: 512, sourceClass: 'architecture', schemaVersion: 1 },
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

/** The bounded structured result a harness returns for one capsule. */
function structuredResult(capsule: SemanticCapsule, overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
      statement: 'The lifecycle projection is scoped per session.',
      dependencies: ['dep-1'],
      governingDecisionIds: ['decision-1'],
    }],
    ...overrides,
  };
}

function refKey(ref: ExpectedCapsuleRef | CapsuleIdentityRecord): string {
  return `${ref.projectId}|${ref.jobId}|${ref.operationIdempotencyKey}`;
}

type FakePersistence = K2TransportPersistence & {
  rows: Map<string, StoredCapsuleIdentity>;
  recorded: CapsuleIdentityRecord[];
  reads: ExpectedCapsuleRef[];
};

function persistence(seed: Array<[string, StoredCapsuleIdentity]> = []): FakePersistence {
  const rows = new Map<string, StoredCapsuleIdentity>(seed);
  const recorded: CapsuleIdentityRecord[] = [];
  const reads: ExpectedCapsuleRef[] = [];
  return {
    rows,
    recorded,
    reads,
    async readExpectedCapsule(ref) {
      reads.push(ref);
      return rows.get(refKey(ref)) ?? null;
    },
    async recordCapsuleIdentity(identity) {
      recorded.push(identity);
      const key = refKey(identity);
      const existing = rows.get(key);
      // A real store would use an idempotent upsert whose conflict clause never
      // overwrites; the fake mirrors that by returning the stored row unchanged.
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

type FakeAdapter = K2SemanticAdapter & { calls: BoundedHostDispatchRequest[] };

function adapter(respond: (request: BoundedHostDispatchRequest) => unknown): FakeAdapter {
  const calls: BoundedHostDispatchRequest[] = [];
  return {
    calls,
    async dispatch(dispatched) {
      calls.push(dispatched);
      return respond(dispatched);
    },
  };
}

function service(options: {
  adapter?: K2SemanticAdapter;
  persistence?: K2TransportPersistence;
} = {}) {
  return createK2TransportService({
    adapter: options.adapter,
    persistence: options.persistence ?? persistence(),
    now: () => NOW,
  });
}

/** Every key anywhere in a value, so a raw sink cannot hide in a nested object. */
function allKeys(value: unknown, into: string[] = []): string[] {
  if (!value || typeof value !== 'object') return into;
  for (const [key, nested] of Object.entries(value)) {
    if (!Array.isArray(value)) into.push(key);
    allKeys(nested, into);
  }
  return into;
}

const FORBIDDEN_KEY_RE = /(?:prompt|transcript|provider|account|model|credential|apikey|secret|password|token|stdout|stderr|cwd|path|body|output|sourcetext|sourcecontent)/i;

test('binds the derived capsule identity into a bounded host dispatch request', async () => {
  const store = persistence();
  const capsule = expectedCapsule();
  const host = adapter(() => structuredResult(capsule));
  const outcome = await service({ adapter: host, persistence: store }).dispatch(request());

  assert.equal(outcome.status, 'validated');
  if (outcome.status !== 'validated') return;
  assert.equal(outcome.contractVersion, K2_TRANSPORT_CONTRACT_VERSION);
  assert.equal(outcome.capsuleId, capsule.capsuleId);
  assert.equal(outcome.capsuleDigest, capsule.capsuleDigest);
  assert.equal(outcome.jobId, capsule.source.jobId);
  assert.equal(outcome.projectId, 'project-1');
  assert.equal(outcome.attempt, 1);
  assert.equal(outcome.replayed, false);

  assert.equal(host.calls.length, 1);
  const dispatched = host.calls[0];
  assert.equal(dispatched.capsuleId, capsule.capsuleId);
  assert.equal(dispatched.capsuleDigest, capsule.capsuleDigest);
  assert.equal(dispatched.jobId, capsule.source.jobId);
  assert.equal(dispatched.leaseId, 'lease-1');
  assert.equal(dispatched.attempt, 1);
  assert.equal(dispatched.operationIdempotencyKey, 'op-key-1');
  assert.deepEqual(dispatched.capsule, capsule);
});

test('the dispatch request carries no prompt, provider, model, path, or raw output field', async () => {
  const capsule = expectedCapsule();
  const host = adapter(() => structuredResult(capsule));
  await service({ adapter: host }).dispatch(request());

  for (const key of allKeys(host.calls[0])) {
    assert.equal(FORBIDDEN_KEY_RE.test(key), false, `dispatch request must not carry ${key}`);
  }
});

test('validates the returned structured result against the exact capsule and returns candidate proposals only', async () => {
  const capsule = expectedCapsule();
  const outcome = await service({ adapter: adapter(() => structuredResult(capsule)) }).dispatch(request());

  assert.equal(outcome.status, 'validated');
  if (outcome.status !== 'validated') return;
  assert.equal(outcome.result.capsuleId, capsule.capsuleId);
  assert.equal(outcome.result.capsuleDigest, capsule.capsuleDigest);
  assert.equal(outcome.result.proposals.length, 1);
  for (const proposal of outcome.result.proposals) {
    assert.equal(proposal.state, 'candidate');
    assert.equal(proposal.provenance.capsuleId, capsule.capsuleId);
    assert.equal(proposal.provenance.jobId, capsule.source.jobId);
  }
  assert.ok(outcome.result.reviewGroups.length > 0);
});

test('accepts the bounded result carried through the existing OrchestrationResult submit_result seam', async () => {
  const capsule = expectedCapsule();
  const envelope = {
    schemaVersion: '1.0.0',
    planId: 'plan-1',
    planVersion: '1',
    runId: 'run-1',
    results: [{ taskId: 'task-1', status: 'succeeded', output: structuredResult(capsule), evidence: [] }],
  };
  const outcome = await service({ adapter: adapter(() => envelope) }).dispatch(request());

  assert.equal(outcome.status, 'validated');
  if (outcome.status !== 'validated') return;
  assert.equal(outcome.result.proposals.length, 1);
});

test('a submitted task result that did not succeed never yields proposals', async () => {
  const capsule = expectedCapsule();
  const envelope = {
    schemaVersion: '1.0.0',
    planId: 'plan-1',
    planVersion: '1',
    runId: 'run-1',
    results: [{ taskId: 'task-1', status: 'failed', output: structuredResult(capsule), evidence: [] }],
  };
  const outcome = await service({ adapter: adapter(() => envelope) }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'result_not_succeeded');
});

test('an exact retry derives the same capsule, records one identity, and reports a replay', async () => {
  const store = persistence();
  const capsule = expectedCapsule();
  const host = adapter(() => structuredResult(capsule));
  const transport = service({ adapter: host, persistence: store });

  const first = await transport.dispatch(request());
  const second = await transport.dispatch(request());

  assert.equal(first.status, 'validated');
  assert.equal(second.status, 'validated');
  if (first.status !== 'validated' || second.status !== 'validated') return;
  assert.equal(first.capsuleId, second.capsuleId);
  assert.equal(first.capsuleDigest, second.capsuleDigest);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  // The identity is written once; the retry is inert against durable state.
  assert.equal(store.rows.size, 1);
});

test('a stored capsule identity that disagrees with the derived capsule is a conflict and is never overwritten', async () => {
  const capsule = expectedCapsule();
  const stored: StoredCapsuleIdentity = {
    projectId: 'project-1',
    jobId: capsule.source.jobId,
    leaseId: 'lease-0',
    attempt: 1,
    operationIdempotencyKey: 'op-key-1',
    capsuleId: `kcap_${'9'.repeat(32)}`,
    capsuleDigest: '9'.repeat(64),
  };
  const store = persistence([[`project-1|${capsule.source.jobId}|op-key-1`, stored]]);
  const host = adapter(() => structuredResult(capsule));
  const outcome = await service({ adapter: host, persistence: store }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'capsule_identity_conflict');
  assert.equal(host.calls.length, 0);
  assert.equal(store.recorded.length, 0);
  assert.deepEqual(store.rows.get(`project-1|${capsule.source.jobId}|op-key-1`), stored);
});

test('a superseded attempt is stale: a newer recorded attempt refuses an older lease', async () => {
  const capsule = expectedCapsule();
  const store = persistence([[`project-1|${capsule.source.jobId}|op-key-1`, {
    projectId: 'project-1',
    jobId: capsule.source.jobId,
    leaseId: 'lease-2',
    attempt: 4,
    operationIdempotencyKey: 'op-key-1',
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
  }]]);
  const host = adapter(() => structuredResult(capsule));
  const outcome = await service({ adapter: host, persistence: store }).dispatch(request({ lease: lease({ attempt: 2 }) }));

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'lease_not_current');
  assert.equal(host.calls.length, 0);
});

test('an expired or released lease is refused before any identity is recorded or host is contacted', async () => {
  for (const stale of [lease({ leaseExpiresAt: PAST }), { ...lease(), state: 'released' } as unknown as LeasedKnowledgeJob]) {
    const store = persistence();
    const host = adapter(() => structuredResult(expectedCapsule()));
    const outcome = await service({ adapter: host, persistence: store }).dispatch(request({ lease: stale }));

    assert.equal(outcome.status, 'rejected');
    if (outcome.status !== 'rejected') return;
    assert.equal(outcome.reason, 'lease_not_current');
    assert.equal(store.recorded.length, 0);
    assert.equal(store.reads.length, 0);
    assert.equal(host.calls.length, 0);
  }
});

test('a lease from another project never dispatches the intent it does not own', async () => {
  const store = persistence();
  const host = adapter(() => structuredResult(expectedCapsule()));
  const outcome = await service({ adapter: host, persistence: store })
    .dispatch(request({ lease: lease({ projectId: 'project-2' }) }));

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'project_mismatch');
  assert.equal(store.recorded.length, 0);
  assert.equal(host.calls.length, 0);
});

test('a lease describing a different job than the intent is refused', async () => {
  const store = persistence();
  const host = adapter(() => structuredResult(expectedCapsule()));
  const outcome = await service({ adapter: host, persistence: store })
    .dispatch(request({ lease: lease({ jobId: `job_${'d'.repeat(32)}` }) }));

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'job_identity_mismatch');
  assert.equal(host.calls.length, 0);
});

test('a result bound to a different capsule is refused', async () => {
  const other = expectedCapsule(request({ operationIdempotencyKey: 'op-key-2' }));
  const outcome = await service({ adapter: adapter(() => structuredResult(other)) }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'result_capsule_mismatch');
});

test('a cross-project result is refused even when it echoes the right capsule id', async () => {
  const capsule = expectedCapsule();
  const outcome = await service({
    adapter: adapter(() => structuredResult(capsule, { projectId: 'project-2' })),
  }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'result_invalid');
  assert.ok(outcome.errors.some((error) => error.code === 'K2_PROJECT_BINDING_MISMATCH'));
});

test('a result that declares its own authority is refused rather than stripped', async () => {
  const capsule = expectedCapsule();
  const outcome = await service({
    adapter: adapter(() => structuredResult(capsule, {
      proposals: [{
        proposalId: 'proposal-1',
        knowledgeKind: 'constraint',
        deltaClass: 'stated',
        statement: 'The lifecycle projection is scoped per session.',
        dependencies: [],
        governingDecisionIds: [],
        state: 'ratified',
      }],
    })),
  }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'result_invalid');
});

test('a throwing adapter is bounded: no host message, path, or provider detail escapes', async () => {
  const outcome = await service({
    adapter: {
      async dispatch() {
        throw new Error('claude-cli failed at C:/Users/me/.creds with api_key=sk-abcdefgh');
      },
    },
  }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'adapter_failed');
  const serialized = JSON.stringify(outcome);
  for (const leak of ['claude-cli', 'C:/Users', 'api_key', 'sk-abcdefgh']) {
    assert.equal(serialized.includes(leak), false, `adapter failure must not leak ${leak}`);
  }
});

test('a missing adapter is unavailable and fails closed without recording an identity', async () => {
  const store = persistence();
  const outcome = await service({ persistence: store }).dispatch(request());

  assert.equal(outcome.status, 'unavailable');
  if (outcome.status !== 'unavailable') return;
  assert.equal(outcome.reason, 'adapter_unavailable');
  assert.equal(store.recorded.length, 0);
});

test('an oversize adapter result is refused before validation', async () => {
  const capsule = expectedCapsule();
  const huge = structuredResult(capsule, {
    proposals: Array.from({ length: 64 }, (_, index) => ({
      proposalId: `proposal-${index}`,
      knowledgeKind: 'constraint',
      deltaClass: 'stated',
      statement: 'x'.repeat(999),
      dependencies: Array.from({ length: 32 }, (_, dependency) => `dep-${index}-${dependency}`),
      governingDecisionIds: Array.from({ length: 32 }, (_, decision) => `decision-${index}-${decision}`),
    })),
  });
  const outcome = await service({ adapter: adapter(() => huge) }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'adapter_result_too_large');
});

test('only bounded identity fields are handed to the persistence callback', async () => {
  const store = persistence();
  const capsule = expectedCapsule();
  await service({ adapter: adapter(() => structuredResult(capsule)), persistence: store }).dispatch(request());

  assert.equal(store.recorded.length, 1);
  const recorded = store.recorded[0];
  assert.deepEqual(Object.keys(recorded).sort(), [
    'attempt',
    'capsuleContractVersion',
    'capsuleDigest',
    'capsuleId',
    'evidenceId',
    'jobId',
    'leaseId',
    'operationIdempotencyKey',
    'projectId',
    'projectSlug',
    'proposalSchemaVersion',
    'sourceClass',
    'sourceDigest',
  ]);
  assert.equal(recorded.capsuleId, capsule.capsuleId);
  assert.equal(recorded.sourceDigest, capsule.source.contentDigest);
  for (const key of allKeys(recorded)) {
    assert.equal(FORBIDDEN_KEY_RE.test(key), false, `recorded identity must not carry ${key}`);
  }
});

test('a persistence failure fails closed and never reaches the host', async () => {
  const host = adapter(() => structuredResult(expectedCapsule()));
  const outcome = await service({
    adapter: host,
    persistence: {
      async readExpectedCapsule() {
        throw new Error('connection to postgres://user:pw@localhost/nous refused');
      },
      async recordCapsuleIdentity() {
        throw new Error('unreachable');
      },
    },
  }).dispatch(request());

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'persistence_failed');
  assert.equal(host.calls.length, 0);
  assert.equal(JSON.stringify(outcome).includes('postgres://'), false);
});

test('an unbuildable capsule never contacts persistence or the host', async () => {
  const store = persistence();
  const host = adapter(() => structuredResult(expectedCapsule()));
  const outcome = await service({ adapter: host, persistence: store })
    .dispatch(request({ projectSlug: 'Project_One' }));

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'capsule_build_failed');
  assert.equal(store.reads.length, 0);
  assert.equal(store.recorded.length, 0);
  assert.equal(host.calls.length, 0);
});

test('an unknown request field is refused rather than ignored', async () => {
  const host = adapter(() => structuredResult(expectedCapsule()));
  const outcome = await service({ adapter: host })
    .dispatch({ ...request(), modelId: 'some-model' } as unknown as K2DispatchRequest);

  assert.equal(outcome.status, 'rejected');
  if (outcome.status !== 'rejected') return;
  assert.equal(outcome.reason, 'request_invalid');
  assert.equal(host.calls.length, 0);
});

test('a later delivered result is validated against the expected recorded capsule', async () => {
  const store = persistence();
  const capsule = expectedCapsule();
  const transport = service({ adapter: adapter(() => structuredResult(capsule)), persistence: store });
  await transport.dispatch(request());

  const delivered = await transport.validateDeliveredResult({ ...request(), result: structuredResult(capsule) });
  assert.equal(delivered.status, 'validated');
  if (delivered.status !== 'validated') return;
  assert.equal(delivered.replayed, true);
  assert.equal(delivered.result.proposals.length, 1);
  // Validation of a delivered result writes nothing new.
  assert.equal(store.recorded.length, 1);
});

test('a delivered result for a job that never recorded a capsule is refused', async () => {
  const capsule = expectedCapsule();
  const delivered = await service().validateDeliveredResult({ ...request(), result: structuredResult(capsule) });

  assert.equal(delivered.status, 'rejected');
  if (delivered.status !== 'rejected') return;
  assert.equal(delivered.reason, 'capsule_not_dispatched');
});

test('a delivered result whose recorded capsule disagrees with the re-derived capsule is refused', async () => {
  const capsule = expectedCapsule();
  const store = persistence([[`project-1|${capsule.source.jobId}|op-key-1`, {
    projectId: 'project-1',
    jobId: capsule.source.jobId,
    leaseId: 'lease-1',
    attempt: 1,
    operationIdempotencyKey: 'op-key-1',
    capsuleId: `kcap_${'7'.repeat(32)}`,
    capsuleDigest: '7'.repeat(64),
  }]]);
  const delivered = await service({ persistence: store })
    .validateDeliveredResult({ ...request(), result: structuredResult(capsule) });

  assert.equal(delivered.status, 'rejected');
  if (delivered.status !== 'rejected') return;
  assert.equal(delivered.reason, 'capsule_identity_conflict');
});

test('a delivered result needs no adapter: validation never spawns a host', async () => {
  const store = persistence();
  const capsule = expectedCapsule();
  await service({ adapter: adapter(() => structuredResult(capsule)), persistence: store }).dispatch(request());

  // A transport with no adapter at all still validates an already-delivered result.
  const delivered = await service({ persistence: store })
    .validateDeliveredResult({ ...request(), result: structuredResult(capsule) });
  assert.equal(delivered.status, 'validated');
});

test('every rejection reason belongs to the closed transport vocabulary', async () => {
  const capsule = expectedCapsule();
  const outcomes = await Promise.all([
    service({ adapter: adapter(() => structuredResult(capsule)) }).dispatch({} as unknown as K2DispatchRequest),
    service({ adapter: adapter(() => structuredResult(capsule)) }).dispatch(request({ lease: lease({ leaseExpiresAt: PAST }) })),
    service({ adapter: adapter(() => null) }).dispatch(request()),
  ]);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, 'rejected');
    if (outcome.status !== 'rejected') continue;
    assert.ok((K2_TRANSPORT_REJECTIONS as readonly string[]).includes(outcome.reason));
    assert.ok(outcome.errors.length > 0);
  }
});
