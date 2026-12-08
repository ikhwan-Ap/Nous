/**
 * K3-B knowledge admission classification types, frozen vocabularies, bounds,
 * and shared pure validation primitives.
 *
 * Extracted from architecture/src/lib/knowledge/admission-classification.ts (US-12a).
 */
import type { KnowledgeError, KnowledgeKind, KnowledgeResult } from './contracts.js';
import type {
  CalibratedProbability,
  ProposalProvenance,
  ProposalReviewRequest,
  ValidatedSemanticProposal,
} from './result-validation.js';
import type { SemanticCapsule } from './semantic-capsule.js';

export const K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION = 'k3_admission_classification/v2' as const;

/**
 * The closed §2 admission vocabulary. Order is frozen: it runs from the single
 * deterministic outcome through the review-gated relations to the default.
 */
export const ADMISSION_CLASSES = [
  'exact_duplicate',
  'alias_candidate',
  'related_distinct',
  'conflict_or_ambiguous',
  'new_concept',
] as const;
export type AdmissionClass = (typeof ADMISSION_CLASSES)[number];

/**
 * What a bounded semantic proposer is allowed to propose. `exact_duplicate` is
 * excluded because deduplication is deterministic — a proposer asserting it
 * would be claiming an identity match it cannot establish. `new_concept` is
 * excluded because it is the deterministic ABSENCE of a match, not a relation;
 * proposing it would let a proposer suppress a real scoped duplicate.
 */
export const PROPOSABLE_ADMISSION_CLASSES = [
  'alias_candidate',
  'related_distinct',
  'conflict_or_ambiguous',
] as const;
export type ProposableAdmissionClass = (typeof PROPOSABLE_ADMISSION_CLASSES)[number];

/** How a classification was reached. `none` means no in-scope match existed. */
export const MATCH_BASES = ['stable_identity', 'normalized_local_key', 'scoped_alias', 'proposed_relation', 'none'] as const;
export type MatchBasis = (typeof MATCH_BASES)[number];

/** Review ordering only. Never an authority, a gate, or a merge signal. */
export const REVIEW_PRIORITIES = ['normal', 'elevated'] as const;
export type ReviewPriority = (typeof REVIEW_PRIORITIES)[number];

/** Bounded by default: a neighborhood is a capped shortlist, never a project dump. */
export const NEIGHBORHOOD_MAX_RECORDS = 64;
export const ALIAS_MAX_PER_RECORD = 32;
export const RELATION_TARGET_MAX = 16;
export const TERM_MAX_BYTES = 512;
/** Below this, a proposal reviews first. It never changes what was classified. */
export const CONFIDENCE_ELEVATED_REVIEW_BELOW = 0.5;

/**
 * The exact closed provenance shape re-derived by the frozen K2 validator. A
 * candidate's provenance is validated against this key set and rebuilt field by
 * field, never spread wholesale, so no extra field can ride into K3 output.
 */
export const PROVENANCE_KEYS = [
  'capsuleId', 'capsuleDigest', 'jobId', 'projectId',
  'evidenceId', 'sourceDigest', 'claimId', 'criterionId', 'proofRole',
] as const;

export const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** Frozen K2 identity formats. Mirrors `result-validation.ts` exactly. */
export const SHA256_RE = /^[0-9a-f]{64}$/;
export const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
export const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
/** Path-bearing provenance is a raw sink, refused rather than carried. */
export const MACHINE_PATH_RE = /(?:[A-Za-z]:[\\/]|^\\\\|(?:^|\s)\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

/** One current record in the bounded neighborhood the caller supplied. */
export type NeighborhoodRecord = {
  knowledgeId: string;
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  /** Stable external/schema identity, valid only inside this project/context/kind. */
  stableIdentity?: string;
  /** The record's local term. Normalized for lookup; display text is not owned here. */
  localKey?: string;
  /** Scoped alias terms already accepted for this record. */
  aliases?: readonly string[];
};

/** The candidate's own scoped identity. Display labels are not lookup authority. */
export type AdmissionScope = {
  contextId: string;
  stableIdentity?: string;
  localKey?: string;
};

/** A bounded typed relation proposal. Carries no state, authority, or disposition. */
export type ProposedRelation = {
  relation: ProposableAdmissionClass;
  targets: readonly string[];
  /** Prioritizes review only. Cannot merge, alias, or establish authority. */
  confidence?: number;
};

/** Bounded below, triage abstains to Band 1 review. */
export const CALIBRATED_BAND_1_MAX_PROBABILITY = 0.5 as const;
export const CALIBRATED_BAND_2_MAX_PROBABILITY = 0.85 as const;
export const CALIBRATED_MIN_TOP2_MARGIN = 0.15 as const;

export type AdmissionCalibrationContext = {
  passed: boolean;
  calibratedTriageEnabled?: boolean;
  reason?: string;
  calibrationProfileId?: string;
};

export type KnowledgeAdmissionDecisionTier = 'A' | 'B' | 'C';

export type KnowledgeAdmissionInput = {
  candidate: ValidatedSemanticProposal;
  /**
   * The already-trusted capsule that issued the candidate, supplied by the lane
   * that read it. Checked for integrity and agreement with provenance, never
   * authenticated here.
   */
  capsule: SemanticCapsule;
  scope: AdmissionScope;
  neighborhood: readonly NeighborhoodRecord[];
  proposedRelation?: ProposedRelation;
  /** Optional statistical calibration gate summary; default-off unless passed + enabled. */
  calibration?: AdmissionCalibrationContext;
  /** Optional explicit decision tier fence; Tier C remains strictly human-gated. */
  decisionTier?: KnowledgeAdmissionDecisionTier;
};

export type KnowledgeAdmissionClassification = {
  contractVersion: typeof K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION;
  classification: AdmissionClass;
  matchBasis: MatchBasis;
  /** True only when the classification was reached by deterministic identity rules. */
  deterministic: boolean;
  /**
   * Classification review or an explicit producer request still needs attention.
   * An explicit request can therefore keep a deterministic classification open.
   */
  requiresReview: boolean;
  reviewPriority: ReviewPriority;
  /** Producer-raised attention only; never an approval or authority receipt. */
  reviewRequest?: ProposalReviewRequest;
  /** Sorted, deduplicated knowledge IDs this classification is about. */
  targets: string[];
  /** Sorted bounded reason codes. No free text, no rationale prose. */
  reasonCodes: string[];
  proposalId: string;
  knowledgeKind: KnowledgeKind;
  projectId: string;
  contextId: string;
  /** Re-derived from the validated candidate; a caller cannot supply it. */
  provenance: ProposalProvenance;
  /** Frozen false. This lane never merges. */
  merged: false;
  /** Frozen false. This lane never grants authority. */
  authorityGranted: false;
};

export type CandidateSnapshot = {
  proposalId: string;
  knowledgeKind: KnowledgeKind;
  reviewRequest?: ProposalReviewRequest;
  calibratedProbability?: CalibratedProbability;
  provenance: ProposalProvenance;
};

export type RelationSnapshot = {
  relation: ProposableAdmissionClass;
  targets: string[];
  confidence?: number;
};

export const INPUT_KEYS = new Set(['candidate', 'capsule', 'scope', 'neighborhood', 'proposedRelation', 'calibration', 'decisionTier']);
export const CALIBRATION_KEYS = new Set(['passed', 'calibratedTriageEnabled', 'reason', 'calibrationProfileId']);
export const SCOPE_KEYS = new Set(['contextId', 'stableIdentity', 'localKey']);
export const RECORD_KEYS = new Set(['knowledgeId', 'projectId', 'contextId', 'knowledgeKind', 'stableIdentity', 'localKey', 'aliases']);
export const RELATION_KEYS = new Set(['relation', 'targets', 'confidence']);

export function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

export function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

export function unknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, field: string, errors: KnowledgeError[]): void {
  for (const key of Object.keys(value)) {
    if (allowed.has(key)) continue;
    // A similarity score, an embedding, or a declared authority lands here: it is
    // refused rather than ignored, so a caller never believes it shipped a signal
    // that was silently dropped.
    errors.push(error('K3_FIELD_UNKNOWN', `${field}.${key}`, 'unknown admission field'));
  }
}

export function checkId(value: unknown, field: string, code: string, errors: KnowledgeError[]): string | undefined {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    errors.push(error(code, field, 'identity is invalid'));
    return undefined;
  }
  return value;
}
