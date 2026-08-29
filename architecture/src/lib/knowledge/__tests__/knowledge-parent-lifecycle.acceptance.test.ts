/**
 * K3 PARENT LIFECYCLE — guarded isolated PostgreSQL acceptance.
 *
 * The sibling logic suites assert each new surface against fabricated rows.
 * This one proves the claims that are properties of LIVE DATA and of the
 * interaction between lanes, which no fake client can establish:
 *
 *   * durable lineage actually RETIRES a record: after a supersession, freshness
 *     reports `superseded` and the record is no longer served as current;
 *   * a merge preserves every source record and writes one edge per source;
 *   * a record made historical by an EARLIER committed plan cannot be revived by
 *     a later one — the gate the pure planner structurally cannot see;
 *   * lineage is IMMUTABLE: UPDATE and DELETE are refused by the database;
 *   * a scoped alias resolves exactly, does not leak across contexts or
 *     projects, and a SECOND accepted alias for the same scoped term is refused
 *     by the database rather than by application code alone;
 *   * PARENT-SUMMARY STALENESS: publishing a new CHILD version makes the parent
 *     summary `stale` on the next reconciliation pass, driven through the real
 *     composition edges — never silently current;
 *   * reconciliation consumes E5's REAL stale state: after the EXISTING
 *     invalidation worker stales a knowledge dependent, persisted freshness
 *     reports `stale`, with no knowledge-specific code in that path;
 *   * reconciliation is IDEMPOTENT and RESTART-SAFE: a second pass over
 *     unchanged state rewrites the same dependency digest, and it never
 *     reactivates an edge E5 staled;
 *   * the project-identity seam is closed: a slug belonging to another project
 *     is refused rather than silently writing into the wrong E5 namespace;
 *   * no raw body, prompt, transcript, or output reaches any new durable table;
 *   * PRODUCTION REACHABILITY: the real lifecycle-worker CLI, invoked exactly as
 *     a scheduler invokes it, advances durable freshness with no test-only
 *     caller in the path — and does so WITHOUT ratifying, publishing, or
 *     accepting anything.
 *
 * It builds the WHOLE real chain exactly as the sibling K3 suites do: project,
 * promoted artifact, evidence binding, K1 job, lease, K2 capsule dispatch,
 * admitted version, reviewed publication. Nothing is hand-inserted into a
 * knowledge table.
 *
 * Ceiling: this proves the K3 parent lifecycle — identity, publication,
 * resolution, lineage, aliases, and durable freshness including parent-summary
 * staleness — and that the freshness lane is reachable from the scheduled
 * lifecycle worker. It does NOT compile a capsule, budget a context, or serve
 * orientation; those are K4/K5 and none is built here. Nor does it schedule
 * publication, lineage, or alias acceptance: each of those needs a REVIEWER
 * identity, and an automatic worker minting one for itself is the producer
 * self-PASS these tables refuse. Those acts stay host/PM-driven by design.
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
  type KnowledgeVersionCandidate,
} from '../canonical-identity.js';
import { publishKnowledgeVersion, type KnowledgePublicationCandidate } from '../publication.js';
import { resolveCurrentKnowledge, type KnowledgeResolutionRequest } from '../resolution.js';
import { buildLineagePlan } from '../lineage.js';
import { persistLineagePlan, KNOWLEDGE_LINEAGE_EDGE_COLUMNS } from '../lineage-persistence.js';
import {
  proposeAlias,
  resolveAlias,
  retireAlias,
  KNOWLEDGE_ALIAS_COLUMNS,
} from '../alias-persistence.js';
import {
  reconcileKnowledgeFreshness,
  KNOWLEDGE_FRESHNESS_STATE_COLUMNS,
} from '../freshness-reconciliation.js';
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
// The PRODUCTION entrypoint. Imported deliberately: the reachability case must
// run the same code a scheduler runs, not a reimplementation of it.
import { runLifecycleWorkerCli } from '../../../cli/lifecycle-worker.js';
import { closeNousEventPool } from '../../events/store.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const POINTER = 'nous://project/k3-parent-checkpoint';
const SOURCE_DIGEST = 'f'.repeat(64);

const binding: SemanticCapsuleBinding = {
  claimId: 'k3p-claim-1',
  criterionId: 'k3p-criterion-1',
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
    producer: { producerId: 'k3p-fixture-producer' },
    proposer: { actorId: 'k3p-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k3p-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k3p-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
  };
}

function admissionOf(projectId: string, ingestionId: string, digest: string, byteSize: number): IngestionCandidate {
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
  projectId: string; projectSlug: string; suffix: string; label: string;
  bytes: Buffer; sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ artifactId: string; digest: string; sizeBytes: number }> {
  const digest = digestOf(opts.bytes);
  const nousRoot = join(tmpdir(), `nous-k3p-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k3p-ing-${opts.label}-${opts.suffix}`;
  const intake = admissionOf(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k3p-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k3p-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k3p-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k3p-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k3p-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k3p-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k3p-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k3p-claim-${opts.label}-${opts.suffix}`),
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
  projectId: string; projectSlug: string; suffix: string; label: string;
  operationKey: string; sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<{ capsule: SemanticCapsule; fence: DispatchFence }> {
  const bytes = Buffer.from(`k3p-source-${opts.label}-${opts.suffix}\n`, 'utf8');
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
  assert.ok(enqueued.ok, `enqueue failed: ${JSON.stringify(enqueued)}`);

  const holderId = `k3p-worker-${opts.label}`;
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

/** Admit one real version through the whole chain. */
async function admitOne(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string; projectSlug: string; suffix: string; label: string;
  contextId: string; localKey: string; displayLabel: string; statement: string;
  operationKey?: string;
}): Promise<{ knowledgeId: string; versionNo: number }> {
  const seed = await seedDispatchedCapsule(observer, pool, {
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    suffix: opts.suffix,
    label: opts.label,
    operationKey: opts.operationKey ?? `k3p-op-${opts.label}`,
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
  return { knowledgeId: admitted.identity.knowledgeId, versionNo: admitted.stored.versionNo };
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
    reviewer: { actorId: 'k3p-reviewer-1', clearance: 'user', automatic: false, llmBacked: false },
    producerId: 'k3p-producer-1',
    governingDecisionId: null,
    relations: [],
    batchId: 'k3p-batch-1',
    operationId: 'k3p-pub-1',
    ...overrides,
  } as KnowledgePublicationCandidate;
}

function requestFor(opts: {
  projectId: string; projectSlug: string; contextId: string; localKey: string;
}): KnowledgeResolutionRequest {
  return {
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    contextId: opts.contextId,
    knowledgeKind: 'glossary_term',
    localKey: opts.localKey,
  };
}

async function newProject(observer: pg.Client, name: string): Promise<{ projectId: string; projectSlug: string; suffix: string }> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3p-${name}-${suffix}`;
  await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, `K3P ${name}`]);
  return { projectId, projectSlug, suffix };
}

function lineageRequest(projectId: string, operations: unknown[], overrides: Record<string, unknown> = {}) {
  const plan = buildLineagePlan({ projectId, reasonCode: 'source_superseded', operations });
  assert.ok(plan.ok, `plan build failed: ${JSON.stringify(plan)}`);
  return {
    plan: plan.value,
    reviewerId: 'k3p-lineage-reviewer',
    reviewerClearance: 'user',
    tier: 'C',
    proposerId: 'k3p-lineage-proposer',
    operationId: 'k3p-lineage-op-1',
    ...overrides,
  };
}

function aliasFor(projectId: string, targetKnowledgeId: string, overrides: Record<string, unknown> = {}) {
  return {
    projectId,
    contextId: 'ordering-domain',
    knowledgeKind: 'glossary_term',
    term: 'Settlement Period',
    targetKnowledgeId,
    reviewState: 'accepted',
    aliasVersion: 1,
    sourcePointer: POINTER,
    sourceDigest: SOURCE_DIGEST,
    tier: 'B',
    reviewerId: 'k3p-alias-reviewer',
    reviewerClearance: 'user',
    proposerId: 'k3p-alias-proposer',
    operationId: 'k3p-alias-op-1',
    ...overrides,
  };
}

/** Drain the EXISTING E5 worker to quiescence. */
async function drainInvalidation(observer: pg.Client, projectSlug: string): Promise<void> {
  for (let pass = 0; pass < 10; pass += 1) {
    const run = await projectPendingDecisionInvalidations({
      projectId: projectSlug, client: observer as never, limit: 100,
    });
    assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
    if (!run.ok) break;
    if (run.eventsProcessed === 0 && !run.halted) break;
  }
}

// ---------------------------------------------------------------------------

test('real PostgreSQL: durable lineage retires a record and freshness reports superseded', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'retire');
    const old = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'old', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const fresh = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'new', contextId: 'ordering-domain',
      localKey: 'settlement period', displayLabel: 'Settlement Period',
      statement: 'Settlement completes within the agreed period after dispatch.',
    });
    for (const [index, id] of [old.knowledgeId, fresh.knowledgeId].entries()) {
      const published = await publishKnowledgeVersion(
        pool as never, publicationFor(projectId, id, { operationId: `k3p-pub-${index}` }), projectSlug,
      );
      assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    }

    // BEFORE lineage: the old record is ordinary current authority.
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(before.ok && before.resolved.usableState === 'current');

    // Persist the supersession.
    const persisted = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession',
      predecessorId: old.knowledgeId,
      successorId: fresh.knowledgeId,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(persisted.ok, `lineage failed: ${JSON.stringify(persisted)}`);
    assert.equal(persisted.stored.edgesWritten, 1);

    // AFTER: reconciliation reports the retirement. Not silently current.
    const pass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(pass.ok, `reconcile failed: ${JSON.stringify(pass)}`);

    const state = await observer.query(
      'SELECT usable_state, blocks_acceptance FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, old.knowledgeId],
    );
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].usable_state, 'superseded');
    assert.equal(state.rows[0].blocks_acceptance, true);

    // The successor is untouched by its predecessor's retirement.
    const successor = await observer.query(
      'SELECT usable_state FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, fresh.knowledgeId],
    );
    assert.equal(successor.rows[0].usable_state, 'current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: lineage is immutable and a committed retirement cannot be revived', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'immutable');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'a', contextId: 'ordering-domain',
      localKey: 'term a', displayLabel: 'Term A', statement: 'Term A means one thing.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'b', contextId: 'ordering-domain',
      localKey: 'term b', displayLabel: 'Term B', statement: 'Term B means another thing.',
    });
    const c = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'c', contextId: 'ordering-domain',
      localKey: 'term c', displayLabel: 'Term C', statement: 'Term C means a third thing.',
    });

    // A is retired into B by a first, committed plan.
    const first = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(first.ok);

    // IMMUTABILITY: the database refuses to rewrite or erase that act.
    await assert.rejects(
      observer.query('UPDATE knowledge_lineage_edges SET intent_kind = $1 WHERE project_id = $2', ['correction', projectId]),
      /append-only|restrict/i,
    );
    await assert.rejects(
      observer.query('DELETE FROM knowledge_lineage_edges WHERE project_id = $1', [projectId]),
      /cannot be deleted|restrict/i,
    );

    // REVIVAL: a SECOND plan naming A as a successor is refused. The pure
    // planner cannot see this — A was made historical by an earlier commit.
    const revive = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: c.knowledgeId, successorId: a.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }], { operationId: 'k3p-lineage-op-revive' }), projectSlug);
    assert.equal(revive.ok, false);
    assert.ok(!revive.ok && revive.error === 'historical_record_revival');

    // An exact retry of the FIRST plan is inert.
    const retry = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(retry.ok && retry.status === 'duplicate');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a merge preserves every source record with one edge each', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'merge');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'ma', contextId: 'ordering-domain',
      localKey: 'merge a', displayLabel: 'Merge A', statement: 'Merge A statement.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'mb', contextId: 'ordering-domain',
      localKey: 'merge b', displayLabel: 'Merge B', statement: 'Merge B statement.',
    });
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'mt', contextId: 'ordering-domain',
      localKey: 'merge target', displayLabel: 'Merge Target', statement: 'Merge target statement.',
    });

    const merged = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'merge',
      predecessorIds: [a.knowledgeId, b.knowledgeId],
      successorId: target.knowledgeId,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
    }], { operationId: 'k3p-lineage-merge' }), projectSlug);
    assert.ok(merged.ok, `merge failed: ${JSON.stringify(merged)}`);
    assert.equal(merged.stored.edgesWritten, 2, 'one edge per source');

    // BOTH source records still EXIST. A merge never deletes them.
    const records = await observer.query(
      'SELECT count(*) AS n FROM knowledge_records WHERE project_id = $1 AND knowledge_id = ANY($2)',
      [projectId, [a.knowledgeId, b.knowledgeId]],
    );
    assert.equal(Number(records.rows[0].n), 2);

    // And each keeps its own immutable row naming what it became.
    const edges = await observer.query(
      'SELECT predecessor_id, successor_id FROM knowledge_lineage_edges WHERE project_id = $1 ORDER BY predecessor_id',
      [projectId],
    );
    assert.equal(edges.rows.length, 2);
    assert.ok(edges.rows.every((row) => row.successor_id === target.knowledgeId));
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a scoped alias resolves exactly and ambiguity is refused by the database', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'alias');
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'alias', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const other = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'other', contextId: 'ordering-domain',
      localKey: 'other concept', displayLabel: 'Other Concept', statement: 'A different concept entirely.',
    });

    const stored = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId));
    assert.ok(stored.ok, `alias failed: ${JSON.stringify(stored)}`);

    // EXACT resolution, including through normalization.
    const resolved = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: '  settlement   period ',
    });
    assert.ok(resolved.ok, `resolve failed: ${JSON.stringify(resolved)}`);
    assert.equal(resolved.resolved.targetKnowledgeId, target.knowledgeId);

    // AMBIGUITY: a second ACCEPTED alias for the same scoped term naming a
    // DIFFERENT target is refused.
    const conflicting = await proposeAlias(pool as never, aliasFor(projectId, other.knowledgeId, {
      aliasVersion: 2, operationId: 'k3p-alias-op-2',
    }));
    assert.equal(conflicting.ok, false);
    assert.ok(!conflicting.ok && conflicting.error === 'ambiguous_alias');

    // CROSS-SCOPE: the same term in another context does not resolve.
    const crossContext = await resolveAlias(pool as never, {
      projectId, contextId: 'shipping-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(crossContext.ok, false);
    assert.ok(!crossContext.ok && crossContext.error === 'not_found');

    // CROSS-PROJECT: another project cannot see this alias.
    const stranger = await newProject(observer, 'alias-stranger');
    const crossProject = await resolveAlias(pool as never, {
      projectId: stranger.projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(crossProject.ok, false);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a parent staled by reconciliation stops resolving as current', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'resfresh');
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfchild', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule', statement: 'The child rule states the original thing.',
    });
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfparent', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary', statement: 'The parent summarizes its children.',
    });
    const childPub = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, child.knowledgeId, { operationId: 'k3p-rf-child' }), projectSlug,
    );
    assert.ok(childPub.ok, `child publish failed: ${JSON.stringify(childPub)}`);
    const parentPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      operationId: 'k3p-rf-parent',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub.ok, `parent publish failed: ${JSON.stringify(parentPub)}`);

    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'parent summary',
    }));
    assert.ok(before.ok, `resolve failed: ${JSON.stringify(before)}`);
    assert.equal(before.resolved.usableState, 'current');

    // THE CHILD CHANGES and reconciliation records the parent as stale.
    const restated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfchild2', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule',
      statement: 'The child rule now states something materially different.',
      operationKey: 'k3p-rf-op-child2',
    });
    assert.equal(restated.versionNo, 2);
    const childPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, child.knowledgeId, {
      versionNo: 2, operationId: 'k3p-rf-child-2',
    }), projectSlug);
    assert.ok(childPub2.ok, `child v2 publish failed: ${JSON.stringify(childPub2)}`);
    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });

    const persisted = await observer.query(
      'SELECT usable_state FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(persisted.rows[0].usable_state, 'stale', 'reconciliation recorded the parent stale');

    // THE RESOLVER MUST AGREE. Persisted freshness that the read path ignores is
    // not a safety property: a consumer reads the RESOLVER, so a parent recorded
    // stale in the projection and simultaneously served as `current` is exactly
    // the silent staleness the whole lane exists to prevent.
    const after = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'parent summary',
    }));
    assert.ok(after.ok, `a stale record must still resolve: ${JSON.stringify(after)}`);
    assert.equal(after.resolved.usableState, 'stale', 'the resolver must not contradict persisted freshness');
    assert.equal(after.resolved.authoritative, false);

    // The unchanged CHILD is unaffected: this is not a blanket degradation.
    const childRead = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'child rule',
    }));
    assert.ok(childRead.ok);
    assert.equal(childRead.resolved.usableState, 'current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an accepted alias can be RETIRED and the term repointed under review', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'asup');
    const first = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'asup1', contextId: 'ordering-domain',
      localKey: 'first target', displayLabel: 'First Target', statement: 'The first meaning.',
    });
    const second = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'asup2', contextId: 'ordering-domain',
      localKey: 'second target', displayLabel: 'Second Target', statement: 'The corrected meaning.',
    });

    const accepted = await proposeAlias(pool as never, aliasFor(projectId, first.knowledgeId, {
      operationId: 'k3p-asup-op-1',
    }));
    assert.ok(accepted.ok, `first alias failed: ${JSON.stringify(accepted)}`);

    // S2 requires a wrong merge to be corrected by "re-evaluation of affected
    // aliases", and the schema comment promises "retiring an alias is a new row
    // with review_state 'superseded'". Writing that row must actually RETIRE the
    // accepted one — otherwise the vocabulary names a lifecycle the database
    // cannot perform, and a scoped term is locked to its first target forever
    // with no reviewed way to correct it.
    const retired = await retireAlias(pool as never, {
      projectId,
      contextId: 'ordering-domain',
      knowledgeKind: 'glossary_term',
      term: 'Settlement Period',
      aliasVersion: 2,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
      tier: 'B',
      reviewerId: 'k3p-alias-reviewer',
      reviewerClearance: 'user',
      proposerId: 'k3p-alias-proposer',
      operationId: 'k3p-asup-op-2',
    });
    assert.ok(retired.ok, `retirement failed: ${JSON.stringify(retired)}`);

    // The term now resolves to NOTHING: it was retired, not silently repointed.
    const afterRetire = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(afterRetire.ok, false);
    assert.ok(!afterRetire.ok && afterRetire.error === 'not_found');

    // And the scoped term is now FREE for a newly reviewed acceptance.
    const repointed = await proposeAlias(pool as never, aliasFor(projectId, second.knowledgeId, {
      aliasVersion: 3, operationId: 'k3p-asup-op-3',
    }));
    assert.ok(repointed.ok, `repoint failed: ${JSON.stringify(repointed)}`);
    const resolved = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.ok(resolved.ok, `resolve failed: ${JSON.stringify(resolved)}`);
    assert.equal(resolved.resolved.targetKnowledgeId, second.knowledgeId);

    // HISTORY IS INTACT. Retirement appended; it never rewrote or deleted.
    const history = await observer.query(
      `SELECT alias_version, review_state, target_knowledge_id FROM knowledge_aliases
        WHERE project_id = $1 AND normalized_term = $2 ORDER BY alias_version`,
      [projectId, 'settlement period'],
    );
    assert.equal(history.rows.length, 3, 'every alias act remains auditable');
    assert.deepEqual(history.rows.map((r) => r.review_state), ['superseded', 'superseded', 'accepted']);
    assert.equal(history.rows[0].target_knowledge_id, first.knowledgeId, 'the original act is preserved verbatim');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a record retired by lineage stops resolving as current', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'retres');
    const old = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'oldres', contextId: 'ordering-domain',
      localKey: 'retiring term', displayLabel: 'Retiring Term',
      statement: 'The original statement, later superseded.',
    });
    const next = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'newres', contextId: 'ordering-domain',
      localKey: 'replacement term', displayLabel: 'Replacement Term',
      statement: 'The replacement statement.',
    });
    for (const [id, op] of [[old.knowledgeId, 'k3p-pub-oldres'], [next.knowledgeId, 'k3p-pub-newres']] as const) {
      const published = await publishKnowledgeVersion(
        pool as never, publicationFor(projectId, id, { operationId: op }), projectSlug,
      );
      assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    }

    // BEFORE retirement it resolves as current.
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'retiring term',
    }));
    assert.ok(before.ok, `resolve failed: ${JSON.stringify(before)}`);
    assert.equal(before.resolved.usableState, 'current');

    // THE RETIREMENT, through the real durable lineage act.
    const retired = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: old.knowledgeId, successorId: next.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(retired.ok, `lineage failed: ${JSON.stringify(retired)}`);

    // AFTER retirement the resolver must not keep serving it as current. It is
    // still READABLE — history is the audit surface — but never authoritative.
    const after = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'retiring term',
    }));
    assert.ok(after.ok, `a retired record must still resolve: ${JSON.stringify(after)}`);
    assert.equal(after.resolved.usableState, 'superseded', 'a lineage-retired record is never current');
    assert.equal(after.resolved.reason, 'record_superseded_by_lineage');
    assert.equal(after.resolved.authoritative, false);

    // And the SUCCESSOR is untouched: retirement names the predecessor only.
    const successor = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'replacement term',
    }));
    assert.ok(successor.ok);
    assert.equal(successor.resolved.usableState, 'current', 'the replacement stays current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: two accepted synonyms for one record stay current, never conflict', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'syn');
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'syn', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const published = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, target.knowledgeId, { operationId: 'k3p-pub-syn' }), projectSlug,
    );
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // TWO DIFFERENT accepted terms naming the SAME record. This is ordinary
    // vocabulary — a record can legitimately be known by several names — and it
    // is NOT the ambiguity S2 requires to fail closed. Real ambiguity is one
    // TERM naming several records, which the partial unique index makes
    // unrepresentable (proven by the sibling alias case).
    const first = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId, {
      term: 'Settlement Period', operationId: 'k3p-syn-op-1',
    }));
    assert.ok(first.ok, `first synonym failed: ${JSON.stringify(first)}`);
    const second = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId, {
      term: 'Netting Window', operationId: 'k3p-syn-op-2',
    }));
    assert.ok(second.ok, `a second synonym for the SAME target must be accepted: ${JSON.stringify(second)}`);

    const accepted = await observer.query(
      `SELECT count(*) AS n FROM knowledge_aliases
        WHERE project_id = $1 AND target_knowledge_id = $2 AND review_state = 'accepted'`,
      [projectId, target.knowledgeId],
    );
    assert.equal(Number(accepted.rows[0].n), 2, 'both synonyms are durably accepted');

    const pass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(pass.ok, `reconcile failed: ${JSON.stringify(pass)}`);
    const state = await observer.query(
      'SELECT usable_state, terminology_facet, blocks_acceptance FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, target.knowledgeId],
    );
    // A well-documented record must not be punished for having synonyms.
    assert.equal(state.rows[0].terminology_facet, 'current');
    assert.equal(state.rows[0].usable_state, 'current');
    assert.equal(state.rows[0].blocks_acceptance, false);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a changed CHILD makes the parent summary stale, never silently current', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'parent');
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'child', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule', statement: 'The child rule states the original thing.',
    });
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'parent', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary', statement: 'The parent summarizes its children.',
    });

    const childPub = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, child.knowledgeId, { operationId: 'k3p-pub-child' }), projectSlug,
    );
    assert.ok(childPub.ok, `child publish failed: ${JSON.stringify(childPub)}`);

    // The parent is published WITH a composition edge onto the child.
    const parentPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      operationId: 'k3p-pub-parent',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub.ok, `parent publish failed: ${JSON.stringify(parentPub)}`);

    // First pass establishes the baseline composition digest.
    const first = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(first.ok, `first pass failed: ${JSON.stringify(first)}`);
    const baseline = await observer.query(
      'SELECT usable_state, composition_digest, child_count, dependency_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(baseline.rows.length, 1);
    assert.equal(baseline.rows[0].usable_state, 'current', 'a first pass is not spuriously stale');
    assert.equal(Number(baseline.rows[0].child_count), 1);
    assert.ok(baseline.rows[0].composition_digest, 'a composing parent has a composition digest');

    // IDEMPOTENCE: an immediate second pass changes no truth.
    const second = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(second.ok);
    const repeated = await observer.query(
      'SELECT usable_state, composition_digest, dependency_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(repeated.rows[0].usable_state, 'current');
    assert.equal(repeated.rows[0].composition_digest, baseline.rows[0].composition_digest);
    assert.equal(repeated.rows[0].dependency_digest, baseline.rows[0].dependency_digest);

    // THE CHILD CHANGES: a genuinely new statement, admitted and published as v2.
    const restated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'child2', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule',
      statement: 'The child rule now states something materially different.',
      operationKey: 'k3p-op-child2',
    });
    assert.equal(restated.knowledgeId, child.knowledgeId, 'a restatement keeps the stable identity');
    assert.equal(restated.versionNo, 2, 'a changed statement is a NEW version');

    const childPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, child.knowledgeId, {
      versionNo: 2, operationId: 'k3p-pub-child-2',
    }), projectSlug);
    assert.ok(childPub2.ok, `child v2 publish failed: ${JSON.stringify(childPub2)}`);

    // THE PARENT GOES STALE on the next pass.
    const third = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(third.ok, `third pass failed: ${JSON.stringify(third)}`);
    const after = await observer.query(
      'SELECT usable_state, source_facet, blocks_acceptance, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(after.rows[0].usable_state, 'stale', 'a changed child MUST stale its parent summary');
    assert.equal(after.rows[0].source_facet, 'stale');
    assert.equal(after.rows[0].blocks_acceptance, true);
    // THE BASELINE IS PRESERVED, not overwritten. Storing the new digest here
    // is what would let the next pass compare it against itself and heal.
    assert.equal(
      after.rows[0].composition_digest, baseline.rows[0].composition_digest,
      'the detecting pass must preserve the baseline it detected against',
    );

    // THE STALE VERDICT PERSISTS. A summary that goes stale for exactly one pass
    // and silently returns to current is worse than one that never staled: any
    // consumer polling the state sees `current` and proceeds on a stale parent.
    const fourth = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(fourth.ok, `fourth pass failed: ${JSON.stringify(fourth)}`);
    const stillStale = await observer.query(
      'SELECT usable_state, source_facet, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(stillStale.rows[0].usable_state, 'stale', 'a staled parent MUST NOT self-heal on the next pass');
    assert.equal(stillStale.rows[0].source_facet, 'stale');
    assert.equal(stillStale.rows[0].composition_digest, baseline.rows[0].composition_digest);

    const fifth = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(fifth.ok, `fifth pass failed: ${JSON.stringify(fifth)}`);
    const stillStaleAgain = await observer.query(
      'SELECT usable_state FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(stillStaleAgain.rows[0].usable_state, 'stale', 'staleness persists for as long as the parent is not regenerated');

    // REBUILD EQUIVALENCE. Freshness is a disposable projection, so deleting only
    // this project's projection rows and rerunning against unchanged immutable
    // publications must reconstruct the same stale parent. A rebuild is not a
    // reviewer act and must never silently rebaseline the summary to current.
    const incremental = await observer.query(
      `SELECT version_no, source_facet, authority_facet, implementation_facet,
              terminology_facet, usable_state, reason_code, blocks_acceptance,
              dependency_digest, composition_digest, child_count,
              reconciliation_cursor_version, contract_version
         FROM knowledge_freshness_state
        WHERE project_id = $1 AND knowledge_id = $2`,
      [projectId, parent.knowledgeId],
    );
    assert.equal(incremental.rows.length, 1);
    await observer.query(
      'DELETE FROM knowledge_freshness_state WHERE project_id = $1',
      [projectId],
    );
    const rebuiltPass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(rebuiltPass.ok, `rebuild pass failed: ${JSON.stringify(rebuiltPass)}`);
    const rebuilt = await observer.query(
      `SELECT version_no, source_facet, authority_facet, implementation_facet,
              terminology_facet, usable_state, reason_code, blocks_acceptance,
              dependency_digest, composition_digest, child_count,
              reconciliation_cursor_version, contract_version
         FROM knowledge_freshness_state
        WHERE project_id = $1 AND knowledge_id = $2`,
      [projectId, parent.knowledgeId],
    );
    assert.equal(rebuilt.rows.length, 1);
    assert.deepEqual(
      rebuilt.rows[0],
      incremental.rows[0],
      'full rebuild from immutable authority must equal incremental projection',
    );
    assert.equal(rebuilt.rows[0].usable_state, 'stale', 'rebuild must not self-heal a stale parent');

    // REGENERATION RELEASES IT. The parent is restated against its changed child
    // and republished as v2 — the one act that genuinely re-establishes the
    // summary — so the baseline moves and the record returns to current.
    const regenerated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'parent2', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary',
      statement: 'The parent now summarizes the corrected child rule.',
      operationKey: 'k3p-op-parent2',
    });
    assert.equal(regenerated.knowledgeId, parent.knowledgeId, 'a restatement keeps the stable identity');
    assert.equal(regenerated.versionNo, 2, 'the regenerated parent is a NEW version');
    const parentPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      versionNo: 2,
      operationId: 'k3p-pub-parent-2',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub2.ok, `parent v2 publish failed: ${JSON.stringify(parentPub2)}`);

    const sixth = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(sixth.ok, `sixth pass failed: ${JSON.stringify(sixth)}`);
    const rebaselined = await observer.query(
      'SELECT usable_state, source_facet, composition_digest, reconciliation_cursor_version FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(rebaselined.rows[0].usable_state, 'current', 'a REGENERATED parent returns to current');
    assert.equal(rebaselined.rows[0].source_facet, 'current');
    assert.equal(Number(rebaselined.rows[0].reconciliation_cursor_version), 2);
    assert.notEqual(
      rebaselined.rows[0].composition_digest, baseline.rows[0].composition_digest,
      'regeneration adopts the CURRENT composition as the new baseline',
    );

    // And the new baseline is itself stable: a further pass does not re-stale.
    const seventh = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(seventh.ok, `seventh pass failed: ${JSON.stringify(seventh)}`);
    const settled = await observer.query(
      'SELECT usable_state, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(settled.rows[0].usable_state, 'current');
    assert.equal(settled.rows[0].composition_digest, rebaselined.rows[0].composition_digest);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: REPUBLISHING the same parent version never rebaselines a stale summary', { skip }, async () => {
  // SELF-PASS BY THE BACK DOOR. `derivePublicationId` hashes
  // (project, knowledge, version, operation), and the publish statement's
  // `priorpub` guard only refuses the EXACT same publication identity. So the
  // same reviewer can republish the SAME parent version under a new operation
  // id and mint a second, later publication row for version 1.
  //
  // If the composition baseline is anchored on the NEWEST publication of the
  // parent's current version, that second row drags the anchor forward past the
  // changed child's publication, the derived baseline becomes the CURRENT
  // composition, and the stale parent silently returns to `current` — although
  // its statement is byte-identical and still summarizes the old child.
  //
  // Governance ratified that only a genuinely NEW parent version rebaselines.
  // Re-ratifying an unchanged version is not regeneration, so the anchor must
  // stay pinned to the FIRST publication of that version.
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'republish');
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rpchild', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule', statement: 'The child rule states the original thing.',
    });
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rpparent', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary', statement: 'The parent summarizes its children.',
    });

    const childPub = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, child.knowledgeId, { operationId: 'k3p-rp-child' }), projectSlug,
    );
    assert.ok(childPub.ok, `child publish failed: ${JSON.stringify(childPub)}`);
    const parentPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      operationId: 'k3p-rp-parent',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub.ok, `parent publish failed: ${JSON.stringify(parentPub)}`);

    const first = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(first.ok, `first pass failed: ${JSON.stringify(first)}`);
    const baseline = await observer.query(
      'SELECT usable_state, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(baseline.rows[0].usable_state, 'current', 'a first pass is not spuriously stale');

    // THE CHILD CHANGES and the parent goes stale.
    const restated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rpchild2', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule',
      statement: 'The child rule now states something materially different.',
      operationKey: 'k3p-rp-op-child2',
    });
    assert.equal(restated.knowledgeId, child.knowledgeId, 'a restatement keeps the stable identity');
    assert.equal(restated.versionNo, 2, 'a changed statement is a NEW version');
    const childPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, child.knowledgeId, {
      versionNo: 2, operationId: 'k3p-rp-child-2',
    }), projectSlug);
    assert.ok(childPub2.ok, `child v2 publish failed: ${JSON.stringify(childPub2)}`);

    const second = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(second.ok, `second pass failed: ${JSON.stringify(second)}`);
    const staled = await observer.query(
      'SELECT usable_state, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(staled.rows[0].usable_state, 'stale', 'a changed child MUST stale its parent summary');

    // THE BACK DOOR. The SAME parent version 1 is republished under a NEW
    // operation id. No new version was admitted; the parent statement is
    // unchanged and still summarizes the ORIGINAL child.
    const republished = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      versionNo: 1,
      operationId: 'k3p-rp-parent-again',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(republished.ok, `parent republication failed: ${JSON.stringify(republished)}`);
    const parentPubRows = await observer.query(
      'SELECT count(*)::int AS n FROM knowledge_publications WHERE project_id = $1 AND knowledge_id = $2 AND version_no = 1',
      [projectId, parent.knowledgeId],
    );
    assert.equal(
      parentPubRows.rows[0].n, 2,
      'the republication really did mint a second publication row for the SAME version',
    );

    const third = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(third.ok, `third pass failed: ${JSON.stringify(third)}`);
    const afterRepublish = await observer.query(
      `SELECT usable_state, source_facet, blocks_acceptance, composition_digest,
              version_no, reconciliation_cursor_version
         FROM knowledge_freshness_state
        WHERE project_id = $1 AND knowledge_id = $2`,
      [projectId, parent.knowledgeId],
    );
    assert.equal(
      afterRepublish.rows[0].usable_state, 'stale',
      'republishing the SAME parent version is NOT regeneration and must not clear staleness',
    );
    assert.equal(afterRepublish.rows[0].source_facet, 'stale');
    assert.equal(afterRepublish.rows[0].blocks_acceptance, true);
    assert.equal(
      afterRepublish.rows[0].composition_digest, staled.rows[0].composition_digest,
      'a re-ratification must not move the preserved baseline',
    );
    assert.equal(Number(afterRepublish.rows[0].version_no), 1, 'no new parent version exists');

    // THE RESOLVER MUST AGREE: a back-door pass that only fools the projection
    // would still be a back door, because consumers read the resolver.
    const resolved = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'parent summary',
    }));
    assert.ok(resolved.ok, `a stale record must still resolve: ${JSON.stringify(resolved)}`);
    assert.equal(
      resolved.resolved.usableState, 'stale',
      'the resolver must not serve a re-ratified stale parent as current',
    );
    assert.equal(resolved.resolved.authoritative, false);

    // REBUILD EQUIVALENCE SURVIVES THE REPUBLICATION. Freshness is a disposable
    // projection: rebuilding from the immutable publication history — which now
    // holds TWO version-1 parent publications — must reconstruct exactly the
    // same stale verdict, never a rebuild-as-ratifier.
    const incremental = await observer.query(
      `SELECT version_no, source_facet, authority_facet, implementation_facet,
              terminology_facet, usable_state, reason_code, blocks_acceptance,
              dependency_digest, composition_digest, child_count,
              reconciliation_cursor_version, contract_version
         FROM knowledge_freshness_state
        WHERE project_id = $1 AND knowledge_id = $2`,
      [projectId, parent.knowledgeId],
    );
    assert.equal(incremental.rows.length, 1);
    await observer.query('DELETE FROM knowledge_freshness_state WHERE project_id = $1', [projectId]);
    const rebuildPass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(rebuildPass.ok, `rebuild pass failed: ${JSON.stringify(rebuildPass)}`);
    const rebuilt = await observer.query(
      `SELECT version_no, source_facet, authority_facet, implementation_facet,
              terminology_facet, usable_state, reason_code, blocks_acceptance,
              dependency_digest, composition_digest, child_count,
              reconciliation_cursor_version, contract_version
         FROM knowledge_freshness_state
        WHERE project_id = $1 AND knowledge_id = $2`,
      [projectId, parent.knowledgeId],
    );
    assert.equal(rebuilt.rows.length, 1);
    assert.deepEqual(
      rebuilt.rows[0], incremental.rows[0],
      'full rebuild from immutable authority must equal incremental projection after a republication',
    );
    assert.equal(rebuilt.rows[0].usable_state, 'stale', 'a rebuild must not ratify a re-ratified parent');

    // REGENERATION STILL RELEASES IT. The guard bounds re-ratification only; a
    // genuinely NEW parent version must still rebaseline and return to current.
    const regenerated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rpparent2', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary',
      statement: 'The parent now summarizes the corrected child rule.',
      operationKey: 'k3p-rp-op-parent2',
    });
    assert.equal(regenerated.versionNo, 2, 'the regenerated parent is a NEW version');
    const parentPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      versionNo: 2,
      operationId: 'k3p-rp-parent-2',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub2.ok, `parent v2 publish failed: ${JSON.stringify(parentPub2)}`);

    const fourth = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(fourth.ok, `fourth pass failed: ${JSON.stringify(fourth)}`);
    const rebaselined = await observer.query(
      'SELECT usable_state, source_facet, composition_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(rebaselined.rows[0].usable_state, 'current', 'a REGENERATED parent still returns to current');
    assert.equal(rebaselined.rows[0].source_facet, 'current');
    assert.notEqual(
      rebaselined.rows[0].composition_digest, staled.rows[0].composition_digest,
      'regeneration adopts the CURRENT composition as the new baseline',
    );
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: reconciliation consumes E5 stale state and never reactivates it', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'e5');
    const record = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'e5', contextId: 'ordering-domain',
      localKey: 'governed term', displayLabel: 'Governed Term',
      statement: 'This statement rests on a ratified decision.',
    });

    const decisionId = `k3p-decision-${suffix}`;
    await observer.query(
      `INSERT INTO decision_authority_store (project_id, decision_id, event_id, idempotency_key, state)
       VALUES ($1, $2, $3, $4, 'active')`,
      [projectSlug, decisionId, 1, `k3p-idem-${suffix}`],
    );

    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, record.knowledgeId, {
      governingDecisionId: decisionId, operationId: 'k3p-pub-e5',
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // The publication wrote a REAL E5 edge.
    const edge = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2`,
      [projectSlug, record.knowledgeId],
    );
    assert.equal(edge.rows.length, 1);
    assert.equal(edge.rows[0].state, 'active');

    const before = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(before.ok);

    // Drive the ORDINARY decision-supersession path. No knowledge-specific code.
    const successorId = `k3p-decision-next-${suffix}`;
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3p-test', $2::jsonb, $3)`,
      [
        projectSlug,
        JSON.stringify({
          decisionId: successorId,
          supersedesId: decisionId,
          rationale: 'superseded by a later ratified decision',
          dependents: [{ kind: 'knowledge', id: record.knowledgeId }],
        }),
        `k3p-ev-idem-${suffix}`,
      ],
    );
    await drainInvalidation(observer, projectSlug);

    const staled = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2 AND decision_id = $3`,
      [projectSlug, record.knowledgeId, decisionId],
    );
    assert.equal(staled.rows[0].state, 'stale_requires_revalidation', 'the EXISTING E5 worker staled the knowledge dependent');

    // RECONCILIATION CONSUMES IT.
    const after = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(after.ok, `reconcile failed: ${JSON.stringify(after)}`);
    const state = await observer.query(
      'SELECT usable_state, authority_facet, blocks_acceptance FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, record.knowledgeId],
    );
    assert.equal(state.rows[0].usable_state, 'stale');
    assert.equal(state.rows[0].authority_facet, 'stale');
    assert.equal(state.rows[0].blocks_acceptance, true);

    // AND IT NEVER REACTIVATES THE EDGE. Repeated passes cannot un-invalidate.
    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    const stillStale = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2 AND decision_id = $3`,
      [projectSlug, record.knowledgeId, decisionId],
    );
    assert.equal(stillStale.rows[0].state, 'stale_requires_revalidation', 'reconciliation must never restore a staled edge');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a foreign project slug cannot write lineage into another namespace', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'seam');
    const stranger = await newProject(observer, 'seam-stranger');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'sa', contextId: 'ordering-domain',
      localKey: 'seam a', displayLabel: 'Seam A', statement: 'Seam A statement.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'sb', contextId: 'ordering-domain',
      localKey: 'seam b', displayLabel: 'Seam B', statement: 'Seam B statement.',
    });

    // The UUID belongs to one project; the slug to ANOTHER. This pair must not
    // be able to write anything at all.
    const mismatched = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), stranger.projectSlug);
    assert.equal(mismatched.ok, false);
    assert.ok(!mismatched.ok && mismatched.error === 'project_slug_unknown');

    const written = await observer.query(
      'SELECT count(*) AS n FROM knowledge_lineage_edges WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(written.rows[0].n), 0, 'a mismatched identity pair wrote nothing');

    // The MATCHED pair works, so the refusal above is the seam and not a bug.
    const matched = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(matched.ok, `matched pair failed: ${JSON.stringify(matched)}`);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a mismatched UUID/slug pair cannot publish or resolve', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'contain');
    const stranger = await newProject(observer, 'contain-stranger');
    const record = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'contain', contextId: 'ordering-domain',
      localKey: 'contained term', displayLabel: 'Contained Term',
      statement: 'This record belongs to exactly one project.',
    });

    const decisionId = `k3p-contain-decision-${suffix}`;
    // The decision is registered and ACTIVE in the STRANGER project only.
    await observer.query(
      `INSERT INTO decision_authority_store (project_id, decision_id, event_id, idempotency_key, state)
       VALUES ($1, $2, $3, $4, 'active')`,
      [stranger.projectSlug, decisionId, 1, `k3p-contain-idem-${suffix}`],
    );

    // PUBLISH with a mismatched pair: this project's UUID, another project's
    // slug. Before the containment gate this wrote the publication here and its
    // E5 dependency edge into the stranger's namespace, where no reader of this
    // project could ever find it — silent cross-project under-invalidation.
    const mismatched = await publishKnowledgeVersion(pool as never, publicationFor(projectId, record.knowledgeId, {
      governingDecisionId: decisionId, operationId: 'k3p-pub-contain',
    }), stranger.projectSlug);
    assert.equal(mismatched.ok, false);
    assert.ok(!mismatched.ok && mismatched.error === 'project_identity_mismatch');

    // NOTHING was written on either side.
    const publications = await observer.query(
      'SELECT count(*) AS n FROM knowledge_publications WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(publications.rows[0].n), 0, 'a mismatched pair published nothing');
    const leaked = await observer.query(
      `SELECT count(*) AS n FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge'`,
      [stranger.projectSlug],
    );
    assert.equal(Number(leaked.rows[0].n), 0, 'no edge leaked into the stranger namespace');

    // The MATCHED pair works, so the refusal above is the containment gate and
    // not an unrelated failure.
    const matched = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, record.knowledgeId, { operationId: 'k3p-pub-contain-ok' }), projectSlug,
    );
    assert.ok(matched.ok, `matched publish failed: ${JSON.stringify(matched)}`);

    // RESOLVE with a mismatched pair must refuse rather than read knowledge from
    // one project and freshness from another. That failure was fail-OPEN: with
    // no edge found, every dependency gate was skipped and the record resolved
    // as `current`.
    const badRead = await resolveCurrentKnowledge(pool as never, {
      projectId, projectSlug: stranger.projectSlug,
      contextId: 'ordering-domain', knowledgeKind: 'glossary_term', localKey: 'contained term',
    });
    assert.equal(badRead.ok, false);
    assert.ok(!badRead.ok && badRead.error === 'project_identity_mismatch');

    // The matched read resolves normally.
    const goodRead = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'contained term',
    }));
    assert.ok(goodRead.ok, `matched resolve failed: ${JSON.stringify(goodRead)}`);
    assert.equal(goodRead.resolved.usableState, 'current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the scheduled lifecycle worker advances durable freshness with no test-only caller', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'reach');
    const record = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'reach', contextId: 'ordering-domain',
      localKey: 'reachable term', displayLabel: 'Reachable Term',
      statement: 'This record is reached by the scheduled worker, not by a test.',
    });

    const decisionId = `k3p-reach-decision-${suffix}`;
    await observer.query(
      `INSERT INTO decision_authority_store (project_id, decision_id, event_id, idempotency_key, state)
       VALUES ($1, $2, $3, $4, 'active')`,
      [projectSlug, decisionId, 1, `k3p-reach-idem-${suffix}`],
    );
    // Publication is the ONE step a scheduler must not perform: it needs a
    // reviewer identity. Performed here directly, exactly as the host/PM path
    // would, so the assertion below is about the SCHEDULED lane only.
    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, record.knowledgeId, {
      governingDecisionId: decisionId, operationId: 'k3p-pub-reach',
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // Nothing has reconciled it yet: durable freshness is genuinely absent, so
    // a row appearing below can only have come from the worker.
    const before = await observer.query(
      'SELECT count(*) AS n FROM knowledge_freshness_state WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(before.rows[0].n), 0, 'no freshness state may exist before the scheduled run');

    // THE PRODUCTION ENTRYPOINT, invoked exactly as a scheduler invokes it:
    // real CLI, real env, real default deps. No injected client, no fake.
    const cli = await runLifecycleWorkerCli(['--lane', 'knowledge_reconciliation'], {
      NOUS_WORKER_DATABASE_URL: databaseUrl,
      NOUS_ROOT: tmpdir(),
      NOUS_PROJECT_ID: projectSlug,
      NOUS_PROJECT_SLUG: projectSlug,
    });
    assert.equal(cli.exitCode, 0, `scheduled run failed: ${cli.stdout}${cli.stderr}`);
    const parsed = JSON.parse(cli.stdout) as {
      ok: boolean; lanes: { lane: string; status: string; workUnits: number }[];
    };
    assert.equal(parsed.ok, true);
    const lane = parsed.lanes.find((item) => item.lane === 'knowledge_reconciliation');
    assert.ok(lane, 'the reconciliation lane must have run');
    assert.ok(lane.workUnits >= 1, 'the scheduled run must have reconciled the published record');

    const after = await observer.query(
      'SELECT usable_state, authority_facet, reason_code, dependency_digest FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, record.knowledgeId],
    );
    assert.equal(after.rows.length, 1, 'the scheduled worker persisted durable freshness');
    // `qualified`, not `current`, and deliberately so: a NORMATIVE record whose
    // required authority is merely `active` in public dependency state is
    // reported `normative_authority_unverified` by the existing freshness law —
    // public dependency data cannot by itself confirm normative intent. What
    // matters here is that the SCHEDULED worker derived and persisted it.
    assert.equal(after.rows[0].usable_state, 'qualified');
    assert.equal(after.rows[0].authority_facet, 'qualified');
    assert.equal(after.rows[0].reason_code, 'normative_authority_unverified');

    // The lane must ADVANCE freshness, not merely create it. Stale the record
    // through the ordinary E5 path and re-run the same scheduled entrypoint.
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3p-test', $2::jsonb, $3)`,
      [
        projectSlug,
        JSON.stringify({
          decisionId: `k3p-reach-next-${suffix}`,
          supersedesId: decisionId,
          rationale: 'superseded by a later ratified decision',
          dependents: [{ kind: 'knowledge', id: record.knowledgeId }],
        }),
        `k3p-reach-ev-idem-${suffix}`,
      ],
    );
    await drainInvalidation(observer, projectSlug);

    const second = await runLifecycleWorkerCli(['--lane', 'knowledge_reconciliation'], {
      NOUS_WORKER_DATABASE_URL: databaseUrl,
      NOUS_ROOT: tmpdir(),
      NOUS_PROJECT_ID: projectSlug,
      NOUS_PROJECT_SLUG: projectSlug,
    });
    assert.equal(second.exitCode, 0, `second scheduled run failed: ${second.stdout}${second.stderr}`);
    const secondParsed = JSON.parse(second.stdout) as { lanes: { lane: string; status: string }[] };
    const secondLane = secondParsed.lanes.find((item) => item.lane === 'knowledge_reconciliation');
    // A pass that just recorded a non-current record must not read as clean.
    assert.equal(secondLane?.status, 'degraded');

    const staled = await observer.query(
      'SELECT usable_state, authority_facet, reason_code FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, record.knowledgeId],
    );
    // The transition qualified -> stale is what proves ADVANCEMENT: the second
    // scheduled run read dependency state written after the first and rewrote
    // the verdict, rather than merely seeding a row once.
    assert.equal(staled.rows[0].usable_state, 'stale', 'the scheduled worker advanced freshness, not just seeded it');
    assert.equal(staled.rows[0].authority_facet, 'stale');
    assert.equal(staled.rows[0].reason_code, 'required_authority_superseded');

    // AND THE SCHEDULED LANE RATIFIED NOTHING. No publication, no lineage edge,
    // and no alias appeared as a side effect of an automatic run.
    const acts = await observer.query(
      `SELECT
         (SELECT count(*) FROM knowledge_publications WHERE project_id = $1) AS publications,
         (SELECT count(*) FROM knowledge_lineage_edges WHERE project_id = $1) AS lineage,
         (SELECT count(*) FROM knowledge_aliases WHERE project_id = $1) AS aliases`,
      [projectId],
    );
    assert.equal(Number(acts.rows[0].publications), 1, 'only the human-reviewed publication exists');
    assert.equal(Number(acts.rows[0].lineage), 0, 'the scheduled lane wrote no lineage act');
    assert.equal(Number(acts.rows[0].aliases), 0, 'the scheduled lane accepted no alias');
  } finally {
    await pool.end();
    await closeNousEventPool();
    await observer.end();
  }
});

test('real PostgreSQL: the 2026-09-07 migration applied its guarantees, not just its tables', { skip }, async () => {
  // Table EXISTENCE is what the harness manifest verifies, and a table can
  // exist while every rule that makes it safe is missing — a partially applied
  // or hand-edited migration leaves exactly that shape. This reads back the
  // guarantees themselves.
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  try {
    // 1. EXACT frozen-vs-applied columns, both directions. A missing column
    //    breaks a writer; an EXTRA one is an unreviewed sink the frozen list
    //    never approved.
    const frozen: Array<[string, readonly string[]]> = [
      ['knowledge_lineage_edges', KNOWLEDGE_LINEAGE_EDGE_COLUMNS],
      ['knowledge_aliases', KNOWLEDGE_ALIAS_COLUMNS],
      ['knowledge_freshness_state', KNOWLEDGE_FRESHNESS_STATE_COLUMNS],
    ];
    for (const [table, columns] of frozen) {
      const applied = await observer.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name`,
        [table],
      );
      assert.deepEqual(
        applied.rows.map((r) => String(r.column_name)).sort(),
        [...columns].sort(),
        `${table}: applied columns must equal the frozen contract exactly`,
      );
    }

    // 2. IMMUTABILITY TRIGGERS are actually installed on both append-only
    //    tables. Without them every "immutable" claim is enforced by nothing.
    const triggers = await observer.query(
      `SELECT c.relname AS table_name, t.tgname
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal
          AND c.relname IN ('knowledge_lineage_edges', 'knowledge_aliases')`,
    );
    const triggered = new Set(triggers.rows.map((r) => String(r.table_name)));
    assert.ok(triggered.has('knowledge_lineage_edges'), 'lineage must carry an immutability trigger');
    assert.ok(triggered.has('knowledge_aliases'), 'aliases must carry an immutability trigger');

    // 3. ACCEPTED-ALIAS UNIQUENESS is a PARTIAL index. A plain unique index
    //    would forbid the ordinary case of several proposals or retired rows
    //    for one term; no index at all would let one term name two records.
    const partial = await observer.query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'knowledge_aliases'
          AND indexname = 'uq_knowledge_aliases_accepted'`,
    );
    assert.equal(partial.rows.length, 1, 'the accepted-alias uniqueness index must exist');
    const indexDef = String(partial.rows[0].indexdef);
    assert.match(indexDef, /UNIQUE/i);
    assert.match(indexDef, /WHERE .*review_state = 'accepted'/i, 'uniqueness must be scoped to ACCEPTED rows only');
    for (const column of ['project_id', 'context_id', 'knowledge_kind', 'normalized_term']) {
      assert.match(indexDef, new RegExp(column), `the index must key on ${column}`);
    }

    // 4. SELF-RATIFY CHECKS exist on every table that records a review. These
    //    are the structural half of "an LLM may propose but never ratify".
    const checks = await observer.query(
      `SELECT rel.relname AS table_name, con.conname, pg_get_constraintdef(con.oid) AS def
         FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE con.contype = 'c'
          AND rel.relname IN ('knowledge_lineage_edges', 'knowledge_aliases')
          AND pg_get_constraintdef(con.oid) ILIKE '%reviewer_id%proposer_id%'`,
    );
    const selfRatify = new Map(checks.rows.map((r) => [String(r.table_name), String(r.def)]));
    assert.ok(selfRatify.has('knowledge_lineage_edges'), 'lineage must refuse producer self-PASS in the database');
    assert.ok(selfRatify.has('knowledge_aliases'), 'aliases must refuse producer self-PASS in the database');
    for (const def of selfRatify.values()) assert.match(def, /<>/, 'the check must require DISTINCT identities');

    // 5. The alias check is deliberately conditional: a PROPOSAL is
    //    non-authoritative and may be self-raised, so requiring a distinct
    //    reviewer there would make raising one impossible.
    assert.match(String(selfRatify.get('knowledge_aliases')), /proposed/);
  } finally {
    await observer.end();
  }
});

test('real PostgreSQL: no raw body, prompt, or transcript reaches any new durable table', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  try {
    // Every column of the three new tables, checked against the forbidden-sink
    // vocabulary. A future ALTER adding a raw column fails this test.
    const columns = await observer.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('knowledge_lineage_edges', 'knowledge_aliases', 'knowledge_freshness_state')`,
    );
    assert.ok(columns.rows.length > 0, 'the new tables must exist');
    const forbidden = /(^|_)(content|body|prompt|transcript|stdout|stderr|response|payload|secret|token|credential|model|provider|account)$/;
    for (const row of columns.rows) {
      assert.doesNotMatch(
        String(row.column_name), forbidden,
        `${row.table_name}.${row.column_name} is a forbidden raw sink`,
      );
    }

    // And no similarity column can enable an auto-merge.
    const similarity = /(score|distance|similarity|embedding|confidence|vector)/;
    for (const row of columns.rows) {
      assert.doesNotMatch(
        String(row.column_name), similarity,
        `${row.table_name}.${row.column_name} would enable similarity matching`,
      );
    }
  } finally {
    await observer.end();
  }
});
