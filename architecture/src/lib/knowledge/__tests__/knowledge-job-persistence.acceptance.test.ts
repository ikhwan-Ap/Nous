/**
 * K1 durable job/cursor/lease — guarded isolated PostgreSQL acceptance.
 *
 * The pure suite proves the fencing RULES. This suite proves the SQL enforces
 * them against real concurrency, real constraints, and a real database clock:
 *
 *   * ineligible input creates no row and no dispatch;
 *   * an exact retry is idempotent on the derived identity;
 *   * changed evidence bytes create a NEW job rather than reusing the old one;
 *   * two concurrent claims on one job elect exactly ONE winner;
 *   * an expired lease is takeable and the takeover fences the dead holder out;
 *   * a stale lease cannot complete;
 *   * cross-project access is refused structurally, by the database;
 *   * the cursor survives restart;
 *   * nothing durable carries a body, prompt, transcript, or path.
 *
 * Ceiling: job identity, lease, and cursor persistence only. No model, harness,
 * provider, or prompt is selected or spawned anywhere in this lane.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import { deriveKnowledgeJobIdentity } from '../contracts.js';
import type { AcceptedEvidenceMetadata } from '../eligibility.js';
import {
  acquireKnowledgeJobLease,
  completeKnowledgeJob,
  enqueueKnowledgeJob,
  readKnowledgeJobCursor,
} from '../worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'k1-fixture-producer' },
    proposer: { actorId: 'k1-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k1-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k1-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
  };
}

function bindingContext() {
  return {
    anchorSelectedDigest: digestOf(Buffer.from('k1-anchor-selection', 'utf8')),
    dependencyFingerprint: digestOf(Buffer.from('k1-dependency-fingerprint', 'utf8')),
    inspectorVersion: 'inspector-1.0.0',
    runnerVersion: 'runner-1.0.0',
    contractVersion: 'evidence-contract-1',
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
        // Containment is graded against the project IDENTITY, not the slug:
        // `ownedProjectPath` requires projects/<projectId>/runtime/evidence/...
        path: `projects/${projectId}/runtime/evidence/fixture.md`,
        containmentVerified: true,
        symlinkOrReparse: false,
      },
    },
  };
}

/**
 * Promote one real artifact + evidence binding, exactly as production does, and
 * return the accepted metadata K1 consumes. Building the fixture through the
 * real promoter matters: the composite FK on knowledge_jobs points at
 * evidence_bindings, so a hand-inserted binding would not prove the join.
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
  const nousRoot = join(tmpdir(), `nous-k1-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k1-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k1-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k1-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k1-op-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    // The artifact class must BE the eligible K1 source class: the recheck
    // compares stored metadata.artifactClass against the accepted sourceClass.
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k1-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k1-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: bindingContext(),
      authority: authority(opts.projectId, `k1-claim-${opts.label}-${opts.suffix}`),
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

test('real PostgreSQL: eligible evidence enqueues one durable job; an exact retry is inert and changed bytes create a new job', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k1a-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-k1-${suffix}`);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K1 acceptance']);

    const bytesA = Buffer.from(`k1-architecture-source-a-${suffix}\n`, 'utf8');
    const artifactA = await promoteEvidence(pool, {
      projectId, projectSlug, suffix, label: 'a', bytes: bytesA, sourceClass: 'architecture',
    });
    const bindingA = await bindingIdFor(observer, projectId, artifactA.artifactId);

    const metadataA: AcceptedEvidenceMetadata = {
      projectId,
      evidenceId: bindingA,
      contentDigest: artifactA.digest,
      sizeBytes: artifactA.sizeBytes,
      sourceClass: 'architecture',
      schemaVersion: 1,
    };

    // --- enqueue -------------------------------------------------------
    const first = await enqueueKnowledgeJob({ metadata: metadataA }, { client: pool as never });
    assert.equal(first.ok, true, `enqueue failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.status, 'enqueued');

    // Identity is the frozen derivation, not a value the worker invented.
    const derived = deriveKnowledgeJobIdentity({
      projectId, evidenceId: bindingA, contentDigest: artifactA.digest,
      sizeBytes: artifactA.sizeBytes, sourceClass: 'architecture', schemaVersion: 1,
    });
    assert.ok(derived.ok);
    assert.equal(first.row.jobId, derived.value.jobId);

    const stored = await observer.query(
      `SELECT job_id, project_id, evidence_id, content_digest, size_bytes, source_class,
              schema_version, state, generation, lease_holder_id, lease_epoch, attempts
         FROM knowledge_jobs WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].job_id, derived.value.jobId);
    assert.equal(stored.rows[0].evidence_id, bindingA);
    assert.equal(stored.rows[0].state, 'pending');
    assert.equal(stored.rows[0].lease_holder_id, null);
    assert.equal(Number(stored.rows[0].lease_epoch), 0);
    assert.equal(Number(stored.rows[0].generation), 1);

    // The durable row is typed metadata only — no body, path, or prompt.
    const serialized = JSON.stringify(stored.rows[0]);
    assert.equal(serialized.includes('fixture'), false, 'job row must not persist a filename');
    assert.equal(serialized.includes(bytesA.toString('utf8').trim()), false, 'job row must not persist a body');
    assert.equal(serialized.includes(nousRoot), false, 'job row must not persist a host path');

    // --- exact retry is idempotent -------------------------------------
    const retry = await enqueueKnowledgeJob({ metadata: metadataA }, { client: pool as never });
    assert.ok(retry.ok);
    assert.equal(retry.status, 'deduped', 'an exact retry must not create a second row');
    assert.equal(retry.row.jobId, first.row.jobId);
    const afterRetry = await observer.query('SELECT count(*)::int AS n FROM knowledge_jobs WHERE project_id = $1', [projectId]);
    assert.equal(afterRetry.rows[0].n, 1);

    // --- changed evidence creates a NEW job -----------------------------
    const bytesB = Buffer.from(`k1-architecture-source-b-${suffix}-changed\n`, 'utf8');
    const artifactB = await promoteEvidence(pool, {
      projectId, projectSlug, suffix, label: 'b', bytes: bytesB, sourceClass: 'architecture',
    });
    const bindingB = await bindingIdFor(observer, projectId, artifactB.artifactId);
    const changed = await enqueueKnowledgeJob({
      metadata: {
        projectId, evidenceId: bindingB, contentDigest: artifactB.digest,
        sizeBytes: artifactB.sizeBytes, sourceClass: 'architecture', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.ok(changed.ok);
    assert.equal(changed.status, 'enqueued');
    assert.notEqual(changed.row.jobId, first.row.jobId, 'changed evidence must not reuse the old job identity');
    const afterChange = await observer.query('SELECT count(*)::int AS n FROM knowledge_jobs WHERE project_id = $1', [projectId]);
    assert.equal(afterChange.rows[0].n, 2);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k1-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: an ineligible source creates no row and no dispatch', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k1b-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K1 ineligible']);

    const bytes = Buffer.from(`k1-ineligible-${suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(pool, {
      projectId, projectSlug, suffix, label: 'inel', bytes, sourceClass: 'architecture',
    });
    const binding = await bindingIdFor(observer, projectId, artifact.artifactId);

    // 1. A binding that does not exist at all: unavailable, so no row.
    const absent = await enqueueKnowledgeJob({
      metadata: {
        projectId, evidenceId: `evb_${'0'.repeat(32)}`, contentDigest: artifact.digest,
        sizeBytes: artifact.sizeBytes, sourceClass: 'architecture', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.equal(absent.ok, false);
    assert.ok(!absent.ok);
    assert.equal(absent.status, 'ineligible');
    assert.equal(absent.hostDispatchIntent, null);

    // 2. A real binding whose declared digest no longer matches: mismatch.
    const wrongDigest = await enqueueKnowledgeJob({
      metadata: {
        projectId, evidenceId: binding, contentDigest: 'f'.repeat(64),
        sizeBytes: artifact.sizeBytes, sourceClass: 'architecture', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.equal(wrongDigest.ok, false);
    assert.ok(!wrongDigest.ok);
    assert.equal(wrongDigest.status, 'ineligible');
    assert.equal(wrongDigest.hostDispatchIntent, null);

    // 3. A real binding whose stored class is not the declared eligible class.
    const wrongClass = await enqueueKnowledgeJob({
      metadata: {
        projectId, evidenceId: binding, contentDigest: artifact.digest,
        sizeBytes: artifact.sizeBytes, sourceClass: 'ratified_decision', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.equal(wrongClass.ok, false);
    assert.ok(!wrongClass.ok);
    assert.equal(wrongClass.status, 'ineligible');

    // The load-bearing assertion: NOTHING durable was created by any of them.
    const rows = await observer.query('SELECT count(*)::int AS n FROM knowledge_jobs WHERE project_id = $1', [projectId]);
    assert.equal(rows.rows[0].n, 0, 'ineligible input must create no durable row');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k1-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: two concurrent claims elect one winner, expiry allows takeover, and a stale lease cannot complete', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k1c-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K1 lease']);

    const bytes = Buffer.from(`k1-lease-source-${suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(pool, {
      projectId, projectSlug, suffix, label: 'lease', bytes, sourceClass: 'prd_requirement',
    });
    const binding = await bindingIdFor(observer, projectId, artifact.artifactId);
    const enqueued = await enqueueKnowledgeJob({
      metadata: {
        projectId, evidenceId: binding, contentDigest: artifact.digest,
        sizeBytes: artifact.sizeBytes, sourceClass: 'prd_requirement', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.ok(enqueued.ok);
    const jobId = enqueued.row.jobId;

    // --- one winner under real concurrency -----------------------------
    const [claimA, claimB] = await Promise.all([
      acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k1-worker-a', ttlMs: 300_000 }, { client: pool as never }),
      acquireKnowledgeJobLease({ projectId, jobId, holderId: 'k1-worker-b', ttlMs: 300_000 }, { client: pool as never }),
    ]);
    const winners = [claimA, claimB].filter((r) => r.ok);
    const losers = [claimA, claimB].filter((r) => !r.ok);
    assert.equal(winners.length, 1, `exactly one winner required, got ${JSON.stringify([claimA, claimB])}`);
    assert.equal(losers.length, 1);
    const winner = winners[0];
    assert.ok(winner.ok);
    assert.equal(winner.leaseEpoch, 1, 'the first acquisition bumps the epoch to 1');

    const leasedRow = await observer.query(
      'SELECT state, lease_holder_id, lease_epoch, attempts FROM knowledge_jobs WHERE job_id = $1',
      [jobId],
    );
    assert.equal(leasedRow.rows[0].state, 'leased');
    assert.equal(leasedRow.rows[0].lease_holder_id, winner.holderId);
    assert.equal(Number(leasedRow.rows[0].attempts), 1, 'exactly one attempt was consumed');

    // --- cross-project is refused --------------------------------------
    const otherProject = randomUUID();
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [otherProject, `k1x-${suffix}`, 'K1 other']);
    const crossClaim = await acquireKnowledgeJobLease(
      { projectId: otherProject, jobId, holderId: 'k1-worker-c', ttlMs: 300_000 },
      { client: pool as never },
    );
    assert.equal(crossClaim.ok, false);
    assert.ok(!crossClaim.ok);
    assert.equal(crossClaim.error, 'job_not_found', 'a job in another project must not be readable');

    // --- expiry allows takeover, and it fences the dead holder out ------
    // Force expiry through the DATABASE clock rather than sleeping.
    await observer.query(
      "UPDATE knowledge_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE job_id = $1",
      [jobId],
    );
    const takeover = await acquireKnowledgeJobLease(
      { projectId, jobId, holderId: 'k1-worker-d', ttlMs: 300_000 },
      { client: pool as never },
    );
    assert.equal(takeover.ok, true, `expired lease must be takeable: ${JSON.stringify(takeover)}`);
    assert.ok(takeover.ok);
    assert.equal(takeover.leaseEpoch, 2, 'takeover must bump the epoch past the dead holder');

    // --- a stale lease cannot complete ---------------------------------
    const staleCompletion = await completeKnowledgeJob(
      { projectId, jobId, holderId: winner.holderId, leaseEpoch: winner.leaseEpoch, outcome: 'completed' },
      { client: pool as never },
    );
    assert.equal(staleCompletion.ok, false, 'the evicted holder must not be able to complete');
    assert.ok(!staleCompletion.ok);
    assert.equal(staleCompletion.error, 'lease_stale');

    const stillLeased = await observer.query('SELECT state FROM knowledge_jobs WHERE job_id = $1', [jobId]);
    assert.equal(stillLeased.rows[0].state, 'leased', 'a stale completion must not have closed the job');

    // --- a cross-project completion at the RIGHT epoch is still refused --
    const crossComplete = await completeKnowledgeJob(
      { projectId: otherProject, jobId, holderId: takeover.holderId, leaseEpoch: takeover.leaseEpoch, outcome: 'completed' },
      { client: pool as never },
    );
    assert.equal(crossComplete.ok, false);
    assert.ok(!crossComplete.ok);
    assert.equal(crossComplete.error, 'job_not_found');

    // --- the current holder completes, and the cursor advances atomically
    const done = await completeKnowledgeJob(
      { projectId, jobId, holderId: takeover.holderId, leaseEpoch: takeover.leaseEpoch, outcome: 'completed' },
      { client: pool as never },
    );
    assert.equal(done.ok, true, `current holder must complete: ${JSON.stringify(done)}`);

    const closed = await observer.query(
      'SELECT state, lease_holder_id, lease_expires_at FROM knowledge_jobs WHERE job_id = $1',
      [jobId],
    );
    assert.equal(closed.rows[0].state, 'completed');
    assert.equal(closed.rows[0].lease_holder_id, null);
    assert.equal(closed.rows[0].lease_expires_at, null);

    // A terminal job is never re-leased.
    const afterTerminal = await acquireKnowledgeJobLease(
      { projectId, jobId, holderId: 'k1-worker-e', ttlMs: 300_000 },
      { client: pool as never },
    );
    assert.equal(afterTerminal.ok, false);
    assert.ok(!afterTerminal.ok);
    assert.equal(afterTerminal.error, 'job_not_claimable');

    // --- durable cursor survives restart -------------------------------
    // A NEW pool is a new connection: nothing in process memory carries the
    // position, so a readable cursor here is durable state, not a cache.
    const restartPool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const cursor = await readKnowledgeJobCursor(projectId, { client: restartPool as never });
      assert.equal(cursor.ok, true);
      assert.ok(cursor.ok);
      assert.equal(cursor.lastJobId, jobId, 'the cursor must survive a restart');
      assert.equal(cursor.processedCount, 1);
    } finally {
      await restartPool.end().catch(() => undefined);
    }

    // A project that has completed nothing bootstraps at zero rather than failing.
    const fresh = await readKnowledgeJobCursor(otherProject, { client: pool as never });
    assert.ok(fresh.ok);
    assert.equal(fresh.lastJobId, null);
    assert.equal(fresh.processedCount, 0);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k1-${suffix}`), { recursive: true, force: true });
  }
});

test('real PostgreSQL: a job can never reference an evidence binding from another project', { skip }, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectA = randomUUID();
  const projectB = randomUUID();
  const slugA = `k1d-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  await observer.connect();
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectA, slugA, 'K1 project A']);
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectB, `k1e-${suffix}`, 'K1 project B']);

    const bytes = Buffer.from(`k1-isolation-${suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(pool, {
      projectId: projectA, projectSlug: slugA, suffix, label: 'iso', bytes, sourceClass: 'schema_api_contract',
    });
    const bindingA = await bindingIdFor(observer, projectA, artifact.artifactId);

    // Project B claiming project A's binding: the recheck refuses it, so no row.
    const stolen = await enqueueKnowledgeJob({
      metadata: {
        projectId: projectB, evidenceId: bindingA, contentDigest: artifact.digest,
        sizeBytes: artifact.sizeBytes, sourceClass: 'schema_api_contract', schemaVersion: 1,
      },
    }, { client: pool as never });
    assert.equal(stolen.ok, false);
    assert.ok(!stolen.ok);
    assert.equal(stolen.status, 'ineligible');
    const none = await observer.query('SELECT count(*)::int AS n FROM knowledge_jobs WHERE project_id = $1', [projectB]);
    assert.equal(none.rows[0].n, 0);

    // Even bypassing the worker entirely, the DATABASE refuses the row: the
    // composite FK makes cross-project reference structurally impossible.
    const derived = deriveKnowledgeJobIdentity({
      projectId: projectB, evidenceId: bindingA, contentDigest: artifact.digest,
      sizeBytes: artifact.sizeBytes, sourceClass: 'schema_api_contract', schemaVersion: 1,
    });
    assert.ok(derived.ok);
    await assert.rejects(
      () => observer.query(
        `INSERT INTO knowledge_jobs (job_id, project_id, evidence_id, content_digest, size_bytes, source_class, schema_version)
         VALUES ($1, $2, $3, $4, $5, $6, 1)`,
        [derived.value.jobId, projectB, bindingA, artifact.digest, artifact.sizeBytes, 'schema_api_contract'],
      ),
      (err: { code?: string }) => err.code === '23503',
      'the composite foreign key must reject a cross-project evidence reference',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(join(tmpdir(), `nous-k1-${suffix}`), { recursive: true, force: true });
  }
});
