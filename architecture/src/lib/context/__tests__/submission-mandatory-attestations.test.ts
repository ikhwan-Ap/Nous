import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveSubmissionMandatoryAttestations,
} from '../submission-mandatory-attestations.js';
import {
  MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
  validateMandatoryContextAttestation,
} from '../mandatory-context-authority.js';
import { MANDATORY_ORIENTATION_REQUIRED_KINDS } from '../mandatory-orientation-records.js';

const OCCURRED_AT = '2026-09-08T09:00:00.000Z';
const RECEIVED_AT = '2026-09-08T09:00:01.000Z';

function submission(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'orchestration_submission/v1',
    projectId: 'nous',
    planId: 'plan.k5.floor',
    planVersion: '1',
    planDigest: 'a'.repeat(64),
    runId: 'run.k5.floor.001',
    generation: 3,
    leaseEpoch: 1,
    status: 'active' as const,
    capabilityRequirements: ['repo.read', 'repo.write'],
    isolationMode: 'none' as const,
    reviewPolicy: { requiredReviewers: 1, reviewerRoles: ['host'] },
    stopConditions: ['acceptance_met', 'blocker_raised'],
    tasks: [{
      taskId: 'task.k5.floor',
      role: 'implementer',
      dependsOn: [],
      capabilityRequirements: ['repo.write'],
      outputSchemaVersion: '1',
      promptDigest: 'b'.repeat(64),
      promptByteCount: 128,
    }],
    ...overrides,
  };
}

const stamps = { occurredAt: OCCURRED_AT, receivedAt: RECEIVED_AT };

test('an active submission yields one current attestation per required floor kind', () => {
  const result = deriveSubmissionMandatoryAttestations(submission(), stamps);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(
    result.value.map((item) => item.kind).sort(),
    [...MANDATORY_ORIENTATION_REQUIRED_KINDS].sort(),
  );
  for (const item of result.value) {
    // Every derived attestation must pass the ledger's OWN validator, not a
    // second opinion written here: the ingester admits nothing else.
    assert.equal(validateMandatoryContextAttestation(item).ok, true, item.kind);
    assert.equal(item.projectId, 'nous');
    assert.equal(item.availability, 'current');
    // NOT the submission generation. The ledger admits version 1 for an absent
    // head and only ever head.version or head.version + 1 after that, so a
    // generation (which can jump, and can advance without the content moving)
    // would be refused as `version_conflict`.
    assert.equal(item.version, 1, 'a first attestation starts the ledger sequence at 1');
    assert.equal(item.digestSchemaVersion, MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION);
    assert.match(item.digest, /^[a-f0-9]{64}$/);
  }
});

test('derivation is deterministic and free of wall-clock or random identity', () => {
  const first = deriveSubmissionMandatoryAttestations(submission(), stamps);
  const second = deriveSubmissionMandatoryAttestations(submission(), stamps);
  assert.deepEqual(first, second);
});

test('a changed floor input changes only that kind digest', () => {
  const base = deriveSubmissionMandatoryAttestations(submission(), stamps);
  const moved = deriveSubmissionMandatoryAttestations(
    submission({ stopConditions: ['acceptance_met'] }),
    stamps,
  );
  assert.equal(base.ok && moved.ok, true);
  if (!base.ok || !moved.ok) return;

  const digestOf = (result: typeof base, kind: string) =>
    (result.value.find((item) => item.kind === kind) as { digest: string }).digest;

  assert.notEqual(digestOf(base, 'stop_condition'), digestOf(moved, 'stop_condition'));
  for (const kind of ['active_task', 'acceptance_criterion', 'scope_bound']) {
    assert.equal(digestOf(base, kind), digestOf(moved, kind), kind);
  }
});

test('an empty floor input is attested unavailable, never fabricated as current', () => {
  // The whole point of the mandatory floor is that a MISSING part is visible.
  // Attesting an empty stop-condition list as `current` would launder a
  // truncated contract past K5's coverage gate, which is the one failure the
  // ladder exists to prevent.
  const result = deriveSubmissionMandatoryAttestations(
    submission({ stopConditions: [] }),
    stamps,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const stop = result.value.find((item) => item.kind === 'stop_condition');
  assert.equal(stop?.availability, 'unavailable');
  assert.equal(
    result.value.find((item) => item.kind === 'active_task')?.availability,
    'current',
    'an unrelated kind stays current',
  );
});

test('a known prior version advances by exactly one only where the digest moved', () => {
  // The ledger refuses anything but head.version (same digest) or
  // head.version + 1 (new digest), so the caller's known heads decide the
  // number — a kind whose content did not move must NOT be bumped.
  const base = deriveSubmissionMandatoryAttestations(submission(), stamps);
  assert.equal(base.ok, true);
  if (!base.ok) return;
  const priorVersions = Object.fromEntries(
    base.value.map((item) => [item.recordId, { version: 4, digest: item.digest }]),
  );

  const unchanged = deriveSubmissionMandatoryAttestations(submission(), stamps, { priorVersions });
  assert.equal(unchanged.ok, true);
  if (!unchanged.ok) return;
  for (const item of unchanged.value) {
    assert.equal(item.version, 4, `${item.kind} must hold at the known version`);
  }

  const moved = deriveSubmissionMandatoryAttestations(
    submission({ stopConditions: ['acceptance_met'] }),
    stamps,
    { priorVersions },
  );
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  for (const item of moved.value) {
    assert.equal(item.version, item.kind === 'stop_condition' ? 5 : 4, item.kind);
  }
});

test('a submission that is not active carries no floor authority', () => {
  for (const status of ['superseded', 'terminal']) {
    const result = deriveSubmissionMandatoryAttestations(submission({ status }), stamps);
    assert.equal(result.ok, false, status);
    if (!result.ok) assert.equal(result.error, 'submission_not_active');
  }
});

test('a malformed submission or timestamp refuses rather than defaulting', () => {
  const cases: Array<[unknown, Record<string, string>]> = [
    [submission({ projectId: '' }), stamps],
    [submission({ generation: 0 }), stamps],
    [submission({ tasks: [] }), stamps],
    [submission(), { occurredAt: 'not-a-time', receivedAt: RECEIVED_AT }],
    [null, stamps],
  ];
  for (const [input, timestamps] of cases) {
    const result = deriveSubmissionMandatoryAttestations(input as never, timestamps as never);
    assert.equal(result.ok, false, JSON.stringify(input)?.slice(0, 40));
  }
});

test('two different submissions never collide on record or idempotency identity', () => {
  const left = deriveSubmissionMandatoryAttestations(submission(), stamps);
  const right = deriveSubmissionMandatoryAttestations(
    submission({ planId: 'plan.other', runId: 'run.other.001' }),
    stamps,
  );
  assert.equal(left.ok && right.ok, true);
  if (!left.ok || !right.ok) return;
  const keys = [...left.value, ...right.value].map((item) => item.idempotencyKey);
  assert.equal(new Set(keys).size, keys.length, 'idempotency keys must be unique');
  const records = [...left.value, ...right.value].map((item) => item.recordId);
  assert.equal(new Set(records).size, records.length, 'record ids must be unique');
});
