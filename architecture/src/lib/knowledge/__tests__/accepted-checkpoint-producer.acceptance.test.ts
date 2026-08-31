import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import {
  constructAcceptedCheckpointReceipt,
  validateDiscoveryCheckpoint,
  type DiscoveryCheckpoint,
} from '../contracts.js';
import { promoteAcceptedDiscoveryCheckpoint } from '../accepted-checkpoint-producer.js';
import { projectPendingKnowledgeEligibility } from '../eligible-worker.js';
import { canonicalArtifactPath } from '../../persistence/artifact-lifecycle.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

function checkpoint(input: {
  checkpointId: string;
  projectId: string;
  projectSlug: string;
  suffix: string;
  acceptedStatement?: string;
}): DiscoveryCheckpoint {
  const sourceDigest = 'a'.repeat(64);
  return {
    schemaVersion: 1,
    checkpointId: input.checkpointId,
    projectId: input.projectId,
    projectSlug: input.projectSlug,
    deltas: [
      {
        deltaId: `accepted-${input.suffix}`,
        recordId: `accepted-record-${input.suffix}`,
        deltaClass: 'stated',
        domainKind: 'constraint',
        statement: input.acceptedStatement ?? `Accepted bounded fact ${input.suffix}`,
        sourcePointer: `git://accepted/${input.suffix}`,
        sourceDigest,
        sourceClass: 'discovery_checkpoint',
        evidenceId: `accepted-evidence-${input.suffix}`,
        evidenceDigest: sourceDigest,
        dependencies: [`dependency-${input.suffix}`],
        governingDecisionIds: [],
        state: 'candidate',
        producer: 'host',
      },
      {
        deltaId: `rejected-${input.suffix}`,
        recordId: `rejected-record-${input.suffix}`,
        deltaClass: 'assumed',
        domainKind: 'risk',
        statement: `REJECTED_SENTINEL_${input.suffix}`,
        sourcePointer: `git://rejected/${input.suffix}`,
        sourceDigest: 'b'.repeat(64),
        sourceClass: 'discovery_checkpoint',
        evidenceId: `rejected-evidence-${input.suffix}`,
        evidenceDigest: 'b'.repeat(64),
        dependencies: [],
        governingDecisionIds: [],
        state: 'candidate',
        producer: 'host',
      },
    ],
  };
}

function acceptedReceipt(value: DiscoveryCheckpoint) {
  const validated = validateDiscoveryCheckpoint(value);
  assert.ok(validated.ok, `checkpoint invalid: ${JSON.stringify(validated)}`);
  const receipt = constructAcceptedCheckpointReceipt(validated.value, {
    classDispositions: { stated: 'accept', assumed: 'reject' },
    itemDispositions: {},
  });
  assert.ok(receipt.ok, `receipt invalid: ${JSON.stringify(receipt)}`);
  return { checkpoint: validated.value, receipt: receipt.value };
}

test('real PostgreSQL: accepted checkpoint producer publishes accepted-only bytes and creates one genuine K1 job', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k1producer-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-k1producer-${suffix}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();

  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'Accepted checkpoint K1 producer'],
    );
    const source = acceptedReceipt(checkpoint({
      checkpointId: `checkpoint-${suffix}`,
      projectId,
      projectSlug,
      suffix,
    }));

    const promoted = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: source.checkpoint,
      receipt: source.receipt,
    }, pool as never);
    assert.equal(promoted.ok, true, `producer failed: ${JSON.stringify(promoted)}`);
    assert.ok(promoted.ok);
    assert.equal(promoted.inserted, true);

    const artifact = await observer.query(
      `SELECT path, digest, size_bytes, metadata
         FROM artifact_registry
        WHERE id = $1 AND project_id = $2`,
      [promoted.artifactId, projectId],
    );
    assert.equal(artifact.rows.length, 1);
    assert.equal(artifact.rows[0].metadata.artifactClass, 'accepted_discovery_checkpoint');
    const absolute = canonicalArtifactPath(nousRoot, projectSlug, artifact.rows[0].path);
    assert.ok(absolute);
    const body = JSON.parse(readFileSync(absolute, 'utf8'));
    assert.equal(body.sourceClass, 'accepted_discovery_checkpoint');
    assert.equal(body.checkpoint.checkpointId, source.checkpoint.checkpointId);
    assert.deepEqual(body.checkpoint.deltas.map((delta: { deltaId: string }) => delta.deltaId), [
      `accepted-${suffix}`,
    ]);
    assert.deepEqual(body.receipt.acceptedDeltaIds, [`accepted-${suffix}`]);
    assert.equal(JSON.stringify(body).includes(`REJECTED_SENTINEL_${suffix}`), false);

    const bindings = await observer.query(
      `SELECT id, claim_id, criterion_id, proof_role, lifecycle_state
         FROM evidence_bindings
        WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(bindings.rows.length, 1);
    assert.deepEqual(
      {
        claimId: bindings.rows[0].claim_id,
        criterionId: bindings.rows[0].criterion_id,
        proofRole: bindings.rows[0].proof_role,
        lifecycleState: bindings.rows[0].lifecycle_state,
      },
      {
        claimId: bindings.rows[0].claim_id,
        criterionId: 'semantic_candidate_extraction',
        proofRole: 'accepted_checkpoint',
        lifecycleState: 'current',
      },
    );

    const projected = await projectPendingKnowledgeEligibility(
      { databaseUrl, registeredProjectSlug: projectSlug, limit: 10 },
      { client: pool as never },
    );
    assert.deepEqual(projected, {
      ok: true,
      status: 'ok',
      workUnits: 1,
      quarantined: 0,
    });
    const jobs = await observer.query(
      `SELECT evidence_id, source_class, state
         FROM knowledge_jobs
        WHERE project_id = $1`,
      [projectId],
    );
    assert.deepEqual(jobs.rows, [{
      evidence_id: bindings.rows[0].id,
      source_class: 'accepted_discovery_checkpoint',
      state: 'pending',
    }]);

    const retried = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: source.checkpoint,
      receipt: source.receipt,
    }, pool as never);
    assert.equal(retried.ok, true);
    assert.ok(retried.ok);
    assert.equal(retried.inserted, false);
    assert.equal(retried.artifactId, promoted.artifactId);
    const counts = await observer.query(
      `SELECT
         (SELECT count(*)::int FROM artifact_registry WHERE project_id = $1::uuid) AS artifacts,
         (SELECT count(*)::int FROM evidence_bindings WHERE project_id = $1::uuid) AS bindings,
         (SELECT count(*)::int FROM knowledge_jobs WHERE project_id = $1::uuid) AS jobs,
         (SELECT count(*)::int FROM nous_events
           WHERE project_id = $1::text AND event_type = 'knowledge:evidence:eligible') AS eligible_events`,
      [projectId],
    );
    assert.deepEqual(counts.rows[0], {
      artifacts: 1,
      bindings: 1,
      jobs: 1,
      eligible_events: 1,
    });
  } finally {
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('real PostgreSQL: producer rejects mismatched acceptance and keeps distinct checkpoints in parallel scopes', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k1scope-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-k1scope-${suffix}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();

  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'Accepted checkpoint scope'],
    );
    const first = acceptedReceipt(checkpoint({
      checkpointId: `checkpoint-a-${suffix}`,
      projectId,
      projectSlug,
      suffix: `a-${suffix}`,
    }));
    const second = acceptedReceipt(checkpoint({
      checkpointId: `checkpoint-b-${suffix}`,
      projectId,
      projectSlug,
      suffix: `b-${suffix}`,
    }));

    const mismatched = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: first.checkpoint,
      receipt: second.receipt,
    }, pool as never);
    assert.deepEqual(mismatched, { ok: false, error: 'acceptance_receipt_mismatch' });

    const emptyReceipt = constructAcceptedCheckpointReceipt(first.checkpoint, {
      classDispositions: { stated: 'reject', assumed: 'reject' },
      itemDispositions: {},
    });
    assert.ok(emptyReceipt.ok);
    const empty = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: first.checkpoint,
      receipt: emptyReceipt.value,
    }, pool as never);
    assert.deepEqual(empty, { ok: false, error: 'accepted_checkpoint_empty' });

    const before = await observer.query(
      'SELECT count(*)::int AS n FROM artifact_registry WHERE project_id = $1',
      [projectId],
    );
    assert.equal(before.rows[0].n, 0, 'refused inputs must publish and promote nothing');

    const reorderedReceipt = {
      ...first.receipt,
      classDispositions: {
        assumed: first.receipt.classDispositions.assumed,
        stated: first.receipt.classDispositions.stated,
      },
    };
    const promotedA = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: first.checkpoint,
      receipt: reorderedReceipt,
    }, pool as never);
    assert.equal(promotedA.ok, true, `canonical receipt failed: ${JSON.stringify(promotedA)}`);

    const retriedA = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: first.checkpoint,
      receipt: first.receipt,
    }, pool as never);
    const promotedB = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: second.checkpoint,
      receipt: second.receipt,
    }, pool as never);
    assert.equal(promotedA.ok, true, `A failed: ${JSON.stringify(promotedA)}`);
    assert.equal(promotedB.ok, true, `B failed: ${JSON.stringify(promotedB)}`);

    const scopes = await observer.query(
      `SELECT claim_id, criterion_id, proof_role, lifecycle_state,
              supersedes_binding_id
         FROM evidence_bindings
        WHERE project_id = $1
        ORDER BY claim_id`,
      [projectId],
    );
    assert.equal(scopes.rows.length, 2);
    assert.notEqual(scopes.rows[0].claim_id, scopes.rows[1].claim_id);
    assert.equal(scopes.rows.every((row) =>
      /^accepted_checkpoint:[0-9a-f]{32}$/.test(row.claim_id)
      && row.criterion_id === 'semantic_candidate_extraction'
      && row.proof_role === 'accepted_checkpoint'
      && row.lifecycle_state === 'current'
      && row.supersedes_binding_id === null
    ), true);

    assert.ok(promotedA.ok);
    const firstClaim = await observer.query(
      'SELECT claim_id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
      [projectId, promotedA.artifactId],
    );
    assert.equal(firstClaim.rows.length, 1);

    const correctedA = acceptedReceipt(checkpoint({
      checkpointId: first.checkpoint.checkpointId,
      projectId,
      projectSlug,
      suffix: `a2-${suffix}`,
      acceptedStatement: `Corrected accepted fact ${suffix}`,
    }));
    const corrected = await promoteAcceptedDiscoveryCheckpoint({
      nousRoot,
      checkpoint: correctedA.checkpoint,
      receipt: correctedA.receipt,
    }, pool as never);
    assert.equal(corrected.ok, true, `corrected checkpoint failed: ${JSON.stringify(corrected)}`);

    const lineage = await observer.query(
      `SELECT id, lifecycle_state, supersedes_binding_id
         FROM evidence_bindings
        WHERE project_id = $1 AND claim_id = $2
        ORDER BY created_at, id`,
      [projectId, firstClaim.rows[0].claim_id],
    );
    assert.equal(lineage.rows.length, 2);
    assert.equal(lineage.rows[0].lifecycle_state, 'superseded');
    assert.equal(lineage.rows[1].lifecycle_state, 'current');
    assert.equal(lineage.rows[1].supersedes_binding_id, lineage.rows[0].id);
  } finally {
    await observer.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});
