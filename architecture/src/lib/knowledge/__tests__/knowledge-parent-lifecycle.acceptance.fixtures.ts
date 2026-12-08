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
import pg from 'pg';
import { promoteVerifiedArtifact, type PromotionInput } from '../../persistence/artifact-lifecycle.js';
import { deriveSanitizerReceipt, type IngestionCandidate } from '../../evidence/ingestion-admission.js';
import type { EvidenceCandidate } from '../../evidence/evidence-authority.js';
import {
  admitKnowledgeVersion,
  type KnowledgeVersionCandidate,
} from '../canonical-identity.js';
import { type KnowledgePublicationCandidate } from '../publication.js';
import { type KnowledgeResolutionRequest } from '../resolution.js';
import { buildLineagePlan } from '../lineage.js';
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

export const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export const POINTER = 'nous://project/k3-parent-checkpoint';
export const SOURCE_DIGEST = 'f'.repeat(64);

export const binding: SemanticCapsuleBinding = {
  claimId: 'k3p-claim-1',
  criterionId: 'k3p-criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

export function authority(projectId: string, claimId: string): EvidenceCandidate {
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

export function admissionOf(projectId: string, ingestionId: string, digest: string, byteSize: number): IngestionCandidate {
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

export async function promoteEvidence(pool: pg.Pool, opts: {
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

export async function bindingIdFor(observer: pg.Client, projectId: string, artifactId: string): Promise<string> {
  const res = await observer.query(
    'SELECT id FROM evidence_bindings WHERE project_id = $1 AND artifact_id = $2',
    [projectId, artifactId],
  );
  assert.equal(res.rows.length, 1);
  return String(res.rows[0].id);
}

export function identityFor(capsule: SemanticCapsule, lease: { leaseId: string; attempt: number }): CapsuleIdentityRecord {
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

export type DispatchFence = { leaseId: string; attempt: number; leaseEpoch: number; generation: number };

export async function seedDispatchedCapsule(observer: pg.Client, pool: pg.Pool, opts: {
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
export async function admitOne(observer: pg.Client, pool: pg.Pool, opts: {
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

export function publicationFor(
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

export function requestFor(opts: {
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

export async function newProject(observer: pg.Client, name: string): Promise<{ projectId: string; projectSlug: string; suffix: string }> {
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `k3p-${name}-${suffix}`;
  await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [projectId, projectSlug, `K3P ${name}`]);
  return { projectId, projectSlug, suffix };
}

export function lineageRequest(projectId: string, operations: unknown[], overrides: Record<string, unknown> = {}) {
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

export function aliasFor(projectId: string, targetKnowledgeId: string, overrides: Record<string, unknown> = {}) {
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
export async function drainInvalidation(observer: pg.Client, projectSlug: string): Promise<void> {
  for (let pass = 0; pass < 10; pass += 1) {
    const run = await projectPendingDecisionInvalidations({
      projectId: projectSlug, client: observer as never, limit: 100,
    });
    assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
    if (!run.ok) break;
    if (run.eventsProcessed === 0 && !run.halted) break;
  }
}
