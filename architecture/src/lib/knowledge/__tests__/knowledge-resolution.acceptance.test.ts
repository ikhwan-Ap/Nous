/**
 * K3→K4 current published-version resolution — guarded isolated PostgreSQL
 * acceptance.
 *
 * The sibling logic suite asserts the request gate, the frozen SQL text, and the
 * interpretation of every durable signal against fabricated rows. Only a real
 * server can prove the claims that matter here, because every one of them is a
 * property of live data rather than of the statement's text:
 *
 *   * an admitted-but-unpublished version does not resolve as authority, and the
 *     gap between admitted and published is disclosed rather than closed;
 *   * a reviewed publication resolves as current authority across a NEW
 *     connection, so nothing depends on session state;
 *   * a NEWER publication supersedes an older one deterministically while the
 *     older one remains queryable as immutable history;
 *   * the resolver reads E5's REAL freshness state: after the EXISTING
 *     invalidation worker stales a knowledge dependent, resolution reports
 *     `stale` rather than silently continuing to serve it as current — proven by
 *     driving the ordinary decision-supersession path, with no
 *     knowledge-specific code in it;
 *   * a governing decision whose authority row E5 has not ingested yet is
 *     `qualified` / unverified rather than `current`;
 *   * a declared `conflicts_with` relation fails closed;
 *   * cross-project and cross-context reads find nothing, structurally;
 *   * resolution is READ-ONLY — a full durable snapshot is byte-identical
 *     before and after;
 *   * no raw body, prompt, transcript, or output can appear in a resolution.
 *
 * It builds the WHOLE real chain exactly as K3-A and K3-B do: project, promoted
 * artifact, evidence binding, K1 job, lease, K2 capsule dispatch, admitted
 * version, reviewed publication. Nothing is hand-inserted into a knowledge table.
 *
 * Ceiling: single-record current-authority resolution and bounded immutable
 * history. No capsule compilation, context budgeting, composition traversal,
 * orientation delivery, or UI is exercised, because none is built in this slice.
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
import { publishKnowledgeVersion, type KnowledgePublicationCandidate } from '../publication.js';
import {
  K3_RESOLUTION_CONTRACT,
  RESOLVED_KNOWLEDGE_KEYS,
  listKnowledgePublicationHistory,
  resolveCurrentKnowledge,
  type KnowledgeResolutionRequest,
} from '../resolution.js';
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

const binding: SemanticCapsuleBinding = {
  claimId: 'k3r-claim-1',
  criterionId: 'k3r-criterion-1',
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
    producer: { producerId: 'k3r-fixture-producer' },
    proposer: { actorId: 'k3r-fixture-proposer', clearance: 'host', automatic: false, llmBacked: false },
    inspection: {
      inspector: { actorId: 'k3r-fixture-inspector', clearance: 'host', automatic: false, llmBacked: false },
      projectId,
      anchorOutcome: 'current',
      containmentOk: true,
      digestOk: true,
      forbiddenDataFound: false,
    },
    promoter: { actorId: 'k3r-fixture-promoter', clearance: 'host', automatic: false, llmBacked: false },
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
  const nousRoot = join(tmpdir(), `nous-k3r-${opts.suffix}`);
  const relativePath = `evidence/${opts.label}.md`;
  const absolutePath = join(nousRoot, 'projects', opts.projectSlug, 'runtime', ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, opts.bytes);

  const ingestionId = `k3r-ing-${opts.label}-${opts.suffix}`;
  const intake = admission(opts.projectId, ingestionId, digest, opts.bytes.byteLength);
  const sanitizer = deriveSanitizerReceipt({
    projectId: opts.projectId,
    ingestionId,
    sanitizerId: 'k3r-fixture-sanitizer',
    sanitizerVersion: '1',
    inputDigest: digest,
    inputSizeBytes: opts.bytes.byteLength,
    outputDigest: digest,
    outputSizeBytes: opts.bytes.byteLength,
  });
  assert.ok(sanitizer.ok);

  const artifactId = `k3r-art-${opts.label}-${opts.suffix}`;
  const input: PromotionInput = {
    nousRoot,
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    artifactId,
    eventId: `k3r-ev-${opts.label}-${opts.suffix}`,
    pointer: `nous://project/${opts.projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest,
    byteSize: opts.bytes.byteLength,
    artifactClass: opts.sourceClass,
    freshness: 'current',
    evidenceBinding: {
      claimId: `k3r-claim-${opts.label}-${opts.suffix}`,
      criterionId: `k3r-criterion-${opts.label}-${opts.suffix}`,
      proofRole: 'execution_proof',
      context: {
        anchorSelectedDigest: digestOf(Buffer.from('k3r-anchor-selection', 'utf8')),
        dependencyFingerprint: digestOf(Buffer.from('k3r-dependency-fingerprint', 'utf8')),
        inspectorVersion: 'inspector-1.0.0',
        runnerVersion: 'runner-1.0.0',
        contractVersion: 'evidence-contract-1',
      },
      authority: authority(opts.projectId, `k3r-claim-${opts.label}-${opts.suffix}`),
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
  const bytes = Buffer.from(`k3r-source-${opts.label}-${opts.suffix}\n`, 'utf8');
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

  const holderId = `k3r-worker-${opts.label}`;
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
    operationKey?: string;
  },
): Promise<string> {
  const seed = await seedDispatchedCapsule(observer, pool, {
    projectId: opts.projectId,
    projectSlug: opts.projectSlug,
    suffix: opts.suffix,
    label: opts.label,
    operationKey: opts.operationKey ?? `k3r-op-${opts.label}`,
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
    reviewer: { actorId: 'k3r-reviewer-1', clearance: 'user', automatic: false, llmBacked: false },
    producerId: 'k3r-producer-1',
    governingDecisionId: null,
    relations: [],
    batchId: 'k3r-batch-1',
    operationId: 'k3r-pub-1',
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
  const projectSlug = `k3r-${name}-${suffix}`;
  await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, `K3R ${name}`]);
  return { projectId, projectSlug, suffix };
}

/** Drain the EXISTING E5 worker to quiescence. Observe-then-consume watermark. */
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

test('real PostgreSQL: an admitted but UNPUBLISHED version never resolves as authority', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'unpub');
    await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'unpub', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });

    // The version IS durable...
    const versions = await observer.query(
      'SELECT count(*) AS n FROM knowledge_record_versions WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Number(versions.rows[0].n), 1);

    // ...and it is NOT authority.
    const resolved = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.equal(resolved.ok, false);
    assert.ok(!resolved.ok && resolved.error === 'no_current_publication');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a reviewed publication resolves as current authority across a NEW connection', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  let reader: pg.Client | null = null;
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'current');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'current', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });
    const published = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, knowledgeId), projectSlug,
    );
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // A brand-new connection: nothing may depend on session or pool state.
    reader = new pg.Client({ connectionString: databaseUrl });
    await reader.connect();
    const resolved = await resolveCurrentKnowledge(reader as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(resolved.ok, `resolve failed: ${JSON.stringify(resolved)}`);
    assert.equal(resolved.resolved.contractVersion, K3_RESOLUTION_CONTRACT);
    assert.equal(resolved.resolved.knowledgeId, knowledgeId);
    assert.equal(resolved.resolved.usableState, 'current');
    assert.equal(resolved.resolved.authoritative, true);
    assert.equal(resolved.resolved.blocksAcceptance, false);
    assert.equal(resolved.resolved.versionNo, 1);
    assert.equal(resolved.resolved.unpublishedVersionsAhead, 0);
    assert.equal(resolved.resolved.publicationId, published.stored.publicationId);
    assert.equal(resolved.resolved.displayLabel, 'Settlement Window');
    assert.equal(resolved.resolved.durableAuthority, true);

    // The serialized surface is exactly the frozen key set: no raw sink.
    assert.deepEqual(Object.keys(resolved.resolved).sort(), [...RESOLVED_KNOWLEDGE_KEYS].sort());
    assert.doesNotMatch(
      JSON.stringify(resolved.resolved),
      /prompt|transcript|stdout|stderr|model_(request|response)|api[_-]?key|secret/i,
    );

    // A case/whitespace variant of the same term is the SAME record, through the
    // existing normalization law and nothing else.
    const variant = await resolveCurrentKnowledge(reader as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: '  Settlement   WINDOW ',
    }));
    assert.ok(variant.ok);
    assert.equal(variant.resolved.knowledgeId, knowledgeId);

    // A near-miss is NOT: no similarity authority.
    const near = await resolveCurrentKnowledge(reader as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement windows',
    }));
    assert.equal(near.ok, false);
    assert.ok(!near.ok && near.error === 'not_found');
  } finally {
    if (reader) await reader.end();
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a newer publication becomes current while history stays queryable', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'history');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'v1', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within five days.',
      operationKey: 'k3r-op-v1',
    });

    // A SECOND admitted version under the same identity, through the real chain.
    const seed = await seedDispatchedCapsule(observer, pool, {
      projectId, projectSlug, suffix, label: 'v2',
      operationKey: 'k3r-op-v2', sourceClass: 'architecture',
    });
    const second = await admitKnowledgeVersion(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within three days.',
      assertionClass: 'explicit_fact',
      jobId: seed.capsule.source.jobId,
      operationId: seed.capsule.operationIdempotencyKey,
      capsuleId: seed.capsule.capsuleId,
      leaseId: seed.fence.leaseId,
      attempt: seed.fence.attempt,
      leaseEpoch: seed.fence.leaseEpoch,
      generation: seed.fence.generation,
    } as KnowledgeVersionCandidate);
    assert.ok(second.ok, `second admit failed: ${JSON.stringify(second)}`);
    assert.equal(second.stored.versionNo, 2);
    assert.equal(second.identity.knowledgeId, knowledgeId, 'a new version must not change identity');

    const request = requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    });

    // Publish v1 only. v2 is admitted but unpublished: disclosed, never served.
    const first = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      versionNo: 1, operationId: 'k3r-pub-v1',
    }), projectSlug);
    assert.ok(first.ok, `publish v1 failed: ${JSON.stringify(first)}`);

    const atV1 = await resolveCurrentKnowledge(pool as never, request);
    assert.ok(atV1.ok, JSON.stringify(atV1));
    assert.equal(atV1.resolved.versionNo, 1);
    assert.equal(atV1.resolved.normalizedStatement, 'Settlement completes within five days.');
    assert.equal(atV1.resolved.unpublishedVersionsAhead, 1, 'the unpublished newer version must be disclosed');
    assert.equal(atV1.resolved.usableState, 'current');

    // Now publish v2. It becomes current deterministically, by version order.
    const upgrade = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      versionNo: 2, operationId: 'k3r-pub-v2',
    }), projectSlug);
    assert.ok(upgrade.ok, `publish v2 failed: ${JSON.stringify(upgrade)}`);

    const atV2 = await resolveCurrentKnowledge(pool as never, request);
    assert.ok(atV2.ok);
    assert.equal(atV2.resolved.versionNo, 2);
    assert.equal(atV2.resolved.normalizedStatement, 'Settlement completes within three days.');
    assert.equal(atV2.resolved.unpublishedVersionsAhead, 0);
    assert.equal(atV2.resolved.publicationId, upgrade.stored.publicationId);

    // The superseded publication is IMMUTABLE HISTORY, still queryable.
    const history = await listKnowledgePublicationHistory(pool as never, request);
    assert.ok(history.ok);
    assert.equal(history.publications.length, 2);
    assert.equal(history.publications[0].versionNo, 2);
    assert.equal(history.publications[1].versionNo, 1);
    assert.equal(history.publications[1].publicationId, first.stored.publicationId);

    // History is bounded on request.
    const bounded = await listKnowledgePublicationHistory(pool as never, request, 1);
    assert.ok(bounded.ok);
    assert.equal(bounded.publications.length, 1);
    assert.equal(bounded.publications[0].versionNo, 2);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the EXISTING E5 worker stales a dependent, and resolution reports it', { skip }, async () => {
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
    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      governingDecisionId: 'DEC-K3R-1',
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    const request = requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    });

    // Before ingestion, the decision's own authority row does not exist yet.
    // Absence is not proof of supersession, and it is not proof of currency.
    const unverified = await resolveCurrentKnowledge(pool as never, request);
    assert.ok(unverified.ok, JSON.stringify(unverified));
    assert.equal(unverified.resolved.usableState, 'qualified');
    assert.equal(unverified.resolved.authoritative, false);
    assert.equal(unverified.resolved.reason, 'governing_authority_unverified');
    assert.equal(unverified.resolved.governingDecisionId, 'DEC-K3R-1');

    // Ratify the governing decision through the ORDINARY E5 path.
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3r-test', $2::jsonb, $3)`,
      [projectSlug, JSON.stringify({ decisionId: 'DEC-K3R-1', dependents: [] }), `${projectSlug}:${randomUUID()}`],
    );
    await drainInvalidation(observer, projectSlug);

    // Now the authority row exists and is active: the record is current.
    const active = await resolveCurrentKnowledge(pool as never, request);
    assert.ok(active.ok, JSON.stringify(active));
    assert.equal(active.resolved.usableState, 'current');
    assert.equal(active.resolved.authoritative, true);
    assert.equal(active.resolved.reason, 'publication_authority_active');

    // Supersede it, again through the ordinary path. No knowledge-specific code.
    await observer.query(
      `INSERT INTO nous_events (project_id, event_class, event_type, source, payload, idempotency_key)
       VALUES ($1, 'DECISION_EVENT', 'lifecycle:decision:ratified', 'k3r-test', $2::jsonb, $3)`,
      [projectSlug, JSON.stringify({ decisionId: 'DEC-K3R-2', supersedesId: 'DEC-K3R-1', dependents: [] }), `${projectSlug}:${randomUUID()}`],
    );
    await drainInvalidation(observer, projectSlug);

    const edge = await observer.query(
      `SELECT state FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_kind = 'knowledge' AND dependent_id = $2`,
      [projectSlug, knowledgeId],
    );
    assert.equal(edge.rows.length, 1);
    assert.equal(edge.rows[0].state, 'stale_requires_revalidation');

    // THE CLAIM: the resolver reads that real durable state and refuses to keep
    // serving the record as current.
    const stale = await resolveCurrentKnowledge(pool as never, request);
    assert.ok(stale.ok, JSON.stringify(stale));
    assert.equal(stale.resolved.usableState, 'stale');
    assert.equal(stale.resolved.authoritative, false);
    assert.equal(stale.resolved.blocksAcceptance, true);
    assert.equal(stale.resolved.reason, 'governing_decision_stale_requires_revalidation');

    // The publication itself is untouched: invalidation marks dependents, it
    // never rewrites the reviewed act, and history remains queryable.
    const history = await listKnowledgePublicationHistory(pool as never, request);
    assert.ok(history.ok);
    assert.equal(history.publications.length, 1);
    assert.equal(history.publications[0].publicationId, published.stored.publicationId);
    assert.equal(history.publications[0].governingDecisionId, 'DEC-K3R-1');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a declared conflict relation fails closed', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'conflict');
    const other = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'other', contextId: 'ordering-domain',
      localKey: 'dispatch window', displayLabel: 'Dispatch Window',
      statement: 'Dispatch completes within one day.',
      operationKey: 'k3r-op-other',
    });
    const subject = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'subject', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within three days.',
      operationKey: 'k3r-op-subject',
    });

    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, subject, {
      relations: [{ relationType: 'conflicts_with', targetKnowledgeId: other, required: true }],
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    assert.equal(published.stored.relationsWritten, 1);

    const resolved = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(resolved.ok, JSON.stringify(resolved));
    assert.equal(resolved.resolved.usableState, 'conflict');
    assert.equal(resolved.resolved.authoritative, false);
    assert.equal(resolved.resolved.blocksAcceptance, true);
    assert.equal(resolved.resolved.conflictRelationsDeclared, 1);
    assert.equal(resolved.resolved.reason, 'conflicting_record_relation_declared');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: the TARGET counterpart of a declared conflict also fails closed', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'symmetry');
    // The record that will be NAMED as the conflict target. It declares nothing
    // itself, so no relation row has it as a source.
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'target', contextId: 'ordering-domain',
      localKey: 'dispatch window', displayLabel: 'Dispatch Window',
      statement: 'Dispatch completes within one day.',
      operationKey: 'k3r-op-target',
    });
    const source = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'source', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within three days.',
      operationKey: 'k3r-op-source',
    });

    // BOTH records are published; only the source declares the conflict.
    const targetPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, target, {
      operationId: 'k3r-pub-target',
    }), projectSlug);
    assert.ok(targetPub.ok, `publish target failed: ${JSON.stringify(targetPub)}`);
    const sourcePub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, source, {
      operationId: 'k3r-pub-source',
      relations: [{ relationType: 'conflicts_with', targetKnowledgeId: target, required: true }],
    }), projectSlug);
    assert.ok(sourcePub.ok, `publish source failed: ${JSON.stringify(sourcePub)}`);

    // Exactly ONE relation row exists, and the target is not its source: the
    // reverse row genuinely does not exist to be found.
    const stored = await observer.query(
      `SELECT source_knowledge_id, target_knowledge_id FROM knowledge_relations
        WHERE project_id = $1 AND relation_type = 'conflicts_with'`,
      [projectId],
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].source_knowledge_id, source);
    assert.equal(stored.rows[0].target_knowledge_id, target);

    // The DECLARING side fails closed, as before.
    const fromSource = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(fromSource.ok, JSON.stringify(fromSource));
    assert.equal(fromSource.resolved.usableState, 'conflict');
    assert.equal(fromSource.resolved.conflictRelationsDeclared, 1);

    // THE REGRESSION: the NAMED side must fail closed too. A conflict is one
    // irreconcilable pair; if this resolved as `current`, the same contradiction
    // would be blocking or invisible purely by which side a consumer asked about.
    const fromTarget = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'dispatch window',
    }));
    assert.ok(fromTarget.ok, JSON.stringify(fromTarget));
    assert.equal(fromTarget.resolved.knowledgeId, target);
    assert.equal(fromTarget.resolved.usableState, 'conflict');
    assert.equal(fromTarget.resolved.authoritative, false);
    assert.equal(fromTarget.resolved.blocksAcceptance, true);
    assert.equal(fromTarget.resolved.conflictRelationsDeclared, 1);
    assert.equal(fromTarget.resolved.reason, 'conflicting_record_relation_declared');

    // Containment is preserved while reaching the second direction: an
    // unrelated record in the SAME project is unaffected by either edge.
    const unrelated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'unrelated', contextId: 'ordering-domain',
      localKey: 'invoice window', displayLabel: 'Invoice Window',
      statement: 'Invoicing completes within seven days.',
      operationKey: 'k3r-op-unrelated',
    });
    const unrelatedPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, unrelated, {
      operationId: 'k3r-pub-unrelated',
    }), projectSlug);
    assert.ok(unrelatedPub.ok);
    const clean = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'invoice window',
    }));
    assert.ok(clean.ok, JSON.stringify(clean));
    assert.equal(clean.resolved.usableState, 'current');
    assert.equal(clean.resolved.conflictRelationsDeclared, 0);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: every stored publication agrees with the tier/durable-authority rule', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'tier');
    const knowledgeId = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'tier', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });
    // Tier A: reviewed, but never durable authority. The REAL publication path
    // derives the flag, so this proves the resolver's consistency rule agrees
    // with what publication actually writes rather than with a restated copy.
    const published = await publishKnowledgeVersion(pool as never, publicationFor(projectId, knowledgeId, {
      tier: 'A',
      reviewer: { actorId: 'k3r-reviewer-a', clearance: 'host', automatic: false, llmBacked: false },
    }), projectSlug);
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    assert.equal(published.stored.durableAuthority, false);

    const stored = await observer.query(
      'SELECT tier, durable_authority FROM knowledge_publications WHERE publication_id = $1',
      [published.stored.publicationId],
    );
    assert.equal(stored.rows[0].tier, 'A');
    assert.equal(stored.rows[0].durable_authority, false);

    const resolved = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(resolved.ok, JSON.stringify(resolved));
    assert.equal(resolved.resolved.tier, 'A');
    assert.equal(resolved.resolved.durableAuthority, false);
    assert.equal(resolved.resolved.usableState, 'qualified');
    assert.equal(resolved.resolved.authoritative, false);
    assert.equal(resolved.resolved.reason, 'tier_a_not_durable_authority');

    // No publication written through the real path can violate the rule.
    const violations = await observer.query(
      `SELECT count(*) AS n FROM knowledge_publications
        WHERE durable_authority <> (tier <> 'A')`,
    );
    assert.equal(Number(violations.rows[0].n), 0, 'publication must derive durable_authority from tier');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: resolution is project- and context-scoped, and writes nothing', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const home = await newProject(observer, 'home');
    const foreign = await newProject(observer, 'foreign');
    const knowledgeId = await admitOne(observer, pool, {
      projectId: home.projectId, projectSlug: home.projectSlug, suffix: home.suffix,
      label: 'scoped', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window after dispatch.',
    });
    const published = await publishKnowledgeVersion(
      pool as never, publicationFor(home.projectId, knowledgeId), home.projectSlug,
    );
    assert.ok(published.ok);

    // Another project asking for the same term finds nothing: the derived
    // identity itself differs, and the statement is project-scoped besides.
    const crossProject = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId: foreign.projectId, projectSlug: foreign.projectSlug,
      contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.equal(crossProject.ok, false);
    assert.ok(!crossProject.ok && crossProject.error === 'not_found');

    // The same label in another context of the SAME project is a different
    // concept, and is not found.
    const crossContext = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId: home.projectId, projectSlug: home.projectSlug,
      contextId: 'billing-domain', localKey: 'settlement window',
    }));
    assert.equal(crossContext.ok, false);
    assert.ok(!crossContext.ok && crossContext.error === 'not_found');

    // READ-ONLY: a durable snapshot is identical before and after resolving.
    const snapshot = async (): Promise<string> => {
      const rows = await observer.query(
        `SELECT
           (SELECT count(*) FROM knowledge_records) AS records,
           (SELECT count(*) FROM knowledge_record_versions) AS versions,
           (SELECT count(*) FROM knowledge_publications) AS publications,
           (SELECT count(*) FROM knowledge_relations) AS relations,
           (SELECT count(*) FROM decision_dependency_edges) AS edges,
           (SELECT count(*) FROM decision_authority_store) AS authorities,
           (SELECT coalesce(max(updated_at)::text, '') FROM knowledge_records) AS watermark`,
      );
      return JSON.stringify(rows.rows[0]);
    };
    const before = await snapshot();
    const request = requestFor({
      projectId: home.projectId, projectSlug: home.projectSlug,
      contextId: 'ordering-domain', localKey: 'settlement window',
    });
    for (let i = 0; i < 3; i += 1) {
      const resolved = await resolveCurrentKnowledge(pool as never, request);
      assert.ok(resolved.ok);
      // Repeated resolution is deterministic: same answer every time.
      assert.equal(resolved.resolved.publicationId, published.stored.publicationId);
      const history = await listKnowledgePublicationHistory(pool as never, request);
      assert.ok(history.ok);
    }
    assert.equal(await snapshot(), before, 'resolution must not mutate durable state');
  } finally {
    await pool.end();
    await observer.end();
  }
});
