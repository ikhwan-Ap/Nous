/**
 * E3 verified-event PRODUCTION SEAM — guarded isolated PostgreSQL acceptance.
 *
 * WHAT THIS SUITE EXISTS FOR. `lifecycle:evidence:verified` had two consumers
 * and no producer: the milestone worker listed it in
 * `MILESTONE_MEANINGFUL_EVENT_TYPES` and classified it as `evidence_verified`,
 * and nothing in the tree ever wrote it. Task 558 added the producer at the
 * admission seam. The unit suite pins the envelope against the real consumer
 * FUNCTIONS; it cannot show the two things only a database settles:
 *
 *   1. ATOMICITY. The event is appended on the promoter's OPEN transaction, so
 *      the admission and its announcement commit together or neither does. A
 *      fake client has no transaction, so a mock can only assert call order —
 *      never that a ROLLBACK actually erased both.
 *   2. THE CONSUMER ACTUALLY FIRES. A producer whose event no worker picks up
 *      is indistinguishable, in unit tests, from one that works. Here the real
 *      milestone worker runs against the real ledger and must write a real
 *      milestone naming the real binding.
 *
 * The worker consumes behind a SETTLED xid8 watermark (`ledger-watermark.ts`,
 * task 556) — observe-then-consume — so every case drains in a bounded loop.
 * Calling it once and asserting zero would "pass" against a dead lane.
 *
 * Ceiling: announcement and milestone projection only. Nothing here closes a
 * criterion, and case 4 pins that: `criterionClosed` is false on the wire.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../ingestion-admission.js';
import type { EvidenceCandidate } from '../evidence-authority.js';
import { projectPendingMilestones } from '../../lifecycle/milestone-worker.js';
import { EVIDENCE_VERIFIED_EVENT_TYPE } from '../evidence-verified-emit.js';

// No fallback: this suite WRITES. A default would silently point a destructive
// run at whatever database happened to be configured.
const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'evv-fixture-producer' },
    proposer: { actorId: 'evv-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'evv-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'evv-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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
  /** Reuse a claim/criterion/role so the next promotion SUPERSEDES this one. */
  claimKey?: string;
  correctsArtifactId?: string;
  /** Reuse a pointer so the promotion retires the predecessor it names. */
  pointerKey?: string;
};

/**
 * Promote one real artifact + evidence binding exactly as production does.
 *
 * Going through the real promoter is what makes this suite mean anything: the
 * verified event is emitted from inside that transaction, so a hand-inserted
 * binding would bypass the very seam under test.
 */
async function promoteEvidence(pool: pg.Pool, opts: PromoteOpts): Promise<{
  artifactId: string; digest: string; sizeBytes: number; claimKey: string;
  ok: boolean; error?: string;
}> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-evv-${opts.suffix}`);
  const relativePath = `evidence/${opts.pointerKey ?? opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `evv-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'evv-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const claimKey = opts.claimKey ?? `${opts.label}-${opts.suffix}`;
  const artifactId = `evv-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `evv-op-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: 'architecture',
    freshness: 'current',
    ...(opts.correctsArtifactId
      ? { correction: { correctsArtifactId: opts.correctsArtifactId, correctionReason: 'defective_content' as const } }
      : {}),
    evidenceBinding: {
      claimId: `evv-claim-${claimKey}`,
      criterionId: `evv-criterion-${claimKey}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('evv-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('evv-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `evv-claim-${claimKey}`),
      ingestion: intake,
      sanitizerReceipt: sanitizer.receipt,
    },
  };
  const promoted = await promoteVerifiedArtifact(input, pool as never);
  return {
    artifactId,
    digest,
    sizeBytes: opts.bytes.byteLength,
    claimKey,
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

async function verifiedEvents(observer: pg.Client, projectId: string): Promise<any[]> {
  const res = await observer.query(
    `SELECT id, idempotency_key, event_type, event_class, source, trust_level,
            subject_type, subject_id, session_id, payload
       FROM nous_events
      WHERE project_id = $1 AND event_type = $2
      ORDER BY id`,
    [projectId, EVIDENCE_VERIFIED_EVENT_TYPE],
  );
  return res.rows;
}

/** Drain the observe-then-consume milestone worker until it stops progressing. */
async function drainMilestones(projectId: string, passes = 4): Promise<number> {
  let written = 0;
  for (let pass = 0; pass < passes; pass += 1) {
    const result = await projectPendingMilestones({ projectId, databaseUrl, limit: 100 });
    if (!result.ok) throw new Error(`milestone_worker_failed:${result.error}`);
    written += result.milestonesWritten;
    if (result.eventsProcessed === 0 && result.halted === false) return written;
  }
  return written;
}

async function milestonesFor(observer: pg.Client, projectId: string): Promise<any[]> {
  const res = await observer.query(
    `SELECT content, metadata FROM memory_records
      WHERE project_slug = $1 AND metadata->>'transitionKind' = 'evidence_verified'
      ORDER BY created_at, id`,
    [projectId],
  );
  return res.rows;
}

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
  await observer.query(
    'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
    [projectId, projectSlug, 'E3 verified acceptance'],
  );
  return {
    suffix, projectId, projectSlug, observer, pool,
    cleanup: async () => {
      // Rows are deliberately NOT deleted. An admitted binding writes to
      // `evidence_binding_events`, which a BEFORE DELETE trigger rejects with
      // `restrict_violation` — append-only is a product invariant, so a suite
      // able to erase its own admissions would be proving the invariant false.
      // The cluster is disposable (`local-pg.ts stop` removes the data
      // directory); operator residue is cleared administratively, never here.
      await pool.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      rmSync(join(tmpdir(), `nous-evv-${suffix}`), { recursive: true, force: true });
    },
  };
}

// --- 1. the event lands, atomically, and the dormant consumer finally fires --

test('real PostgreSQL: admitting a binding emits the verified event and a milestone', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('evva');
  try {
    const bytes = Buffer.from(`evv-atomic-${ctx.suffix}\n`, 'utf8');
    const artifact = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'atomic', bytes,
    });
    assert.equal(artifact.ok, true, `promotion failed: ${artifact.error}`);
    const binding = await bindingIdFor(ctx.observer, ctx.projectId, artifact.artifactId);

    const events = await verifiedEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 1, 'exactly one verified event must be committed');
    const event = events[0];
    assert.equal(event.event_class, 'ACTION_EVENT');
    assert.equal(event.source, 'nous-worker');
    assert.equal(event.trust_level, 'canonical');
    assert.equal(event.subject_type, 'evidence');
    assert.equal(event.subject_id, binding);

    // Bounded identifiers only — the same key set the unit suite pins, now
    // read back from the ledger rather than from the builder's return value.
    assert.deepEqual(Object.keys(event.payload).sort(), [
      'anchorOutcome', 'claimId', 'criterionClosed', 'criterionId', 'evidenceId', 'proofRole', 'tier',
    ]);
    assert.equal(event.payload.evidenceId, binding);
    assert.equal(event.payload.claimId, `evv-claim-${artifact.claimKey}`);
    assert.equal(event.payload.criterionId, `evv-criterion-${artifact.claimKey}`);
    assert.equal(event.payload.proofRole, 'execution_proof');
    assert.equal(event.payload.tier, 'A');
    assert.equal(event.payload.anchorOutcome, 'current');

    const serialized = JSON.stringify(event);
    assert.equal(serialized.includes('nous://'), false, 'no pointer may reach the event');
    assert.equal(serialized.includes(bytes.toString('utf8').trim()), false, 'no body may reach the event');
    assert.equal(serialized.includes(tmpdir()), false, 'no host path may reach the event');

    // THE POINT OF THE TASK: the consumer that existed with no producer now
    // actually produces a milestone, and it names the binding rather than
    // falling back to the subject id.
    const written = await drainMilestones(ctx.projectId);
    assert.equal(written, 1, 'the milestone worker must write exactly one milestone');
    const milestones = await milestonesFor(ctx.observer, ctx.projectId);
    assert.equal(milestones.length, 1);
    assert.equal(milestones[0].content, `Evidence ${binding} verified`);
    assert.equal(milestones[0].metadata.claimsLivePass, false, 'verified is never a live PASS claim');
  } finally {
    await ctx.cleanup();
  }
});

// --- 2. a rolled-back promotion announces nothing ---------------------------

test('real PostgreSQL: a rolled-back promotion leaves neither binding nor verified event', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('evvb');
  try {
    const bytes = Buffer.from(`evv-rollback-${ctx.suffix}\n`, 'utf8');
    // A promotion whose declared project identity does not match the registered
    // slug throws INSIDE the transaction, after the append would have run.
    const doomed = await promoteEvidence(ctx.pool, {
      projectId: randomUUID(),
      projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'rollback', bytes,
    });
    assert.equal(doomed.ok, false, 'the mismatched promotion must fail');

    const bindings = await ctx.observer.query(
      'SELECT count(*)::int AS n FROM evidence_bindings WHERE artifact_id = $1', [doomed.artifactId],
    );
    assert.equal(bindings.rows[0].n, 0, 'rollback must leave no admission');

    const orphan = await ctx.observer.query(
      `SELECT count(*)::int AS n FROM nous_events
        WHERE event_type = $1 AND payload->>'claimId' = $2`,
      [EVIDENCE_VERIFIED_EVENT_TYPE, `evv-claim-${doomed.claimKey}`],
    );
    assert.equal(orphan.rows[0].n, 0, 'rollback must leave no announcement');
  } finally {
    await ctx.cleanup();
  }
});

// --- 3. an exact retry is inert -------------------------------------------

test('real PostgreSQL: an exact promotion retry yields one event and one milestone', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('evvc');
  try {
    const bytes = Buffer.from(`evv-retry-${ctx.suffix}\n`, 'utf8');
    const opts = {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'retry', bytes,
    };
    const first = await promoteEvidence(ctx.pool, opts);
    assert.equal(first.ok, true, `promotion failed: ${first.error}`);
    // Byte-identical rerun: same operation key, same binding identity.
    const again = await promoteEvidence(ctx.pool, opts);
    assert.equal(again.ok, true, `retry failed: ${again.error}`);

    const events = await verifiedEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 1, 'an exact retry must not append a second announcement');

    await drainMilestones(ctx.projectId);
    const milestones = await milestonesFor(ctx.observer, ctx.projectId);
    assert.equal(milestones.length, 1, 'one verification is one milestone');
  } finally {
    await ctx.cleanup();
  }
});

// --- 4. a correction is a DISTINCT verification, and closes nothing ---------

test('real PostgreSQL: a correction announces its own verification and closes no criterion', { skip }, async () => {
  assert.ok(databaseUrl);
  const ctx = await setup('evvd');
  try {
    // Same claim/criterion/role, so the second promotion supersedes the first
    // and produces a new §7 binding version rather than deduplicating onto it.
    const claimKey = `corr-${ctx.suffix}`;
    const pointerKey = `corr-shared-${ctx.suffix}`;
    const v1 = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'corr1', bytes: Buffer.from(`evv-corr-v1-${ctx.suffix}\n`, 'utf8'), claimKey, pointerKey,
    });
    assert.equal(v1.ok, true, `v1 failed: ${v1.error}`);
    const bindingV1 = await bindingIdFor(ctx.observer, ctx.projectId, v1.artifactId);

    const v2 = await promoteEvidence(ctx.pool, {
      projectId: ctx.projectId, projectSlug: ctx.projectSlug, suffix: ctx.suffix,
      label: 'corr2', bytes: Buffer.from(`evv-corr-v2-${ctx.suffix}-corrected\n`, 'utf8'),
      claimKey, pointerKey, correctsArtifactId: v1.artifactId,
    });
    assert.equal(v2.ok, true, `v2 failed: ${v2.error}`);
    const bindingV2 = await bindingIdFor(ctx.observer, ctx.projectId, v2.artifactId);
    assert.notEqual(bindingV2, bindingV1, 'a correction must create a new binding version');

    // Two distinct announcements: the claim/criterion/role are identical, so
    // only the binding id distinguishes them. If identity had been derived
    // WITHOUT the binding id, the correction would have vanished as a dupe.
    const events = await verifiedEvents(ctx.observer, ctx.projectId);
    assert.equal(events.length, 2, 'a correction must emit its own verified event');
    assert.notEqual(events[0].idempotency_key, events[1].idempotency_key);
    assert.deepEqual(
      events.map((e) => e.payload.evidenceId).sort(),
      [bindingV1, bindingV2].sort(),
    );
    // Neither announcement may claim acceptance: only the evaluator closes a
    // criterion, and a superseded predecessor certainly never did.
    assert.equal(events.every((e) => e.payload.criterionClosed === false), true);

    const written = await drainMilestones(ctx.projectId);
    assert.equal(written, 2, 'each verification is its own milestone');
    const milestones = await milestonesFor(ctx.observer, ctx.projectId);
    assert.deepEqual(
      milestones.map((m) => String(m.content)).sort(),
      [`Evidence ${bindingV1} verified`, `Evidence ${bindingV2} verified`].sort(),
    );
  } finally {
    await ctx.cleanup();
  }
});
