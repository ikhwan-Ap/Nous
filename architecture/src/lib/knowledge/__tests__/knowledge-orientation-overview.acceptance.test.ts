/**
 * K4 orientation knowledge overview — guarded isolated PostgreSQL acceptance.
 *
 * The sibling logic suite (`orientation-overview.test.ts`) drives
 * `resolveOrientationKnowledgeOverview` against a hand-written fake client. It
 * proves the statement TEXT, the parameter binding, and the caller's branching,
 * and it is the right tool for those. It cannot prove any of the claims below,
 * because every one of them is a property of a real server operating on real
 * rows rather than of the strings the caller emits:
 *
 *   * EXPLICIT DISABLE COSTS NOTHING. False or malformed flag values issue
 *     ZERO statements against a live connection; an absent flag enables reads.
 *     A fake can only show that a
 *     stub was not called; only a real client proves no query reached
 *     PostgreSQL.
 *
 *   * SCOPE IS STRUCTURAL, NOT CONVENTIONAL. With two REAL projects present in
 *     the same database, each holding real admitted and published records, the
 *     overview for one contains nothing belonging to the other. A fake client
 *     answers whatever its author wrote; here the foreign rows genuinely exist
 *     and the `$1::uuid` scope is what excludes them.
 *
 *   * THE BOUND IS THE LISTING, ON REAL DATA. With 65 real records in one
 *     project, the listing asks for exactly 64 + 1 sentinel, the sentinel is
 *     disclosed, and the 65th identity is NEVER resolved. On a fake the row
 *     count is fabricated; here the LIMIT is executed by the server.
 *
 *   * IT IS READ-ONLY. A durable snapshot of every knowledge table is identical
 *     before and after repeated resolution. Only a real database can be
 *     mutated, so only a real database can prove it was not.
 *
 * NOTHING IS HAND-INSERTED INTO A KNOWLEDGE TABLE. Every record reaches
 * PostgreSQL through the accepted production chain exactly as the sibling K3
 * acceptance suites drive it: promoted artifact -> evidence binding -> K1 job ->
 * lease -> K2 capsule dispatch -> `admitKnowledgeVersion` -> reviewed
 * `publishKnowledgeVersion`. The only direct INSERT is into `projects`, which is
 * a lifecycle table and the same fixture the sibling suites use.
 *
 * ONE CAPSULE, MANY RECORDS — deliberate, and it is the real shape. A bounded
 * semantic capsule returns a proposal covering many terms, so the admission
 * statement is keyed by (knowledge_id, operation_id) rather than by operation
 * alone. Seeding 65 records from one dispatched capsule exercises that contract
 * as production uses it, instead of inventing 65 unrelated dispatches.
 *
 * THE COUNTING CLIENT IS A PASS-THROUGH, NOT A DOUBLE. Every statement it
 * records is forwarded verbatim to a real `pg.Pool` and executed by the server;
 * the wrapper only observes. Counting is the whole point: "no 65th resolution"
 * is a claim about how many statements ran, which cannot be read off a result.
 *
 * Ceiling: the bounded read-only caller only. No orientation delivery, no
 * scheduling, no worker lane, no manifest publication, and no model or host call
 * is exercised here, because none of those is what this module does.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { appendNousEvent } from '../../events/store.js';
import { projectPendingDecisionInvalidations } from '../../lifecycle/decision-invalidation-worker.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import { admitKnowledgeVersion, type KnowledgeVersionCandidate } from '../canonical-identity.js';
import { OVERVIEW_ITEM_MAX, OVERVIEW_MAX_BYTES } from '../knowledge-overview.js';
import { reconcileKnowledgeFreshness } from '../freshness-reconciliation.js';
import { publishKnowledgeVersion, type KnowledgePublicationCandidate } from '../publication.js';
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
import {
  ORIENTATION_OVERVIEW_RECORD_MAX,
  resolveOrientationKnowledgeOverview,
} from '../orientation-overview.js';
import { summarizeKnowledgeOverview } from '../../lifecycle/orientation-projection-worker.js';
import { composeMandatoryTaskProjection } from '../../context/mandatory-task-projection.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const ENABLED = { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: 'true' } as NodeJS.ProcessEnv;

const binding: SemanticCapsuleBinding = {
  claimId: 'k4ov-claim-1',
  criterionId: 'k4ov-criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

/**
 * A pass-through observer over a REAL pool.
 *
 * It forwards every statement unchanged and returns the server's own rows, so
 * the code under test is talking to PostgreSQL and nothing is simulated. The
 * recorded list exists because the bound this suite proves — "64 resolutions and
 * never a 65th" — is a statement about work performed, which no result set
 * reports.
 */
type Recorded = { sql: string; params?: unknown[] };

function observedClient(pool: pg.Pool): {
  statements: Recorded[];
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
} {
  const statements: Recorded[] = [];
  return {
    statements,
    async query(sql: string, params?: unknown[]) {
      statements.push({ sql, params });
      const result = await pool.query(sql, params as any[] | undefined);
      return { rows: result.rows, rowCount: result.rowCount ?? undefined };
    },
  };
}

/** The K3 resolution statement is the only one opening `WITH scope AS`. */
const isResolution = (s: Recorded): boolean => /WITH scope AS/.test(s.sql);
const isListing = (s: Recorded): boolean =>
  /FROM knowledge_records/.test(s.sql) && !isResolution(s);
const isScopeRead = (s: Recorded): boolean =>
  /FROM projects/.test(s.sql) && !isResolution(s);

function authority(projectId: string, claimId: string): EvidenceCandidate {
  return {
    projectId,
    claimId,
    tier: 'A',
    producer: { producerId: 'k4ov-fixture-producer' },
    proposer: { actorId: 'k4ov-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k4ov-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k4ov-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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
  const nousRoot = join(tmpdir(), `nous-k4ov-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k4ov-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k4ov-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k4ov-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k4ov-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k4ov-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k4ov-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k4ov-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k4ov-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k4ov-claim-${opts.label}-${opts.suffix}`),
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
type Dispatched = { capsule: SemanticCapsule; fence: DispatchFence };

/** The whole real chain, once: artifact -> binding -> job -> lease -> capsule. */
async function seedDispatchedCapsule(observer: pg.Client, pool: pg.Pool, opts: {
  projectId: string;
  projectSlug: string;
  suffix: string;
  label: string;
  operationKey: string;
  sourceClass: AcceptedEvidenceMetadata['sourceClass'];
}): Promise<Dispatched> {
  const bytes = Buffer.from(`k4ov-source-${opts.label}-${opts.suffix}\n`, 'utf8');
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

  const holderId = `k4ov-worker-${opts.label}`;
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

  const dispatched = await recordCapsuleIdentity(
    pool as never,
    identityFor(built.value, { leaseId: holderId, attempt: 1 }),
  );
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

/**
 * Admit ONE real version under an already-dispatched capsule.
 *
 * The version surface is keyed by (knowledge_id, operation_id), so one bounded
 * capsule legitimately carries many distinct records — which is exactly how a
 * semantic proposal arrives.
 */
async function admitUnder(pool: pg.Pool, seed: Dispatched, opts: {
  projectId: string;
  contextId: string;
  localKey: string;
  displayLabel: string;
  statement: string;
}): Promise<{ knowledgeId: string; versionNo: number; statementDigest: string }> {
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
  return {
    knowledgeId: admitted.identity.knowledgeId,
    versionNo: admitted.stored.versionNo,
    statementDigest: admitted.stored.statementDigest,
  };
}

async function publishOne(
  pool: pg.Pool,
  projectId: string,
  projectSlug: string,
  knowledgeId: string,
  operationId: string,
  governingDecisionId: string | null = null,
): Promise<void> {
  const candidate: KnowledgePublicationCandidate = {
    projectId,
    knowledgeId,
    versionNo: 1,
    tier: 'B',
    reviewer: { actorId: 'k4ov-reviewer-1', clearance: 'user', automatic: false, llmBacked: false },
    producerId: 'k4ov-producer-1',
    governingDecisionId,
    relations: [],
    batchId: 'k4ov-batch-1',
    operationId,
  } as KnowledgePublicationCandidate;
  const published = await publishKnowledgeVersion(pool as never, candidate, projectSlug);
  assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
}

async function ratifyDecision(observer: pg.Client, projectSlug: string, decisionId: string): Promise<void> {
  const now = new Date().toISOString();
  const event = await appendNousEvent({
    schemaVersion: '1',
    idempotencyKey: `k4ov-ratify-${randomUUID()}`,
    projectId: projectSlug,
    sessionId: `k4ov-session-${randomUUID()}`,
    hostEventId: `k4ov-host-${randomUUID()}`,
    eventClass: 'DECISION_EVENT',
    source: 'pm-controller',
    type: 'lifecycle:decision:ratified',
    subject: { type: 'decision', id: decisionId },
    generation: 0,
    trustLevel: 'canonical',
    correlationId: `k4ov-correlation-${randomUUID()}`,
    occurredAt: now,
    receivedAt: now,
    payload: { decisionId, dependents: [] },
  }, { client: observer as never });
  assert.equal(event.ok, true, `decision event persistence failed: ${JSON.stringify(event)}`);

  // The worker is observe-then-consume: the first call after a new event records
  // the watermark and truthfully reports that work is waiting to settle. That is
  // not the drain loop. Once the watermark is durable, any later halt is a real
  // failure and must surface at this boundary rather than as a missing item.
  const observed = await projectPendingDecisionInvalidations({
    projectId: projectSlug,
    client: observer as never,
    limit: 100,
  });
  assert.equal(observed.ok, true, `decision watermark observation failed: ${observed.ok ? '' : observed.error}`);
  assert.ok(observed.ok);
  assert.equal(observed.eventsProcessed, 0, 'watermark observation must not consume the new decision');
  assert.equal(observed.halted, true, 'new decision must be disclosed as waiting for settled consumption');

  let quiescent = false;
  for (let pass = 0; pass < 10; pass += 1) {
    const run = await projectPendingDecisionInvalidations({
      projectId: projectSlug,
      client: observer as never,
      limit: 100,
    });
    assert.equal(run.ok, true, `decision projection failed: ${run.ok ? '' : run.error}`);
    if (!run.ok) break;
    assert.equal(run.halted, false, 'decision projection halted before authority became readable');
    if (run.eventsProcessed === 0) {
      quiescent = true;
      break;
    }
  }
  assert.equal(quiescent, true, 'decision projection did not reach quiescence within 10 passes');
}

async function newProject(observer: pg.Client, name: string): Promise<{ projectId: string; projectSlug: string; suffix: string }> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k4ov-${name}-${suffix}`;
  await observer.query(
    'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
    [projectId, projectSlug, `K4OV ${name}`],
  );
  return { projectId, projectSlug, suffix };
}

/** A project-scoped durable snapshot of every knowledge surface this caller could touch. */
async function knowledgeSnapshot(observer: pg.Client, projectId: string): Promise<string> {
  const rows = await observer.query(
    `SELECT
       (SELECT count(*) FROM knowledge_records WHERE project_id = $1) AS records,
       (SELECT count(*) FROM knowledge_record_versions WHERE project_id = $1) AS versions,
       (SELECT count(*) FROM knowledge_publications WHERE project_id = $1) AS publications,
       (SELECT count(*) FROM knowledge_relations WHERE project_id = $1) AS relations,
       (SELECT count(*) FROM knowledge_capsule_identity WHERE project_id = $1) AS capsules,
       (SELECT count(*) FROM knowledge_jobs WHERE project_id = $1) AS jobs,
       (SELECT count(*) FROM knowledge_lineage_edges WHERE project_id = $1) AS lineage,
       (SELECT count(*) FROM knowledge_aliases WHERE project_id = $1) AS aliases,
       (SELECT count(*) FROM knowledge_freshness_state WHERE project_id = $1) AS freshness,
       (SELECT count(*) FROM decision_dependency_edges WHERE project_id = (SELECT slug FROM projects WHERE id = $1)) AS edges,
       (SELECT coalesce(max(updated_at)::text, '') FROM knowledge_records WHERE project_id = $1) AS watermark,
       (SELECT coalesce(max(recorded_at)::text, '') FROM knowledge_record_versions WHERE project_id = $1) AS vwatermark`,
    [projectId],
  );
  return JSON.stringify(rows.rows[0]);
}

// ---------------------------------------------------------------------------

test('real PostgreSQL: explicit disabled or malformed flags issue ZERO statements; absent flag enables reads', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'off');
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'off',
      operationKey: 'k4ov-op-off', sourceClass: 'architecture',
    });
    const { knowledgeId } = await admitUnder(pool, seed, {
      projectId, contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });
    await publishOne(pool, projectId, projectSlug, knowledgeId, 'k4ov-pub-off');

    // The project genuinely HAS published knowledge, so a query would have
    // found something. That is what makes zero statements meaningful.
    const present = await observer.query(
      'SELECT count(*) AS n FROM knowledge_records WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(present.rows[0].n), 1);

    const before = await knowledgeSnapshot(observer, projectId);

    for (const value of ['false', '', 'invalid']) {
      const env = { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: value };
      const client = observedClient(pool);
      const resolved = await resolveOrientationKnowledgeOverview(
        { databaseUrl, lifecycleProjectId: 'life-off', registeredProjectSlug: projectSlug },
        { client, env },
      );
      assert.equal(resolved, null, 'explicit disabled or malformed flags must disable K4 consumption');
      // THE CLAIM: not merely "returned null", but "cost nothing". No scope
      // read, no listing, no resolution reached the server.
      assert.equal(client.statements.length, 0, 'the disabled path must issue no SQL at all');
    }

    assert.equal(await knowledgeSnapshot(observer, projectId), before, 'the disabled path must not mutate durable state');
    const enabledClient = observedClient(pool);
    const defaultOverview = await resolveOrientationKnowledgeOverview(
      { databaseUrl, lifecycleProjectId: 'life-off', registeredProjectSlug: projectSlug },
      { client: enabledClient, env: {} },
    );
    assert.ok(defaultOverview, 'an absent flag uses the current default-on behavior');
    assert.ok(enabledClient.statements.length > 0);
    assert.equal(defaultOverview.overview.items[0]?.knowledgeId, knowledgeId);
    assert.equal(await knowledgeSnapshot(observer, projectId), before, 'default-on reads must not mutate durable state');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an enabled resolution is scoped to its own project and structurally excludes a foreign one', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const home = await newProject(observer, 'home');
    const foreign = await newProject(observer, 'foreign');

    const homeSeed = await seedDispatchedCapsule(observer, pool, {
      projectId: home.projectId, projectSlug: home.projectSlug, suffix: home.suffix,
      label: 'home', operationKey: 'k4ov-op-home', sourceClass: 'architecture',
    });
    const foreignSeed = await seedDispatchedCapsule(observer, pool, {
      projectId: foreign.projectId, projectSlug: foreign.projectSlug, suffix: foreign.suffix,
      label: 'foreign', operationKey: 'k4ov-op-foreign', sourceClass: 'architecture',
    });

    // The SAME three terms exist in both projects. Identity is project-scoped,
    // so the two sets of knowledge ids are disjoint despite identical keys —
    // which is exactly what makes the exclusion structural rather than lexical.
    const terms = ['settlement window', 'dispatch window', 'invoice window'];
    const homeIds: string[] = [];
    const foreignIds: string[] = [];
    for (const [index, term] of terms.entries()) {
      homeIds.push((await admitUnder(pool, homeSeed, {
        projectId: home.projectId, contextId: 'ordering-domain',
        localKey: term, displayLabel: term,
        statement: `The home project states ${term}.`,
      })).knowledgeId);
      foreignIds.push((await admitUnder(pool, foreignSeed, {
        projectId: foreign.projectId, contextId: 'ordering-domain',
        localKey: term, displayLabel: term,
        statement: `The foreign project states ${term}.`,
      })).knowledgeId);
      await publishOne(pool, home.projectId, home.projectSlug, homeIds[index], `k4ov-pub-home-${index}`);
      await publishOne(pool, foreign.projectId, foreign.projectSlug, foreignIds[index], `k4ov-pub-foreign-${index}`);
    }
    assert.equal(new Set([...homeIds, ...foreignIds]).size, 6, 'project scope must make the identities disjoint');

    const client = observedClient(pool);
    const resolved = await resolveOrientationKnowledgeOverview(
      { databaseUrl, lifecycleProjectId: 'life-home', registeredProjectSlug: home.projectSlug },
      { client, env: ENABLED },
    );
    assert.ok(resolved, 'a project with published knowledge must produce an overview');

    // The durable binding is the HOME project, resolved from its slug.
    assert.equal(resolved.knowledgeProjectId, home.projectId);
    assert.equal(resolved.overview.projectId, home.projectId);
    assert.equal(resolved.overview.contractVersion, 'knowledge_overview/v2');
    assert.equal(resolved.listingTruncated, false);

    // Only this project's records were considered, and all of them resolved as
    // real published authority through the genuine K3 resolver.
    assert.equal(resolved.overview.consideredCount, terms.length);
    assert.equal(resolved.overview.authoritativeCount, terms.length);
    assert.equal(resolved.overview.degradedCount, 0);
    assert.equal(resolved.overview.attention, 'none');

    // STRUCTURAL EXCLUSION, item by item.
    const seen = resolved.overview.items.map((item) => item.knowledgeId).sort();
    assert.deepEqual(seen, [...homeIds].sort());
    for (const item of resolved.overview.items) {
      assert.equal(item.projectId, home.projectId);
    }
    // No foreign identity appears anywhere in the serialized projection.
    const serialized = JSON.stringify(resolved.overview);
    for (const foreignId of foreignIds) {
      assert.equal(serialized.includes(foreignId), false, `the overview leaked foreign record ${foreignId}`);
    }
    assert.equal(serialized.includes(foreign.projectId), false, 'the overview leaked the foreign project id');

    // The scope was resolved ONCE, from the slug, and the listing was bound to
    // the trusted UUID rather than to any caller-supplied value.
    const scopeReads = client.statements.filter(isScopeRead);
    assert.equal(scopeReads.length, 1, 'the scope is resolved once, not per record');
    assert.equal(scopeReads[0].params?.[0], home.projectSlug);
    const listing = client.statements.find(isListing);
    assert.ok(listing, 'the caller must list candidate identities');
    assert.equal(listing.params?.[0], home.projectId);
    // One resolution per listed identity, and not one more.
    assert.equal(client.statements.filter(isResolution).length, terms.length);

    // END-TO-END: the orientation worker's own validator accepts these bytes,
    // bound to the same durable project the caller resolved.
    const summary = summarizeKnowledgeOverview(resolved.overview, home.projectId);
    assert.equal(summary.consideredCount, terms.length);
    assert.equal(summary.authoritativeCount, terms.length);
    assert.equal(summary.attention, 'none');
    assert.match(summary.overviewDigest, /^sha256:[0-9a-f]{64}$/);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: task composition consumes project-scoped exact knowledge as P2 while preserving P0', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'task-context');
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'task-context',
      operationKey: 'k4ov-op-task-context', sourceClass: 'architecture',
    });
    const exact = await admitUnder(pool, seed, {
      projectId, contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });
    await publishOne(pool, projectId, projectSlug, exact.knowledgeId, 'k4ov-pub-task-context');

    const lifecycleProjectId = `life-task-${suffix}`;
    const taskId = `task-${suffix}`;
    const p0 = ([
      ['active_task', taskId, '1'],
      ['acceptance_criterion', `${taskId}.acceptance`, '2'],
      ['scope_bound', `${taskId}.scope`, '3'],
      ['stop_condition', `${taskId}.stop`, '4'],
    ] as const).map(([kind, recordId, digit]) => ({
      projectId: lifecycleProjectId,
      kind,
      recordId,
      version: 1,
      digest: digit.repeat(64),
      availability: 'current' as const,
    }));
    const knowledgeClient = observedClient(pool);
    const projected = await composeMandatoryTaskProjection({
      projectId: lifecycleProjectId,
      planId: `plan-${suffix}`, runId: `run-${suffix}`, bindingGeneration: 1,
      capsuleDigest: 'c'.repeat(64),
      taskId,
      capsuleId: `capsule-${suffix}`,
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
      databaseUrl,
    }, {
      env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
      registeredProjectSlug: projectSlug,
      resolveSnapshot: async () => ({
        ok: true,
        sources: p0,
        sourceStateDigest: `sha256:${'a'.repeat(64)}`,
        watermark: '1',
      }),
      resolveKnowledgeOverview: (input) => resolveOrientationKnowledgeOverview(
        input,
        { client: knowledgeClient, env: ENABLED },
      ),
    });

    assert.ok(projected);
    const records = projected.compiled.records;
    assert.equal(records.filter((record) => record.priority === 'P0').length, 4);
    const p2 = records.filter((record) => record.priority === 'P2');
    assert.deepEqual(p2, [{
      projectId: lifecycleProjectId,
      recordId: exact.knowledgeId,
      version: exact.versionNo,
      digest: exact.statementDigest,
      priority: 'P2',
      authorityClass: 'descriptive_knowledge',
      inclusionReasons: ['exact_knowledge'],
      state: 'current',
    }]);
    assert.equal(JSON.stringify(projected).includes(projectId), false, 'durable knowledge UUID must not cross into task context');
    assert.equal(knowledgeClient.statements.filter(isScopeRead).length, 1);
    assert.equal(knowledgeClient.statements.filter(isResolution).length, 1);

    const disabledClient = observedClient(pool);
    const disabledOverview = await composeMandatoryTaskProjection({
      projectId: lifecycleProjectId,
      planId: `plan-${suffix}`, runId: `run-${suffix}`, bindingGeneration: 1,
      capsuleDigest: 'c'.repeat(64),
      taskId,
      capsuleId: `capsule-${suffix}`,
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
      databaseUrl,
    }, {
      env: { NOUS_MANDATORY_CONTEXT_TASK_ENABLED: 'true' },
      registeredProjectSlug: projectSlug,
      resolveSnapshot: async () => ({
        ok: true,
        sources: p0,
        sourceStateDigest: `sha256:${'a'.repeat(64)}`,
        watermark: '1',
      }),
      resolveKnowledgeOverview: (input) => resolveOrientationKnowledgeOverview(
        input,
        { client: disabledClient, env: { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: 'false' } },
      ),
    });
    assert.ok(disabledOverview);
    assert.equal(disabledOverview.compiled.records.length, 4);
    assert.equal(disabledClient.statements.length, 0, 'overview flag off must issue zero knowledge SQL');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: reconciliation keeps governed authority degraded while descriptive knowledge retains its exact tuple', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'authority');
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'authority',
      operationKey: 'k4ov-op-authority', sourceClass: 'ratified_decision',
    });
    const governed = await admitUnder(pool, seed, {
      projectId, contextId: 'ordering-domain', localKey: 'mandatory settlement window',
      displayLabel: 'Mandatory Settlement Window',
      statement: 'Settlement must complete within the ratified window.',
    });
    const descriptive = await admitUnder(pool, seed, {
      projectId, contextId: 'ordering-domain', localKey: 'observed dispatch window',
      displayLabel: 'Observed Dispatch Window',
      statement: 'Dispatch currently completes within the observed window.',
    });
    const decisionId = `k4ov-decision-${suffix}`;
    await publishOne(pool, projectId, projectSlug, governed.knowledgeId, 'k4ov-pub-governed', decisionId);
    await publishOne(pool, projectId, projectSlug, descriptive.knowledgeId, 'k4ov-pub-descriptive');
    await ratifyDecision(observer, projectSlug, decisionId);

    // The real durable reconciliation lane is the authority boundary. It reads the
    // active decision store but deliberately persists governed normative material
    // as qualified/unverified; decision-id presence alone cannot ratify intent.
    const reconciliation = await reconcileKnowledgeFreshness(pool as never, {
      projectId, projectSlug, limit: 50,
    });
    assert.ok(reconciliation.ok, `reconciliation failed: ${JSON.stringify(reconciliation)}`);
    assert.equal(reconciliation.reconciled, 2);
    assert.equal(reconciliation.degraded, 1);
    const freshness = await observer.query(
      `SELECT knowledge_id, usable_state, authority_facet, reason_code
         FROM knowledge_freshness_state
        WHERE project_id = $1
        ORDER BY knowledge_id`,
      [projectId],
    );
    const governedFreshness = freshness.rows.find((row) => row.knowledge_id === governed.knowledgeId);
    assert.ok(governedFreshness);
    assert.equal(governedFreshness.usable_state, 'qualified');
    assert.equal(governedFreshness.authority_facet, 'qualified');
    assert.equal(governedFreshness.reason_code, 'normative_authority_unverified');

    const before = await knowledgeSnapshot(observer, projectId);
    const resolved = await resolveOrientationKnowledgeOverview(
      { databaseUrl, lifecycleProjectId: 'life-authority', registeredProjectSlug: projectSlug },
      { client: observedClient(pool), env: ENABLED },
    );
    assert.ok(resolved);
    assert.equal(resolved.overview.authoritativeCount, 1);
    assert.equal(resolved.overview.degradedCount, 1);
    assert.equal(resolved.overview.items.length, 1);

    const item = resolved.overview.items[0]!;
    assert.equal(item.knowledgeId, descriptive.knowledgeId);
    assert.equal(item.versionNo, descriptive.versionNo);
    assert.equal(item.statementDigest, descriptive.statementDigest);
    assert.equal(item.authorityClass, 'descriptive_knowledge');
    assert.equal(
      JSON.stringify(resolved.overview).includes(governed.knowledgeId),
      false,
      'qualified normative identity must remain inside an anonymous degraded count',
    );
    assert.equal(await knowledgeSnapshot(observer, projectId), before, 'overview resolution remains read-only after reconciliation');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: 65 real records yield a 64+1 listing, a disclosed sentinel, and never a 65th resolution', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'ceiling');
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'ceiling',
      operationKey: 'k4ov-op-ceiling', sourceClass: 'architecture',
    });

    // One MORE than the ceiling, so the sentinel has something real to find.
    const total = ORIENTATION_OVERVIEW_RECORD_MAX + 1;
    const admitted: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const term = `candidate ${String(index).padStart(3, '0')}`;
      const { knowledgeId } = await admitUnder(pool, seed, {
        projectId, contextId: 'ordering-domain',
        localKey: term, displayLabel: term,
        statement: `The project states ${term}.`,
      });
      admitted.push(knowledgeId);
      // PUBLISHED, not merely admitted. An unpublished record resolves as a
      // degraded count, which would exercise the listing bound but never the
      // producer's item cap — and the item cap is the half of the bound that
      // decides what a session actually receives.
      await publishOne(pool, projectId, projectSlug, knowledgeId, `k4ov-pub-ceil-${index}`);
    }
    assert.equal(new Set(admitted).size, total, 'each candidate must be a distinct identity');

    // The rows genuinely exist in PostgreSQL — the bound is not an artifact of
    // a short fixture.
    const durable = await observer.query(
      'SELECT count(*) AS n FROM knowledge_records WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(durable.rows[0].n), total);

    const client = observedClient(pool);
    const resolved = await resolveOrientationKnowledgeOverview(
      { databaseUrl, lifecycleProjectId: 'life-ceiling', registeredProjectSlug: projectSlug },
      { client, env: ENABLED },
    );
    assert.ok(resolved);

    // THE BOUND. The listing asked for the ceiling plus exactly one sentinel...
    const listing = client.statements.find(isListing);
    assert.ok(listing);
    assert.equal(listing.params?.[0], projectId);
    assert.equal(listing.params?.[1], ORIENTATION_OVERVIEW_RECORD_MAX + 1);
    assert.match(listing.sql, /LIMIT/);

    // ...the sentinel is DISCLOSED rather than hidden...
    assert.equal(resolved.listingTruncated, true, 'the unseen sentinel must be disclosed');
    assert.equal(resolved.overview.consideredCount, ORIENTATION_OVERVIEW_RECORD_MAX);

    // ...and it NEVER became a 65th read. This is the claim that matters: the
    // sentinel proves more exists without widening the work.
    assert.equal(
      client.statements.filter(isResolution).length,
      ORIENTATION_OVERVIEW_RECORD_MAX,
      'the sentinel must not become a 65th K3 resolution',
    );

    // The whole pass is three statement shapes and nothing else.
    assert.equal(client.statements.filter(isScopeRead).length, 1);
    assert.equal(client.statements.filter(isListing).length, 1);
    assert.equal(
      client.statements.length,
      1 + 1 + ORIENTATION_OVERVIEW_RECORD_MAX,
      'the bounded pass issues exactly one scope read, one listing, and one resolution per candidate',
    );

    // These realistic v2 records fit all 32 declared item slots under the raised
    // serialized ceiling; independently, near-limit keys still exercise byte_cap
    // in the pure producer suite.
    assert.equal(resolved.overview.truncated, true);
    assert.equal(resolved.overview.items.length, OVERVIEW_ITEM_MAX);
    assert.equal(resolved.overview.truncationReason, 'item_cap');
    assert.ok(Buffer.byteLength(JSON.stringify(resolved.overview), 'utf8') <= OVERVIEW_MAX_BYTES);
    // Still within everything the orientation worker will accept. Pass the
    // listing disclosure explicitly so the private scheduler-to-worker seam is
    // proven end to end rather than only on the caller result.
    const summary = summarizeKnowledgeOverview(
      resolved.overview,
      projectId,
      resolved.listingTruncated,
    );
    assert.equal(summary.truncated, true);
    assert.equal(summary.consideredCount, ORIENTATION_OVERVIEW_RECORD_MAX);
    assert.equal(summary.listingTruncated, true);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: resolution is READ-ONLY — durable state is identical before and after', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'readonly');
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'readonly',
      operationKey: 'k4ov-op-readonly', sourceClass: 'architecture',
    });
    const terms = ['settlement window', 'dispatch window'];
    for (const [index, term] of terms.entries()) {
      const { knowledgeId } = await admitUnder(pool, seed, {
        projectId, contextId: 'ordering-domain',
        localKey: term, displayLabel: term,
        statement: `The project states ${term}.`,
      });
      await publishOne(pool, projectId, projectSlug, knowledgeId, `k4ov-pub-ro-${index}`);
    }

    // `updated_at` on knowledge_records is a watermark for "when did this record
    // last say something new". A read that moved it would make every consumer's
    // staleness check a lie, so it is captured in the snapshot explicitly.
    const before = await knowledgeSnapshot(observer, projectId);

    let first: string | null = null;
    for (let pass = 0; pass < 3; pass += 1) {
      const resolved = await resolveOrientationKnowledgeOverview(
        { databaseUrl, lifecycleProjectId: 'life-readonly', registeredProjectSlug: projectSlug },
        { client: observedClient(pool), env: ENABLED },
      );
      assert.ok(resolved);
      assert.equal(resolved.knowledgeProjectId, projectId);
      assert.equal(resolved.overview.authoritativeCount, terms.length);
      // Repeated resolution over unchanged state is deterministic: the same
      // project state must always project the same bytes.
      const serialized = JSON.stringify(resolved.overview);
      if (first === null) first = serialized;
      else assert.equal(serialized, first, 'the same durable state must project identical bytes');
    }

    assert.equal(await knowledgeSnapshot(observer, projectId), before, 'resolution must not mutate durable state');
  } finally {
    await pool.end();
    await observer.end();
  }
});
