import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { createPostgresKnowledgeDispatchDependencies } from '../knowledge-dispatch-runtime.js';
import type { AcceptedEvidenceMetadata } from '../eligibility.js';
import { enqueueKnowledgeJob } from '../worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'dispatch-fixture-producer' },
    proposer: {
      actorId: 'dispatch-fixture-proposer', clearance: 'host',
      automatic: false, llmBacked: false,
    },
    inspection: {
      inspector: {
        actorId: 'dispatch-fixture-inspector', clearance: 'host',
        automatic: false, llmBacked: false,
      },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: {
      actorId: 'dispatch-fixture-promoter', clearance: 'host',
      automatic: false, llmBacked: false,
    },
  };
}

function ingestion(
  projectId: string,
  ingestionId: string,
  digest: string,
  sizeBytes: number,
): IngestionCandidate {
  return {
    projectId,
    ingestionId,
    declaredClass: 'durable_bounded',
    body: {
      digest,
      sizeBytes,
      path: {
        path: `projects/${projectId}/runtime/evidence/dispatch-fixture.md`,
        containmentVerified: true,
        symlinkOrReparse: false,
      },
    },
  };
}

async function seedJob(observer: pg.Client, pool: pg.Pool, input: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}) {
  const bytes = Buffer.from(
    'Claude Code owns the model, tool, permission, and agent execution loop.\n',
    'utf8',
  );
  const digest = digestOf(bytes);
  const nousRoot = join(tmpdir(), `nous-dispatch-${input.suffix}`);
  const relativePath = 'evidence/host-loop.md';
  const absolutePath = join(
    nousRoot,
    'projects',
    input.projectSlug,
    'runtime',
    ...relativePath.split('/'),
  );
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const ingestionId = `dispatch-ing-${input.suffix}`;
  const intake = ingestion(input.projectId, ingestionId, digest, bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: input.projectId,
    ingestionId,
    sanitizerId: 'dispatch-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `dispatch-art-${input.suffix}`;
  const claimId = `dispatch-claim-${input.suffix}`;
  const promotion: PromotionInput = {
    nousRoot,
    projectId: input.projectId,
    projectSlug: input.projectSlug,
    artifactId,
    eventId: `dispatch-event-${input.suffix}`,
    pointer: `nous://project/${input.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: bytes.byteLength,
    artifactClass: input.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId,
      criterionId: `dispatch-criterion-${input.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('dispatch-anchor', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('dispatch-dependency', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(input.projectId, claimId),
      ingestion: intake,
      sanitizerReceipt: sanitizer.receipt,
    },
  };
  const promoted = await promoteVerifiedArtifact(promotion, pool as never);
  assert.equal(promoted.ok, true, `promotion failed: ${JSON.stringify(promoted)}`);

  const binding = await observer.query(
    'SELECT id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
    [input.projectId, artifactId],
  );
  assert.equal(binding.rows.length, 1);
  const evidenceId = String(binding.rows[0].id);
  const enqueued = await enqueueKnowledgeJob({
    metadata: {
      projectId: input.projectId,
      evidenceId,
      contentDigest: digest,
      sizeBytes: bytes.byteLength,
      sourceClass: input.sourceClass,
      schemaVersion: 1,
    },
  }, { client: pool as never });
  assert.equal(enqueued.ok, true, `enqueue failed: ${JSON.stringify(enqueued)}`);
  assert.ok(enqueued.ok);
  return {
    nousRoot,
    artifactId,
    evidenceId,
    digest,
    jobId: enqueued.row.jobId,
  };
}

function semanticResult(
  claim: Extract<Awaited<ReturnType<ReturnType<typeof createPostgresKnowledgeDispatchDependencies>['claim']>>, { status: 'claimed' }>,
) {
  const capsule = claim.dispatch.capsule;
  return {
    proposalSchemaVersion: 2,
    capsuleId: claim.dispatch.capsuleId,
    capsuleDigest: claim.dispatch.capsuleDigest,
    jobId: claim.dispatch.jobId,
    projectId: claim.dispatch.projectId,
    evidenceId: capsule.source.evidenceId,
    sourceDigest: capsule.source.contentDigest,
    proposals: [{
      proposalId: 'dispatch-proposal-1',
      knowledgeKind: 'architecture_driver',
      deltaClass: 'stated',
      statement: 'Claude Code owns the model and tool execution loop.',
      dependencies: ['dispatch-evidence-1'],
      governingDecisionIds: ['DEC-DISPATCH-001'],
      reviewRequest: {
        kind: 'approval_requested',
        reason: 'normative_choice',
      },
    }],
  };
}

test('real PostgreSQL: claim and submit atomically admit one unpublished K3 candidate with attention', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `dispatch-${suffix}`;
  const holderId = `nous-mcp:${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  let nousRoot = '';
  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'Knowledge dispatch acceptance'],
    );
    const seed = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, sourceClass: 'architecture',
    });
    nousRoot = seed.nousRoot;
    const dependencies = createPostgresKnowledgeDispatchDependencies({
      databaseUrl,
      holderId,
    });

    const claimed = await dependencies.claim(projectSlug);
    assert.equal(claimed.status, 'claimed', JSON.stringify(claimed));
    assert.ok(claimed.status === 'claimed');
    assert.equal(claimed.source.artifactId, seed.artifactId);
    assert.equal(claimed.source.evidenceId, seed.evidenceId);
    assert.equal(claimed.source.contentDigest, seed.digest);
    assert.equal(claimed.dispatch.leaseId, holderId);
    assert.equal('path' in claimed.source, false);
    assert.equal('body' in claimed.source, false);

    const dispatched = await observer.query(
      `SELECT capsule_id, capsule_digest, lease_id, lease_epoch, generation
         FROM knowledge_capsule_identity
        WHERE project_id = $1 AND job_id = $2`,
      [projectId, seed.jobId],
    );
    assert.equal(dispatched.rows.length, 1);
    assert.equal(dispatched.rows[0].capsule_id, claimed.dispatch.capsuleId);
    assert.equal(dispatched.rows[0].capsule_digest, claimed.dispatch.capsuleDigest);
    assert.equal(dispatched.rows[0].lease_id, holderId);

    const submitted = await dependencies.submit(projectSlug, {
      capsuleId: claimed.dispatch.capsuleId,
      capsuleDigest: claimed.dispatch.capsuleDigest,
      result: semanticResult(claimed),
    });
    assert.equal(submitted.status, 'accepted', JSON.stringify(submitted));
    assert.ok(submitted.status === 'accepted');
    assert.equal(submitted.admitted.length, 1);
    assert.equal(submitted.admitted[0]?.requiresReview, true);
    assert.equal(submitted.admitted[0]?.authorityGranted, false);

    const durable = await observer.query(
      `SELECT j.state, count(DISTINCT v.knowledge_id)::int AS versions,
              count(DISTINCT r.proposal_id)::int AS receipts,
              bool_and(r.requires_review) AS all_require_review,
              bool_and(r.authority_granted = false) AS no_authority,
              min(r.review_kind) AS review_kind,
              min(r.review_reason) AS review_reason
         FROM knowledge_jobs j
         LEFT JOIN knowledge_record_versions v
           ON v.project_id = j.project_id AND v.job_id = j.job_id
         LEFT JOIN knowledge_candidate_receipts r
           ON r.project_id = j.project_id AND r.job_id = j.job_id
        WHERE j.project_id = $1 AND j.job_id = $2
        GROUP BY j.state`,
      [projectId, seed.jobId],
    );
    assert.deepEqual(durable.rows[0], {
      state: 'completed',
      versions: 1,
      receipts: 1,
      all_require_review: true,
      no_authority: true,
      review_kind: 'approval_requested',
      review_reason: 'normative_choice',
    });

    const publications = await observer.query(
      `SELECT count(*)::int AS n
         FROM knowledge_publications kp
         JOIN knowledge_record_versions v
           ON v.knowledge_id = kp.knowledge_id AND v.version_no = kp.version_no
        WHERE v.project_id = $1 AND v.job_id = $2`,
      [projectId, seed.jobId],
    );
    assert.equal(publications.rows[0].n, 0, 'submit must not publish or ratify');

    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_candidate_receipts (
           project_id, job_id, operation_id, proposal_id,
           knowledge_id, version_no, capsule_id,
           classification, requires_review, dependencies,
           governing_decision_ids, authority_granted
         )
         SELECT project_id, job_id, operation_id, 'dispatch-null-array',
                knowledge_id, version_no, capsule_id,
                classification, requires_review,
                ARRAY[NULL]::text[], governing_decision_ids, false
           FROM knowledge_candidate_receipts
          WHERE project_id = $1 AND job_id = $2`,
        [projectId, seed.jobId],
      ),
      (error: { code?: string }) => error.code === '23514',
      'NULL array elements must fail the structural bound',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    if (nousRoot) rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('real PostgreSQL: stale and cross-project submit fail closed without K3 writes', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const otherProjectId = randomUUID();
  const projectSlug = `dispatch-stale-${suffix}`;
  const otherSlug = `dispatch-other-${suffix}`;
  const holderId = `nous-mcp:${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  let nousRoot = '';
  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3), ($4, $5, $6)',
      [projectId, projectSlug, 'Dispatch stale', otherProjectId, otherSlug, 'Dispatch other'],
    );
    const seed = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, sourceClass: 'architecture',
    });
    nousRoot = seed.nousRoot;
    const dependencies = createPostgresKnowledgeDispatchDependencies({
      databaseUrl,
      holderId,
    });
    const claimed = await dependencies.claim(projectSlug);
    assert.ok(claimed.status === 'claimed');

    const crossProject = await dependencies.submit(otherSlug, {
      capsuleId: claimed.dispatch.capsuleId,
      capsuleDigest: claimed.dispatch.capsuleDigest,
      result: semanticResult(claimed),
    });
    assert.deepEqual(crossProject, {
      status: 'rejected', reason: 'dispatch_not_found',
    });

    await observer.query(
      `UPDATE knowledge_jobs
          SET lease_expires_at = clock_timestamp() - interval '1 second'
        WHERE project_id = $1 AND job_id = $2`,
      [projectId, seed.jobId],
    );
    const stale = await dependencies.submit(projectSlug, {
      capsuleId: claimed.dispatch.capsuleId,
      capsuleDigest: claimed.dispatch.capsuleDigest,
      result: semanticResult(claimed),
    });
    assert.deepEqual(stale, {
      status: 'rejected', reason: 'dispatch_not_found',
    });

    const rows = await observer.query(
      `SELECT
         (SELECT count(*)::int FROM knowledge_record_versions
           WHERE project_id = $1 AND job_id = $2) AS versions,
         (SELECT count(*)::int FROM knowledge_candidate_receipts
           WHERE project_id = $1 AND job_id = $2) AS receipts,
         (SELECT state FROM knowledge_jobs
           WHERE project_id = $1 AND job_id = $2) AS state`,
      [projectId, seed.jobId],
    );
    assert.deepEqual(rows.rows[0], {
      versions: 0,
      receipts: 0,
      state: 'leased',
    });
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    if (nousRoot) rmSync(nousRoot, { recursive: true, force: true });
  }
});
