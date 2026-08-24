/**
 * K1 eligibility gate (pure logic, no I/O).
 *
 * MASTER_PLAN order 10 / §9.3 first-release source boundaries: K1 must
 * "deterministically decide what may receive bounded semantic work" and
 * "ineligible input creates no adapter dispatch". This module is the pure core
 * of that decision. It is deliberately NOT the inspector.
 *
 * It grades caller-supplied *already-verified* evidence metadata against a
 * caller-supplied *already-computed* recheck receipt, exactly as E3's
 * `admitEvidence` grades an `InspectionReceipt` it never re-derives. The names
 * are chosen so no reader mistakes this for the inspection itself:
 *
 *   - `AcceptedEvidenceMetadata` — the bounded metadata the *promoter* recorded
 *     for accepted, project-bound canonical evidence. No body, no provider.
 *   - `EvidenceRecheckReceipt` — the *outcome* of a source recheck the caller
 *     already ran (containment, availability, digest, class, freshness). This
 *     module reads the verdict; it does not open a file, hash bytes, or touch a
 *     database.
 *   - `HostDispatchIntent` — bounded typed *intent*, never an execution. It
 *     carries only the declared source identity plus the derived job/intent
 *     identity. It selects no model, provider, prompt, or transcript, and this
 *     module dispatches nothing.
 *
 * The frozen K1 job identity (`deriveKnowledgeJobIdentity`) is reused unchanged
 * so the intent binds project/evidence/digest/size/class/schema stably. The
 * intent adds a contract-version-bound identity on top so two K1 contract
 * versions over the same source never collide.
 *
 * ponytail: this is the schema-free eligibility+intent primitive. The parent
 * K1 lane still needs the authority-bearing producer that *performs* the source
 * recheck (evidence-inspect / verified-promotion) and the durable cursor/lease.
 * Those are DB/persistence concerns owned by the evidence lanes; this core is
 * what that producer will call, and it fails closed on every non-positive
 * receipt so a missing recheck can never be read as eligible.
 */

import { createHash } from 'node:crypto';
import {
  ELIGIBLE_SOURCE_CLASSES,
  KNOWLEDGE_SCHEMA_VERSION,
  deriveKnowledgeJobIdentity,
  type EligibleSourceClass,
} from './contracts.js';

export const K1_ELIGIBILITY_CONTRACT_VERSION = 'k1_eligibility/v1' as const;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** Canonical evidence identity is lowercase SHA-256 over raw bytes (EVIDENCE_SPEC §2). */
const CANONICAL_DIGEST_RE = /^[0-9a-f]{64}$/;
/** Mirrors the artifact pointer byte ceiling; K1 never dispatches an unbounded source. */
const MAX_SIZE_BYTES = 256 * 1024;

/**
 * Bounded metadata a promoter recorded for accepted, project-bound canonical
 * evidence. Body-free and provider-free by construction: any extra field is a
 * possible raw sink or authority field and fails the closed key check.
 */
export type AcceptedEvidenceMetadata = {
  projectId: string;
  evidenceId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
};

/** Recheck verdicts. Only `verified` can lead to a dispatch intent. */
export const RECHECK_OUTCOMES = ['verified', 'ineligible', 'unavailable', 'stale', 'mismatch', 'failed'] as const;
export type RecheckOutcome = (typeof RECHECK_OUTCOMES)[number];

/**
 * The outcome of a source recheck the caller ALREADY performed. This module
 * reads it; it never runs the recheck. The boolean facts are required to agree
 * with a `verified` outcome so a caller cannot claim `verified` while reporting
 * a failed containment/availability/digest/class check.
 */
export type EvidenceRecheckReceipt = {
  outcome: RecheckOutcome;
  projectId: string;
  evidenceId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  containmentOk: boolean;
  available: boolean;
  digestOk: boolean;
  classOk: boolean;
};

/**
 * Bounded typed intent to dispatch bounded semantic work for one accepted
 * source. It is not an execution and names no model/provider/prompt/body.
 */
export type HostDispatchIntent = {
  contractVersion: typeof K1_ELIGIBILITY_CONTRACT_VERSION;
  intentId: string;
  jobId: string;
  projectId: string;
  evidenceId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
};

export type K1EligibilityInput = {
  metadata: AcceptedEvidenceMetadata;
  recheck: EvidenceRecheckReceipt;
};

export const K1_INELIGIBLE_REASONS = [
  'input_invalid',
  'recheck_identity_mismatch',
  'recheck_not_verified',
  'job_identity_invalid',
] as const;
export type K1IneligibleReason = (typeof K1_INELIGIBLE_REASONS)[number];

export type K1EligibilityDecision =
  | { eligible: true; contractVersion: typeof K1_ELIGIBILITY_CONTRACT_VERSION; hostDispatchIntent: HostDispatchIntent }
  | { eligible: false; contractVersion: typeof K1_ELIGIBILITY_CONTRACT_VERSION; reason: K1IneligibleReason; hostDispatchIntent: null };

const METADATA_KEYS = new Set<keyof AcceptedEvidenceMetadata>([
  'projectId', 'evidenceId', 'contentDigest', 'sizeBytes', 'sourceClass', 'schemaVersion',
]);
const RECHECK_KEYS = new Set<keyof EvidenceRecheckReceipt>([
  'outcome', 'projectId', 'evidenceId', 'contentDigest', 'sizeBytes', 'sourceClass',
  'containmentOk', 'available', 'digestOk', 'classOk',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A record whose keys are exactly the allowed set — no extra sink/authority field. */
function hasExactKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  const keys = Object.keys(value);
  if (keys.length !== allowed.size) return false;
  return keys.every((key) => allowed.has(key));
}

function isEligibleClass(value: unknown): value is EligibleSourceClass {
  return typeof value === 'string' && (ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(value);
}

/** Non-negative safe integer within the K1 source byte ceiling. */
function isBoundedSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SIZE_BYTES;
}

function validMetadata(value: unknown): value is AcceptedEvidenceMetadata {
  if (!isPlainRecord(value) || !hasExactKeys(value, METADATA_KEYS as Set<string>)) return false;
  return (
    typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.evidenceId === 'string' && ID_RE.test(value.evidenceId)
    && typeof value.contentDigest === 'string' && CANONICAL_DIGEST_RE.test(value.contentDigest)
    && isBoundedSize(value.sizeBytes)
    && isEligibleClass(value.sourceClass)
    && value.schemaVersion === KNOWLEDGE_SCHEMA_VERSION
  );
}

function validRecheck(value: unknown): value is EvidenceRecheckReceipt {
  if (!isPlainRecord(value) || !hasExactKeys(value, RECHECK_KEYS as Set<string>)) return false;
  return (
    typeof value.outcome === 'string' && (RECHECK_OUTCOMES as readonly string[]).includes(value.outcome)
    && typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.evidenceId === 'string' && ID_RE.test(value.evidenceId)
    && typeof value.contentDigest === 'string' && CANONICAL_DIGEST_RE.test(value.contentDigest)
    && isBoundedSize(value.sizeBytes)
    && isEligibleClass(value.sourceClass)
    && typeof value.containmentOk === 'boolean'
    && typeof value.available === 'boolean'
    && typeof value.digestOk === 'boolean'
    && typeof value.classOk === 'boolean'
  );
}

/**
 * The same closed metadata gate `classifyK1Eligibility` applies, exported so a
 * producer can refuse a malformed request BEFORE it spends a database read.
 * Sharing the one definition keeps the pre-query guard and the final gate from
 * drifting apart; the gate below still re-validates, so this is defence in
 * depth rather than a trusted shortcut.
 */
export function isAcceptedEvidenceMetadata(value: unknown): value is AcceptedEvidenceMetadata {
  return validMetadata(value);
}

/**
 * Deterministic K1 eligibility decision over verified evidence metadata and an
 * already-computed recheck receipt. Emits a bounded host-dispatch intent only
 * when the source is eligible AND the recheck verdict is a clean `verified`
 * that matches the accepted metadata exactly. Every other path fails closed
 * with no intent — a missing, stale, mismatched, unavailable, or non-positive
 * recheck never becomes a dispatch.
 */
export function classifyK1Eligibility(input: unknown): K1EligibilityDecision {
  const deny = (reason: K1IneligibleReason): K1EligibilityDecision => ({
    eligible: false,
    contractVersion: K1_ELIGIBILITY_CONTRACT_VERSION,
    reason,
    hostDispatchIntent: null,
  });

  if (!isPlainRecord(input) || !hasExactKeys(input, new Set(['metadata', 'recheck']))) {
    return deny('input_invalid');
  }
  const { metadata, recheck } = input;
  if (!validMetadata(metadata) || !validRecheck(recheck)) return deny('input_invalid');

  // The recheck must be about the exact accepted source, or its verdict is
  // being borrowed from a different artifact. Identity is checked before the
  // outcome so a mismatched-but-"verified" receipt still fails closed.
  if (
    recheck.projectId !== metadata.projectId
    || recheck.evidenceId !== metadata.evidenceId
    || recheck.contentDigest !== metadata.contentDigest
    || recheck.sizeBytes !== metadata.sizeBytes
    || recheck.sourceClass !== metadata.sourceClass
  ) {
    return deny('recheck_identity_mismatch');
  }

  // Only a clean positive recheck admits. The boolean facts must all agree with
  // the `verified` verdict; any false fact or non-verified outcome is refused.
  if (
    recheck.outcome !== 'verified'
    || recheck.containmentOk !== true
    || recheck.available !== true
    || recheck.digestOk !== true
    || recheck.classOk !== true
  ) {
    return deny('recheck_not_verified');
  }

  const job = deriveKnowledgeJobIdentity({
    projectId: metadata.projectId,
    evidenceId: metadata.evidenceId,
    contentDigest: metadata.contentDigest,
    sizeBytes: metadata.sizeBytes,
    sourceClass: metadata.sourceClass,
    schemaVersion: metadata.schemaVersion,
  });
  // Metadata already passed the stricter local gate, so this cannot fail in
  // practice; it is handled rather than asserted so a future divergence between
  // the two validators fails closed instead of throwing.
  if (!job.ok) return deny('job_identity_invalid');

  const part = (value: string): string => `${value.length}:${value}`;
  const intentKey = [
    part(K1_ELIGIBILITY_CONTRACT_VERSION),
    part(job.value.jobId),
    part(metadata.projectId),
    part(metadata.evidenceId),
    part(metadata.contentDigest),
    part(String(metadata.sizeBytes)),
    part(metadata.sourceClass),
    part(String(metadata.schemaVersion)),
  ].join('|');

  return {
    eligible: true,
    contractVersion: K1_ELIGIBILITY_CONTRACT_VERSION,
    hostDispatchIntent: {
      contractVersion: K1_ELIGIBILITY_CONTRACT_VERSION,
      intentId: `knowledge_dispatch_${createHash('sha256').update(intentKey, 'utf8').digest('hex').slice(0, 32)}`,
      jobId: job.value.jobId,
      projectId: metadata.projectId,
      evidenceId: metadata.evidenceId,
      contentDigest: metadata.contentDigest,
      sizeBytes: metadata.sizeBytes,
      sourceClass: metadata.sourceClass,
      schemaVersion: metadata.schemaVersion,
    },
  };
}
