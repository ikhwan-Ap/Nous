/**
 * K3 candidate → publication BRIDGE — guarded isolated PostgreSQL acceptance.
 *
 * The sibling suites test the decision table and the lane's failure posture
 * against no database. Neither can prove the claim that actually matters: that
 * the scheduled lane, run exactly as the Stop-hook drain runs it, turns real
 * admitted candidates into real publications on a live server — and refuses to
 * turn the ones a person must still decide.
 *
 * The whole chain is real. Project, promoted artifact, evidence binding, K1
 * job, lease, K2 capsule dispatch, admitted version, candidate receipt. Nothing
 * is hand-inserted into a knowledge table, so the joins the bridge depends on
 * (`knowledge_records` for the kind, `knowledge_capsule_identity` for the
 * durable producer) are exercised on rows the real producers wrote.
 *
 * It proves:
 *
 *   * an admitted candidate becomes a durable publication with the reviewer,
 *     clearance, tier, and durable_authority the decision table chose;
 *   * the producer is the REAL capsule lease, not a fabricated identity, so the
 *     `reviewer_id <> producer_id` CHECK means something;
 *   * a completed job — whose live `knowledge_jobs.lease_holder_id` is already
 *     cleared — is still publishable, because provenance is read from the
 *     capsule row instead;
 *   * a conflict and an explicit discussion request are HELD, leaving no
 *     publication at all;
 *   * a meaning-bearing kind reaches Tier B under the delegate and records
 *     durable_authority = true, while a mechanical kind stays Tier A and false;
 *   * a second pass is inert — the anti-join makes the lane idempotent;
 *   * the lane is scoped: a candidate in another project is never published
 *     under this project's slug.
 *
 * Ceiling: the bridge lane. No resolver, orientation projection, K4 overview,
 * K5 capsule, or host dispatch is exercised here.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import { admitKnowledgeVersion, type KnowledgeVersionCandidate } from '../canonical-identity.js';
import { persistKnowledgeCandidateReceipt } from '../candidate-receipt-persistence.js';
import { recordCapsuleIdentity } from '../capsule-persistence.js';
import {
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';
import type { CapsuleIdentityRecord } from '../k2-transport.js';
import type { AcceptedEvidenceMetadata } from '../eligibility.js';
import { acquireKnowledgeJobLease, enqueueKnowledgeJob } from '../worker.js';
import { REVIEWER_DELEGATE_ID, REVIEWER_HOST_ID } from '../publication-bridge.js';
import { projectPendingKnowledgePublications } from '../publication-bridge-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const binding: SemanticCapsuleBinding = {
  claimId: 'k3br-claim-1',
  criterionId: 'k3br-criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'k3br-fixture-producer' },
    proposer: { actorId: 'k3br-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k3br-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k3br-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
  };
}

function admission(projectId: string, ingestionId: string, digest: string, byteSize: number): IngestionCandidate {
  return {
    projectId,
    ingestionId,
    declaredClass: 'durable_bounded',
    body: {
      digest,
      sizeBytes: byteSize,
      path: {
        path: `projects/${projectId}/runtime/evidence/fixture.md`,
        containmentVerified: true,
        symlinkOrReparse: false,
      },
    },
  };
}

async function promoteEvidence(pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  bytes: Buffer;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ artifactId: string; digest: string; sizeBytes: number }> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-k3br-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k3br-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k3br-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k3br-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k3br-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k3br-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k3br-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k3br-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k3br-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k3br-claim-${opts.label}-${opts.suffix}`),
      ingestion: intake,
      sanitizerReceipt: sanitizer.receipt,
    },
  };
  const promoted = await promoteVerifiedArtifact(input, pool as any);
  assert.equal(promoted.ok, true, `promotion failed: ${JSON.stringify(promoted)}`);
  return { artifactId, digest, sizeBytes: opts.bytes.byteLength };
}

function identityFor(capsule: SemanticCapsule, lease: { leaseId: string; attempt: number }): CapsuleIdentityRecord {
  return {
    projectId: capsule.projectId,
    projectSlug: capsule.projectSlug,
    jobId: capsule.source.jobId,
    leaseId: lease.leaseId,
    attempt: lease.attempt,
    operationIdempotencyKey: capsule.operationIdempotencyKey,
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    capsuleContractVersion: K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
    proposalSchemaVersion: capsule.requestedProposalSchema.proposalSchemaVersion,
    evidenceId: capsule.source.evidenceId,
    sourceDigest: capsule.source.contentDigest,
    sourceClass: capsule.source.sourceClass,
  };
}

type Admitted = {
  knowledgeId: string;
  jobId: string;
  operationId: string;
  capsuleId: string;
  leaseId: string;
};

/**
 * Build the ENTIRE real chain for one candidate and record its receipt.
 *
 * `completeJob` clears `knowledge_jobs.lease_holder_id` the way a finished job
 * does, which is exactly the state that made an earlier producer lookup return
 * nothing. Leaving it true in most cases keeps the suite honest about the
 * condition the bridge actually meets in production.
 */
async function admitCandidate(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  knowledgeKind: string;
  classification: string;
  requiresReview: boolean;
  reviewKind?: string;
  reviewReason?: string;
  completeJob?: boolean;
}): Promise<Admitted> {
  const bytes = Buffer.from(`k3br-source-${opts.label}-${opts.suffix}\n`, 'utf8');
  const artifact = await promoteEvidence(pool, { ...opts, bytes, sourceClass: 'architecture' });

  const bindingRow = await observer.query(
    'SELECT id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
    [opts.projectId, artifact.artifactId],
  );
  assert.equal(bindingRow.rows.length, 1, 'the evidence binding must exist');
  const evidenceId = String(bindingRow.rows[0].id);

  const enqueued = await enqueueKnowledgeJob({
    metadata: {
      projectId: opts.projectId,
      evidenceId,
      contentDigest: artifact.digest,
      sizeBytes: artifact.sizeBytes,
      sourceClass: 'architecture',
      schemaVersion: 1,
    },
  }, { client: pool as never });
  assert.ok(enqueued.ok, `enqueue failed: ${JSON.stringify(enqueued)}`);

  const holderId = `k3br-worker-${opts.label}`;
  const claim = await acquireKnowledgeJobLease(
    { projectId: opts.projectId, jobId: enqueued.row.jobId, holderId },
    { client: pool as never },
  );
  assert.equal(claim.ok, true, `lease failed: ${JSON.stringify(claim)}`);

  const operationKey = `k3br-op-${opts.label}-${opts.suffix}`;
  const built = buildSemanticCapsule({
    projectSlug: opts.projectSlug,
    hostDispatchIntent: enqueued.hostDispatchIntent,
    binding,
    operationIdempotencyKey: operationKey,
  });
  assert.ok(built.ok, `capsule build failed: ${JSON.stringify(built)}`);

  const dispatched = await recordCapsuleIdentity(
    pool as never,
    identityFor(built.value, { leaseId: holderId, attempt: 1 }),
  );
  assert.equal(dispatched.ok, true, `capsule dispatch failed: ${JSON.stringify(dispatched)}`);

  const fence = await observer.query(
    `SELECT lease_id, attempt, lease_epoch, generation
       FROM knowledge_capsule_identity
      WHERE project_id = $1 AND job_id = $2 AND operation_id = $3`,
    [opts.projectId, enqueued.row.jobId, operationKey],
  );
  assert.equal(fence.rows.length, 1, 'the dispatched capsule row must exist');

  const candidate: KnowledgeVersionCandidate = {
    projectId: opts.projectId,
    contextId: `k3br-ctx-${opts.label}`,
    knowledgeKind: opts.knowledgeKind as KnowledgeVersionCandidate['knowledgeKind'],
    localKey: `k3br-key-${opts.label}-${opts.suffix}`,
    displayLabel: `K3 bridge fixture ${opts.label}`,
    statement: `Bridge fixture statement for ${opts.label}.`,
    assertionClass: 'explicit_fact',
    jobId: built.value.source.jobId,
    operationId: operationKey,
    capsuleId: built.value.capsuleId,
    leaseId: String(fence.rows[0].lease_id),
    attempt: Number(fence.rows[0].attempt),
    leaseEpoch: Number(fence.rows[0].lease_epoch),
    generation: Number(fence.rows[0].generation),
  };
  const admitted = await admitKnowledgeVersion(pool as never, candidate);
  assert.ok(admitted.ok, `admit failed: ${JSON.stringify(admitted)}`);

  const receipt = await persistKnowledgeCandidateReceipt(pool as never, {
    projectId: opts.projectId,
    jobId: built.value.source.jobId,
    operationId: operationKey,
    proposalId: `k3br-prop-${opts.label}-${opts.suffix}`,
    knowledgeId: admitted.identity.knowledgeId,
    versionNo: 1,
    capsuleId: built.value.capsuleId,
    classification: opts.classification,
    requiresReview: opts.requiresReview,
    ...(opts.reviewKind
      ? { reviewRequest: { kind: opts.reviewKind, reason: opts.reviewReason } }
      : {}),
    dependencies: [],
    governingDecisionIds: [],
    authorityGranted: false,
  } as never);
  assert.ok(receipt.ok, `receipt failed: ${JSON.stringify(receipt)}`);

  if (opts.completeJob) {
    // A finished job clears its LIVE lease. Holder and expiry are cleared
    // TOGETHER because `chk_knowledge_jobs_lease_pairing` makes them
    // all-or-nothing — an expiry-less holder could never be evicted.
    // Publishing must still work afterwards, which is only true because
    // provenance is read from the capsule row rather than this column.
    await observer.query(
      `UPDATE knowledge_jobs
          SET state = 'completed', lease_holder_id = NULL, lease_expires_at = NULL
        WHERE project_id = $1 AND job_id = $2`,
      [opts.projectId, built.value.source.jobId],
    );
    const cleared = await observer.query(
      'SELECT state, lease_holder_id FROM knowledge_jobs WHERE project_id = $1 AND job_id = $2',
      [opts.projectId, built.value.source.jobId],
    );
    assert.equal(cleared.rows[0].state, 'completed');
    assert.equal(cleared.rows[0].lease_holder_id, null, 'the live lease must actually be gone');
  }

  return {
    knowledgeId: admitted.identity.knowledgeId,
    jobId: built.value.source.jobId,
    operationId: operationKey,
    capsuleId: built.value.capsuleId,
    leaseId: String(fence.rows[0].lease_id),
  };
}

async function newProject(observer: pg.Client, name: string): Promise<{
  projectId: string; projectSlug: string; suffix: string;
}> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3br-${name}-${suffix}`;
  await observer.query(
    'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
    [projectId, projectSlug, `K3BR ${name}`],
  );
  return { projectId, projectSlug, suffix };
}

// ---------------------------------------------------------------------------

test('real PostgreSQL: the lane publishes an admitted candidate under the real producer', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const project = await newProject(observer, 'publish');
    const admitted = await admitCandidate(observer, pool, {
      ...project,
      label: 'driver',
      knowledgeKind: 'architecture_driver',
      classification: 'new_concept',
      requiresReview: true,
      reviewKind: 'approval_requested',
      reviewReason: 'normative_choice',
      // The realistic case: the job that produced this is already done.
      completeJob: true,
    });

    const pass = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(pass.ok, `lane failed: ${JSON.stringify(pass)}`);
    assert.equal(pass.workUnits, 1);
    assert.equal(pass.held, 0);
    assert.equal(pass.failed, 0);

    // Read back on the OBSERVER connection: durable, not pool-local state.
    const row = await observer.query(
      `SELECT tier, reviewer_id, reviewer_clearance, producer_id, durable_authority
         FROM knowledge_publications
        WHERE project_id = $1 AND knowledge_id = $2 AND version_no = 1`,
      [project.projectId, admitted.knowledgeId],
    );
    assert.equal(row.rows.length, 1, 'the publication must be durable');
    assert.equal(row.rows[0].tier, 'B');
    assert.equal(row.rows[0].reviewer_id, REVIEWER_DELEGATE_ID);
    assert.equal(row.rows[0].reviewer_clearance, 'delegate');
    assert.equal(row.rows[0].durable_authority, true);
    // The producer is the REAL capsule lease. A fabricated one would satisfy
    // the reviewer_id <> producer_id CHECK while destroying what it encodes.
    assert.equal(row.rows[0].producer_id, admitted.leaseId);
    assert.notEqual(row.rows[0].producer_id, row.rows[0].reviewer_id);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a second pass publishes nothing new', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const project = await newProject(observer, 'idempotent');
    await admitCandidate(observer, pool, {
      ...project,
      label: 'term',
      knowledgeKind: 'glossary_term',
      classification: 'new_concept',
      requiresReview: false,
    });

    const first = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(first.ok);
    assert.equal(first.workUnits, 1);

    const second = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(second.ok);
    assert.equal(second.workUnits, 0, 'the anti-join must make a rerun inert');

    const count = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE project_id = $1',
      [project.projectId],
    );
    assert.equal(count.rows[0].n, 1);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a mechanical kind stays Tier A under the host and is not durable authority', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const project = await newProject(observer, 'tiera');
    const admitted = await admitCandidate(observer, pool, {
      ...project,
      label: 'glossary',
      knowledgeKind: 'glossary_term',
      classification: 'new_concept',
      requiresReview: false,
    });

    const pass = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(pass.ok);
    assert.equal(pass.workUnits, 1);

    const row = await observer.query(
      `SELECT tier, reviewer_id, reviewer_clearance, durable_authority
         FROM knowledge_publications
        WHERE project_id = $1 AND knowledge_id = $2`,
      [project.projectId, admitted.knowledgeId],
    );
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].tier, 'A');
    assert.equal(row.rows[0].reviewer_id, REVIEWER_HOST_ID);
    assert.equal(row.rows[0].reviewer_clearance, 'host');
    // S5: a Tier A choice stays implementation history, not durable authority.
    assert.equal(row.rows[0].durable_authority, false);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a conflict is held and publishes nothing at all', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const project = await newProject(observer, 'conflict');
    const admitted = await admitCandidate(observer, pool, {
      ...project,
      label: 'clash',
      knowledgeKind: 'architecture_driver',
      classification: 'conflict_or_ambiguous',
      requiresReview: true,
      reviewKind: 'review_required',
      reviewReason: 'conflicting_evidence',
    });

    const pass = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(pass.ok);
    assert.equal(pass.workUnits, 0);
    assert.equal(pass.held, 1);
    // A held candidate is the review gate working; the lane must not go
    // degraded and cry wolf on every correctly-deferred pass.
    assert.equal(pass.status, 'ok');

    const row = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1',
      [admitted.knowledgeId],
    );
    assert.equal(row.rows[0].n, 0, 'a conflict must leave NO publication');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an explicit discussion request is never satisfied by publishing', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const project = await newProject(observer, 'discuss');
    const admitted = await admitCandidate(observer, pool, {
      ...project,
      label: 'talk',
      knowledgeKind: 'constraint',
      classification: 'new_concept',
      requiresReview: true,
      reviewKind: 'discussion_required',
      reviewReason: 'ambiguous_meaning',
    });

    const pass = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: project.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(pass.ok);
    assert.equal(pass.held, 1);
    assert.equal(pass.workUnits, 0);

    const row = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1',
      [admitted.knowledgeId],
    );
    assert.equal(row.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the lane is project-scoped and never reaches another project', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const mine = await newProject(observer, 'scope-mine');
    const theirs = await newProject(observer, 'scope-theirs');
    await admitCandidate(observer, pool, {
      ...mine, label: 'ours', knowledgeKind: 'glossary_term',
      classification: 'new_concept', requiresReview: false,
    });
    const foreign = await admitCandidate(observer, pool, {
      ...theirs, label: 'theirs', knowledgeKind: 'glossary_term',
      classification: 'new_concept', requiresReview: false,
    });

    const pass = await projectPendingKnowledgePublications(
      { databaseUrl, registeredProjectSlug: mine.projectSlug, limit: 25 },
      { client: pool as never },
    );
    assert.ok(pass.ok);
    assert.equal(pass.workUnits, 1, 'exactly the in-scope candidate publishes');

    const leaked = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1',
      [foreign.knowledgeId],
    );
    assert.equal(leaked.rows[0].n, 0, 'the other project must be untouched');
  } finally {
    await pool.end();
    await observer.end();
  }
});
