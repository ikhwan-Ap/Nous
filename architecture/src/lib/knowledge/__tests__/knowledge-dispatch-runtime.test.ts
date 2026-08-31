import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveKnowledgeJobIdentity } from '../contracts.js';
import {
  KNOWLEDGE_DISPATCH_CLAIM_SQL,
  KNOWLEDGE_DISPATCH_COMPLETE_SQL,
  KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL,
  KNOWLEDGE_DISPATCH_RESTORE_SQL,
  createPostgresKnowledgeDispatchDependencies,
  createPostgresKnowledgeDispatchRuntimeDependencies,
} from '../knowledge-dispatch-runtime.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);
const ANCHOR = 'b'.repeat(64);
const DEPENDENCY = 'c'.repeat(64);
const CAPSULE_ID = `kcap_${'d'.repeat(32)}`;
const CAPSULE_DIGEST = 'e'.repeat(64);
const HOLDER_ID = 'nous-mcp:1234';

function jobId(): string {
  const derived = deriveKnowledgeJobIdentity({
    projectId: PROJECT_ID,
    evidenceId: 'binding-1',
    contentDigest: DIGEST,
    sizeBytes: 42,
    sourceClass: 'architecture',
    schemaVersion: 1,
  });
  assert.ok(derived.ok);
  return derived.value.jobId;
}

function dispatchRow() {
  return {
    project_id: PROJECT_ID,
    project_slug: 'nous',
    artifact_id: 'artifact-1',
    job_id: jobId(),
    evidence_id: 'binding-1',
    content_digest: DIGEST,
    size_bytes: '42',
    source_class: 'architecture',
    schema_version: 1,
    lease_holder_id: HOLDER_ID,
    attempts: 1,
    lease_epoch: 2,
    generation: 1,
    lease_expires_at: new Date('2099-01-01T00:00:00.000Z'),
    claim_id: 'claim-1',
    criterion_id: 'criterion-1',
    proof_role: 'review_proof',
    anchor_selected_digest: ANCHOR,
    dependency_fingerprint: DEPENDENCY,
    inspector_version: 'inspector-1',
    runner_version: 'runner-1',
    contract_version: 'evidence-binding-v1',
  };
}

test('claim and restore SQL derive scope, lease, binding, and capsule only from PostgreSQL', () => {
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /JOIN projects p ON p\.id = j\.project_id/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /p\.slug = \$1::text/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /FOR UPDATE OF j SKIP LOCKED/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /j\.lease_holder_id = \$2::text/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /j\.lease_expires_at > clock_timestamp\(\)/);
  assert.match(
    KNOWLEDGE_DISPATCH_CLAIM_SQL,
    /lease_epoch = CASE WHEN candidate\.resume_live[\s\S]+ELSE j\.lease_epoch \+ 1 END/,
  );
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /JOIN evidence_bindings eb/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /JOIN artifact_registry ar/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /JOIN artifact_content_identity aci/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /eb\.lifecycle_state = 'current'/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /ar\.lifecycle_state = 'promoted'/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /ar\.payload_deleted_at IS NULL/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /aci\.digest = j\.content_digest/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /aci\.size_bytes = j\.size_bytes/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /ar\.metadata->>'artifactClass' = j\.source_class/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /eb\.claim_id/);
  assert.match(KNOWLEDGE_DISPATCH_CLAIM_SQL, /eb\.artifact_id/);
  assert.doesNotMatch(KNOWLEDGE_DISPATCH_CLAIM_SQL, /source_body|prompt|transcript|stdout|stderr|ar\.path/i);

  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /p\.slug = \$1::text/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /kci\.capsule_id = \$2::text/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /kci\.capsule_digest = \$3::text/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /kci\.lease_id = j\.lease_holder_id/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /kci\.lease_epoch = j\.lease_epoch/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /kci\.generation = j\.generation/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /j\.lease_expires_at > clock_timestamp\(\)/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /eb\.lifecycle_state = 'current'/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /ar\.lifecycle_state = 'promoted'/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /ar\.payload_deleted_at IS NULL/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /aci\.digest = j\.content_digest/);
  assert.match(KNOWLEDGE_DISPATCH_RESTORE_SQL, /ar\.metadata->>'artifactClass' = j\.source_class/);
  assert.doesNotMatch(KNOWLEDGE_DISPATCH_RESTORE_SQL, /source_body|prompt|transcript|stdout|stderr|ar\.path/i);
});

test('runtime maps a claimed row into one bounded trusted dispatch', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [dispatchRow()] };
    },
  };
  const runtime = createPostgresKnowledgeDispatchRuntimeDependencies(client, {
    holderId: HOLDER_ID,
    leaseTtlMs: 1_800_000,
  });

  const claimed = await runtime.claimNext('nous');
  assert.ok(claimed);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.params, ['nous', HOLDER_ID, 1_800_000]);
  assert.equal(claimed.projectId, PROJECT_ID);
  assert.equal(claimed.projectSlug, 'nous');
  assert.equal(claimed.artifactId, 'artifact-1');
  assert.equal(claimed.lease.leaseId, HOLDER_ID);
  assert.equal(claimed.lease.attempt, 1);
  assert.deepEqual(claimed.binding, {
    claimId: 'claim-1',
    criterionId: 'criterion-1',
    proofRole: 'review_proof',
    anchorSelectedDigest: ANCHOR,
    dependencyFingerprint: DEPENDENCY,
    inspectorVersion: 'inspector-1',
    runnerVersion: 'runner-1',
    contractVersion: 'evidence-binding-v1',
  });
  assert.equal('path' in claimed, false);
  assert.equal('body' in claimed, false);
});

test('neighborhood is exact scoped and capped, while completion keeps the live lease fence', () => {
  assert.match(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, /r\.normalized_local_key = \$4::text/);
  assert.match(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, /a\.normalized_term = \$4::text/);
  assert.match(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, /a\.review_state = 'accepted'/);
  assert.match(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, /LIMIT 64/);
  assert.doesNotMatch(KNOWLEDGE_DISPATCH_NEIGHBORHOOD_SQL, /similarity|distance|embedding|LIKE|ILIKE/i);

  assert.match(KNOWLEDGE_DISPATCH_COMPLETE_SQL, /lease_holder_id = \$3::text/);
  assert.match(KNOWLEDGE_DISPATCH_COMPLETE_SQL, /lease_epoch = \$4::int/);
  assert.match(KNOWLEDGE_DISPATCH_COMPLETE_SQL, /generation = \$5::int/);
  assert.match(KNOWLEDGE_DISPATCH_COMPLETE_SQL, /lease_expires_at > clock_timestamp\(\)/);
  assert.match(KNOWLEDGE_DISPATCH_COMPLETE_SQL, /state = 'leased'/);
});

test('completion uses contiguous parameters and the exact trusted fence', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [{ state: 'completed' }] };
    },
  };
  const runtime = createPostgresKnowledgeDispatchRuntimeDependencies(client, {
    holderId: HOLDER_ID,
  });
  const result = await runtime.complete({
    projectId: PROJECT_ID,
    projectSlug: 'nous',
    artifactId: 'artifact-1',
    job: {
      jobId: jobId(), evidenceId: 'binding-1', contentDigest: DIGEST,
      sizeBytes: 42, sourceClass: 'architecture', schemaVersion: 1,
    },
    lease: {
      jobId: jobId(), projectId: PROJECT_ID, leaseId: HOLDER_ID,
      attempt: 1, leaseEpoch: 2, generation: 1,
      leaseExpiresAt: '2099-01-01T00:00:00.000Z', state: 'leased',
    },
    binding: {
      claimId: 'claim-1', criterionId: 'criterion-1', proofRole: 'review_proof',
      anchorSelectedDigest: ANCHOR, dependencyFingerprint: DEPENDENCY,
      inspectorVersion: 'inspector-1', runnerVersion: 'runner-1',
      contractVersion: 'evidence-binding-v1',
    },
  });
  assert.deepEqual(result, { ok: true, state: 'completed' });
  assert.deepEqual(calls[0]?.params, [jobId(), PROJECT_ID, HOLDER_ID, 2, 1]);
  assert.match(calls[0]!.sql, /lease_holder_id = \$3::text/);
  assert.match(calls[0]!.sql, /lease_epoch = \$4::int/);
  assert.match(calls[0]!.sql, /generation = \$5::int/);
});

test('facade transaction commits accepted submit and rolls back every refusal', async () => {
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: [] };
    },
  };
  const accepted = createPostgresKnowledgeDispatchDependencies({
    holderId: HOLDER_ID,
    client,
    serviceFactory: () => ({
      claim: async () => ({ status: 'empty' }),
      submit: async () => ({ status: 'accepted', admitted: [] }),
    }),
  });
  assert.deepEqual(await accepted.submit('nous', {
    capsuleId: CAPSULE_ID,
    capsuleDigest: CAPSULE_DIGEST,
    result: {},
  }), { status: 'accepted', admitted: [] });
  assert.deepEqual(calls, ['BEGIN', 'COMMIT']);

  calls.length = 0;
  const rejected = createPostgresKnowledgeDispatchDependencies({
    holderId: HOLDER_ID,
    client,
    serviceFactory: () => ({
      claim: async () => ({ status: 'rejected', reason: 'claim_invalid' }),
      submit: async () => ({ status: 'rejected', reason: 'result_invalid' }),
    }),
  });
  assert.deepEqual(await rejected.submit('nous', {
    capsuleId: CAPSULE_ID,
    capsuleDigest: CAPSULE_DIGEST,
    result: {},
  }), { status: 'rejected', reason: 'result_invalid' });
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK']);
});

test('database exceptions roll back and never expose driver text', async () => {
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      if (sql === 'BEGIN') return { rows: [] };
      if (sql === 'ROLLBACK') return { rows: [] };
      throw new Error('postgres://user:secret@host/private/path');
    },
  };
  const dependencies = createPostgresKnowledgeDispatchDependencies({
    holderId: HOLDER_ID,
    client,
    serviceFactory: () => ({
      claim: async () => { throw new Error('postgres://user:secret@host/private/path'); },
      submit: async () => { throw new Error('postgres://user:secret@host/private/path'); },
    }),
  });

  assert.deepEqual(await dependencies.claim('nous'), {
    status: 'rejected',
    reason: 'dispatch_failed',
  });
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK']);
  assert.doesNotMatch(JSON.stringify(await dependencies.submit('nous', {
    capsuleId: CAPSULE_ID,
    capsuleDigest: CAPSULE_DIGEST,
    result: {},
  })), /secret|private\/path/);
});
