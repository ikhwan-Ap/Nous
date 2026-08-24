/**
 * K1 eligible-event PRODUCTION SEAM — guarded isolated PostgreSQL acceptance.
 *
 * The pure suites prove the rules with injected clients. They cannot prove the
 * two claims that only a real database can settle:
 *
 *   1. ATOMICITY. The eligible event is appended on the promoter's OPEN
 *      transaction, so admission and announcement commit together or neither
 *      does. A fake client has no transaction, so a mock can only ever assert
 *      call order — never that a ROLLBACK actually erased both.
 *   2. THE ANTI-JOIN. The consumer derives pending work by NOT EXISTS against
 *      knowledge_jobs instead of advancing a cursor. Whether that really
 *      recovers a late commit, really excludes poison, and really contains
 *      cross-project rows is a property of the SQL and the composite FK.
 *
 * What is proven here end to end:
 *   * promotion + eligible event commit in ONE transaction;
 *   * a rolled-back promotion leaves neither admission nor event;
 *   * an exact retry is idempotent at the unique index (one event, one job);
 *   * a correction / new §7 binding creates DISTINCT eligible work;
 *   * a GENUINE id inversion — a lower id held uncommitted while a higher id
 *     commits and is consumed — loses no work;
 *   * cross-project events are contained, structurally as well as in code;
 *   * residual poison is durably quarantined, so a full batch window of poison
 *     does not starve a valid event that arrives later;
 *   * a transient enqueue failure leaves the event retryable and unquarantined.
 *
 * Ceiling: eligibility announcement and durable job creation only. Nothing here
 * selects or spawns a model, harness, provider, or prompt, and no assertion
 * depends on one. Lease/completion/cursor mechanics belong to the sibling
 * knowledge-job-persistence suite and are deliberately not re-proven here.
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
import { KNOWLEDGE_ELIGIBLE_EVENT_TYPE, KNOWLEDGE_ELIGIBLE_EVENT_VERSION } from '../eligible-event.js';
import { projectPendingKnowledgeEligibility } from '../eligible-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'k1e-fixture-producer' },
    proposer: { actorId: 'k1e-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k1e-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k1e-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
  };
}

function bindingContext() {
  return {
    anchorSelectedDigest: digestOf(Buffer.from('k1e-anchor-selection', 'utf8')),
    dependencyFingerprint: digestOf(Buffer.from('k1e-dependency-fingerprint', 'utf8')),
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
        path: `projects/${projectId}/runtime/evidence/fixture.md`,
        containmentVerified: true,
        symlinkOrReparse: false,
      },
    },
  };
}

type PromoteOpts = {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  bytes: Buffer;
  sourceClass: string;
  /** Reuse a claim/criterion to make the next promotion a SUPERSESSION. */
  claimKey?: string;
  correctsArtifactId?: string;
  /** Reuse a pointer so the promotion RETIRES the predecessor at that pointer —
   *  a corrects edge is admitted only when this registration supersedes exactly
   *  the artifact it names. */
  pointerKey?: string;
  pool?: pg.Pool;
};

/**
 * Promote one real artifact + evidence binding exactly as production does.
 *
 * Building fixtures through the real promoter is what makes this suite mean
 * anything: the eligible event is emitted from inside that transaction, so a
 * hand-inserted binding would bypass the very seam under test.
 */
async function promoteEvidence(pool: pg.Pool, opts: PromoteOpts): Promise<{
  artifactId: string; digest: string; sizeBytes: number; ok: boolean; error?: string;
}> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-k1e-${opts.suffix}`);
  const relativePath = `evidence/${opts.pointerKey ?? opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k1e-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k1e-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const claimKey = opts.claimKey ?? `${opts.label}-${opts.suffix}`;
  const artifactId = `k1e-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k1e-op-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    ...(opts.correctsArtifactId
      ? { correction: { correctsArtifactId: opts.correctsArtifactId, correctionReason: 'defective_content' as const } }
      : {}),
    evidenceBinding: {
      claimId: `k1e-claim-${claimKey}`,
      criterionId: `k1e-criterion-${claimKey}`,
      proofRole: 'execution_proof',
      context: bindingContext(),
      authority: authority(opts.projectId, `k1e-claim-${claimKey}`),
      ingestion: intake,
      sanitizerReceipt: sanitizer.receipt,
    },
  };
  const promoted = await promoteVerifiedArtifact(input, (opts.pool ?? pool) as any);
  return {
    artifactId,
    digest,
    sizeBytes: opts.bytes.byteLength,
    ok: promoted.ok,
    error: promoted.ok ? undefined : (promoted as { error: string }).error,
  };
}

async function bindingIdFor(observer: pg.Client, projectId: string, artifactId: string): Promise<string> {
  const res = await observer.query(
    'SELECT id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
    [projectId, artifactId],
  );
  assert.equal(res.rows.length, 1);
  return String(res.rows[0].id);
}

async function eligibleEvents(observer: pg.Client, projectId: string): Promise<any[]> {
  const res = await observer.query(
    `SELECT id, idempotency_key, event_type, event_class, source, trust_level,
            subject_type, subject_id, payload
       FROM nous_events
      WHERE project_id = $1 AND event_type = $2
      ORDER BY id`,
    [projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE],
  );
  return res.rows;
}

const countJobs = async (observer: pg.Client, projectId: string): Promise<number> => {
  const r = await observer.query('SELECT count(*)::int AS n FROM knowledge_jobs WHERE project_id = $1', [projectId]);
  return r.rows[0].n;
};

async function setup(prefix: string): Promise<{
  suffix: string; projectId: string; projectSlug: string;
  observer: pg.Client; pool: pg.Pool; cleanup: () => Promise<void>;
}> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `${prefix}-${suffix}`;
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await observer.connect();
  await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, 'K1 eligible acceptance']);
  return {
    suffix, projectId, projectSlug, observer, pool,
    cleanup: async () => {
      await pool.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      rmSync(join(tmpdir(), `nous-k1e-${suffix}`), { recursive: true, force: true });
    },
  };
}

// --- 1. atomicity: promotion and eligible event commit together -------------

test('real PostgreSQL: promotion and the eligible event commit in one transaction', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ea');
  try {
    const bytes = Buffer.from(`k1e-architecture-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'atomic', bytes, sourceClass: 'architecture',
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    const events = await eligibleEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 1, 'exactly one eligible event must be committed');
    const event = events[0];
    assert.equal(event.event_type, KNOWLEDGE_ELIGIBLE_EVENT_TYPE);
    // Unprefixed by design: a `lifecycle:` type unknown to the projector would
    // roll back and permanently stall the projection lane.
    assert.equal(String(event.event_type).startsWith('lifecycle:'), false);
    assert.equal(event.subject_type, 'evidence_binding');
    assert.equal(event.subject_id, binding);
    assert.equal(event.trust_level, 'canonical');

    // The payload is exactly the bounded key set — no path, body, or prompt.
    assert.deepEqual(Object.keys(event.payload).sort(), [
      'contentDigest', 'eventVersion', 'evidenceBindingId', 'schemaVersion', 'sizeBytes', 'sourceClass',
    ]);
    assert.equal(event.payload.eventVersion, KNOWLEDGE_ELIGIBLE_EVENT_VERSION);
    assert.equal(event.payload.evidenceBindingId, binding);
    assert.equal(event.payload.contentDigest, artifact.digest);
    assert.equal(event.payload.sizeBytes, artifact.sizeBytes);

    const serialized = JSON.stringify(event);
    assert.equal(serialized.includes('nous://'), false, 'no pointer may reach the event');
    assert.equal(serialized.includes(bytes.toString('utf8').trim()), false, 'no body may reach the event');
    assert.equal(serialized.includes(tmpdir()), false, 'no host path may reach the event');

    // And the consumer turns it into exactly one durable job.
    const run = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(run.ok, true, `lane failed: ${JSON.stringify(run)}`);
    assert.ok(run.ok);
    assert.equal(run.workUnits, 1);
    assert.equal(run.quarantined, 0);
    assert.equal(run.status, 'ok');

    const derived = deriveKnowledgeJobIdentity({
      projectId: ctx.projectId, evidenceId: binding, contentDigest: artifact.digest,
      sizeBytes: artifact.sizeBytes, sourceClass: 'architecture', schemaVersion: 1,
    });
    assert.ok(derived.ok);
    const jobs = await ctx.observer.query('SELECT job_id, evidence_id, state FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId]);
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].job_id, derived.value.jobId);
    assert.equal(jobs.rows[0].evidence_id, binding);
    assert.equal(jobs.rows[0].state, 'pending');
  } finally {
    await ctx.cleanup();
  }
});

// --- 2. rollback leaves neither admission nor event ------------------------

test('real PostgreSQL: a rolled-back promotion leaves neither binding nor eligible event', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1eb');
  try {
    const bytes = Buffer.from(`k1e-rollback-${ctx.suffix}\n`, 'utf8');
    // A promotion whose declared project identity does not match the registered
    // slug throws INSIDE the transaction, after the append would have run.
    const doomed = await promoteEvidence(ctx.pool, {
      projectId: randomUUID(), // not the registered project for this slug
      projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'rollback', bytes, sourceClass: 'architecture',
    });
    assert.equal(doomed.ok, false, 'the mismatched promotion must fail');

    // Neither side of the seam may survive: no binding, no event, no job.
    const bindings = await ctx.observer.query(
      'SELECT count(*)::int AS n FROM evidence_bindings WHERE artifact_id = $1', [doomed.artifactId],
    );
    assert.equal(bindings.rows[0].n, 0, 'rollback must leave no admission');

    const orphanEvents = await ctx.observer.query(
      `SELECT count(*)::int AS n FROM nous_events
        WHERE event_type = $1 AND payload->>'contentDigest' = $2`,
      [KNOWLEDGE_ELIGIBLE_EVENT_TYPE, doomed.digest],
    );
    assert.equal(orphanEvents.rows[0].n, 0, 'rollback must leave no announcement');
    assert.equal(await countJobs(ctx.observer, ctx.projectId), 0);
  } finally {
    await ctx.cleanup();
  }
});

// --- 3. exact retry is idempotent -----------------------------------------

test('real PostgreSQL: an exact promotion retry yields one event and one job', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ec');
  try {
    const bytes = Buffer.from(`k1e-retry-${ctx.suffix}\n`, 'utf8');
    const opts = {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'retry', bytes, sourceClass: 'prd_requirement' as const,
    };
    const first = await promoteEvidence(ctx.pool, opts);
    assert.equal(first.ok, true, `promotion failed: ${first.error}`);
    // Byte-identical rerun: same operation key, same identity, same everything.
    const again = await promoteEvidence(ctx.pool, opts);
    assert.equal(again.ok, true, `retry failed: ${again.error}`);

    const events = await eligibleEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 1, 'an exact retry must not append a second event');

    // Two consumer passes must likewise converge on ONE job.
    for (const pass of [1, 2]) {
      const run = await projectPendingKnowledgeEligibility(
        { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
        { client: ctx.pool as never },
      );
      assert.equal(run.ok, true, `pass ${pass} failed: ${JSON.stringify(run)}`);
      assert.ok(run.ok);
      assert.equal(run.quarantined, 0, `pass ${pass} must quarantine nothing`);
      // Pass 2 sees no pending work at all: the anti-join hides the served event.
      assert.equal(run.workUnits, pass === 1 ? 1 : 0, `pass ${pass} work units`);
    }
    assert.equal(await countJobs(ctx.observer, ctx.projectId), 1);
  } finally {
    await ctx.cleanup();
  }
});

// --- 4. correction / new binding version creates distinct eligible work ----

test('real PostgreSQL: a correction creates a DISTINCT eligible event and a distinct job', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ed');
  try {
    // Same claim/criterion/role, so the second promotion SUPERSEDES the first
    // and produces a new §7 binding version rather than a second parallel one.
    const claimKey = `corr-${ctx.suffix}`;
    // One pointer identity across both versions: the corrects edge is admitted
    // only when this registration retires exactly the predecessor it names.
    const pointerKey = `corr-shared-${ctx.suffix}`;
    const bytesV1 = Buffer.from(`k1e-correction-v1-${ctx.suffix}\n`, 'utf8');
    const v1 = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'corr1', bytes: bytesV1, sourceClass: 'ratified_decision', claimKey, pointerKey,
    });
    assert.equal(v1.ok, true, `v1 failed: ${v1.error}`);
    const bindingV1 = await bindingIdFor(ctx.observer, ctx.projectId, v1.artifactId);

    const bytesV2 = Buffer.from(`k1e-correction-v2-${ctx.suffix}-corrected\n`, 'utf8');
    const v2 = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'corr2', bytes: bytesV2, sourceClass: 'ratified_decision', claimKey, pointerKey,
      correctsArtifactId: v1.artifactId,
    });
    assert.equal(v2.ok, true, `v2 failed: ${v2.error}`);
    const bindingV2 = await bindingIdFor(ctx.observer, ctx.projectId, v2.artifactId);
    assert.notEqual(bindingV2, bindingV1, 'a correction must create a new binding version');

    // The predecessor was superseded; the corrected version is current.
    const states = await ctx.observer.query(
      'SELECT id, lifecycle_state, corrects_binding_id FROM evidence_bindings WHERE project_id = $1 ORDER BY created_at',
      [ctx.projectId],
    );
    const byId = new Map(states.rows.map((r) => [String(r.id), r]));
    assert.equal(byId.get(bindingV1)?.lifecycle_state, 'superseded');
    assert.equal(byId.get(bindingV2)?.lifecycle_state, 'current');
    assert.equal(byId.get(bindingV2)?.corrects_binding_id, bindingV1);

    // TWO distinct eligible events — the correction is reachable, not deduped.
    const events = await eligibleEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 2, 'a correction must emit its own eligible event');
    assert.notEqual(events[0].idempotency_key, events[1].idempotency_key);
    assert.deepEqual(
      events.map((e) => e.payload.evidenceBindingId).sort(),
      [bindingV1, bindingV2].sort(),
    );

    // The lane enqueues the CURRENT version and refuses the superseded one, so
    // one event becomes work and the other is a bounded, settled skip.
    const run = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(run.ok, true, `lane failed: ${JSON.stringify(run)}`);
    assert.ok(run.ok);
    assert.equal(run.workUnits, 1, 'only the current binding is enqueueable');
    assert.equal(run.quarantined, 1, 'the superseded binding is a settled refusal');
    assert.equal(run.status, 'degraded');

    const jobs = await ctx.observer.query('SELECT evidence_id FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId]);
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].evidence_id, bindingV2, 'the corrected version is the work that got queued');
  } finally {
    await ctx.cleanup();
  }
});

// --- 5. anti-join recovers a LATE commit: no cursor gap --------------------

test('real PostgreSQL: a genuine id inversion loses no work (held low id commits last)', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ee');
  // A dedicated connection whose transaction stays OPEN across the first worker
  // pass. This is the whole point: the low id must be allocated and still
  // uncommitted while a higher id commits and is consumed.
  const held = new pg.Client({ connectionString: databaseUrl });
  await held.connect();
  try {
    // Two real promotions first, so both bindings exist and are admissible.
    const bytesLow = Buffer.from(`k1e-inv-low-${ctx.suffix}\n`, 'utf8');
    const low = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'invlow', bytes: bytesLow, sourceClass: 'architecture',
    });
    assert.equal(low.ok, true, `low promotion failed: ${low.error}`);
    const lowBinding = await bindingIdFor(ctx.observer, ctx.projectId, low.artifactId);

    const bytesHigh = Buffer.from(`k1e-inv-high-${ctx.suffix}\n`, 'utf8');
    const high = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'invhigh', bytes: bytesHigh, sourceClass: 'architecture',
    });
    assert.equal(high.ok, true, `high promotion failed: ${high.error}`);
    const highBinding = await bindingIdFor(ctx.observer, ctx.projectId, high.artifactId);

    // Clear the promoter-emitted events so this test controls id order exactly.
    await ctx.observer.query(
      'DELETE FROM nous_events WHERE project_id = $1 AND event_type = $2',
      [ctx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE],
    );

    const payloadFor = (binding: string, digest: string, size: number): string => JSON.stringify({
      eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION,
      evidenceBindingId: binding,
      contentDigest: digest,
      sizeBytes: size,
      sourceClass: 'architecture',
      schemaVersion: 1,
    });
    const insertEvent = `INSERT INTO nous_events (idempotency_key, host_event_id, project_id, event_type,
                                                 event_class, source, subject_type, subject_id,
                                                 generation, trust_level, payload)
       VALUES ($1,$1,$2,$3,'INSIGHT_EVENT','nous-worker','evidence_binding',$4,0,'canonical',$5::jsonb)
       RETURNING id`;

    // STEP 1: allocate the LOW id inside a transaction we do not commit.
    await held.query('BEGIN');
    const lowRow = await held.query(insertEvent, [
      `k1e-inv-low-${ctx.suffix}`, ctx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
      lowBinding, payloadFor(lowBinding, low.digest, low.sizeBytes),
    ]);
    const lowId = BigInt(String(lowRow.rows[0].id));

    // STEP 2: a different connection takes a HIGHER id and commits immediately.
    const highRow = await ctx.observer.query(insertEvent, [
      `k1e-inv-high-${ctx.suffix}`, ctx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
      highBinding, payloadFor(highBinding, high.digest, high.sizeBytes),
    ]);
    const highId = BigInt(String(highRow.rows[0].id));
    assert.ok(highId > lowId, `inversion requires highId > lowId, got ${highId} <= ${lowId}`);

    // STEP 3: the worker runs while the LOW id is still uncommitted. It can
    // only see the high one. A cursor lane would advance past highId here and
    // exclude lowId permanently once it committed.
    const firstPass = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(firstPass.ok, true, `first pass failed: ${JSON.stringify(firstPass)}`);
    assert.ok(firstPass.ok);
    assert.equal(firstPass.workUnits, 1, 'only the committed high id is visible');
    const afterFirst = await ctx.observer.query(
      'SELECT evidence_id FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId],
    );
    assert.deepEqual(afterFirst.rows.map((r) => String(r.evidence_id)), [highBinding]);

    // STEP 4: only NOW does the low id commit — after a higher id was consumed.
    await held.query('COMMIT');

    // STEP 5: the second pass must recover it. This is the property the
    // anti-join provides and a cursor cannot: "has no job row" is still true
    // for the low id, so its position relative to the high id is irrelevant.
    const secondPass = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(secondPass.ok, true, `second pass failed: ${JSON.stringify(secondPass)}`);
    assert.ok(secondPass.ok);
    assert.equal(secondPass.workUnits, 1, 'the late-committed LOWER id must be recovered');

    const queued = await ctx.observer.query(
      'SELECT evidence_id FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId],
    );
    assert.deepEqual(
      queued.rows.map((r) => String(r.evidence_id)).sort(),
      [lowBinding, highBinding].sort(),
      'an id inversion must lose no work',
    );

    // Idempotent at rest: another pass adds nothing and quarantines nothing.
    const settled = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.ok(settled.ok);
    assert.equal(settled.workUnits, 0);
    assert.equal(settled.quarantined, 0);
    assert.equal(await countJobs(ctx.observer, ctx.projectId), 2);
  } finally {
    await held.query('ROLLBACK').catch(() => undefined);
    await held.end().catch(() => undefined);
    await ctx.cleanup();
  }
});

// --- 6. cross-project containment ------------------------------------------

test('real PostgreSQL: another project\'s eligible event is contained and never enqueued', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ef');
  const otherId = randomUUID();
  const otherSlug = `k1eg-${ctx.suffix}`;
  try {
    await ctx.observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [otherId, otherSlug, 'K1 other project']);

    const bytes = Buffer.from(`k1e-iso-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'iso', bytes, sourceClass: 'schema_api_contract',
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    // Running the lane scoped to the OTHER project must see nothing: the event
    // belongs to a project this run is not scoped to.
    const foreign = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: otherSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(foreign.ok, true);
    assert.ok(foreign.ok);
    assert.equal(foreign.workUnits, 0, 'a foreign project must derive no work from this event');
    assert.equal(foreign.quarantined, 0);
    assert.equal(await countJobs(ctx.observer, otherId), 0);

    // Even forging an event that CLAIMS the other project cannot create work:
    // the recheck refuses a binding outside the trusted scope.
    await ctx.observer.query(
      `INSERT INTO nous_events (idempotency_key, host_event_id, project_id, event_type, event_class,
                                source, subject_type, subject_id, generation, trust_level, payload)
       VALUES ($1,$1,$2,$3,'INSIGHT_EVENT','nous-worker','evidence_binding',$4,0,'canonical',$5::jsonb)`,
      [
        `k1e-forged-${ctx.suffix}`, otherId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE, binding,
        JSON.stringify({
          eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION,
          evidenceBindingId: binding,
          contentDigest: artifact.digest,
          sizeBytes: artifact.sizeBytes,
          sourceClass: 'schema_api_contract',
          schemaVersion: 1,
        }),
      ],
    );
    const forged = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: otherSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(forged.ok, true, `forged pass failed: ${JSON.stringify(forged)}`);
    assert.ok(forged.ok);
    assert.equal(forged.workUnits, 0, 'a stolen binding must never become work');
    assert.equal(forged.quarantined, 1, 'the forged event is a bounded refusal');
    assert.equal(await countJobs(ctx.observer, otherId), 0);

    // The forged event IS reachable (it names the other project, so the scoped
    // selection returns it) — but it is refused by the durable K1 gate, not by
    // a project-comparison branch. It is therefore recorded as what actually
    // happened: the evidence was not admissible under this scope. There is no
    // `cross_project` reason to record, and the CHECK constraint would reject
    // one, which is why that vocabulary does not exist.
    const forgedReason = await ctx.observer.query(
      'SELECT reason FROM knowledge_eligible_quarantine WHERE project_id = $1', [otherId],
    );
    assert.equal(forgedReason.rows.length, 1);
    assert.equal(forgedReason.rows[0].reason, 'evidence_ineligible');
    await assert.rejects(
      () => ctx.observer.query(
        `INSERT INTO knowledge_eligible_quarantine (event_id, project_id, reason)
         VALUES (987654321, $1::uuid, 'cross_project')`,
        [otherId],
      ),
      (err: { code?: string }) => err.code === '23514',
      'the CHECK must reject vocabulary the lane can never write',
    );

    // And the database refuses it structurally even if code were bypassed.
    const derived = deriveKnowledgeJobIdentity({
      projectId: otherId, evidenceId: binding, contentDigest: artifact.digest,
      sizeBytes: artifact.sizeBytes, sourceClass: 'schema_api_contract', schemaVersion: 1,
    });
    assert.ok(derived.ok);
    await assert.rejects(
      () => ctx.observer.query(
        `INSERT INTO knowledge_jobs (job_id, project_id, evidence_id, content_digest, size_bytes, source_class, schema_version)
         VALUES ($1,$2,$3,$4,$5,$6,1)`,
        [derived.value.jobId, otherId, binding, artifact.digest, artifact.sizeBytes, 'schema_api_contract'],
      ),
      (err: { code?: string }) => err.code === '23503',
      'the composite FK must reject a cross-project evidence reference',
    );
  } finally {
    await ctx.cleanup();
  }
});

// --- 7. poison does not starve valid work ---------------------------------

test('real PostgreSQL: poison events do not starve valid events behind them', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1eh');
  try {
    // Poison written BEFORE the valid event, so it sits earlier in id order and
    // would occupy the batch window on every pass if it were not excluded.
    const poison = [
      { key: 'malformed', payload: { evil: true } },
      { key: 'future', payload: { eventVersion: 'k1_eligible_event/v2', evidenceBindingId: 'x', contentDigest: 'a'.repeat(64), sizeBytes: 1, sourceClass: 'architecture', schemaVersion: 1 } },
      { key: 'baddigest', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'x', contentDigest: 'NOT-A-DIGEST', sizeBytes: 1, sourceClass: 'architecture', schemaVersion: 1 } },
      { key: 'ineligible', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'x', contentDigest: 'b'.repeat(64), sizeBytes: 1, sourceClass: 'greenfield_discovery', schemaVersion: 1 } },
    ];
    for (const p of poison) {
      await ctx.observer.query(
        `INSERT INTO nous_events (idempotency_key, host_event_id, project_id, event_type, event_class,
                                  source, subject_type, subject_id, generation, trust_level, payload)
         VALUES ($1,$1,$2,$3,'INSIGHT_EVENT','nous-worker','evidence_binding','poison',0,'canonical',$4::jsonb)`,
        [`k1e-poison-${p.key}-${ctx.suffix}`, ctx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE, JSON.stringify(p.payload)],
      );
    }

    const bytes = Buffer.from(`k1e-valid-behind-poison-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'behind', bytes, sourceClass: 'architecture',
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    // The valid event lands even with poison ahead of it in id order.
    const run = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(run.ok, true, `lane failed: ${JSON.stringify(run)}`);
    assert.ok(run.ok);
    assert.equal(run.workUnits, 1, 'the valid event must not be starved by poison');

    const jobs = await ctx.observer.query('SELECT evidence_id FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId]);
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].evidence_id, binding);

    // The lane is bounded and fail-closed, never halted: a rerun still works
    // and the permanently-bad events never become jobs.
    const rerun = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(rerun.ok, true);
    assert.ok(rerun.ok);
    assert.equal(rerun.workUnits, 0);
    assert.equal(await countJobs(ctx.observer, ctx.projectId), 1);

    // A tiny window proves exclusion rather than luck: with limit 1, a lane
    // that let malformed rows occupy the batch would return zero work forever.
    const narrowCtx = await setup('k1ei');
    try {
      await narrowCtx.observer.query(
        `INSERT INTO nous_events (idempotency_key, host_event_id, project_id, event_type, event_class,
                                  source, subject_type, subject_id, generation, trust_level, payload)
         VALUES ($1,$1,$2,$3,'INSIGHT_EVENT','nous-worker','evidence_binding','poison',0,'canonical',$4::jsonb)`,
        [`k1e-narrow-poison-${narrowCtx.suffix}`, narrowCtx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE, JSON.stringify({ evil: true })],
      );
      const narrowBytes = Buffer.from(`k1e-narrow-valid-${narrowCtx.suffix}\n`, 'utf8');
      const narrowArtifact = await promoteEvidence(narrowCtx.pool, {
        projectId: narrowCtx.projectId, projectSlug: narrowCtx.projectSlug, suffix: narrowCtx.suffix,
        label: 'narrow', bytes: narrowBytes, sourceClass: 'architecture',
      });
      assert.equal(narrowArtifact.ok, true, `narrow promotion failed: ${narrowArtifact.error}`);

      const narrow = await projectPendingKnowledgeEligibility(
        { databaseUrl: databaseUrl!, registeredProjectSlug: narrowCtx.projectSlug, limit: 1 },
        { client: narrowCtx.pool as never },
      );
      assert.equal(narrow.ok, true, `narrow lane failed: ${JSON.stringify(narrow)}`);
      assert.ok(narrow.ok);
      assert.equal(narrow.workUnits, 1, 'a one-row window must still reach the valid event');
      assert.equal(narrow.quarantined, 0, 'poison must be excluded by SQL, not merely skipped in code');
    } finally {
      await narrowCtx.cleanup();
    }
  } finally {
    await ctx.cleanup();
  }
});

// --- 7b. RESIDUAL poison fills the window, then a valid event still lands ---

test('real PostgreSQL: a full window of residual poison does not starve a later valid event', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ek');
  try {
    // RESIDUAL poison: every payload here is a well-formed object carrying the
    // right eventVersion and a canonical digest, so the SQL prefilter CANNOT
    // exclude any of it. Only the reader refuses it. Without durable
    // quarantine each pass would reselect these forever.
    const residual = [
      // ineligible source class
      { key: 'class', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'eb_res1', contentDigest: 'a'.repeat(64), sizeBytes: 10, sourceClass: 'greenfield_discovery', schemaVersion: 1 } },
      // size beyond the bounded ceiling
      { key: 'size', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'eb_res2', contentDigest: 'b'.repeat(64), sizeBytes: 256 * 1024 + 1, sourceClass: 'architecture', schemaVersion: 1 } },
      // extra key — a possible raw sink
      { key: 'extra', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'eb_res3', contentDigest: 'c'.repeat(64), sizeBytes: 10, sourceClass: 'architecture', schemaVersion: 1, sourcePath: '/etc/passwd' } },
      // missing key
      { key: 'missing', payload: { eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION, evidenceBindingId: 'eb_res4', contentDigest: 'd'.repeat(64), sizeBytes: 10, schemaVersion: 1 } },
    ];
    for (const item of residual) {
      await ctx.observer.query(
        `INSERT INTO nous_events (idempotency_key, host_event_id, project_id, event_type, event_class,
                                  source, subject_type, subject_id, generation, trust_level, payload)
         VALUES ($1,$1,$2,$3,'INSIGHT_EVENT','nous-worker','evidence_binding','residual',0,'canonical',$4::jsonb)`,
        [`k1e-residual-${item.key}-${ctx.suffix}`, ctx.projectId, KNOWLEDGE_ELIGIBLE_EVENT_TYPE, JSON.stringify(item.payload)],
      );
    }

    // Pass 1 with a window exactly the size of the poison set: every slot is
    // consumed by poison, so no work is done — but each is now remembered.
    const first = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: residual.length },
      { client: ctx.pool as never },
    );
    assert.equal(first.ok, true, `first pass failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.workUnits, 0);
    assert.equal(first.quarantined, residual.length, 'every residual poison event must be quarantined');
    assert.equal(first.status, 'degraded', 'a fully quarantined batch must never look healthy');

    const dead = await ctx.observer.query(
      'SELECT reason FROM knowledge_eligible_quarantine WHERE project_id = $1', [ctx.projectId],
    );
    assert.equal(dead.rows.length, residual.length, 'quarantine must be durable');
    assert.equal(dead.rows.every((r) => r.reason === 'event_ineligible'), true);

    // A VALID event arrives only now, behind all that poison in id order.
    const bytes = Buffer.from(`k1e-after-residual-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'afterres', bytes, sourceClass: 'architecture',
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    // THE STARVATION PROOF: same narrow window. Without quarantine the poison
    // would refill every slot and this would return zero work forever.
    const second = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: residual.length },
      { client: ctx.pool as never },
    );
    assert.equal(second.ok, true, `second pass failed: ${JSON.stringify(second)}`);
    assert.ok(second.ok);
    assert.equal(second.workUnits, 1, 'the later valid event must not be starved by residual poison');
    assert.equal(second.quarantined, 0, 'quarantined events must not be re-quarantined');
    assert.equal(second.status, 'ok');

    const jobs = await ctx.observer.query('SELECT evidence_id FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId]);
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].evidence_id, binding);

    // A rerun re-quarantines nothing and re-enqueues nothing: fully settled.
    const third = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: residual.length },
      { client: ctx.pool as never },
    );
    assert.ok(third.ok);
    assert.equal(third.workUnits, 0);
    assert.equal(third.quarantined, 0, 'a rerun must not re-quarantine settled events');
    assert.equal(third.status, 'ok');
    const deadAfter = await ctx.observer.query(
      'SELECT count(*)::int AS n FROM knowledge_eligible_quarantine WHERE project_id = $1', [ctx.projectId],
    );
    assert.equal(deadAfter.rows[0].n, residual.length, 'quarantine must not grow on rerun');

    // The dead letter stores identity and a bounded reason only — never a payload.
    const columns = await ctx.observer.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'knowledge_eligible_quarantine' ORDER BY column_name`,
    );
    assert.deepEqual(
      columns.rows.map((r) => String(r.column_name)),
      ['event_id', 'project_id', 'quarantined_at', 'reason'],
    );
  } finally {
    await ctx.cleanup();
  }
});

// --- 8. a transient enqueue failure leaves the event retryable -------------

test('real PostgreSQL: a transient enqueue failure leaves the event retryable', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('k1ej');
  try {
    const bytes = Buffer.from(`k1e-transient-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'transient', bytes, sourceClass: 'accepted_discovery_checkpoint',
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    // A transient failure must NOT be treated as poison: nothing durable is
    // written, and the event stays pending because the anti-join still sees no
    // job row for it.
    const failed = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      {
        client: ctx.pool as never,
        enqueue: async () => ({ ok: false, status: 'failed', error: 'enqueue_failed' }) as never,
      },
    );
    assert.equal(failed.ok, false, 'a transient failure must be reported, not swallowed');
    assert.ok(!failed.ok);
    assert.equal(failed.error, 'knowledge_enqueue_failed');
    assert.equal(await countJobs(ctx.observer, ctx.projectId), 0, 'a failed pass must write nothing');
    // Critically, a transient failure must NOT be dead-lettered: quarantining
    // it would silently discard work that a retry would have completed.
    const deadLettered = await ctx.observer.query(
      'SELECT count(*)::int AS n FROM knowledge_eligible_quarantine WHERE project_id = $1', [ctx.projectId],
    );
    assert.equal(deadLettered.rows[0].n, 0, 'a transient failure must never be quarantined');

    // The retry — with the real enqueue — recovers the event and creates the job.
    const recovered = await projectPendingKnowledgeEligibility(
      { databaseUrl: databaseUrl!, registeredProjectSlug: ctx.projectSlug, limit: 50 },
      { client: ctx.pool as never },
    );
    assert.equal(recovered.ok, true, `recovery failed: ${JSON.stringify(recovered)}`);
    assert.ok(recovered.ok);
    assert.equal(recovered.workUnits, 1, 'the event must still be retryable after a transient failure');
    assert.equal(recovered.quarantined, 0);

    const jobs = await ctx.observer.query('SELECT evidence_id, state FROM knowledge_jobs WHERE project_id = $1', [ctx.projectId]);
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].evidence_id, binding);
    assert.equal(jobs.rows[0].state, 'pending');
  } finally {
    await ctx.cleanup();
  }
});
