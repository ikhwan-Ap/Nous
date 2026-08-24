/**
 * K2 crash-safe capsule dispatch identity — guarded isolated PostgreSQL acceptance.
 *
 * `k2-transport.ts` closes with a ponytail naming its own ceiling: "until K1
 * persists capsule identity, `recordCapsuleIdentity` / `readExpectedCapsule`
 * are supplied by the caller and durability is only as strong as that
 * implementation". This suite proves the real PostgreSQL implementation against
 * a real database, real constraints, a real database clock, and the REAL
 * transport service rather than a double:
 *
 *   * a dispatched capsule identity is durable and survives a new connection;
 *   * an exact retry is idempotent on the identity, not on a timestamp;
 *   * a DIFFERENT capsule for the same operation is refused, never overwritten;
 *   * a newer attempt supersedes only under the CURRENT valid lease;
 *   * a stale holder — evicted by expiry and takeover — cannot record at all;
 *   * cross-project reference is refused structurally, by the database;
 *   * the durable row carries no capsule body, source, prompt, result,
 *     provider, model, or path, and has EXACTLY the thirteen agreed columns.
 *
 * Ceiling: capsule dispatch IDENTITY only. No adapter is bound, no host is
 * contacted, and no proposal is promoted, published, or accepted anywhere here.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import {
  KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS,
  KNOWLEDGE_CAPSULE_PERSISTENCE_CONTRACT,
  createK2TransportPersistence,
  readExpectedCapsule,
  recordCapsuleIdentity,
} from '../capsule-persistence.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';
import { createK2TransportService, type CapsuleIdentityRecord } from '../k2-transport.js';
import type { HostDispatchIntent } from '../eligibility.js';
import type { AcceptedEvidenceMetadata } from '../eligibility.js';
import { acquireKnowledgeJobLease, enqueueKnowledgeJob } from '../worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The SQLSTATE PostgreSQL surfaces for the migration's
 * `USING ERRCODE = 'restrict_violation'`. Pinned as a literal because that is
 * what a client actually branches on: `restrict_violation` is the mnemonic
 * spelling accepted by RAISE, but the wire protocol carries 23001, and a test
 * that asserts the mnemonic proves nothing about what a driver sees.
 *
 * Verified against the live acceptance cluster rather than assumed.
 */
const FORWARD_ONLY_SQLSTATE = '23001';

const binding: SemanticCapsuleBinding = {
  claimId: 'k2-claim-1',
  criterionId: 'k2-criterion-1',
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
    producer: { producerId: 'k2-fixture-producer' },
    proposer: { actorId: 'k2-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k2-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k2-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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

/**
 * Promote one real artifact + evidence binding exactly as production does. The
 * composite FK chain (capsule -> job -> binding) only proves anything if every
 * link is a real promoted row rather than a hand-inserted one.
 */
async function promoteEvidence(pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  bytes: Buffer;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ artifactId: string; digest: string; sizeBytes: number }> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-k2-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k2-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k2-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k2-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k2-op-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k2-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k2-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k2-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k2-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k2-claim-${opts.label}-${opts.suffix}`),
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

/**
 * Build the whole real chain: project -> promoted evidence -> durable K1 job.
 * Everything downstream is derived from the intent this returns, so no capsule
 * in this suite is hand-minted.
 */
async function seedJob(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ jobId: string; intent: HostDispatchIntent; capsule: SemanticCapsule }> {
  const bytes = Buffer.from(`k2-source-${opts.label}-${opts.suffix}\n`, 'utf8');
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
  const built = buildSemanticCapsule({
    projectSlug: opts.projectSlug,
    hostDispatchIntent: enqueued.hostDispatchIntent,
    binding,
    operationIdempotencyKey: `k2-op-${opts.label}`,
  });
  assert.equal(built.ok, true, `capsule build failed: ${JSON.stringify(built)}`);
  assert.ok(built.ok);
  return { jobId: enqueued.row.jobId, intent: enqueued.hostDispatchIntent, capsule: built.value };
}

/** The bounded identity the transport hands to persistence, from a real capsule. */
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

test('real PostgreSQL: a dispatched capsule identity is durable and an exact retry is inert', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k2a-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K2 identity']);
    const { jobId, capsule } = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, label: 'a', sourceClass: 'architecture',
    });
    const claim = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.equal(claim.ok, true, `lease failed: ${JSON.stringify(claim)}`);
    assert.ok(claim.ok);

    const identity = identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 1 });

    // --- first record --------------------------------------------------
    const first = await recordCapsuleIdentity(pool as never, identity);
    assert.equal(first.ok, true, `record failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.status, 'recorded');
    assert.equal(first.stored.capsuleId, capsule.capsuleId);
    assert.equal(first.stored.capsuleDigest, capsule.capsuleDigest);
    assert.equal(first.stored.attempt, 1);

    const stored = await observer.query(
      'SELECT * FROM knowledge_capsule_identity WHERE project_id = $1 AND job_id = $2',
      [projectId, jobId],
    );
    assert.equal(stored.rows.length, 1);
    // The fence is copied from the LIVE job row, never from the caller.
    assert.equal(Number(stored.rows[0].lease_epoch), claim.leaseEpoch);
    assert.equal(Number(stored.rows[0].generation), claim.generation);
    assert.equal(stored.rows[0].lease_id, 'k2-worker-a');
    assert.equal(stored.rows[0].source_digest, capsule.source.contentDigest);
    const firstRecordedAt = stored.rows[0].recorded_at;

    // --- an exact retry is inert ---------------------------------------
    const retry = await recordCapsuleIdentity(pool as never, identity);
    assert.equal(retry.ok, true);
    assert.ok(retry.ok);
    assert.equal(retry.status, 'duplicate', 'an exact retry must not write a second identity');
    assert.equal(retry.stored.capsuleId, capsule.capsuleId);

    const afterRetry = await observer.query(
      'SELECT count(*)::int AS n, max(recorded_at) AS at FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(afterRetry.rows[0].n, 1);
    assert.deepEqual(afterRetry.rows[0].at, firstRecordedAt, 'a dedupe must not even touch recorded_at');

    // --- durable across a NEW connection --------------------------------
    const restartPool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const read = await readExpectedCapsule(restartPool as never, {
        projectId, jobId, operationIdempotencyKey: capsule.operationIdempotencyKey,
      });
      assert.ok(read, 'capsule identity must survive a restart');
      assert.equal(read.capsuleId, capsule.capsuleId);
      assert.equal(read.capsuleDigest, capsule.capsuleDigest);
      assert.equal(read.leaseId, 'k2-worker-a');
      assert.equal(read.attempt, 1);
    } finally {
      await restartPool.end().catch(() => undefined);
    }

    // An operation key that was never dispatched reads as absent, not as a guess.
    const absent = await readExpectedCapsule(pool as never, {
      projectId, jobId, operationIdempotencyKey: 'k2-op-never-dispatched',
    });
    assert.equal(absent, null);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: a conflicting capsule identity is refused, never overwritten', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k2b-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K2 conflict']);
    const { jobId, capsule } = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, label: 'b', sourceClass: 'prd_requirement',
    });
    const claim = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.ok(claim.ok);

    const recorded = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 1 }));
    assert.ok(recorded.ok);
    assert.equal(recorded.status, 'recorded');

    // A DIFFERENT capsule claiming the same (project, job, operation), even at a
    // strictly newer attempt: the operation was already answered by other bytes.
    const borrowed: CapsuleIdentityRecord = {
      ...identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 2 }),
      capsuleId: `kcap_${'0'.repeat(32)}`,
      capsuleDigest: 'd'.repeat(64),
    };
    const conflicted = await recordCapsuleIdentity(pool as never, borrowed);
    assert.equal(conflicted.ok, false, 'a different capsule must not be recorded for a dispatched operation');
    assert.ok(!conflicted.ok);
    assert.equal(conflicted.error, 'capsule_identity_conflict');

    const rows = await observer.query(
      'SELECT capsule_id, capsule_digest, attempt FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(rows.rows.length, 1, 'a conflict must not create a second identity');
    assert.equal(rows.rows[0].capsule_id, capsule.capsuleId, 'the original identity must be intact');
    assert.equal(rows.rows[0].capsule_digest, capsule.capsuleDigest);
    assert.equal(Number(rows.rows[0].attempt), 1, 'a refused conflict must not advance the attempt');

    // The DATABASE refuses the same substitution even bypassing the adapter.
    // The SQLSTATE is asserted EXACTLY: `restrict_violation` is 23001, and a
    // message-pattern fallback would let a wrong code pass silently — which is
    // precisely how an earlier revision of this assertion was green against a
    // code the trigger never raises.
    await assert.rejects(
      () => observer.query(
        'UPDATE knowledge_capsule_identity SET capsule_digest = $1 WHERE project_id = $2 AND job_id = $3',
        ['e'.repeat(64), projectId, jobId],
      ),
      (err: { code?: string; message?: string }) => {
        assert.equal(err.code, FORWARD_ONLY_SQLSTATE, 'restrict_violation must surface as 23001');
        assert.match(String(err.message), /knowledge_capsule_forward_only/);
        return true;
      },
      'the forward-only trigger must refuse a capsule digest rewrite',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: a newer attempt supersedes only under the current lease, and a stale holder is rejected', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k2c-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K2 fence']);
    const { jobId, capsule } = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, label: 'c', sourceClass: 'schema_api_contract',
    });

    const first = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.ok(first.ok);
    const initial = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 1 }));
    assert.ok(initial.ok);
    assert.equal(initial.status, 'recorded');

    // --- expiry + takeover fences the first holder out -------------------
    // Forced through the DATABASE clock rather than by sleeping.
    await observer.query(
      "UPDATE knowledge_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE job_id = $1",
      [jobId],
    );
    const takeover = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-b' }, { client: pool as never });
    assert.equal(takeover.ok, true, `expired lease must be takeable: ${JSON.stringify(takeover)}`);
    assert.ok(takeover.ok);
    assert.equal(takeover.leaseEpoch, 2);

    // --- the CURRENT holder's newer attempt supersedes -------------------
    const superseded = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-b', attempt: 2 }));
    assert.equal(superseded.ok, true, `current holder must supersede: ${JSON.stringify(superseded)}`);
    assert.ok(superseded.ok);
    assert.equal(superseded.status, 'superseded');
    assert.equal(superseded.stored.attempt, 2);
    assert.equal(superseded.stored.leaseId, 'k2-worker-b');

    const afterTakeover = await observer.query(
      'SELECT lease_id, attempt, lease_epoch, capsule_id FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(afterTakeover.rows.length, 1, 'supersession updates in place; it never forks the identity');
    assert.equal(afterTakeover.rows[0].lease_id, 'k2-worker-b');
    assert.equal(Number(afterTakeover.rows[0].lease_epoch), 2);
    // Identity itself is unchanged: only the fence moved.
    assert.equal(afterTakeover.rows[0].capsule_id, capsule.capsuleId);

    // --- the evicted holder cannot record at all -------------------------
    const stale = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 3 }));
    assert.equal(stale.ok, false, 'an evicted holder must not record under a lease it no longer holds');
    assert.ok(!stale.ok);
    assert.equal(stale.error, 'lease_not_current');

    // --- an older attempt from the CURRENT holder does not regress -------
    const regress = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-b', attempt: 1 }));
    assert.equal(regress.ok, true);
    assert.ok(regress.ok);
    assert.equal(regress.status, 'duplicate', 'an older attempt is inert, not a rewrite');
    assert.equal(regress.stored.attempt, 2, 'the newer attempt remains authoritative');

    const unchanged = await observer.query(
      'SELECT lease_id, attempt FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(unchanged.rows[0].lease_id, 'k2-worker-b');
    assert.equal(Number(unchanged.rows[0].attempt), 2);

    // The DATABASE enforces the same rule even bypassing the adapter. Exact
    // SQLSTATE, for the same reason as the digest-rewrite assertion above.
    await assert.rejects(
      () => observer.query(
        'UPDATE knowledge_capsule_identity SET attempt = 1 WHERE project_id = $1 AND job_id = $2',
        [projectId, jobId],
      ),
      (err: { code?: string; message?: string }) => {
        assert.equal(err.code, FORWARD_ONLY_SQLSTATE, 'restrict_violation must surface as 23001');
        assert.match(String(err.message), /knowledge_capsule_forward_only/);
        return true;
      },
      'the forward-only trigger must refuse an attempt regression',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: a capsule identity can never reference a job from another project', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const slugA = `k2d-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, slugA, 'K2 project A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, `k2e-${suffix}`, 'K2 project B']);

    const { jobId, capsule } = await seedJob(observer, pool, {
      projectId: projectA, projectSlug: slugA, suffix, label: 'iso', sourceClass: 'ratified_decision',
    });
    const claim = await acquireKnowledgeJobLease({ projectId: projectA, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.ok(claim.ok);

    // Project B claiming project A's job: the fenced write cannot even find it.
    const stolen = await recordCapsuleIdentity(pool as never, {
      ...identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 1 }),
      projectId: projectB,
    });
    assert.equal(stolen.ok, false);
    assert.ok(!stolen.ok);
    assert.equal(stolen.error, 'job_not_found', 'a job in another project must not be readable');

    const none = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectB],
    );
    assert.equal(none.rows[0].n, 0);

    // Even bypassing the adapter entirely, the DATABASE refuses the row.
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_capsule_identity (
           project_id, job_id, operation_id, capsule_id, capsule_digest, source_digest,
           schema_version, capsule_contract_version, lease_id, attempt, lease_epoch, generation
         ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, 1, 1, 1)`,
        [projectB, jobId, capsule.operationIdempotencyKey, capsule.capsuleId, capsule.capsuleDigest,
          capsule.source.contentDigest, K2_SEMANTIC_CAPSULE_CONTRACT_VERSION, 'k2-worker-a'],
      ),
      (err: { code?: string }) => err.code === '23503',
      'the composite foreign key must reject a cross-project job reference',
    );

    // A project-scoped read of another project's operation is absent, not a leak.
    const crossRead = await readExpectedCapsule(pool as never, {
      projectId: projectB, jobId, operationIdempotencyKey: capsule.operationIdempotencyKey,
    });
    assert.equal(crossRead, null);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: the durable capsule identity has exactly the agreed columns and no raw sink', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k2f-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K2 containment']);

    // The applied table is EXACTLY the thirteen agreed columns. A fourteenth is
    // refused here rather than discovered later as a durable sink.
    const columns = await observer.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'knowledge_capsule_identity'
        ORDER BY column_name`,
    );
    const names = columns.rows.map((r) => String(r.column_name));
    assert.equal(names.length, 13, `expected exactly 13 columns, got ${names.length}: ${names.join(', ')}`);
    assert.deepEqual(names, [...KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS].sort());

    // No column may name a raw sink, whatever it is called.
    for (const name of names) {
      assert.doesNotMatch(
        name,
        /prompt|transcript|stdout|stderr|body|result|proposal|statement|provider|account|model|credential|secret|token|password|path|payload|capsule_json/i,
        `column ${name} names a forbidden raw sink`,
      );
    }

    const { jobId, capsule } = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, label: 'f', sourceClass: 'accepted_discovery_checkpoint',
    });
    const claim = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.ok(claim.ok);
    const recorded = await recordCapsuleIdentity(pool as never, identityFor(capsule, { leaseId: 'k2-worker-a', attempt: 1 }));
    assert.ok(recorded.ok);

    const row = await observer.query('SELECT * FROM knowledge_capsule_identity WHERE project_id = $1', [projectId]);
    const serialized = JSON.stringify(row.rows[0]);
    assert.equal(serialized.includes('fixture'), false, 'the row must not persist a filename');
    assert.equal(serialized.includes(tmpdir()), false, 'the row must not persist a host path');
    assert.equal(serialized.includes(projectSlug), false, 'the row must not persist a slug it does not own');
    assert.equal(serialized.includes('nous://'), false, 'the row must not persist a pointer');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: the K2 transport service runs end to end on the real persistence', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k2g-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K2 transport']);
    const { jobId, intent, capsule } = await seedJob(observer, pool, {
      projectId, projectSlug, suffix, label: 'g', sourceClass: 'architecture',
    });
    const claim = await acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k2-worker-a' }, { client: pool as never });
    assert.ok(claim.ok);

    // A stub adapter standing in for a genuine harness: it returns the bounded
    // structured result the frozen validator grades. No host is contacted.
    const dispatched: string[] = [];
    const service = createK2TransportService({
      persistence: createK2TransportPersistence(pool as never),
      adapter: {
        async dispatch(request) {
          dispatched.push(request.capsuleId);
          return {
            proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
            capsuleId: request.capsuleId,
            capsuleDigest: request.capsuleDigest,
            jobId: request.jobId,
            projectId: request.projectId,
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
          };
        },
      },
    });

    const request = {
      projectSlug,
      lease: {
        jobId,
        projectId,
        leaseId: 'k2-worker-a',
        attempt: 1,
        leaseExpiresAt: claim.expiresAt,
        state: 'leased' as const,
      },
      hostDispatchIntent: intent,
      binding,
      operationIdempotencyKey: capsule.operationIdempotencyKey,
    };

    const outcome = await service.dispatch(request);
    assert.equal(outcome.status, 'validated', `dispatch failed: ${JSON.stringify(outcome)}`);
    assert.ok(outcome.status === 'validated');
    assert.equal(outcome.replayed, false, 'the first dispatch is not a replay');
    assert.equal(outcome.capsuleId, capsule.capsuleId);
    assert.equal(dispatched.length, 1);

    // The identity the transport recorded is durable and is the one dispatched.
    const persisted = await observer.query(
      'SELECT capsule_id, lease_id, attempt FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(persisted.rows.length, 1);
    assert.equal(persisted.rows[0].capsule_id, capsule.capsuleId);

    // --- an exact re-dispatch is a replay, not a second identity --------
    const replay = await service.dispatch(request);
    assert.equal(replay.status, 'validated', `replay failed: ${JSON.stringify(replay)}`);
    assert.ok(replay.status === 'validated');
    assert.equal(replay.replayed, true, 'an exact re-dispatch must report replayed');
    const stillOne = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_capsule_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(stillOne.rows[0].n, 1);

    // --- a separately delivered result is graded against the SAME capsule
    // This is the `submit_result` path: it contacts no host and needs no
    // adapter, yet it must still resolve to the capsule that was dispatched.
    const deliveredPayload = {
      proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
      capsuleId: capsule.capsuleId,
      capsuleDigest: capsule.capsuleDigest,
      jobId,
      projectId,
      evidenceId: capsule.source.evidenceId,
      sourceDigest: capsule.source.contentDigest,
      proposals: [{
        proposalId: 'proposal-2',
        knowledgeKind: 'constraint',
        deltaClass: 'stated',
        statement: 'Capsule identity is durable before the host is contacted.',
        dependencies: ['dep-1'],
        governingDecisionIds: ['decision-1'],
      }],
    };
    const delivered = await service.validateDeliveredResult({ ...request, result: deliveredPayload });
    assert.equal(delivered.status, 'validated', `delivery failed: ${JSON.stringify(delivered)}`);

    // --- a result addressed to a DIFFERENT capsule is refused -----------
    const misaddressed = await service.validateDeliveredResult({
      ...request,
      result: { ...deliveredPayload, capsuleDigest: 'f'.repeat(64) },
    });
    assert.equal(misaddressed.status, 'rejected');
    assert.ok(misaddressed.status === 'rejected');
    assert.equal(misaddressed.reason, 'result_capsule_mismatch');

    // --- a result for an operation that was never dispatched is refused --
    // The durable read is what makes this answerable at all: with no recorded
    // identity there is nothing to grade against, so it fails closed.
    const undispatched = await service.validateDeliveredResult({
      ...request,
      operationIdempotencyKey: 'k2-op-never-dispatched',
      result: deliveredPayload,
    });
    assert.equal(undispatched.status, 'rejected');
    assert.ok(undispatched.status === 'rejected');
    assert.equal(undispatched.reason, 'capsule_not_dispatched');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k2-${suffix}`), { recursive: true, force: true });
  }
});

test('the fenced write states its parameter types explicitly', () => {
  // In an INSERT ... SELECT the placeholders are not inferred from the target
  // columns, so the uuid and integer parameters must say what they are. This is
  // asserted on the source because it is a property of the STATEMENT: a green
  // round trip cannot distinguish a well-typed plan from one the server merely
  // resolved in our favour today.
  const source = readFileSync(new URL('../capsule-persistence.ts', import.meta.url), 'utf8');
  const sql = source.slice(source.indexOf('const FENCED_WRITE_SQL'), source.indexOf('Explain a fenced write'));
  // The project id is a uuid column; an uncast text comparison is the one that
  // would silently match nothing rather than fail loudly.
  assert.match(sql, /\$1::uuid/);
  assert.match(sql, /j\.project_id = \$1::uuid/);
  // The attempt is the integer that drives the strict-advance fence.
  assert.match(sql, /\$9::int/);
  // No placeholder in the fenced write may be left bare.
  const bare = sql.match(/\$\d+(?!::)/g) ?? [];
  assert.deepEqual(bare, [], `every parameter must carry a cast; bare: ${bare.join(', ')}`);
});

test('the capsule persistence contract is versioned and its column list is frozen', () => {
  assert.equal(KNOWLEDGE_CAPSULE_PERSISTENCE_CONTRACT, 'knowledge_capsule_persistence/v1');
  assert.equal(KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS.length, 13);
  // Named explicitly so widening the durable surface is a deliberate edit here.
  assert.deepEqual([...KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS].sort(), [
    'attempt', 'capsule_contract_version', 'capsule_digest', 'capsule_id',
    'generation', 'job_id', 'lease_epoch', 'lease_id', 'operation_id',
    'project_id', 'recorded_at', 'schema_version', 'source_digest',
  ]);
});
