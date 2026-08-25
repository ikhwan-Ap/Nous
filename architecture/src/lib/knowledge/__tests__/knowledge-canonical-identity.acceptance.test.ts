/**
 * K3-A canonical knowledge identity and immutable versions — guarded isolated
 * PostgreSQL acceptance.
 *
 * The sibling logic suite asserts derivation and SQL text against fake rows.
 * Only a real server can prove that the constraints, triggers, composite
 * foreign keys, and the database clock actually enforce the rules the module
 * claims. This suite builds the WHOLE real chain — project, promoted artifact,
 * evidence binding, K1 job, lease, K2 capsule dispatch — and admits versions
 * through it, so nothing here is hand-inserted.
 *
 * It proves:
 *
 *   * a canonical identity plus its first version is durable across a new
 *     connection, and the identity is derived rather than sequential;
 *   * a changed statement APPENDS a version and never rewrites the previous
 *     one — the old assertion is still readable afterwards;
 *   * an exact scoped duplicate from a different operation closes without
 *     changing canonical authority;
 *   * an exact retry of the same operation is inert;
 *   * a conflicting retry of the same operation is refused, never overwritten;
 *   * a rename preserves knowledgeId while versioning the display label;
 *   * the same label in a different context/kind stays a distinct record;
 *   * a version whose capsule was never dispatched cannot exist;
 *   * cross-project containment is refused structurally by the database;
 *   * versions are immutable against UPDATE and DELETE, and the identity's
 *     scope cannot drift;
 *   * the durable tables carry no raw sink and have EXACTLY the agreed columns.
 *
 * Ceiling: identity and immutable versions only. No alias, relation, merge,
 * split, freshness facet, E5 wiring, resolver, host dispatch, or UI is
 * exercised, because none is built in this slice.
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
  KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT,
  KNOWLEDGE_RECORD_COLUMNS,
  KNOWLEDGE_RECORD_VERSION_COLUMNS,
  admitKnowledgeVersion,
  deriveCanonicalKnowledgeIdentity,
  deriveStatementDigest,
  type KnowledgeVersionCandidate,
} from '../canonical-identity.js';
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

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The SQLSTATE PostgreSQL surfaces for `USING ERRCODE = 'restrict_violation'`.
 * Pinned as a literal because that is what a driver actually reports: the
 * mnemonic is accepted by RAISE, but the wire protocol carries 23001.
 */
const RESTRICT_VIOLATION = '23001';
/** foreign_key_violation. The composite FK refusal a cross-project write hits. */
const FK_VIOLATION = '23503';

const binding: SemanticCapsuleBinding = {
  claimId: 'k3-claim-1',
  criterionId: 'k3-criterion-1',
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
    producer: { producerId: 'k3-fixture-producer' },
    proposer: { actorId: 'k3-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k3-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k3-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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

/** Promote one real artifact + evidence binding exactly as production does. */
async function promoteEvidence(pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  bytes: Buffer;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ artifactId: string; digest: string; sizeBytes: number }> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-k3-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k3-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k3-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k3-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k3-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k3-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k3-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k3-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k3-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k3-claim-${opts.label}-${opts.suffix}`),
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

/**
 * The K2 lease fence a dispatched capsule was written under.
 *
 * Every value is READ BACK from the real lease K1 granted, never assumed: the
 * whole point of the fence is that a caller cannot supply it, so a fixture that
 * hard-coded `leaseEpoch: 1` would be testing its own guess rather than the
 * database's record.
 */
type DispatchFence = {
  leaseId: string;
  attempt: number;
  leaseEpoch: number;
  generation: number;
};

/**
 * Build the whole real chain and DISPATCH one capsule, so a K3 version has
 * genuine K2 provenance to reference. Returns everything a version needs.
 */
async function seedDispatchedCapsule(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  operationKey: string;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ jobId: string; capsule: SemanticCapsule; sourceDigest: string; fence: DispatchFence }> {
  const bytes = Buffer.from(`k3-source-${opts.label}-${opts.suffix}\n`, 'utf8');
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

  const holderId = `k3-worker-${opts.label}`;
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
  assert.equal(built.ok, true, `capsule build failed: ${JSON.stringify(built)}`);
  assert.ok(built.ok);

  const dispatched = await recordCapsuleIdentity(pool as never, identityFor(built.value, { leaseId: holderId, attempt: 1 }));
  assert.equal(dispatched.ok, true, `capsule dispatch failed: ${JSON.stringify(dispatched)}`);

  // Read the fence back from the row K2 ACTUALLY wrote. `lease_epoch` and
  // `generation` were projected from the live knowledge_jobs row by the fenced
  // write — they were never the caller's to choose — so this is the only
  // honest source for them.
  const fenceRow = await observer.query(
    `SELECT lease_id, attempt, lease_epoch, generation
       FROM knowledge_capsule_identity
      WHERE project_id = $1 AND job_id = $2 AND operation_id = $3`,
    [opts.projectId, enqueued.row.jobId, opts.operationKey],
  );
  assert.equal(fenceRow.rows.length, 1, 'the dispatched capsule row must exist');
  const fence: DispatchFence = {
    leaseId: String(fenceRow.rows[0].lease_id),
    attempt: Number(fenceRow.rows[0].attempt),
    leaseEpoch: Number(fenceRow.rows[0].lease_epoch),
    generation: Number(fenceRow.rows[0].generation),
  };
  assert.equal(fence.leaseId, holderId);
  // K1 bumps lease_epoch on EVERY acquisition, so a freshly leased job is at 1
  // and a taken-over one is higher. Asserted rather than assumed because the
  // straggler test below depends on the epoch being a real, moving value.
  assert.ok(fence.leaseEpoch >= 1 && fence.generation >= 1);

  return { jobId: enqueued.row.jobId, capsule: built.value, sourceDigest: artifact.digest, fence };
}

/**
 * A candidate carrying the fence its capsule was REALLY dispatched under.
 *
 * The fence is threaded from the seeded dispatch rather than written by hand,
 * because the whole property under test is that the database — not the caller —
 * decides currency. Overrides exist so a test can deliberately lie about one
 * fence column and watch the statement refuse it.
 */
function candidateFor(
  seed: { capsule: SemanticCapsule; fence: DispatchFence },
  overrides: Partial<KnowledgeVersionCandidate> = {},
): KnowledgeVersionCandidate {
  const { capsule, fence } = seed;
  return {
    projectId: capsule.projectId,
    contextId: 'ordering-domain',
    knowledgeKind: 'glossary_term',
    localKey: 'purchase order',
    displayLabel: 'Purchase Order',
    statement: 'A purchase order authorises procurement against an approved budget line.',
    assertionClass: 'explicit_fact',
    jobId: capsule.source.jobId,
    operationId: capsule.operationIdempotencyKey,
    capsuleId: capsule.capsuleId,
    // The COMPLETE fence the capsule was dispatched under. Compared against the
    // CURRENT K2 row by the admission statement, never trusted as a caller
    // assertion — declaring a different value stops matching rather than
    // becoming current.
    leaseId: fence.leaseId,
    attempt: fence.attempt,
    leaseEpoch: fence.leaseEpoch,
    generation: fence.generation,
    ...overrides,
  };
}

test('real PostgreSQL: a canonical identity and its first version are durable and derived', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3a-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 identity']);
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'a', operationKey: 'k3-op-a', sourceClass: 'architecture',
    });
    const { capsule, sourceDigest } = seed;

    const candidate = candidateFor(seed);
    const admitted = await admitKnowledgeVersion(pool as never, candidate);
    assert.equal(admitted.ok, true, `admit failed: ${JSON.stringify(admitted)}`);
    assert.ok(admitted.ok);
    assert.equal(admitted.status, 'recorded');
    assert.equal(admitted.stored.versionNo, 1);

    // The id is DERIVED: an independent derivation from the same scoped facts
    // reaches the same identity without reading the database.
    const derived = deriveCanonicalKnowledgeIdentity(candidate);
    assert.ok(derived.ok);
    assert.equal(admitted.identity.knowledgeId, derived.value.knowledgeId);

    // Durable across a NEW connection — not merely visible in the writer's session.
    const reader = new pg.Client({ connectionString: databaseUrl });
    await reader.connect();
    try {
      const record = await reader.query('SELECT * FROM knowledge_records WHERE knowledge_id = $1', [derived.value.knowledgeId]);
      assert.equal(record.rows.length, 1);
      assert.equal(record.rows[0].project_id, projectId);
      assert.equal(record.rows[0].context_id, 'ordering-domain');
      assert.equal(record.rows[0].knowledge_kind, 'glossary_term');
      assert.equal(record.rows[0].normalized_local_key, 'purchase order');
      assert.equal(record.rows[0].identity_contract_version, KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT);

      const version = await reader.query(
        'SELECT * FROM knowledge_record_versions WHERE knowledge_id = $1 ORDER BY version_no',
        [derived.value.knowledgeId],
      );
      assert.equal(version.rows.length, 1);
      assert.equal(Number(version.rows[0].version_no), 1);
      assert.equal(version.rows[0].display_label, 'Purchase Order');
      assert.equal(version.rows[0].assertion_class, 'explicit_fact');
      // Provenance was PROJECTED from the capsule row, not taken from the caller.
      assert.equal(version.rows[0].capsule_id, capsule.capsuleId);
      assert.equal(version.rows[0].source_digest, sourceDigest);
      assert.equal(
        version.rows[0].statement_digest,
        deriveStatementDigest('explicit_fact', candidate.statement, candidate.displayLabel),
      );
    } finally {
      await reader.end();
    }
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a changed statement appends a version and never rewrites history', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3b-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 versions']);
    const first = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'b1', operationKey: 'k3-op-b1', sourceClass: 'architecture',
    });
    const second = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'b2', operationKey: 'k3-op-b2', sourceClass: 'prd_requirement',
    });

    const original = 'A purchase order authorises procurement against an approved budget line.';
    const revised = 'A purchase order authorises procurement against an approved and unexpired budget line.';

    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(first, { statement: original }));
    assert.ok(v1.ok && v1.status === 'recorded' && v1.stored.versionNo === 1);

    const v2 = await admitKnowledgeVersion(pool as never, candidateFor(second, { statement: revised }));
    assert.equal(v2.ok, true, `append failed: ${JSON.stringify(v2)}`);
    assert.ok(v2.ok);
    assert.equal(v2.status, 'version_appended');
    assert.equal(v2.stored.versionNo, 2);
    // Same identity — a new statement does not mint a new record.
    assert.equal(v2.identity.knowledgeId, v1.identity.knowledgeId);

    // The ORIGINAL assertion is still readable. This is the append-only law:
    // history was added to, not overwritten.
    const rows = await observer.query(
      'SELECT version_no, normalized_statement, statement_digest, job_id FROM knowledge_record_versions WHERE knowledge_id = $1 ORDER BY version_no',
      [v1.identity.knowledgeId],
    );
    assert.equal(rows.rows.length, 2);
    assert.equal(rows.rows[0].normalized_statement, original);
    assert.equal(rows.rows[1].normalized_statement, revised);
    assert.equal(rows.rows[0].statement_digest, deriveStatementDigest('explicit_fact', original, 'Purchase Order'));
    // Each version keeps the provenance of the job that produced it.
    assert.equal(rows.rows[0].job_id, first.capsule.source.jobId);
    assert.equal(rows.rows[1].job_id, second.capsule.source.jobId);

    // The identity row's watermark advanced, but its scope did not.
    const record = await observer.query('SELECT * FROM knowledge_records WHERE knowledge_id = $1', [v1.identity.knowledgeId]);
    assert.equal(record.rows[0].normalized_local_key, 'purchase order');
    assert.ok(record.rows[0].updated_at >= record.rows[0].created_at);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: exact duplicate closes, exact retry is inert, conflicting retry is refused', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3c-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 duplicates']);
    const first = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'c1', operationKey: 'k3-op-c1', sourceClass: 'architecture',
    });
    const second = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'c2', operationKey: 'k3-op-c2', sourceClass: 'architecture',
    });

    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(first));
    assert.ok(v1.ok && v1.status === 'recorded');

    // --- exact retry of the SAME operation: inert ------------------------
    const retry = await admitKnowledgeVersion(pool as never, candidateFor(first));
    assert.equal(retry.ok, true, `retry failed: ${JSON.stringify(retry)}`);
    assert.ok(retry.ok);
    assert.equal(retry.status, 'duplicate');
    assert.equal(retry.stored.versionNo, 1);

    // --- the SAME claim from a DIFFERENT operation: exact_duplicate ------
    // S2: deterministic deduplication "closes the duplicate candidate without
    // changing canonical authority".
    const duplicate = await admitKnowledgeVersion(pool as never, candidateFor(second));
    assert.equal(duplicate.ok, true, `duplicate failed: ${JSON.stringify(duplicate)}`);
    assert.ok(duplicate.ok);
    assert.equal(duplicate.status, 'exact_duplicate');
    // Canonical authority unchanged: still version 1, still the FIRST operation.
    assert.equal(duplicate.stored.versionNo, 1);
    assert.equal(duplicate.stored.operationId, first.capsule.operationIdempotencyKey);

    // --- a CONFLICTING retry of the same operation: refused --------------
    const conflict = await admitKnowledgeVersion(
      pool as never,
      candidateFor(first, { statement: 'A purchase order is merely advisory.' }),
    );
    assert.equal(conflict.ok, false);
    assert.ok(!conflict.ok && conflict.error === 'operation_conflict');

    // Exactly one version exists, and it still says what version 1 said.
    const rows = await observer.query(
      'SELECT version_no, normalized_statement FROM knowledge_record_versions WHERE knowledge_id = $1',
      [v1.identity.knowledgeId],
    );
    assert.equal(rows.rows.length, 1);
    assert.match(rows.rows[0].normalized_statement, /approved budget line/);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: rename preserves identity while context and kind keep records distinct', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3d-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 scope']);
    const a = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'd1', operationKey: 'k3-op-d1', sourceClass: 'architecture',
    });
    const b = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'd2', operationKey: 'k3-op-d2', sourceClass: 'architecture',
    });
    const c = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'd3', operationKey: 'k3-op-d3', sourceClass: 'architecture',
    });
    const d = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'd4', operationKey: 'k3-op-d4', sourceClass: 'architecture',
    });

    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(a));
    assert.ok(v1.ok);

    // --- rename: new display label, SAME identity ------------------------
    const renamed = await admitKnowledgeVersion(pool as never, candidateFor(b, {
      displayLabel: 'Procurement Order',
      statement: 'A purchase order, shown as Procurement Order, authorises spend against a budget line.',
    }));
    assert.equal(renamed.ok, true, `rename failed: ${JSON.stringify(renamed)}`);
    assert.ok(renamed.ok);
    assert.equal(renamed.identity.knowledgeId, v1.identity.knowledgeId);
    assert.equal(renamed.status, 'version_appended');

    // The label is versioned; the identity's scope is untouched.
    const labels = await observer.query(
      'SELECT version_no, display_label FROM knowledge_record_versions WHERE knowledge_id = $1 ORDER BY version_no',
      [v1.identity.knowledgeId],
    );
    assert.deepEqual(labels.rows.map((r) => r.display_label), ['Purchase Order', 'Procurement Order']);

    // --- LABEL-ONLY rename: same statement, new label, NEW version --------
    // S4 requires a "label-only rename with stable concept identity" to produce
    // "versioned terminology metadata". Closing this as an exact duplicate
    // would silently discard the rename, so the label is part of the claim.
    const labelOnly = await admitKnowledgeVersion(pool as never, candidateFor(c, {
      displayLabel: 'Purchase Order (PO)',
    }));
    assert.equal(labelOnly.ok, true, `label-only rename failed: ${JSON.stringify(labelOnly)}`);
    assert.ok(labelOnly.ok);
    assert.equal(labelOnly.status, 'version_appended');
    assert.equal(labelOnly.identity.knowledgeId, v1.identity.knowledgeId);
    const afterRename = await observer.query(
      'SELECT version_no, display_label, normalized_statement FROM knowledge_record_versions WHERE knowledge_id = $1 ORDER BY version_no',
      [v1.identity.knowledgeId],
    );
    assert.deepEqual(
      afterRename.rows.map((r) => r.display_label),
      ['Purchase Order', 'Procurement Order', 'Purchase Order (PO)'],
    );
    // The statement itself is unchanged across the rename — only the label moved.
    assert.equal(afterRename.rows[2].normalized_statement, afterRename.rows[0].normalized_statement);

    // --- same label, DIFFERENT bounded context: a distinct record --------
    const otherContext = await admitKnowledgeVersion(pool as never, candidateFor(d, {
      contextId: 'billing-domain',
    }));
    assert.equal(otherContext.ok, true, `other context failed: ${JSON.stringify(otherContext)}`);
    assert.ok(otherContext.ok);
    assert.notEqual(otherContext.identity.knowledgeId, v1.identity.knowledgeId);
    assert.equal(otherContext.status, 'recorded');
    assert.equal(otherContext.stored.versionNo, 1);

    // Two separate canonical records now exist in this project.
    const records = await observer.query(
      'SELECT context_id FROM knowledge_records WHERE project_id = $1 ORDER BY context_id',
      [projectId],
    );
    assert.deepEqual(records.rows.map((r) => r.context_id), ['billing-domain', 'ordering-domain']);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: provenance and project containment are enforced by the database', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const slugA = `k3ea-${suffix}`;
  const slugB = `k3eb-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, slugA, 'K3 project A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, slugB, 'K3 project B']);
    const a = await seedDispatchedCapsule(observer, pool, {
      projectId: projectA, projectSlug: slugA, suffix, label: 'e1', operationKey: 'k3-op-e1', sourceClass: 'architecture',
    });

    // --- an operation that was never dispatched cannot carry a version ---
    const undispatched = await admitKnowledgeVersion(pool as never, candidateFor(a, {
      operationId: 'k3-op-never-dispatched',
    }));
    assert.equal(undispatched.ok, false);
    assert.ok(!undispatched.ok && undispatched.error === 'capsule_not_dispatched');

    // --- a capsule id that does not match the dispatched one is refused ---
    const wrongCapsule = await admitKnowledgeVersion(pool as never, candidateFor(a, {
      capsuleId: `kcap_${'9'.repeat(32)}`,
    }));
    assert.equal(wrongCapsule.ok, false);
    assert.ok(!wrongCapsule.ok && wrongCapsule.error === 'capsule_not_dispatched');

    // --- each fence column alone is enough to refuse ----------------------
    // The row exists, the capsule matches, and the operation was really
    // dispatched. Only ONE fence value is wrong in each case, so anything that
    // still admits here is not checking that column.
    for (const [what, override] of [
      ['lease_id', { leaseId: 'k3-worker-somebody-else' }],
      ['attempt', { attempt: a.fence.attempt + 1 }],
      ['lease_epoch', { leaseEpoch: a.fence.leaseEpoch + 1 }],
      ['generation', { generation: a.fence.generation + 1 }],
    ] as const) {
      const wrongFence = await admitKnowledgeVersion(pool as never, candidateFor(a, override));
      assert.equal(wrongFence.ok, false, what);
      assert.ok(!wrongFence.ok && wrongFence.error === 'capsule_not_dispatched', what);
    }

    // --- project B cannot claim project A's dispatched capsule -----------
    // The identity would be derived under project B, so the composite FK to
    // knowledge_capsule_identity (project, job, operation) finds nothing.
    const crossProject = await admitKnowledgeVersion(pool as never, candidateFor(a, {
      projectId: projectB,
    }));
    assert.equal(crossProject.ok, false);
    assert.ok(!crossProject.ok && crossProject.error === 'capsule_not_dispatched');

    // Nothing at all was written for project B.
    const bRecords = await observer.query('SELECT 1 FROM knowledge_records WHERE project_id = $1', [projectB]);
    assert.equal(bRecords.rows.length, 0);

    // --- the composite FK itself refuses a hand-forged cross-project row --
    const b2 = await seedDispatchedCapsule(observer, pool, {
      projectId: projectA, projectSlug: slugA, suffix, label: 'e2', operationKey: 'k3-op-e2', sourceClass: 'architecture',
    });
    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(b2));
    assert.ok(v1.ok);
    // A DISTINCT operation id, so this row cannot collide with the operation
    // unique constraint first — the refusal under test is the composite FK to
    // knowledge_capsule_identity, and a uniqueness error would prove nothing
    // about cross-project containment.
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_record_versions (
           knowledge_id, version_no, project_id, normalized_statement, display_label,
           assertion_class, statement_digest, job_id, operation_id, capsule_id, source_digest
         ) VALUES ($1, 99, $2, 'forged', 'Forged', 'explicit_fact', $3, $4, $5, $6, $7)`,
        [
          v1.identity.knowledgeId, projectB, 'a'.repeat(64),
          a.capsule.source.jobId, 'k3-op-forged-cross-project', a.capsule.capsuleId, 'b'.repeat(64),
        ],
      ),
      (err: any) => err.code === FK_VIOLATION,
    );
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an evicted worker cannot admit by CLAIMING the current attempt', { skip }, async () => {
  // THE REGRESSION, against a real lease takeover rather than a hand-edited row.
  //
  // A worker leases a job with a 1ms TTL and dispatches a capsule under attempt
  // 1. Its lease then EXPIRES on the database clock and a second worker takes
  // the job over — which is K1's real eviction path, not a simulated one. The
  // second worker re-dispatches the SAME capsule under attempt 2, so K2
  // supersedes the row in place and moves the whole fence together.
  //
  // The evicted worker does not know any of this. It does what a straggler
  // actually does: it declares the attempt number it can observe is current and
  // tries to land its work. Under an attempt-only fence that lie MATCHES.
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3g-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 straggler']);
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'g1', operationKey: 'k3-op-g1',
      sourceClass: 'architecture',
    });
    const stale = seed.fence;

    // Make the first holder's lease EXPIRE. Only the expiry instant is moved,
    // and it is moved to a DATABASE-clock value — this simulates the passage of
    // time, which a test cannot otherwise wait out, and nothing else. The
    // holder, epoch, and generation are left exactly as K1 wrote them.
    //
    // Crucially it does NOT touch knowledge_capsule_identity: every fence value
    // this test then relies on is produced by K1's and K2's own real code
    // paths, so the property under test is never hand-written.
    await observer.query(
      "UPDATE knowledge_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE job_id = $1 AND project_id = $2",
      [seed.jobId, projectId],
    );

    // A second worker now genuinely takes the job over through the real lease
    // path. K1 bumps lease_epoch on every acquisition, including takeover of an
    // expired lease — which is what puts the evicted holder permanently behind.
    const takeover = await acquireKnowledgeJobLease(
      { projectId, jobId: seed.jobId, holderId: 'k3-worker-takeover' },
      { client: pool as never },
    );
    assert.equal(takeover.ok, true, `takeover failed: ${JSON.stringify(takeover)}`);
    assert.ok(takeover.ok);
    // The eviction is real: a NEW holder at a STRICTLY higher epoch.
    assert.notEqual(takeover.holderId, stale.leaseId);
    assert.ok(takeover.leaseEpoch > stale.leaseEpoch);

    // The new holder re-dispatches the same capsule under attempt 2. K2
    // supersedes the capsule row IN PLACE, moving the whole fence at once.
    const superseding = await recordCapsuleIdentity(
      pool as never,
      identityFor(seed.capsule, { leaseId: 'k3-worker-takeover', attempt: stale.attempt + 1 }),
    );
    assert.equal(superseding.ok, true, `supersede failed: ${JSON.stringify(superseding)}`);

    const live = await observer.query(
      `SELECT lease_id, attempt, lease_epoch, generation FROM knowledge_capsule_identity
        WHERE project_id = $1 AND job_id = $2 AND operation_id = $3`,
      [projectId, seed.jobId, seed.capsule.operationIdempotencyKey],
    );
    const current = {
      leaseId: String(live.rows[0].lease_id),
      attempt: Number(live.rows[0].attempt),
      leaseEpoch: Number(live.rows[0].lease_epoch),
      generation: Number(live.rows[0].generation),
    };
    assert.equal(current.attempt, stale.attempt + 1);
    assert.ok(current.leaseEpoch > stale.leaseEpoch);

    // --- THE LIE ---------------------------------------------------------
    // The evicted attempt-1 worker claims attempt 2. Everything else it carries
    // is its own dead fence. Refused: declaring the number does not confer it.
    const liar = await admitKnowledgeVersion(pool as never, candidateFor(seed, {
      leaseId: stale.leaseId, attempt: current.attempt,
      leaseEpoch: stale.leaseEpoch, generation: stale.generation,
    }));
    assert.equal(liar.ok, false);
    assert.ok(!liar.ok && liar.error === 'capsule_not_dispatched');

    // Even claiming the epoch as well is refused: the takeover moved the lease
    // to a different holder entirely.
    const liarWithEpoch = await admitKnowledgeVersion(pool as never, candidateFor(seed, {
      leaseId: stale.leaseId, attempt: current.attempt,
      leaseEpoch: current.leaseEpoch, generation: current.generation,
    }));
    assert.ok(!liarWithEpoch.ok && liarWithEpoch.error === 'capsule_not_dispatched');

    // Its own honest fence is refused too — it really is superseded.
    const honestStraggler = await admitKnowledgeVersion(pool as never, candidateFor(seed, {
      leaseId: stale.leaseId, attempt: stale.attempt,
      leaseEpoch: stale.leaseEpoch, generation: stale.generation,
    }));
    assert.ok(!honestStraggler.ok && honestStraggler.error === 'capsule_not_dispatched');

    // NOTHING was written by any of the three refusals — not a version, and
    // not a dangling identity row.
    const records = await observer.query('SELECT 1 FROM knowledge_records WHERE project_id = $1', [projectId]);
    assert.equal(records.rows.length, 0);
    const versions = await observer.query('SELECT 1 FROM knowledge_record_versions WHERE project_id = $1', [projectId]);
    assert.equal(versions.rows.length, 0);

    // The CURRENT holder, declaring the live fence, is admitted. This is what
    // proves the refusals above are the fence and not a statement that refuses
    // everything.
    const admitted = await admitKnowledgeVersion(pool as never, candidateFor(seed, current));
    assert.equal(admitted.ok, true, `current holder refused: ${JSON.stringify(admitted)}`);
    assert.ok(admitted.ok && admitted.status === 'recorded');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a retry that appends nothing leaves updated_at untouched', { skip }, async () => {
  // `knowledge_records.updated_at` is a watermark for "when did this record
  // last say something new". If an inert path moved it, every reader's
  // staleness check would be a lie and a tuple would be rewritten on a path
  // whose entire contract is that it changes nothing.
  //
  // Proven against the DATABASE clock, because that is the only clock that
  // writes the column: an application-side comparison could pass while the
  // server still rewrote the row.
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3h-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 inert']);
    const first = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'h1', operationKey: 'k3-op-h1', sourceClass: 'architecture',
    });
    const second = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'h2', operationKey: 'k3-op-h2', sourceClass: 'architecture',
    });

    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(first));
    assert.ok(v1.ok && v1.status === 'recorded');
    const knowledgeId = v1.identity.knowledgeId;

    /** The watermark AND the physical row version. xmin changes on any rewrite. */
    const watermark = async (): Promise<{ updatedAt: number; xmin: string }> => {
      const res = await observer.query(
        'SELECT updated_at, xmin::text AS xmin FROM knowledge_records WHERE knowledge_id = $1',
        [knowledgeId],
      );
      return { updatedAt: (res.rows[0].updated_at as Date).getTime(), xmin: String(res.rows[0].xmin) };
    };
    const before = await watermark();

    // --- exact retry of the SAME operation: inert ------------------------
    const retry = await admitKnowledgeVersion(pool as never, candidateFor(first));
    assert.ok(retry.ok && retry.status === 'duplicate');
    let after = await watermark();
    assert.equal(after.updatedAt, before.updatedAt, 'an exact retry moved updated_at');
    // xmin proves no tuple was rewritten at all — not merely that the new
    // timestamp happened to round to the same value.
    assert.equal(after.xmin, before.xmin, 'an exact retry rewrote the identity tuple');

    // --- the SAME claim from a DIFFERENT operation: also inert -----------
    const duplicate = await admitKnowledgeVersion(pool as never, candidateFor(second));
    assert.ok(duplicate.ok && duplicate.status === 'exact_duplicate');
    after = await watermark();
    assert.equal(after.updatedAt, before.updatedAt, 'an exact duplicate moved updated_at');
    assert.equal(after.xmin, before.xmin, 'an exact duplicate rewrote the identity tuple');

    // --- a CONFLICTING retry of the same operation: refused, and inert ---
    const conflict = await admitKnowledgeVersion(
      pool as never,
      candidateFor(first, { statement: 'A purchase order is merely advisory.' }),
    );
    assert.ok(!conflict.ok && conflict.error === 'operation_conflict');
    after = await watermark();
    assert.equal(after.updatedAt, before.updatedAt, 'a refused conflict moved updated_at');
    assert.equal(after.xmin, before.xmin, 'a refused conflict rewrote the identity tuple');

    // --- a REAL append DOES move the watermark ---------------------------
    // Without this the assertions above would be satisfied by a statement that
    // never updates the column at all, which would be a different bug.
    const third = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'h3', operationKey: 'k3-op-h3', sourceClass: 'architecture',
    });
    const appended = await admitKnowledgeVersion(pool as never, candidateFor(third, {
      statement: 'A purchase order authorises procurement against an approved and unexpired budget line.',
    }));
    assert.ok(appended.ok && appended.status === 'version_appended');
    const moved = await watermark();
    assert.ok(moved.updatedAt > before.updatedAt, 'a real append did not move updated_at');

    // Exactly two versions exist: the original and the genuine append. The
    // three inert calls added nothing.
    const versions = await observer.query(
      'SELECT version_no FROM knowledge_record_versions WHERE knowledge_id = $1 ORDER BY version_no',
      [knowledgeId],
    );
    assert.deepEqual(versions.rows.map((r) => Number(r.version_no)), [1, 2]);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: versions are immutable and identity scope cannot drift', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3f-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K3 immutability']);
    const a = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'f1', operationKey: 'k3-op-f1', sourceClass: 'architecture',
    });
    const v1 = await admitKnowledgeVersion(pool as never, candidateFor(a));
    assert.ok(v1.ok);
    const knowledgeId = v1.identity.knowledgeId;

    // A version cannot be rewritten, whatever the column.
    await assert.rejects(
      () => observer.query(
        'UPDATE knowledge_record_versions SET normalized_statement = $1 WHERE knowledge_id = $2',
        ['rewritten', knowledgeId],
      ),
      (err: any) => err.code === RESTRICT_VIOLATION,
    );
    // Nor deleted — S2 corrects by new records, never by removing history.
    await assert.rejects(
      () => observer.query('DELETE FROM knowledge_record_versions WHERE knowledge_id = $1', [knowledgeId]),
      (err: any) => err.code === RESTRICT_VIOLATION,
    );
    // The identity's scope cannot drift under existing references.
    await assert.rejects(
      () => observer.query('UPDATE knowledge_records SET context_id = $1 WHERE knowledge_id = $2', ['other-domain', knowledgeId]),
      (err: any) => err.code === RESTRICT_VIOLATION,
    );
    await assert.rejects(
      () => observer.query('UPDATE knowledge_records SET normalized_local_key = $1 WHERE knowledge_id = $2', ['sales order', knowledgeId]),
      (err: any) => err.code === RESTRICT_VIOLATION,
    );

    // The watermark IS allowed to move — that is the one permitted update.
    await observer.query('UPDATE knowledge_records SET updated_at = clock_timestamp() WHERE knowledge_id = $1', [knowledgeId]);

    // The exact scoped duplicate constraint refuses a second canonical record.
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_records (
           knowledge_id, project_id, context_id, knowledge_kind,
           normalized_local_key, schema_version, identity_contract_version
         ) VALUES ($1, $2, 'ordering-domain', 'glossary_term', 'purchase order', 1, $3)`,
        [`know_${'c'.repeat(32)}`, projectId, KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT],
      ),
      (err: any) => err.code === '23505',
    );

    const survived = await observer.query(
      'SELECT normalized_statement FROM knowledge_record_versions WHERE knowledge_id = $1',
      [knowledgeId],
    );
    assert.equal(survived.rows.length, 1);
    assert.match(survived.rows[0].normalized_statement, /approved budget line/);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the applied tables have exactly the frozen columns and no raw sink', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  try {
    for (const [table, frozen] of [
      ['knowledge_records', KNOWLEDGE_RECORD_COLUMNS],
      ['knowledge_record_versions', KNOWLEDGE_RECORD_VERSION_COLUMNS],
    ] as const) {
      const applied = await observer.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name",
        [table],
      );
      const columns = applied.rows.map((r) => r.column_name as string).sort();
      // EXACT equality both ways: a fourteenth column cannot appear in
      // PostgreSQL without failing here, which is what keeps "no raw sink" a
      // structural property rather than a review convention.
      assert.deepEqual(columns, [...frozen].sort(), table);
      for (const column of columns) {
        assert.doesNotMatch(
          column,
          /prompt|transcript|stdout|stderr|_body|content|result|proposal|provider|account|model|credential|secret|token|password|path|payload|cwd/i,
          `${table}.${column} names a forbidden raw sink`,
        );
      }
    }
  } finally {
    await observer.end();
  }
});
