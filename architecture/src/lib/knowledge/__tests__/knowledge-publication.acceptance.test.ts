/**
 * K3-B reviewed publication, typed composition, and E5 dependency wiring —
 * guarded isolated PostgreSQL acceptance.
 *
 * The sibling logic suite asserts the authority gate, bounds, and SQL text
 * against no database at all. Only a real server can prove that the composite
 * foreign keys, the self-ratify CHECK, the recursive cycle gate, the
 * append-only triggers, and — the claim that matters most here — the E5
 * dependency edge actually behave as designed on live data.
 *
 * It builds the WHOLE real chain, exactly as K3-A does: project, promoted
 * artifact, evidence binding, K1 job, lease, K2 capsule dispatch, admitted
 * version. Nothing is hand-inserted into a knowledge table.
 *
 * It proves:
 *
 *   * a reviewed publication and its typed relations are durable across a new
 *     connection, and the publication identity is derived rather than
 *     sequential;
 *   * publication is SEPARATE from admission — an admitted version is not
 *     published until a distinct reviewer ratifies it;
 *   * the database refuses producer self-ratification even when the adapter
 *     gate is bypassed entirely;
 *   * a publication naming a version that was never admitted cannot exist;
 *   * a missing REQUIRED target refuses the whole publication and leaves no
 *     dangling record or edge, while a missing OPTIONAL target publishes the
 *     record and simply writes no edge;
 *   * a composition cycle formed with ALREADY STORED edges is refused;
 *   * an exact retry of the same operation is inert;
 *   * publications and relations are immutable against UPDATE and DELETE;
 *   * cross-project containment is refused structurally by the database;
 *   * ONE GRAPH: a published record resting on a governing decision becomes an
 *     ordinary dependent in E5's existing decision_dependency_edges, and the
 *     EXISTING E5 worker marks it stale_requires_revalidation when that
 *     decision is superseded — with no knowledge-specific code in the path;
 *   * the durable tables carry no raw sink and have EXACTLY the agreed columns.
 *
 * Ceiling: publication, typed relations, and the E5 edge. No resolver,
 * projection, capsule compilation, reconciliation worker, host dispatch, or UI
 * is exercised, because none is built in this slice.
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
import {
  admitKnowledgeVersion,
  deriveCanonicalKnowledgeIdentity,
  type KnowledgeVersionCandidate,
} from '../canonical-identity.js';
import {
  K3_PUBLICATION_CONTRACT,
  KNOWLEDGE_PUBLICATION_COLUMNS,
  KNOWLEDGE_RELATION_COLUMNS,
  derivePublicationId,
  publishKnowledgeVersion,
  type KnowledgePublicationCandidate,
} from '../publication.js';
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
import { projectPendingDecisionInvalidations } from '../../lifecycle/decision-invalidation-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The SQLSTATE for `USING ERRCODE = 'restrict_violation'` on the wire. */
const RESTRICT_VIOLATION = '23001';
/** foreign_key_violation. */
const FK_VIOLATION = '23503';
/** check_violation. The self-ratify CHECK refusal. */
const CHECK_VIOLATION = '23514';

const binding: SemanticCapsuleBinding = {
  claimId: 'k3b-claim-1',
  criterionId: 'k3b-criterion-1',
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
    producer: { producerId: 'k3b-fixture-producer' },
    proposer: { actorId: 'k3b-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k3b-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k3b-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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
  const nousRoot = join(tmpdir(), `nous-k3b-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k3b-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k3b-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k3b-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k3b-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k3b-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k3b-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k3b-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k3b-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k3b-claim-${opts.label}-${opts.suffix}`),
      ingestion: intake,
      sanitizerReceipt: sanitizer.receipt,
    },
  };
  const promoted = await promoteVerifiedArtifact(input, pool as any);
  assert.equal(promoted.ok, true, `promotion failed: ${JSON.stringify(promoted)}`);
  return { artifactId, digest, sizeBytes: opts.bytes.byteLength };
}

async function bindingIdFor(observer: pg.Client, projectId: string, artifactId: string): Promise<string> {
  const res = await observer.query(
    'SELECT id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
    [projectId, artifactId],
  );
  assert.equal(res.rows.length, 1);
  return String(res.rows[0].id);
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

type DispatchFence = { leaseId: string; attempt: number; leaseEpoch: number; generation: number };

async function seedDispatchedCapsule(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  operationKey: string;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ capsule: SemanticCapsule; fence: DispatchFence }> {
  const bytes = Buffer.from(`k3b-source-${opts.label}-${opts.suffix}\n`, 'utf8');
  const artifact = await promoteEvidence(pool, { ...opts, bytes });
  const evidenceId = await bindingIdFor(observer, opts.projectId, artifact.artifactId);
  const enqueued = await enqueueKnowledgeJob({
    metadata: {
      projectId: opts.projectId,
      evidenceId,
      contentDigest: artifact.digest,
      sizeBytes: artifact.sizeBytes,
      sourceClass: opts.sourceClass,
      schemaVersion: 1,
    },
  }, { client: pool as never });
  assert.equal(enqueued.ok, true, `enqueue failed: ${JSON.stringify(enqueued)}`);
  assert.ok(enqueued.ok);

  const holderId = `k3b-worker-${opts.label}`;
  const claim = await acquireKnowledgeJobLease(
    { projectId: opts.projectId, jobId: enqueued.row.jobId, holderId },
    { client: pool as never },
  );
  assert.equal(claim.ok, true, `lease failed: ${JSON.stringify(claim)}`);

  const built = buildSemanticCapsule({
    projectSlug: opts.projectSlug,
    hostDispatchIntent: enqueued.hostDispatchIntent,
    binding,
    operationIdempotencyKey: opts.operationKey,
  });
  assert.ok(built.ok, `capsule build failed: ${JSON.stringify(built)}`);

  const dispatched = await recordCapsuleIdentity(pool as never, identityFor(built.value, { leaseId: holderId, attempt: 1 }));
  assert.equal(dispatched.ok, true, `capsule dispatch failed: ${JSON.stringify(dispatched)}`);

  const fenceRow = await observer.query(
    `SELECT lease_id, attempt, lease_epoch, generation
       FROM knowledge_capsule_identity
      WHERE project_id = $1 AND job_id = $2 AND operation_id = $3`,
    [opts.projectId, enqueued.row.jobId, opts.operationKey],
  );
  assert.equal(fenceRow.rows.length, 1, 'the dispatched capsule row must exist');
  return {
    capsule: built.value,
    fence: {
      leaseId: String(fenceRow.rows[0].lease_id),
      attempt: Number(fenceRow.rows[0].attempt),
      leaseEpoch: Number(fenceRow.rows[0].lease_epoch),
      generation: Number(fenceRow.rows[0].generation),
    },
  };
}

/** Admit one real version and return its canonical identity. */
async function admitOne(
  observer: pg.Client,
  pool: pg.Pool,
  opts: {
    projectId: string; projectSlug: string; suffix: string; label: string;
    contextId: string; localKey: string; displayLabel: string; statement: string;
  },
): Promise<string> {
  const seed = await seedDispatchedCapsule(observer, pool, {
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    suffix: opts.suffix,
    label: opts.label,
    operationKey: `k3b-op-${opts.label}`,
    sourceClass: 'architecture',
  });
  const candidate: KnowledgeVersionCandidate = {
    projectId: opts.projectId,
    contextId: opts.contextId,
    knowledgeKind: 'glossary_term',
    localKey: opts.localKey,
    displayLabel: opts.displayLabel,
    statement: opts.statement,
    assertionClass: 'explicit_fact',
    jobId: seed.capsule.source.jobId,
    operationId: seed.capsule.operationIdempotencyKey,
    capsuleId: seed.capsule.capsuleId,
    leaseId: seed.fence.leaseId,
    attempt: seed.fence.attempt,
    leaseEpoch: seed.fence.leaseEpoch,
    generation: seed.fence.generation,
  };
  const admitted = await admitKnowledgeVersion(pool as never, candidate);
  assert.ok(admitted.ok, `admit failed: ${JSON.stringify(admitted)}`);
  return admitted.identity.knowledgeId;
}

function publicationFor(
  projectId: string,
  knowledgeId: string,
  overrides: Partial<KnowledgePublicationCandidate> = {},
): KnowledgePublicationCandidate {
  return {
    projectId,
    knowledgeId,
    versionNo: 1,
    tier: 'B',
    reviewer: { actorId: 'k3b-reviewer-1', clearance: 'user', automatic: false, llmBacked: false },
    producerId: 'k3b-producer-1',
    governingDecisionId: null,
    relations: [],
    batchId: 'k3b-batch-1',
    operationId: 'k3b-pub-1',
    ...overrides,
  } as KnowledgePublicationCandidate;
}

async function newProject(observer: pg.Client, name: string): Promise<{ projectId: string; projectSlug: string; suffix: string }> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3b-${name}-${suffix}`;
  await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, `K3B ${name}`]);
  return { projectId, projectSlug, suffix };
}

// ---------------------------------------------------------------------------

test('real PostgreSQL: a reviewed publication and its typed relations are durable', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'pub');
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'parent', contextId: 'ordering-domain',
      localKey: 'order capability', displayLabel: 'Order Capability',
      statement: 'The ordering capability owns purchase order lifecycle.',
    });
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'child', contextId: 'ordering-domain',
      localKey: 'purchase order', displayLabel: 'Purchase Order',
      statement: 'A purchase order authorises procurement against an approved budget line.',
    });

    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent, {
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child, required: true }],
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    assert.equal(published.status, 'published');
    assert.equal(published.stored.relationsWritten, 1);
    assert.equal(published.stored.durableAuthority, true);

    // The publication id is DERIVED: an independent derivation from the same
    // scoped facts reaches the same identity without reading the database.
    assert.equal(published.stored.publicationId, derivePublicationId(projectId, parent, 1, 'k3b-pub-1'));

    // Durable across a NEW connection — not merely visible in the writer's session.
    const reader = new pg.Client({ connectionString: databaseUrl });
    await reader.connect();
    try {
      const row = await reader.query('SELECT * FROM knowledge_publications WHERE publication_id = $1', [published.stored.publicationId]);
      assert.equal(row.rows.length, 1);
      assert.equal(row.rows[0].project_id, projectId);
      assert.equal(row.rows[0].knowledge_id, parent);
      assert.equal(row.rows[0].tier, 'B');
      assert.equal(row.rows[0].reviewer_id, 'k3b-reviewer-1');
      assert.equal(row.rows[0].reviewer_clearance, 'user');
      assert.equal(row.rows[0].producer_id, 'k3b-producer-1');
      assert.equal(row.rows[0].durable_authority, true);
      assert.equal(row.rows[0].contract_version, K3_PUBLICATION_CONTRACT);

      const rel = await reader.query(
        'SELECT * FROM knowledge_relations WHERE project_id = $1 AND source_knowledge_id = $2',
        [projectId, parent],
      );
      assert.equal(rel.rows.length, 1);
      assert.equal(rel.rows[0].relation_type, 'composed_of');
      assert.equal(rel.rows[0].target_knowledge_id, child);
      assert.equal(rel.rows[0].required, true);
      // Composition stores a REFERENCE, never a copied child body: the child's
      // statement appears nowhere on the edge.
      assert.equal(Object.keys(rel.rows[0]).length, KNOWLEDGE_RELATION_COLUMNS.length);
    } finally {
      await reader.end();
    }
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an admitted version is NOT published until a reviewer ratifies it', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'sep');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'only', contextId: 'ordering-domain',
      localKey: 'invoice', displayLabel: 'Invoice',
      statement: 'An invoice records an amount payable against a delivered order.',
    });

    // The version exists...
    const version = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_record_versions WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(version.rows[0].n, 1);
    // ...and nothing is published. Admission is a recorded assertion; only a
    // separate reviewed act makes it accepted meaning.
    const pub = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(pub.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the database refuses producer self-ratification even when the gate is bypassed', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'self');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'self', contextId: 'ordering-domain',
      localKey: 'receipt', displayLabel: 'Receipt',
      statement: 'A receipt evidences payment against an invoice.',
    });

    // Bypass the adapter entirely — a future writer may not be this one.
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_publications (
           publication_id, project_id, knowledge_id, version_no, tier,
           reviewer_id, reviewer_clearance, producer_id, durable_authority,
           governing_decision_id, batch_id, operation_id, contract_version
         ) VALUES ($1,$2,$3,1,'B','same-actor','user','same-actor',true,NULL,'b','o','c')`,
        [derivePublicationId(projectId, knowledgeId, 1, 'raw'), projectId, knowledgeId],
      ),
      (err: { code?: string }) => err.code === CHECK_VIOLATION,
    );
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a publication cannot name a version that was never admitted', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'ghost');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'ghost', contextId: 'ordering-domain',
      localKey: 'shipment', displayLabel: 'Shipment',
      statement: 'A shipment moves ordered goods to a delivery address.',
    });

    // Version 2 was never admitted. Authority resting on a nonexistent
    // statement is not authority.
    const result = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, knowledgeId, { versionNo: 2 }), projectSlug,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, 'version_not_admitted');

    const rows = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(rows.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a missing REQUIRED target refuses the whole publication, leaving no dangling edge', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'req');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'req', contextId: 'ordering-domain',
      localKey: 'refund', displayLabel: 'Refund',
      statement: 'A refund reverses a settled payment against an order.',
    });
    const absent = `know_${'f'.repeat(32)}`;

    const result = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      relations: [{ relationType: 'composed_of', targetKnowledgeId: absent, required: true }],
    }), projectSlug);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, 'required_reference_missing');

    // Neither the record NOR the edge survives. This is the "publish together
    // or not at all" rule: a partial publication would be a dangling edge.
    const pubs = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(pubs.rows[0].n, 0);
    const rels = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_relations WHERE source_knowledge_id = $1', [knowledgeId],
    );
    assert.equal(rels.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a missing OPTIONAL target publishes the record and writes no edge', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'opt');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'opt', contextId: 'ordering-domain',
      localKey: 'credit note', displayLabel: 'Credit Note',
      statement: 'A credit note records an agreed reduction against an invoice.',
    });
    const absent = `know_${'e'.repeat(32)}`;

    const result = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      relations: [{ relationType: 'related_distinct', targetKnowledgeId: absent, required: false }],
    }), projectSlug);
    // "A deferred optional rule does not block an independently valid entity."
    assert.ok(result.ok, `publish failed: ${JSON.stringify(result)}`);
    assert.equal(result.status, 'published');
    assert.equal(result.stored.relationsWritten, 0);

    const rels = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_relations WHERE source_knowledge_id = $1', [knowledgeId],
    );
    assert.equal(rels.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a composition cycle formed with STORED edges is refused', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'cyc');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'a', contextId: 'ordering-domain',
      localKey: 'alpha', displayLabel: 'Alpha', statement: 'Alpha is a bounded ordering concept.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'b', contextId: 'ordering-domain',
      localKey: 'beta', displayLabel: 'Beta', statement: 'Beta is a bounded ordering concept.',
    });

    // A composed_of B, stored.
    const first = await publishKnowledgeVersion(pool as never, publicationFor(projectId, a, {
      relations: [{ relationType: 'composed_of', targetKnowledgeId: b, required: true }],
    }), projectSlug);
    assert.ok(first.ok);

    // Now B composed_of A. Nothing in THIS batch is cyclic — only the stored
    // edge reveals the loop, which is why the gate must be recursive.
    const second = await publishKnowledgeVersion(pool as never, publicationFor(projectId, b, {
      operationId: 'k3b-pub-2',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: a, required: true }],
    }), projectSlug);
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.error, 'composition_cycle');

    const pubs = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [b],
    );
    assert.equal(pubs.rows[0].n, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an exact retry of the same operation is inert', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'retry');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'retry', contextId: 'ordering-domain',
      localKey: 'dispatch note', displayLabel: 'Dispatch Note',
      statement: 'A dispatch note accompanies goods leaving the warehouse.',
    });

    const first = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId), projectSlug);
    assert.ok(first.ok);
    assert.equal(first.status, 'published');

    const again = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId), projectSlug);
    assert.ok(again.ok);
    assert.equal(again.status, 'duplicate');

    const rows = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(rows.rows[0].n, 1, 'a retry must not append a second publication');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: publications and relations are immutable and project-contained', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'imm');
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'p', contextId: 'ordering-domain',
      localKey: 'catalogue', displayLabel: 'Catalogue', statement: 'A catalogue lists orderable products.',
    });
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'c', contextId: 'ordering-domain',
      localKey: 'product', displayLabel: 'Product', statement: 'A product is an orderable catalogue item.',
    });
    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent, {
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child, required: true }],
    }), projectSlug);
    assert.ok(published.ok);

    // A publication records that a review HAPPENED. Correcting it is a new
    // lineage act, never a rewrite of the row.
    await assert.rejects(
      () => observer.query('UPDATE knowledge_publications SET tier = $1 WHERE publication_id = $2', ['A', published.stored.publicationId]),
      (err: { code?: string }) => err.code === RESTRICT_VIOLATION,
    );
    await assert.rejects(
      () => observer.query('DELETE FROM knowledge_publications WHERE publication_id = $1', [published.stored.publicationId]),
      (err: { code?: string }) => err.code === RESTRICT_VIOLATION,
    );
    await assert.rejects(
      () => observer.query('UPDATE knowledge_relations SET required = false WHERE source_knowledge_id = $1', [parent]),
      (err: { code?: string }) => err.code === RESTRICT_VIOLATION,
    );
    await assert.rejects(
      () => observer.query('DELETE FROM knowledge_relations WHERE source_knowledge_id = $1', [parent]),
      (err: { code?: string }) => err.code === RESTRICT_VIOLATION,
    );

    // Cross-project containment is structural: another project cannot relate to
    // this project's record even by writing the row directly.
    const other = await newProject(observer, 'other');
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_relations (
           project_id, publication_id, source_knowledge_id, relation_type, target_knowledge_id, required
         ) VALUES ($1,$2,$3,'related_distinct',$4,false)`,
        [other.projectId, published.stored.publicationId, parent, child],
      ),
      (err: { code?: string }) => err.code === FK_VIOLATION,
    );
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: ONE graph — the existing E5 worker stales a knowledge dependent', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'e5');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'e5', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });

    // Publish, resting on a governing decision.
    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      governingDecisionId: 'DEC-K3B-1',
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // The dependency edge landed in E5's EXISTING table, under the new kind.
    const edge = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2 AND decision_id = $3`,
      [projectSlug, knowledgeId, 'DEC-K3B-1'],
    );
    assert.equal(edge.rows.length, 1, 'publication must register an E5 dependency edge');
    assert.equal(edge.rows[0].state, 'active');

    // There is NO parallel knowledge-only dependency graph.
    const parallel = await observer.query(
      "SELECT to_regclass('public.knowledge_dependency_edges') AS present",
    );
    assert.equal(parallel.rows[0].present, null, 'a second dependency graph must not exist');

    // Now supersede the governing decision through the ORDINARY E5 path: a
    // ratified decision event, consumed by the EXISTING worker. No
    // knowledge-specific code is in this path at all.
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3b-test', $2::jsonb, $3)`,
      [projectSlug, JSON.stringify({ decisionId: 'DEC-K3B-1', dependents: [] }), `${projectSlug}:${randomUUID()}`],
    );
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3b-test', $2::jsonb, $3)`,
      [projectSlug, JSON.stringify({ decisionId: 'DEC-K3B-2', supersedesId: 'DEC-K3B-1', dependents: [] }), `${projectSlug}:${randomUUID()}`],
    );

    // Drain to quiescence. The watermark is observe-then-consume: a run that
    // first sees new events records the watermark and consumes nothing, so a
    // single call is never enough.
    for (let pass = 0; pass < 10; pass += 1) {
      const run = await projectPendingDecisionInvalidations({
        projectId: projectSlug, client: observer as never, limit: 100,
      });
      assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
      if (!run.ok) break;
      if (run.eventsProcessed === 0 && !run.halted) break;
    }

    const after = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2`,
      [projectSlug, knowledgeId],
    );
    assert.equal(after.rows.length, 1);
    assert.equal(
      after.rows[0].state, 'stale_requires_revalidation',
      'the existing E5 worker must stale a knowledge dependent with no knowledge-specific code',
    );

    // The publication itself is untouched: invalidation marks dependents, it
    // never rewrites the reviewed act or its history.
    const pub = await observer.query(
      'SELECT tier, reviewer_id FROM knowledge_publications WHERE publication_id = $1',
      [published.stored.publicationId],
    );
    assert.equal(pub.rows.length, 1);
    assert.equal(pub.rows[0].tier, 'B');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a later publication cannot resurrect a staled E5 edge', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'resurrect');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'res', contextId: 'ordering-domain',
      localKey: 'payment terms', displayLabel: 'Payment Terms',
      statement: 'Payment terms are net thirty days from invoice date.',
    });

    // 1. Publish under DEC-1.
    const first = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      governingDecisionId: 'DEC-RES-1',
    }), projectSlug);
    assert.ok(first.ok, `publish failed: ${JSON.stringify(first)}`);

    // 2. Supersede DEC-1 through the ORDINARY E5 path and drain, so the edge is
    //    staled AND the worker's cursor moves past the supersession event.
    for (const payload of [
      { decisionId: 'DEC-RES-1', dependents: [] },
      { decisionId: 'DEC-RES-2', supersedesId: 'DEC-RES-1', dependents: [] },
    ]) {
      await observer.query(
        `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
         VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3b-test', $2::jsonb, $3)`,
        [projectSlug, JSON.stringify(payload), `${projectSlug}:${randomUUID()}`],
      );
    }
    for (let pass = 0; pass < 10; pass += 1) {
      const run = await projectPendingDecisionInvalidations({
        projectId: projectSlug, client: observer as never, limit: 100,
      });
      assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
      if (!run.ok) break;
      if (run.eventsProcessed === 0 && !run.halted) break;
    }

    const staled = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2 AND decision_id = 'DEC-RES-1'`,
      [projectSlug, knowledgeId],
    );
    assert.equal(staled.rows[0]?.state, 'stale_requires_revalidation', 'precondition: the edge must be stale');
    // And the authority store now PROVES DEC-1 is no longer active.
    const authority = await observer.query(
      "SELECT state FROM decision_authority_store WHERE project_id = $1 AND decision_id = 'DEC-RES-1'",
      [projectSlug],
    );
    assert.equal(authority.rows[0]?.state, 'superseded');

    // 3. Publish the SAME knowledge under the SAME, now-superseded decision.
    //    The cursor has already passed the supersession event, so nothing would
    //    ever re-stale a resurrected edge: this must fail closed.
    const second = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      operationId: 'k3b-pub-resurrect',
      governingDecisionId: 'DEC-RES-1',
    }), projectSlug);
    assert.equal(second.ok, false, 'publishing against a superseded decision must be refused');
    if (!second.ok) assert.equal(second.error, 'governing_decision_inactive');

    // The edge is STILL stale — not flipped back to active.
    const after = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2 AND decision_id = 'DEC-RES-1'`,
      [projectSlug, knowledgeId],
    );
    assert.equal(after.rows.length, 1);
    assert.equal(
      after.rows[0].state, 'stale_requires_revalidation',
      'a later publication must never resurrect a staled dependency edge',
    );

    // And no second publication row was written.
    const pubs = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE knowledge_id = $1', [knowledgeId],
    );
    assert.equal(pubs.rows[0].n, 1);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an un-ingested governing decision still publishes and wires its edge', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'unseen');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'uns', contextId: 'ordering-domain',
      localKey: 'delivery window', displayLabel: 'Delivery Window',
      statement: 'Delivery completes within five working days of dispatch.',
    });

    // No decision_authority_store row exists: the invalidation lane has not
    // ingested DEC-UNSEEN yet. Absence is NOT proof of inactivity, so refusing
    // here would make publication depend on worker scheduling.
    const none = await observer.query(
      "SELECT count(*)::int AS n FROM decision_authority_store WHERE project_id = $1 AND decision_id = 'DEC-UNSEEN'",
      [projectSlug],
    );
    assert.equal(none.rows[0].n, 0, 'precondition: the decision must be un-ingested');

    const result = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      governingDecisionId: 'DEC-UNSEEN',
    }), projectSlug);
    assert.ok(result.ok, `publish failed: ${JSON.stringify(result)}`);
    assert.equal(result.status, 'published');

    // The edge is wired active, so when DEC-UNSEEN is later superseded the
    // existing E5 worker will stale this dependent normally.
    const edge = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2`,
      [projectSlug, knowledgeId],
    );
    assert.equal(edge.rows.length, 1);
    assert.equal(edge.rows[0].state, 'active');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the durable surfaces have EXACTLY the frozen columns and no raw sink', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  try {
    for (const [table, frozen] of [
      ['knowledge_publications', KNOWLEDGE_PUBLICATION_COLUMNS],
      ['knowledge_relations', KNOWLEDGE_RELATION_COLUMNS],
    ] as const) {
      const res = await observer.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name",
        [table],
      );
      const applied = res.rows.map((r) => String(r.column_name)).sort();
      // BOTH ways: a column may not appear in PostgreSQL without appearing in
      // the frozen list, and vice versa.
      assert.deepEqual(applied, [...frozen].sort(), table);
    }

    // `knowledge` is in the APPLIED CHECK, not merely in TypeScript.
    const check = await observer.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'decision_dependency_edges_dependent_kind_check'`,
    );
    assert.equal(check.rows.length, 1);
    assert.match(String(check.rows[0].def), /'knowledge'/);
  } finally {
    await observer.end();
  }
});
