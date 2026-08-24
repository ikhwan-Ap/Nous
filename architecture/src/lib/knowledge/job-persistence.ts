/**
 * K1 durable job identity, lease fencing, and cursor persistence.
 *
 * `eligibility.ts` decides whether a source MAY receive bounded semantic work,
 * and `evidence-recheck.ts` produces the trusted receipt that gate consumes.
 * Neither of them writes anything: the ponytail on both modules names the
 * durable job/cursor/lease as the missing piece. This module is that piece.
 *
 * What it owns:
 *
 *   - The durable job row keyed by the FROZEN `deriveKnowledgeJobIdentity`
 *     identity (project + evidence + digest + size + class + schema version).
 *     Nothing here invents a second identity scheme; a changed digest, size,
 *     binding, class, or schema version is a DIFFERENT job by construction,
 *     and an exact retry collides on the primary key and dedupes.
 *   - A bounded one-winner lease with generation/epoch fencing and expiry.
 *   - The per-project cursor/watermark that makes restart safe.
 *
 * What it deliberately does NOT own:
 *
 *   - Execution. This module emits the bounded `HostDispatchIntent` that
 *     `classifyK1Eligibility` already mints and nothing more. It selects no
 *     model, provider, prompt, tool, or harness, and spawns nothing.
 *   - Bodies. No column, type, or function here accepts a prompt, transcript,
 *     stdout, stderr, source body, model request/response, or filesystem path.
 *     `isKnowledgeJobRow` refuses a row that carries one rather than dropping
 *     the field silently, so a schema drift surfaces as a refusal.
 *
 * Purity: every function here is a pure decision over caller-supplied state.
 * The SQL lives in `worker.ts`, which applies these decisions inside one short
 * transaction. Keeping the decisions pure is what makes the fencing rules
 * testable without a database, and the PG acceptance suite then proves the
 * SQL enforces the same rules against real concurrency.
 *
 * Fencing model (mirrors the proven coordinator lease in
 * `persistence/orchestration-submissions.ts`):
 *
 *   generation  — the job's incarnation. A new generation is a NEW lease scope.
 *   lease_epoch — monotonic within a generation. Acquiring a free or EXPIRED
 *                 lease bumps it, so a paused holder's epoch is permanently
 *                 stale and its completion can never land.
 *   expiry      — a lease is live only while `lease_expires_at > now`. The
 *                 database clock decides, never the worker's.
 */

import {
  KNOWLEDGE_SCHEMA_VERSION,
  deriveKnowledgeJobIdentity,
  ELIGIBLE_SOURCE_CLASSES,
  type EligibleSourceClass,
} from './contracts.js';
import {
  classifyK1Eligibility,
  type AcceptedEvidenceMetadata,
  type EvidenceRecheckReceipt,
  type HostDispatchIntent,
  type K1IneligibleReason,
} from './eligibility.js';

export const KNOWLEDGE_JOB_CONTRACT_VERSION = 'k1_job_persistence/v1' as const;

/**
 * Closed job lifecycle. `leased` is distinct from `pending` so a crashed worker
 * is visible as a job whose lease has expired rather than as an idle one, and
 * the terminal pair is split because a failure that must not be retried is not
 * the same durable fact as a success.
 */
export const KNOWLEDGE_JOB_STATES = ['pending', 'leased', 'completed', 'failed'] as const;
export type KnowledgeJobState = (typeof KNOWLEDGE_JOB_STATES)[number];

/** Only a non-terminal job may be leased. */
const CLAIMABLE_STATES = new Set<KnowledgeJobState>(['pending', 'leased']);

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const CANONICAL_DIGEST_RE = /^[0-9a-f]{64}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;

/**
 * Raw sinks that must never reach durable K1 state. This is the same closed
 * refusal `contracts.ts` applies to candidate payloads, restated over the
 * snake_case column names a database row would actually carry. A row bearing
 * one of these is refused outright: silently ignoring the column would let a
 * schema drift persist bodies while every test still passed.
 */
const FORBIDDEN_ROW_KEY_RE = /(?:prompt|transcript|stdout|stderr|source_?(?:body|text|content|quote)|model_?(?:request|response|output)|secret|credential|token|password|body|path)/i;

/** The exact durable job columns. Any other key is a possible sink. */
const JOB_ROW_KEYS = new Set([
  'job_id', 'project_id', 'evidence_id', 'content_digest', 'size_bytes',
  'source_class', 'schema_version', 'state', 'generation', 'lease_holder_id',
  'lease_epoch', 'lease_expires_at', 'lease_live', 'attempts',
]);

/** The durable row this lane inserts. Typed metadata only — no body, no path. */
export type KnowledgeJobRow = {
  jobId: string;
  projectId: string;
  evidenceId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  state: KnowledgeJobState;
  generation: number;
  leaseHolderId: string | null;
  leaseEpoch: number;
  attempts: number;
};

export type KnowledgeJobEnqueuePlan =
  | {
      enqueue: true;
      contractVersion: typeof KNOWLEDGE_JOB_CONTRACT_VERSION;
      row: KnowledgeJobRow;
      hostDispatchIntent: HostDispatchIntent;
    }
  | {
      enqueue: false;
      contractVersion: typeof KNOWLEDGE_JOB_CONTRACT_VERSION;
      reason: K1IneligibleReason;
      hostDispatchIntent: null;
    };

/**
 * `BIGINT` arrives from `pg` as a string. A silent `NaN` must never compare
 * equal to a real size, so the coercion is explicit and fails closed.
 */
export function toSizeBytes(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

function toCount(value: unknown): number | null {
  const size = toSizeBytes(value);
  return size;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Structural gate over a row read back from PostgreSQL.
 *
 * The `job_id` is RE-DERIVED from the row's own identity fields rather than
 * trusted: a row whose stored id does not match its own project/evidence/
 * digest/size/class/schema is either corrupt or was written by something that
 * does not share this identity law, and either way it must not be leased.
 */
export function isKnowledgeJobRow(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!JOB_ROW_KEYS.has(key)) return false;
    if (FORBIDDEN_ROW_KEY_RE.test(key)) return false;
  }
  const sizeBytes = toSizeBytes(value.size_bytes);
  const generation = toCount(value.generation);
  const leaseEpoch = toCount(value.lease_epoch);
  if (
    typeof value.job_id !== 'string' || !JOB_ID_RE.test(value.job_id)
    || typeof value.project_id !== 'string' || !ID_RE.test(value.project_id)
    || typeof value.evidence_id !== 'string' || !ID_RE.test(value.evidence_id)
    || typeof value.content_digest !== 'string' || !CANONICAL_DIGEST_RE.test(value.content_digest)
    || sizeBytes === null
    || typeof value.source_class !== 'string'
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(value.source_class)
    || value.schema_version !== KNOWLEDGE_SCHEMA_VERSION
    || typeof value.state !== 'string'
    || !(KNOWLEDGE_JOB_STATES as readonly string[]).includes(value.state)
    || generation === null || generation < 1
    || leaseEpoch === null
    || (value.lease_holder_id !== null && (typeof value.lease_holder_id !== 'string' || !ID_RE.test(value.lease_holder_id)))
  ) return false;

  const derived = deriveKnowledgeJobIdentity({
    projectId: value.project_id,
    evidenceId: value.evidence_id,
    contentDigest: value.content_digest,
    sizeBytes,
    sourceClass: value.source_class as EligibleSourceClass,
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
  });
  return derived.ok && derived.value.jobId === value.job_id;
}

/**
 * Decide whether one accepted source becomes a durable job.
 *
 * The decision is delegated WHOLE to `classifyK1Eligibility` so the single
 * fail-closed gate stays authoritative: this function cannot admit anything the
 * gate refused, and it mints no intent of its own. An ineligible source returns
 * a plan with NO `row` property at all — not a row marked rejected — because
 * "ineligible input creates no durable row and no dispatch" is the K1
 * requirement, and a plan that carried a row would invite a caller to insert it.
 */
export function planKnowledgeJobEnqueue(input: {
  metadata: AcceptedEvidenceMetadata;
  recheck: EvidenceRecheckReceipt;
}): KnowledgeJobEnqueuePlan {
  const decision = classifyK1Eligibility(input);
  if (!decision.eligible) {
    return {
      enqueue: false,
      contractVersion: KNOWLEDGE_JOB_CONTRACT_VERSION,
      reason: decision.reason,
      hostDispatchIntent: null,
    };
  }
  const intent = decision.hostDispatchIntent;
  return {
    enqueue: true,
    contractVersion: KNOWLEDGE_JOB_CONTRACT_VERSION,
    row: {
      jobId: intent.jobId,
      projectId: intent.projectId,
      evidenceId: intent.evidenceId,
      contentDigest: intent.contentDigest,
      sizeBytes: intent.sizeBytes,
      sourceClass: intent.sourceClass,
      schemaVersion: intent.schemaVersion,
      state: 'pending',
      // First incarnation. A new generation is a new lease scope, so a fresh
      // job starts at 1 and holds no lease and no consumed attempt.
      generation: 1,
      leaseHolderId: null,
      leaseEpoch: 0,
      attempts: 0,
    },
    hostDispatchIntent: intent,
  };
}

export type KnowledgeJobLeaseError =
  | 'row_invalid'
  | 'cross_project'
  | 'job_not_claimable'
  | 'lease_held';

export type KnowledgeJobLeasePlan =
  | { ok: true; nextLeaseEpoch: number; generation: number }
  | { ok: false; error: KnowledgeJobLeaseError };

/**
 * Decide whether `holderId` may take the lease on a stored job row.
 *
 * Project scope is checked FIRST and against the caller's TRUSTED active
 * project, never a value read from the row: a job id belonging to another
 * project must read as a refusal, not as someone else's work.
 */
export function planKnowledgeJobLeaseAcquire(input: {
  row: unknown;
  holderId: string;
  projectId: string;
  jobId: string;
}): KnowledgeJobLeasePlan {
  if (
    !isPlainRecord(input)
    || typeof input.holderId !== 'string' || !ID_RE.test(input.holderId)
    || typeof input.projectId !== 'string' || !ID_RE.test(input.projectId)
    || typeof input.jobId !== 'string' || !JOB_ID_RE.test(input.jobId)
    || !isKnowledgeJobRow(input.row)
  ) return { ok: false, error: 'row_invalid' };
  const row = input.row as Record<string, unknown>;

  // Trusted scope before anything else. A matching job id in another project is
  // not a lease conflict — it is not this caller's job at all.
  if (row.project_id !== input.projectId || row.job_id !== input.jobId) {
    return { ok: false, error: 'cross_project' };
  }
  if (!CLAIMABLE_STATES.has(row.state as KnowledgeJobState)) {
    return { ok: false, error: 'job_not_claimable' };
  }
  // Liveness is the DATABASE's verdict (`lease_expires_at > clock_timestamp()`
  // computed in the SELECT), never a timestamp compared against a worker clock.
  if (row.lease_live === true && row.lease_holder_id !== input.holderId) {
    return { ok: false, error: 'lease_held' };
  }
  const leaseEpoch = toCount(row.lease_epoch);
  const generation = toCount(row.generation);
  if (leaseEpoch === null || generation === null) return { ok: false, error: 'row_invalid' };
  // Monotonic even on takeover of an EXPIRED lease: the dead holder's epoch can
  // never satisfy the completion fence again.
  return { ok: true, nextLeaseEpoch: leaseEpoch + 1, generation };
}

export type KnowledgeJobCompletionError =
  | 'row_invalid'
  | 'cross_project'
  | 'lease_stale'
  | 'outcome_invalid';

export type KnowledgeJobCompletionPlan =
  | { ok: true; state: Extract<KnowledgeJobState, 'completed' | 'failed'> }
  | { ok: false; error: KnowledgeJobCompletionError };

/**
 * Decide whether a worker holding `leaseEpoch` may close the job.
 *
 * All three fences must hold: same project, same holder, same epoch, and the
 * lease still live. A worker that paused past its expiry — and whose job was
 * therefore taken over and re-leased at a higher epoch — fails here, so a
 * duplicate completion cannot overwrite the current holder's work.
 */
export function planKnowledgeJobCompletion(input: {
  row: unknown;
  holderId: string;
  leaseEpoch: number;
  projectId: string;
  jobId: string;
  outcome: 'completed' | 'failed';
}): KnowledgeJobCompletionPlan {
  if (
    !isPlainRecord(input)
    || typeof input.holderId !== 'string' || !ID_RE.test(input.holderId)
    || typeof input.projectId !== 'string' || !ID_RE.test(input.projectId)
    || typeof input.jobId !== 'string' || !JOB_ID_RE.test(input.jobId)
    || !Number.isSafeInteger(input.leaseEpoch) || input.leaseEpoch < 1
    || !isKnowledgeJobRow(input.row)
  ) return { ok: false, error: 'row_invalid' };
  if (input.outcome !== 'completed' && input.outcome !== 'failed') {
    return { ok: false, error: 'outcome_invalid' };
  }
  const row = input.row as Record<string, unknown>;

  if (row.project_id !== input.projectId || row.job_id !== input.jobId) {
    return { ok: false, error: 'cross_project' };
  }
  if (
    row.lease_live !== true
    || row.lease_holder_id !== input.holderId
    || toCount(row.lease_epoch) !== input.leaseEpoch
    || row.state !== 'leased'
  ) return { ok: false, error: 'lease_stale' };

  return { ok: true, state: input.outcome };
}
