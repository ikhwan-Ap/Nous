import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  CAPSULE_MAX_BYTES,
  PROPOSAL_MAX_COUNT,
  STATEMENT_MAX_BYTES,
  DEPENDENCY_MAX_COUNT,
  buildSemanticCapsule,
  canonicalizeSemanticCapsule,
  type SemanticCapsuleBinding,
  type SemanticCapsuleInput,
} from '../semantic-capsule.js';
import { classifyK1Eligibility, type HostDispatchIntent } from '../eligibility.js';

/** A real K1 intent, derived through the frozen gate rather than hand-written. */
function intent(overrides: { projectId?: string; evidenceId?: string } = {}): HostDispatchIntent {
  const projectId = overrides.projectId ?? 'project-1';
  const evidenceId = overrides.evidenceId ?? 'evidence-1';
  const decision = classifyK1Eligibility({
    metadata: {
      projectId,
      evidenceId,
      contentDigest: 'a'.repeat(64),
      sizeBytes: 512,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
    recheck: {
      outcome: 'verified',
      projectId,
      evidenceId,
      contentDigest: 'a'.repeat(64),
      sizeBytes: 512,
      sourceClass: 'architecture',
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  assert.equal(decision.eligible, true);
  if (!decision.eligible) throw new Error('unreachable');
  return decision.hostDispatchIntent;
}

const binding = (overrides: Partial<SemanticCapsuleBinding> = {}): SemanticCapsuleBinding => ({
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
  ...overrides,
});

const input = (overrides: Partial<SemanticCapsuleInput> = {}): SemanticCapsuleInput => ({
  projectSlug: 'project-one',
  hostDispatchIntent: intent(),
  binding: binding(),
  operationIdempotencyKey: 'op-key-1',
  ...overrides,
});

test('builds a bounded capsule carrying only canonical binding identities and the requested schema', () => {
  const result = buildSemanticCapsule(input());

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const capsule = result.value;

  assert.equal(capsule.schemaVersion, 1);
  assert.equal(capsule.capsuleContractVersion, K2_SEMANTIC_CAPSULE_CONTRACT_VERSION);
  assert.match(capsule.capsuleId, /^kcap_[0-9a-f]{32}$/);
  assert.match(capsule.capsuleDigest, /^[0-9a-f]{64}$/);
  assert.equal(capsule.projectId, 'project-1');
  assert.equal(capsule.projectSlug, 'project-one');
  assert.equal(capsule.operationIdempotencyKey, 'op-key-1');

  assert.deepEqual(capsule.source, {
    jobId: capsule.source.jobId,
    evidenceId: 'evidence-1',
    contentDigest: 'a'.repeat(64),
    sizeBytes: 512,
    sourceClass: 'architecture',
  });
  assert.match(capsule.source.jobId, /^job_[0-9a-f]{32}$/);
  assert.deepEqual(capsule.binding, binding());

  assert.equal(capsule.requestedProposalSchema.proposalSchemaVersion, PROPOSAL_SCHEMA_VERSION);
  assert.equal(capsule.requestedProposalSchema.maxProposals, PROPOSAL_MAX_COUNT);
  assert.equal(capsule.requestedProposalSchema.statementMaxBytes, STATEMENT_MAX_BYTES);
  assert.equal(capsule.requestedProposalSchema.maxDependencies, DEPENDENCY_MAX_COUNT);
  assert.ok(capsule.requestedProposalSchema.allowedKnowledgeKinds.includes('constraint'));
  assert.ok(capsule.requestedProposalSchema.allowedDeltaClasses.includes('stated'));
});

test('capsule carries no raw body, prompt, transcript, provider, model, account, or path field', () => {
  const result = buildSemanticCapsule(input());
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const serialized = JSON.stringify(result.value);
  for (const forbidden of [
    'prompt', 'transcript', 'sourceBody', 'body', 'provider', 'model', 'account',
    'credential', 'apiKey', 'token', 'stdout', 'stderr', 'path', 'cwd',
  ]) {
    assert.equal(serialized.includes(`"${forbidden}"`), false, `${forbidden} must not appear as a capsule field`);
  }
});

test('canonical serialization is key-order stable and the digest is reproducible', () => {
  const first = buildSemanticCapsule(input());
  const second = buildSemanticCapsule({
    ...input(),
    // Same facts, different literal key insertion order.
    binding: {
      contractVersion: 'evidence-binding-1.0.0',
      runnerVersion: 'runner-1.0.0',
      inspectorVersion: 'inspector-1.0.0',
      dependencyFingerprint: 'c'.repeat(64),
      anchorSelectedDigest: 'b'.repeat(64),
      proofRole: 'architecture-review',
      criterionId: 'criterion-1',
      claimId: 'claim-1',
    },
  });

  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(first.value.capsuleId, second.value.capsuleId);
  assert.equal(first.value.capsuleDigest, second.value.capsuleDigest);
  assert.equal(canonicalizeSemanticCapsule(first.value), canonicalizeSemanticCapsule(second.value));
  // Canonical form sorts keys, so the serialization is independent of construction order.
  assert.equal(canonicalizeSemanticCapsule(first.value).indexOf('"binding"') < canonicalizeSemanticCapsule(first.value).indexOf('"capsuleContractVersion"'), true);
});

test('the same operation key over the same source is idempotent and a different key is a different capsule', () => {
  const a = buildSemanticCapsule(input());
  const b = buildSemanticCapsule(input());
  const c = buildSemanticCapsule(input({ operationIdempotencyKey: 'op-key-2' }));

  assert.equal(a.ok && b.ok && c.ok, true);
  if (!a.ok || !b.ok || !c.ok) return;
  assert.equal(a.value.capsuleId, b.value.capsuleId);
  assert.notEqual(a.value.capsuleId, c.value.capsuleId);
});

test('every §7 binding dimension changes the capsule identity', () => {
  const base = buildSemanticCapsule(input());
  assert.equal(base.ok, true);
  if (!base.ok) return;

  const dimensions: Array<Partial<SemanticCapsuleBinding>> = [
    { claimId: 'claim-2' },
    { criterionId: 'criterion-2' },
    { proofRole: 'schema-review' },
    { anchorSelectedDigest: 'd'.repeat(64) },
    { dependencyFingerprint: 'e'.repeat(64) },
    { inspectorVersion: 'inspector-2.0.0' },
    { runnerVersion: 'runner-2.0.0' },
    { contractVersion: 'evidence-binding-2.0.0' },
  ];
  for (const dimension of dimensions) {
    const changed = buildSemanticCapsule(input({ binding: binding(dimension) }));
    assert.equal(changed.ok, true, `${JSON.stringify(dimension)} must build`);
    if (!changed.ok) continue;
    assert.notEqual(changed.value.capsuleId, base.value.capsuleId, `${JSON.stringify(dimension)} must change capsule identity`);
  }
});

test('rejects an unknown key at every level rather than silently dropping it', () => {
  const withExtraTop = buildSemanticCapsule({ ...input(), extra: 'x' } as unknown as SemanticCapsuleInput);
  assert.equal(withExtraTop.ok, false);
  if (withExtraTop.ok) return;
  assert.equal(withExtraTop.errors[0]?.code, 'K2_FIELD_UNKNOWN');

  const withExtraBinding = buildSemanticCapsule(input({
    binding: { ...binding(), extra: 'x' } as unknown as SemanticCapsuleBinding,
  }));
  assert.equal(withExtraBinding.ok, false);
});

test('rejects a raw sink key or forbidden text anywhere in the input', () => {
  for (const sink of ['prompt', 'transcript', 'sourceBody', 'apiKey', 'stdout']) {
    const result = buildSemanticCapsule({ ...input(), [sink]: 'x' } as unknown as SemanticCapsuleInput);
    assert.equal(result.ok, false, `${sink} must be refused`);
  }

  const machinePath = buildSemanticCapsule(input({ operationIdempotencyKey: 'C:\\Users\\me\\secret' }));
  assert.equal(machinePath.ok, false);
});

test('rejects a projectSlug coerced from projectId and an invalid slug', () => {
  const coerced = buildSemanticCapsule(input({ projectSlug: 'project-1' }));
  assert.equal(coerced.ok, false);
  if (coerced.ok) return;
  assert.ok(coerced.errors.some((e) => e.code === 'K2_PROJECT_IDENTITY_INVALID'));

  assert.equal(buildSemanticCapsule(input({ projectSlug: 'Project_One' })).ok, false);
  assert.equal(buildSemanticCapsule(input({ projectSlug: '' })).ok, false);
});

test('rejects a malformed or ineligible host dispatch intent', () => {
  assert.equal(buildSemanticCapsule(input({ hostDispatchIntent: undefined as unknown as HostDispatchIntent })).ok, false);
  assert.equal(buildSemanticCapsule(input({
    hostDispatchIntent: { ...intent(), jobId: 'not-a-job' },
  })).ok, false);
  assert.equal(buildSemanticCapsule(input({
    hostDispatchIntent: { ...intent(), sourceClass: 'live_source' as HostDispatchIntent['sourceClass'] },
  })).ok, false);
  assert.equal(buildSemanticCapsule(input({
    hostDispatchIntent: { ...intent(), contractVersion: 'other/v1' as HostDispatchIntent['contractVersion'] },
  })).ok, false);
});

test('rejects a binding whose digests or versions are malformed', () => {
  assert.equal(buildSemanticCapsule(input({ binding: binding({ anchorSelectedDigest: 'short' }) })).ok, false);
  assert.equal(buildSemanticCapsule(input({ binding: binding({ dependencyFingerprint: 'z'.repeat(64) }) })).ok, false);
  assert.equal(buildSemanticCapsule(input({ binding: binding({ inspectorVersion: 'x'.repeat(65) }) })).ok, false);
  assert.equal(buildSemanticCapsule(input({ binding: binding({ claimId: 'has space' }) })).ok, false);
  assert.equal(buildSemanticCapsule(input({ binding: binding({ proofRole: '' }) })).ok, false);
});

test('rejects a requested schema that widens any frozen bound', () => {
  const over = buildSemanticCapsule(input({
    requestedProposalSchema: { maxProposals: PROPOSAL_MAX_COUNT + 1 },
  }));
  assert.equal(over.ok, false);
  if (over.ok) return;
  assert.ok(over.errors.some((e) => e.code === 'K2_REQUESTED_SCHEMA_INVALID'));

  assert.equal(buildSemanticCapsule(input({ requestedProposalSchema: { statementMaxBytes: STATEMENT_MAX_BYTES + 1 } })).ok, false);
  assert.equal(buildSemanticCapsule(input({ requestedProposalSchema: { maxDependencies: DEPENDENCY_MAX_COUNT + 1 } })).ok, false);
  assert.equal(buildSemanticCapsule(input({ requestedProposalSchema: { maxProposals: 0 } })).ok, false);

  // Narrowing within the frozen ceiling is allowed.
  const narrowed = buildSemanticCapsule(input({ requestedProposalSchema: { maxProposals: 8 } }));
  assert.equal(narrowed.ok, true);
  if (!narrowed.ok) return;
  assert.equal(narrowed.value.requestedProposalSchema.maxProposals, 8);
});

test('rejects a requested schema naming an unknown kind or delta class', () => {
  assert.equal(buildSemanticCapsule(input({
    requestedProposalSchema: { allowedKnowledgeKinds: ['not_a_kind'] as never },
  })).ok, false);
  assert.equal(buildSemanticCapsule(input({
    requestedProposalSchema: { allowedDeltaClasses: ['not_a_class'] as never },
  })).ok, false);
  assert.equal(buildSemanticCapsule(input({
    requestedProposalSchema: { allowedKnowledgeKinds: [] as never },
  })).ok, false);
});

test('rejects an over-deep, circular, or non-plain input structure', () => {
  const circular: Record<string, unknown> = { ...input() };
  circular.self = circular;
  assert.equal(buildSemanticCapsule(circular as unknown as SemanticCapsuleInput).ok, false);

  const proto = Object.create({ inherited: 'x' }) as Record<string, unknown>;
  Object.assign(proto, input());
  assert.equal(buildSemanticCapsule(proto as unknown as SemanticCapsuleInput).ok, false);

  assert.equal(buildSemanticCapsule(null as unknown as SemanticCapsuleInput).ok, false);
  assert.equal(buildSemanticCapsule([] as unknown as SemanticCapsuleInput).ok, false);
});

test('the built capsule stays inside the hard byte ceiling', () => {
  const result = buildSemanticCapsule(input());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(Buffer.byteLength(canonicalizeSemanticCapsule(result.value), 'utf8') <= CAPSULE_MAX_BYTES);
});

test('rejects an operation idempotency key that is empty or oversize', () => {
  assert.equal(buildSemanticCapsule(input({ operationIdempotencyKey: '' })).ok, false);
  assert.equal(buildSemanticCapsule(input({ operationIdempotencyKey: 'x'.repeat(200) })).ok, false);
});
