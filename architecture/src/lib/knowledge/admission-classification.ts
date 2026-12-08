/**
 * K3-B — schema-free knowledge admission classification (pure logic, no I/O).
 *
 * KNOWLEDGE_AND_DECISIONS_SPEC §2: "Knowledge admission classifies candidate
 * relationships explicitly". This module is exactly that classifier and nothing
 * else. It answers one question about one validated candidate against one
 * bounded caller-supplied neighborhood:
 *
 *   exact_duplicate | alias_candidate | related_distinct | conflict_or_ambiguous | new_concept
 *
 * What it deliberately does NOT do (DoD K3, §2):
 *
 *   - it owns no schema, no DDL, no migration, and no persistence. "DDL and
 *     physical indexes remain K3 concerns" downstream; this lane is the pure
 *     decision, so the neighborhood arrives as an argument rather than being
 *     queried. That is what "schema-free" means here — publication, versioning,
 *     supersession, and the durable store belong to the K3 lane that owns them;
 *   - it never merges, publishes, ratifies, or grants authority. `merged` and
 *     `authorityGranted` are `false` by construction on every path, including
 *     the deterministic duplicate: §2 says exact deduplication "closes the
 *     duplicate candidate WITHOUT changing canonical authority";
 *   - it makes no host or model call and reads no source body. A semantic
 *     proposal is an INPUT that has already been validated by K2, and the
 *     capsule and neighborhood arrive ALREADY TRUSTED from the lane that read
 *     them. This module authenticates neither: with no store access it can
 *     check shape, bounds, self-consistency, and agreement between the inputs
 *     it was handed, but only the K3 publication lane's durable K2 record can
 *     establish that a capsule is genuine or that a neighborhood is current.
 *
 * The one deterministic outcome is `exact_duplicate`, and only on the narrow
 * ground §2 permits: same trusted project, same bounded context, same knowledge
 * kind, plus either a stable external/schema identity or the frozen normalized
 * lookup form. Normalization is deliberately narrow — trim, collapse internal
 * whitespace, NFC, and case-fold only where the kind's contract permits it.
 *
 * Everything else is a PROPOSAL requiring review. Similarity, edit distance,
 * fuzzy hashes, embeddings, and confidence cannot deduplicate, alias, merge, or
 * establish authority. Confidence is accepted only to order a review queue —
 * `reviewPriority` — and is proven unable to move `classification`, `targets`,
 * or `requiresReview`.
 *
 * Ambiguity fails closed. Two in-scope matches, or a stable identity and a
 * normalized term disagreeing about which record they mean, return
 * `conflict_or_ambiguous` rather than choosing the nearest concept.
 *
 * ponytail: this module is the classification decision only. It writes nothing,
 * schedules nothing, and adds no route, worker, or migration surface. The K3
 * publication lane consumes `KnowledgeAdmissionClassification` and remains the
 * sole owner of atomic publication, lineage, and review dispositions.
 */

import { KNOWLEDGE_KINDS, KNOWLEDGE_SCHEMA_VERSION, type KnowledgeError, type KnowledgeKind, type KnowledgeResult } from './contracts.js';
import { normalizeLookupKey } from './canonical-identity.js';
import {
  REVIEW_REQUEST_KINDS,
  REVIEW_REQUEST_REASONS,
  checkCalibratedProbability,
  type CalibratedProbability,
  type ProposalProvenance,
  type ProposalReviewRequest,
  type ValidatedSemanticProposal,
} from './result-validation.js';
import {
  CAPSULE_MAX_BYTES,
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  canonicalizeSemanticCapsule,
  type SemanticCapsule,
} from './semantic-capsule.js';
import { createHash } from 'node:crypto';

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

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** Frozen K2 identity formats. Mirrors `result-validation.ts` exactly. */
const SHA256_RE = /^[0-9a-f]{64}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
/** Path-bearing provenance is a raw sink, refused rather than carried. */
const MACHINE_PATH_RE = /(?:[A-Za-z]:[\\/]|^\\\\|(?:^|\s)\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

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

const INPUT_KEYS = new Set(['candidate', 'capsule', 'scope', 'neighborhood', 'proposedRelation', 'calibration', 'decisionTier']);
const CALIBRATION_KEYS = new Set(['passed', 'calibratedTriageEnabled', 'reason', 'calibrationProfileId']);
const SCOPE_KEYS = new Set(['contextId', 'stableIdentity', 'localKey']);
const RECORD_KEYS = new Set(['knowledgeId', 'projectId', 'contextId', 'knowledgeKind', 'stableIdentity', 'localKey', 'aliases']);
const RELATION_KEYS = new Set(['relation', 'targets', 'confidence']);

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

function unknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, field: string, errors: KnowledgeError[]): void {
  for (const key of Object.keys(value)) {
    if (allowed.has(key)) continue;
    // A similarity score, an embedding, or a declared authority lands here: it is
    // refused rather than ignored, so a caller never believes it shipped a signal
    // that was silently dropped.
    errors.push(error('K3_FIELD_UNKNOWN', `${field}.${key}`, 'unknown admission field'));
  }
}

/**
 * The frozen narrow normalization §2 permits: trim, canonical internal
 * whitespace, NFC, and case folding only where the kind's contract allows it.
 * Nothing fuzzy — no stemming, no punctuation stripping, no edit distance.
 */
function normalizeTerm(value: string, kind: KnowledgeKind): string {
  return normalizeLookupKey(kind, value);
}

/**
 * A stable external/schema identity belongs to its issuing system, so it is
 * compared BYTE-EXACTLY. Trimming or collapsing its whitespace would silently
 * match a different identifier, so a padded or internally-spaced value is
 * refused rather than repaired.
 */
function checkStableIdentity(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > TERM_MAX_BYTES
    || value !== value.trim() || /\s{2,}/u.test(value) || value.normalize('NFC') !== value) {
    errors.push(error('K3_STABLE_IDENTITY_INVALID', field, 'a stable identity must be an exact, NFC-normalized, unpadded bounded string'));
    return undefined;
  }
  return value;
}

/**
 * Validate the candidate's provenance against the exact closed K2 shape and
 * rebuild it field by field. Every identity is bounded with the frozen K2
 * formats; an unknown key, a malformed identity, or a path-bearing value is
 * refused. Nothing is spread from the caller object.
 */
function checkProvenance(value: unknown, errors: KnowledgeError[]): ProposalProvenance | null {
  if (!isPlainRecord(value)) {
    errors.push(error('K3_PROVENANCE_INVALID', 'candidate.provenance', 'provenance must be a plain object'));
    return null;
  }
  unknownKeys(value, new Set<string>(PROVENANCE_KEYS), 'candidate.provenance', errors);

  const before = errors.length;
  const field = (key: string): string => `candidate.provenance.${key}`;

  const checkFormat = (key: (typeof PROVENANCE_KEYS)[number], pattern: RegExp): string => {
    const raw = value[key];
    if (typeof raw !== 'string' || !pattern.test(raw) || MACHINE_PATH_RE.test(raw)) {
      errors.push(error('K3_PROVENANCE_INVALID', field(key), `${key} does not match its frozen identity format`));
      return '';
    }
    return raw;
  };

  const provenance: ProposalProvenance = {
    capsuleId: checkFormat('capsuleId', CAPSULE_ID_RE),
    capsuleDigest: checkFormat('capsuleDigest', SHA256_RE),
    jobId: checkFormat('jobId', JOB_ID_RE),
    projectId: checkFormat('projectId', ID_RE),
    evidenceId: checkFormat('evidenceId', ID_RE),
    sourceDigest: checkFormat('sourceDigest', SHA256_RE),
    claimId: checkFormat('claimId', ID_RE),
    criterionId: checkFormat('criterionId', ID_RE),
    proofRole: checkFormat('proofRole', ID_RE),
  };

  return errors.length === before ? provenance : null;
}

const CAPSULE_ID_LOCAL_RE = /^kcap_[0-9a-f]{32}$/;
const SHA256_LOCAL_RE = /^[0-9a-f]{64}$/;

/**
 * Check the ALREADY-TRUSTED capsule the caller supplied for self-consistency and
 * agreement with the candidate's provenance.
 *
 * This authenticates nothing, and cannot: the digest is recomputed from
 * caller-supplied bytes with no secret and no store lookup, so anyone able to
 * mint a capsule shape can also mint its digest. Re-derivation proves only that
 * the capsule has not been edited since it was serialized — an INTEGRITY check
 * on a value that arrived trusted, not proof that K2 issued it. Establishing
 * that a capsule is real requires the durable K2 record, which belongs to the
 * K3 publication lane; §2 places project-binding and current-identity
 * validation in the deterministic-validation step that owns the store.
 *
 * What this does buy is agreement. Structural parity with `validCapsule` in
 * result-validation.ts rejects a hand-minted shell, and every identity the
 * capsule already pins — project, job, evidence, source digest, and the §7
 * binding ids — is cross-checked against provenance, so a candidate cannot
 * carry lineage its own capsule contradicts.
 */
function checkCapsule(capsule: unknown, provenance: ProposalProvenance, errors: KnowledgeError[]): boolean {
  if (!isPlainRecord(capsule)) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'an issuing capsule is required'));
    return false;
  }

  // Read every field EXACTLY ONCE. The spread below is the single read of the
  // capsule body; `capsuleId`/`capsuleDigest` are captured as locals in the same
  // step. Nothing is re-read from `capsule` afterwards, so a getter that is
  // honest while the digest is derived and lies later cannot move the project.
  const { capsuleId, capsuleDigest, ...body } = capsule as Record<string, unknown>;

  if (typeof capsuleId !== 'string' || !CAPSULE_ID_LOCAL_RE.test(capsuleId)
    || typeof capsuleDigest !== 'string' || !SHA256_LOCAL_RE.test(capsuleDigest)) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'capsule is not an intact K2 semantic capsule'));
    return false;
  }

  const canonical = canonicalizeSemanticCapsule(body as unknown as SemanticCapsule);
  if (Buffer.byteLength(canonical, 'utf8') > CAPSULE_MAX_BYTES) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'capsule exceeds its byte bound'));
    return false;
  }
  const recomputed = createHash('sha256').update(canonical, 'utf8').digest('hex');
  if (recomputed !== capsuleDigest || capsuleId !== `kcap_${recomputed.slice(0, 32)}`) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'capsule digest does not re-derive'));
    return false;
  }

  // A fully detached deep snapshot of EXACTLY the bytes that were hashed. The
  // spread above is shallow, so `body.source`/`body.binding` are still the
  // caller's objects; reading identities from the parsed canonical form instead
  // guarantees every cross-checked value is one that participated in the digest.
  const snapshot = JSON.parse(canonical) as Record<string, unknown>;
  const source = snapshot.source;
  const binding = snapshot.binding;

  // Structural parity with the frozen K2 validator. `schemaVersion` and
  // `requestedProposalSchema` are always set by `buildSemanticCapsule`, so
  // requiring them rejects a shell without constraining any real capsule.
  if (snapshot.capsuleContractVersion !== K2_SEMANTIC_CAPSULE_CONTRACT_VERSION
    || snapshot.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION
    || typeof snapshot.projectId !== 'string'
    || !isPlainRecord(source) || !isPlainRecord(binding) || !isPlainRecord(snapshot.requestedProposalSchema)) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'capsule is not an intact K2 semantic capsule'));
    return false;
  }

  if (provenance.capsuleId !== capsuleId || provenance.capsuleDigest !== capsuleDigest) {
    errors.push(error('K3_PROVENANCE_INVALID', 'candidate.provenance', 'provenance is not bound to the supplied capsule'));
    return false;
  }
  if (provenance.projectId !== snapshot.projectId) {
    errors.push(error('K3_PROJECT_BINDING_MISMATCH', 'candidate.provenance.projectId', 'provenance project does not match the supplied capsule'));
    return false;
  }

  // Every remaining provenance identity the capsule already pins. Without this,
  // six well-formed but unrelated strings would reach the publication lane's
  // lineage unchallenged even under a genuine capsule.
  const bound: [keyof ProposalProvenance, unknown][] = [
    ['jobId', source.jobId],
    ['evidenceId', source.evidenceId],
    ['sourceDigest', source.contentDigest],
    ['claimId', binding.claimId],
    ['criterionId', binding.criterionId],
    ['proofRole', binding.proofRole],
  ];
  for (const [key, expected] of bound) {
    if (typeof expected !== 'string') {
      errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'capsule is not an intact K2 semantic capsule'));
      return false;
    }
    if (provenance[key] !== expected) {
      errors.push(error('K3_PROVENANCE_INVALID', `candidate.provenance.${key}`, `${key} does not match the supplied capsule`));
      return false;
    }
  }
  return true;
}

/** A term must be a non-empty bounded string. Absent is legal; malformed is not. */
function checkTerm(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push(error('K3_TERM_INVALID', field, 'term must be a string'));
    return undefined;
  }
  const trimmed = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > TERM_MAX_BYTES) {
    errors.push(error('K3_TERM_INVALID', field, 'term must be a non-empty string within its byte bound'));
    return undefined;
  }
  return trimmed;
}

/** Context identity is a bounded exact identifier, not prose. No paths, no whitespace repair. */
function checkContextId(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push(error('K3_CONTEXT_INVALID', field, 'contextId must be a string'));
    return undefined;
  }
  const normalized = value.normalize('NFC');
  if (!normalized || normalized !== value || value !== value.trim() || /\s/u.test(value) || MACHINE_PATH_RE.test(value)
    || Buffer.byteLength(value, 'utf8') > TERM_MAX_BYTES) {
    errors.push(error('K3_CONTEXT_INVALID', field, 'contextId must be an exact bounded identifier'));
    return undefined;
  }
  return value;
}

function checkId(value: unknown, field: string, code: string, errors: KnowledgeError[]): string | undefined {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    errors.push(error(code, field, 'identity is invalid'));
    return undefined;
  }
  return value;
}

/**
 * The candidate must be an intact `candidate`-state product of the frozen K2
 * validator. A record claiming any other state is refused BEFORE classification,
 * so an already-published or self-declared record can never be reclassified into
 * a duplicate closure.
 */
type CandidateSnapshot = {
  proposalId: string;
  knowledgeKind: KnowledgeKind;
  reviewRequest?: ProposalReviewRequest;
  calibratedProbability?: CalibratedProbability;
  provenance: ProposalProvenance;
};

function checkCandidate(candidate: unknown, errors: KnowledgeError[]): CandidateSnapshot | null {
  if (!isPlainRecord(candidate)) {
    errors.push(error('K3_CANDIDATE_INVALID', 'candidate', 'candidate must be a validated semantic proposal'));
    return null;
  }

  // Read every field EXACTLY ONCE into locals before validating. A hostile
  // getter that returns an honest value on first read and a swapped one later
  // cannot change what was validated, because nothing is re-read afterwards.
  const state = candidate.state;
  const proposalId = candidate.proposalId;
  const knowledgeKind = candidate.knowledgeKind;
  const rawReviewRequest = candidate.reviewRequest;
  const rawCalibratedProbability = candidate.calibratedProbability;
  const rawProvenance = candidate.provenance;

  if (state !== 'candidate') {
    errors.push(error('K3_CANDIDATE_STATE_INVALID', 'candidate.state', 'only a candidate-state proposal may be classified'));
    return null;
  }
  if (typeof proposalId !== 'string' || !ID_RE.test(proposalId)) {
    errors.push(error('K3_CANDIDATE_INVALID', 'candidate.proposalId', 'candidate must carry a frozen proposal identity'));
    return null;
  }
  if (typeof knowledgeKind !== 'string' || !(KNOWLEDGE_KINDS as readonly string[]).includes(knowledgeKind)) {
    errors.push(error('K3_CANDIDATE_KIND_UNKNOWN', 'candidate.knowledgeKind', 'unknown knowledge kind'));
    return null;
  }

  const provenance = checkProvenance(rawProvenance, errors);
  if (!provenance) {
    if (errors.length === 0) errors.push(error('K3_CANDIDATE_INVALID', 'candidate.provenance', 'candidate must carry frozen provenance'));
    return null;
  }

  let reviewRequest: ProposalReviewRequest | undefined;
  if (rawReviewRequest !== undefined) {
    if (!isPlainRecord(rawReviewRequest)) {
      errors.push(error('K3_REVIEW_REQUEST_INVALID', 'candidate.reviewRequest', 'review request must be a validated plain object'));
      return null;
    }
    const keys = Object.keys(rawReviewRequest);
    const kind = rawReviewRequest.kind;
    const reason = rawReviewRequest.reason;
    const kindKnown = (REVIEW_REQUEST_KINDS as readonly unknown[]).includes(kind);
    const reasonKnown = (REVIEW_REQUEST_REASONS as readonly unknown[]).includes(reason);
    if (keys.length !== 2 || !keys.includes('kind') || !keys.includes('reason') || !kindKnown || !reasonKnown) {
      errors.push(error('K3_REVIEW_REQUEST_INVALID', 'candidate.reviewRequest', 'review request must match the frozen K2 vocabulary'));
      return null;
    }
    reviewRequest = { kind, reason } as ProposalReviewRequest;
  }

  const calErrorsBefore = errors.length;
  const calibratedProbability = checkCalibratedProbability(
    rawCalibratedProbability,
    'candidate.calibratedProbability',
    errors,
  );
  if (errors.length > calErrorsBefore) {
    return null;
  }

  // Detached snapshots: provenance, review request, and calibrated probability
  // are rebuilt from primitives so later caller mutation cannot affect output.
  return {
    proposalId,
    knowledgeKind: knowledgeKind as KnowledgeKind,
    ...(reviewRequest !== undefined ? { reviewRequest } : {}),
    ...(calibratedProbability !== undefined ? { calibratedProbability } : {}),
    provenance,
  };
}

function checkNeighborhood(
  value: unknown,
  projectId: string,
  errors: KnowledgeError[],
): NeighborhoodRecord[] | null {
  if (!isPlainArray(value)) {
    errors.push(error('K3_NEIGHBORHOOD_INVALID', 'neighborhood', 'neighborhood must be a plain array'));
    return null;
  }
  // Snapshot the array's own non-configurable `length` descriptor instead of
  // trusting an ordinary property read. A Proxy may lie through its `get` trap,
  // but it cannot forge a different descriptor for an Array's non-configurable
  // length without violating Proxy invariants (which throws). Cross-check the
  // accessor too and fail closed on disagreement.
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const declaredLength = lengthDescriptor?.value;
  if (typeof declaredLength !== 'number' || !Number.isInteger(declaredLength) || declaredLength < 0
    || value.length !== declaredLength) {
    errors.push(error('K3_NEIGHBORHOOD_INVALID', 'neighborhood', 'neighborhood length must be a stable non-negative integer'));
    return null;
  }
  if (declaredLength > NEIGHBORHOOD_MAX_RECORDS) {
    errors.push(error('K3_NEIGHBORHOOD_TOO_LARGE', 'neighborhood', 'neighborhood exceeds its bound'));
    return null;
  }

  const records: NeighborhoodRecord[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < declaredLength; index += 1) {
    const raw = value[index];
    const field = `neighborhood[${index}]`;
    if (!isPlainRecord(raw)) {
      errors.push(error('K3_NEIGHBORHOOD_RECORD_INVALID', field, 'neighborhood record must be a plain object'));
      continue;
    }
    unknownKeys(raw, RECORD_KEYS, field, errors);

    // Snapshot every field exactly once before validation. The returned record
    // below is a detached value object, so later getters/proxy mutations cannot
    // alter matching, aliases, kind compatibility, or project containment.
    const rawKnowledgeId = raw.knowledgeId;
    const rawProjectId = raw.projectId;
    const rawContextId = raw.contextId;
    const rawKnowledgeKind = raw.knowledgeKind;
    const rawStableIdentity = raw.stableIdentity;
    const rawLocalKey = raw.localKey;
    const rawAliases = raw.aliases;

    const knowledgeId = checkId(rawKnowledgeId, `${field}.knowledgeId`, 'K3_RECORD_ID_INVALID', errors);
    if (knowledgeId !== undefined) {
      if (seen.has(knowledgeId)) {
        errors.push(error('K3_NEIGHBORHOOD_DUPLICATE_RECORD', `${field}.knowledgeId`, 'neighborhood contains a duplicate record identity'));
      } else {
        seen.add(knowledgeId);
      }
    }
    // Cross-project leakage is a containment failure, not an ordinary mismatch:
    // a foreign record must never even be COMPARED against the candidate.
    if (rawProjectId !== projectId) {
      errors.push(error('K3_PROJECT_BINDING_MISMATCH', `${field}.projectId`, 'neighborhood record belongs to a different project'));
    }
    const contextId = checkContextId(rawContextId, `${field}.contextId`, errors);
    const kindKnown = typeof rawKnowledgeKind === 'string' && (KNOWLEDGE_KINDS as readonly string[]).includes(rawKnowledgeKind);
    if (!kindKnown) {
      errors.push(error('K3_RECORD_KIND_UNKNOWN', `${field}.knowledgeKind`, 'unknown knowledge kind'));
    }
    const stableIdentity = checkStableIdentity(rawStableIdentity, `${field}.stableIdentity`, errors);
    const localKey = checkTerm(rawLocalKey, `${field}.localKey`, errors);

    let aliases: string[] | undefined;
    if (rawAliases !== undefined) {
      if (!isPlainArray(rawAliases)) {
        errors.push(error('K3_ALIASES_INVALID', `${field}.aliases`, 'aliases must be a plain array'));
      } else {
        // Snapshot the own non-configurable `length` descriptor once, exactly as
        // the neighborhood does. A Proxy may lie through `get`, but it cannot
        // forge a descriptor for an Array's non-configurable length without
        // violating Proxy invariants. Reading `.length` twice — once to check
        // the cap and again as a loop bound — would let a growing length admit
        // aliases past the cap, so the snapshot is the only bound used below.
        const aliasDescriptor = Object.getOwnPropertyDescriptor(rawAliases, 'length');
        const aliasLength = aliasDescriptor?.value;
        if (typeof aliasLength !== 'number' || !Number.isInteger(aliasLength) || aliasLength < 0
          || rawAliases.length !== aliasLength) {
          errors.push(error('K3_ALIASES_INVALID', `${field}.aliases`, 'aliases length must be a stable non-negative integer'));
        } else if (aliasLength > ALIAS_MAX_PER_RECORD) {
          errors.push(error('K3_ALIAS_COUNT_EXCEEDED', `${field}.aliases`, 'aliases exceed their bound'));
        } else {
          // Index-bounded copy avoids custom iterators and preserves the single
          // aliases getter snapshot. A plain array may still contain getters,
          // but each element is read exactly once here.
          aliases = [];
          for (let aliasIndex = 0; aliasIndex < aliasLength; aliasIndex += 1) {
            const alias = checkTerm(rawAliases[aliasIndex], `${field}.aliases[${aliasIndex}]`, errors);
            if (alias !== undefined) aliases.push(alias);
          }
          // Fail closed if more aliases were collected than the cap allows.
          if (aliases.length > ALIAS_MAX_PER_RECORD) {
            errors.push(error('K3_ALIAS_COUNT_EXCEEDED', `${field}.aliases`, 'aliases exceed their bound'));
          }
        }
      }
    }

    if (knowledgeId !== undefined && contextId !== undefined && kindKnown) {
      records.push({
        knowledgeId,
        projectId,
        contextId,
        knowledgeKind: rawKnowledgeKind as KnowledgeKind,
        ...(stableIdentity !== undefined ? { stableIdentity } : {}),
        ...(localKey !== undefined ? { localKey } : {}),
        ...(aliases !== undefined ? { aliases } : {}),
      });
    }
  }
  // Fail closed if we processed more records than the cap. A Proxy that lies
  // about `.length` will still expose all records via index access; counting
  // what we actually collected catches it.
  if (records.length > NEIGHBORHOOD_MAX_RECORDS) {
    errors.push(error('K3_NEIGHBORHOOD_TOO_LARGE', 'neighborhood', 'neighborhood exceeds its bound'));
    return null;
  }

  return records;
}

type RelationSnapshot = {
  relation: ProposableAdmissionClass;
  targets: string[];
  confidence?: number;
};

function checkRelation(
  value: unknown,
  known: ReadonlyMap<string, NeighborhoodRecord>,
  errors: KnowledgeError[],
): RelationSnapshot | null {
  if (!isPlainRecord(value)) {
    errors.push(error('K3_RELATION_INVALID', 'proposedRelation', 'proposed relation must be a plain object'));
    return null;
  }
  unknownKeys(value, RELATION_KEYS, 'proposedRelation', errors);

  // Snapshot every field EXACTLY ONCE. A hostile getter cannot downgrade a
  // validated conflict to alias/exact_duplicate by returning a different value
  // on a later read.
  const rawRelation = value.relation;
  const rawTargets = value.targets;
  const rawConfidence = value.confidence;

  const proposable = (PROPOSABLE_ADMISSION_CLASSES as readonly string[]).includes(rawRelation as string);
  if (!proposable) {
    // A proposer claiming `exact_duplicate` or `new_concept` is claiming a
    // deterministic outcome it cannot establish.
    errors.push(error(
      (ADMISSION_CLASSES as readonly string[]).includes(rawRelation as string)
        ? 'K3_RELATION_NOT_PROPOSABLE'
        : 'K3_RELATION_UNKNOWN',
      'proposedRelation.relation',
      'relation is not proposable by a semantic proposer',
    ));
  }

  if (!isPlainArray(rawTargets)) {
    errors.push(error('K3_RELATION_TARGETS_INVALID', 'proposedRelation.targets', 'targets must be a plain array'));
    return null;
  }
  // Snapshot the own non-configurable `length` descriptor once. Reading
  // `.length` separately for the cap check and the loop bound would let a Proxy
  // report a small length while the bound is enforced and a large one while
  // targets are collected, admitting an unbounded relation claim.
  const targetsDescriptor = Object.getOwnPropertyDescriptor(rawTargets, 'length');
  const targetsLength = targetsDescriptor?.value;
  if (typeof targetsLength !== 'number' || !Number.isInteger(targetsLength) || targetsLength < 0
    || rawTargets.length !== targetsLength) {
    errors.push(error('K3_RELATION_TARGETS_INVALID', 'proposedRelation.targets', 'targets length must be a stable non-negative integer'));
    return null;
  }
  if (targetsLength === 0) {
    errors.push(error('K3_RELATION_TARGETS_EMPTY', 'proposedRelation.targets', 'a proposed relation must name at least one target'));
  }
  if (targetsLength > RELATION_TARGET_MAX) {
    errors.push(error('K3_RELATION_TARGET_COUNT_EXCEEDED', 'proposedRelation.targets', 'targets exceed their bound'));
    return null;
  }

  const targets: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < targetsLength; index += 1) {
    const field = `proposedRelation.targets[${index}]`;
    const target = checkId(rawTargets[index], field, 'K3_RELATION_TARGET_INVALID', errors);
    if (target === undefined) continue;
    if (seen.has(target)) {
      errors.push(error('K3_RELATION_TARGET_DUPLICATE', field, 'targets contain a duplicate identity'));
      continue;
    }
    // A target outside the supplied neighborhood was never compared, so a
    // relation to it would be an unbounded claim.
    if (!known.has(target)) {
      errors.push(error('K3_RELATION_TARGET_UNKNOWN', field, 'target does not resolve inside the bounded neighborhood'));
      continue;
    }
    seen.add(target);
    targets.push(target);
  }
  // Fail closed if more targets were collected than the cap allows.
  if (targets.length > RELATION_TARGET_MAX) {
    errors.push(error('K3_RELATION_TARGET_COUNT_EXCEEDED', 'proposedRelation.targets', 'targets exceed their bound'));
    return null;
  }

  let confidence: number | undefined;
  if (rawConfidence !== undefined) {
    if (typeof rawConfidence !== 'number' || !Number.isFinite(rawConfidence) || rawConfidence < 0 || rawConfidence > 1) {
      errors.push(error('K3_CONFIDENCE_INVALID', 'proposedRelation.confidence', 'confidence must be a finite number in [0, 1]'));
    } else {
      confidence = rawConfidence;
    }
  }

  if (!proposable || errors.length) return null;
  return { relation: rawRelation as ProposableAdmissionClass, targets, ...(confidence !== undefined ? { confidence } : {}) };
}

/**
 * Deterministically classify one validated candidate against one bounded
 * neighborhood.
 *
 * Deterministic identity rules run FIRST and outrank any proposal, so a bounded
 * proposer can never talk a real scoped duplicate into a distinct record, nor
 * resolve a genuine ambiguity by asserting one side. Only `exact_duplicate` and
 * `new_concept` are deterministic outcomes; the alias/related/conflict relations
 * remain proposals requiring review. Nothing here merges, publishes, or grants
 * authority, and no similarity or confidence value can change what was decided.
 */
function checkCalibration(
  value: unknown,
  errors: KnowledgeError[],
): AdmissionCalibrationContext | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) {
    errors.push(error('K3_CALIBRATION_INVALID', 'calibration', 'calibration must be a plain object'));
    return undefined;
  }
  unknownKeys(value, CALIBRATION_KEYS, 'calibration', errors);
  const rawPassed = value.passed;
  const rawEnabled = value.calibratedTriageEnabled;
  const rawReason = value.reason;
  const rawProfileId = value.calibrationProfileId;

  if (typeof rawPassed !== 'boolean') {
    errors.push(error('K3_CALIBRATION_INVALID', 'calibration.passed', 'calibration.passed must be a boolean'));
  }
  if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
    errors.push(error('K3_CALIBRATION_INVALID', 'calibration.calibratedTriageEnabled', 'calibratedTriageEnabled must be a boolean'));
  }
  if (rawReason !== undefined && (typeof rawReason !== 'string' || !ID_RE.test(rawReason))) {
    errors.push(error('K3_CALIBRATION_INVALID', 'calibration.reason', 'calibration reason must be a bounded identifier'));
  }
  if (rawProfileId !== undefined && (typeof rawProfileId !== 'string' || !ID_RE.test(rawProfileId))) {
    errors.push(error('K3_CALIBRATION_INVALID', 'calibration.calibrationProfileId', 'calibrationProfileId must be a bounded identifier'));
  }

  return {
    passed: rawPassed === true,
    ...(rawEnabled !== undefined ? { calibratedTriageEnabled: rawEnabled as boolean } : {}),
    ...(typeof rawReason === 'string' ? { reason: rawReason } : {}),
    ...(typeof rawProfileId === 'string' ? { calibrationProfileId: rawProfileId } : {}),
  };
}

function top2ProbabilityMargin(calibrated: CalibratedProbability): number {
  const dist = calibrated.classDistribution;
  if (!dist) {
    return Math.abs(2 * calibrated.pCalibrated - 1);
  }
  const probs = Object.values(dist)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => b - a);
  if (probs.length === 0) return 0;
  if (probs.length === 1) return probs[0]!;
  return probs[0]! - probs[1]!;
}

export function classifyKnowledgeAdmission(
  input: KnowledgeAdmissionInput,
): KnowledgeResult<KnowledgeAdmissionClassification> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_INPUT_INVALID', undefined, 'input must be a plain object')]);
  }

  const errors: KnowledgeError[] = [];
  unknownKeys(input, INPUT_KEYS, 'input', errors);

  // Snapshot every top-level field exactly once before validation/use. An input
  // object itself may carry hostile getters just like its nested shapes.
  const rawCandidate = input.candidate;
  const rawCapsule = input.capsule;
  const rawScope = input.scope;
  const rawNeighborhood = input.neighborhood;
  const rawProposedRelation = input.proposedRelation;
  const rawCalibration = input.calibration;
  const rawDecisionTier = input.decisionTier;

  const candidate = checkCandidate(rawCandidate, errors);
  if (!candidate) return fail(errors);

  const calibration = checkCalibration(rawCalibration, errors);
  let decisionTier: KnowledgeAdmissionDecisionTier | undefined;
  if (rawDecisionTier !== undefined) {
    if (rawDecisionTier !== 'A' && rawDecisionTier !== 'B' && rawDecisionTier !== 'C') {
      errors.push(error('K3_TIER_INVALID', 'decisionTier', 'decisionTier must be A, B, or C'));
    } else {
      decisionTier = rawDecisionTier;
    }
  }

  const projectId = candidate.provenance.projectId;
  const kind = candidate.knowledgeKind;
  const proposalId = candidate.proposalId;

  // The capsule arrives already trusted; this only confirms it is intact and
  // that the candidate's provenance agrees with what it pins. It is not an
  // authentication step — see `checkCapsule`.
  if (!checkCapsule(rawCapsule, candidate.provenance, errors)) return fail(errors);

  if (!isPlainRecord(rawScope)) {
    errors.push(error('K3_SCOPE_INVALID', 'scope', 'scope must be a plain object'));
    return fail(errors);
  }
  unknownKeys(rawScope, SCOPE_KEYS, 'scope', errors);

  // Snapshot every scope field EXACTLY ONCE before validation/use. A hostile
  // getter cannot change what was validated by re-reading after this point.
  const scopeRawContextId = rawScope.contextId;
  const scopeStableIdentity = rawScope.stableIdentity;
  const scopeLocalKey = rawScope.localKey;

  const contextId = checkContextId(scopeRawContextId, 'scope.contextId', errors);
  const candidateIdentity = checkStableIdentity(scopeStableIdentity, 'scope.stableIdentity', errors);
  const candidateKey = checkTerm(scopeLocalKey, 'scope.localKey', errors);
  // Without a lookup identity there is nothing to compare, so a "new concept"
  // answer would be an artifact of the missing input rather than a real absence.
  if (scopeStableIdentity === undefined && scopeLocalKey === undefined) {
    errors.push(error('K3_SCOPE_IDENTITY_REQUIRED', 'scope', 'a scope must carry a stable identity or a local key'));
  }

  const neighborhood = checkNeighborhood(rawNeighborhood, projectId, errors);
  if (!neighborhood || contextId === undefined) return fail(errors);

  // `checkNeighborhood` has already built detached plain value records, so no
  // caller getter or Proxy remains on the matching path.
  const snapshots = neighborhood;
  const known = new Map(snapshots.map((record) => [record.knowledgeId, record]));
  const relation = rawProposedRelation === undefined ? null : checkRelation(rawProposedRelation, known, errors);
  if (errors.length) return fail(errors);

  // Use the already-snapshot array so hostile getters cannot inject/evade later.
  const inScope = snapshots.filter((record) => record.contextId === contextId && record.knowledgeKind === kind);

  const normalizedKey = candidateKey === undefined ? undefined : normalizeTerm(candidateKey, kind);
  const reasons = new Set<string>();
  if (candidate.reviewRequest) {
    const requestReason = candidate.reviewRequest.kind === 'discussion_required'
      ? 'producer_requested_discussion'
      : candidate.reviewRequest.kind === 'review_required'
        ? 'producer_requested_review'
        : 'producer_requested_approval';
    reasons.add(requestReason);
  }

  // A stable schema/API/external identity matches only inside its validated
  // project/context/kind contract. It is compared exactly — never case-folded,
  // because an external identifier's case is part of the identifier.
  const identityMatches = candidateIdentity === undefined
    ? []
    : inScope.filter((record) => record.stableIdentity === candidateIdentity);

  const keyMatches = normalizedKey === undefined
    ? []
    : inScope.filter((record) => record.localKey !== undefined && normalizeTerm(record.localKey, kind) === normalizedKey);

  // A scoped alias resolves only inside the scope that declared it. An alias in
  // another context or project is a different term entirely.
  const aliasMatches = normalizedKey === undefined
    ? []
    : inScope.filter((record) => (record.aliases ?? []).some((alias) => normalizeTerm(alias, kind) === normalizedKey));

  const identityIds = new Set(identityMatches.map((record) => record.knowledgeId));
  const keyIds = new Set(keyMatches.map((record) => record.knowledgeId));
  const aliasIds = new Set(aliasMatches.map((record) => record.knowledgeId));
  const matchedIds = new Set([...identityIds, ...keyIds, ...aliasIds]);

  const finish = (
    classification: AdmissionClass,
    matchBasis: MatchBasis,
    deterministic: boolean,
    classificationRequiresReview: boolean,
    targets: Iterable<string>,
  ): KnowledgeResult<KnowledgeAdmissionClassification> => {
    let requiresReview = classificationRequiresReview || candidate.reviewRequest !== undefined;
    let reviewPriority: ReviewPriority = classificationRequiresReview
      && relation?.confidence !== undefined
      && relation.confidence < CONFIDENCE_ELEVATED_REVIEW_BELOW
      ? 'elevated'
      : 'normal';
    let reviewRequest = candidate.reviewRequest !== undefined
      ? { ...candidate.reviewRequest }
      : undefined;

    const calibratedPathUsed = candidate.calibratedProbability !== undefined || calibration !== undefined;
    // Deterministic identity/conflict rules beat calibrated probabilities:
    // `exact_duplicate` and `conflict_or_ambiguous` keep their deterministic outcome.
    if (classification === 'new_concept' && (calibratedPathUsed || decisionTier === 'C')) {
      const gateActive = calibration?.passed === true && calibration?.calibratedTriageEnabled === true;
      if (decisionTier === 'C') {
        requiresReview = true;
        reviewPriority = 'elevated';
        reviewRequest = reviewRequest ?? { kind: 'discussion_required', reason: 'high_impact' };
        reasons.add('tier_c_human_gated');
      } else if (!gateActive || !candidate.calibratedProbability) {
        requiresReview = true;
        reviewPriority = 'elevated';
        reviewRequest = reviewRequest?.kind === 'discussion_required'
          ? reviewRequest
          : { kind: 'discussion_required', reason: 'insufficient_context' };
        reasons.add('calibration_gate_inactive_band_1');
      } else {
        const margin = top2ProbabilityMargin(candidate.calibratedProbability);
        const pCalibrated = candidate.calibratedProbability.pCalibrated;
        if (pCalibrated < CALIBRATED_BAND_1_MAX_PROBABILITY || margin < CALIBRATED_MIN_TOP2_MARGIN) {
          requiresReview = true;
          reviewPriority = 'elevated';
          reviewRequest = reviewRequest?.kind === 'discussion_required'
            ? reviewRequest
            : { kind: 'discussion_required', reason: 'insufficient_context' };
          reasons.add('calibrated_band_1_hold');
        } else if (pCalibrated < CALIBRATED_BAND_2_MAX_PROBABILITY) {
          requiresReview = true;
          reviewPriority = 'elevated';
          reviewRequest = reviewRequest ?? { kind: 'review_required', reason: 'ambiguous_meaning' };
          reasons.add('calibrated_band_2_delegated_review');
        } else {
          reviewPriority = 'normal';
          requiresReview = candidate.reviewRequest !== undefined;
          reasons.add('calibrated_band_3_normal');
        }
      }
    }

    return {
      ok: true,
      value: {
        contractVersion: K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
        classification,
        matchBasis,
        deterministic,
        requiresReview,
        reviewPriority,
        ...(reviewRequest !== undefined ? { reviewRequest } : {}),
        targets: [...new Set(targets)].sort(),
        reasonCodes: [...reasons].sort(),
        proposalId,
        knowledgeKind: kind,
        projectId,
        contextId,
        // Rebuilt field by field from the validated snapshot, so neither a
        // hostile getter nor later caller mutation can reach this output.
        provenance: { ...candidate.provenance },
        merged: false,
        authorityGranted: false,
      },
    };
  };

  if (matchedIds.size > 1) {
    // Two in-scope records answer to the same candidate. §2 forbids choosing the
    // nearest concept, so this fails closed to review.
    reasons.add('ambiguous_multiple_scoped_matches');
    // A stable identity and a normalized term that name DIFFERENT records is a
    // sharper failure than two look-alike terms: the two lookup paths disagree
    // about which concept the candidate is.
    if (identityIds.size > 0 && keyIds.size > 0 && [...identityIds].some((id) => !keyIds.has(id))) {
      reasons.add('ambiguous_identity_disagreement');
    }
    // Report the basis that actually produced matches. `none` would falsely
    // claim nothing matched when in fact several records did.
    const ambiguousBasis: MatchBasis = identityIds.size > 0
      ? 'stable_identity'
      : keyIds.size > 0 ? 'normalized_local_key' : 'scoped_alias';
    return finish('conflict_or_ambiguous', ambiguousBasis, true, true, matchedIds);
  }

  if (matchedIds.size === 1) {
    const [matchedId] = [...matchedIds];
    const target = matchedId!;

    // Report the basis that ACTUALLY produced the match. An alias-only hit
    // reached the record through its scoped alias, so claiming a normalized-key
    // match would misstate the one machine-readable account review receives of
    // how this record was found.
    const aliasOnly = aliasIds.has(target) && !identityIds.has(target) && !keyIds.has(target);
    const basis: MatchBasis = identityIds.has(target)
      ? 'stable_identity'
      : keyIds.has(target) ? 'normalized_local_key' : 'scoped_alias';
    reasons.add(identityIds.has(target)
      ? 'scoped_stable_identity_match'
      : keyIds.has(target) ? 'scoped_normalized_key_match' : 'scoped_alias_term_match');

    // Honor CONFLICT/other proposals FIRST — they disagree with identity matching
    // and must override determinism. CLEAN ALIAS proposals over deterministic
    // matches are harmless and don't need to override.
    if (relation) {
      if (relation.targets.includes(target)) {
        // Proposal named the same target but asserted something else.
        if (relation.relation !== 'alias_candidate') {
          reasons.add('proposal_contradicts_deterministic_duplicate');
          return finish('conflict_or_ambiguous', basis, false, true, [target]);
        }
        // A clean alias proposal over a deterministic duplicate is accepted; the
        // identity match still closes deterministically. Don't override.
      }

      // The proposal named OTHER in-neighborhood records. Those targets were
      // validated, so closing the candidate deterministically would silently
      // discard a signal the proposer believes it shipped — the same failure
      // that refusing (rather than ignoring) unknown fields exists to prevent.
      // Fail closed to review naming both what matched and what was proposed.
      const otherTargets = relation.targets.filter((id) => id !== target);
      if (otherTargets.length > 0) {
        reasons.add('proposal_targets_other_records');
        return finish('conflict_or_ambiguous', basis, false, true, [target, ...otherTargets]);
      }
    }

    // An alias-only match resolves the candidate to a record whose local key is
    // DIFFERENT, so it remains a proposal requiring a scoped alias review.
    // Identity/key matches close deterministically.
    if (aliasOnly) {
      return finish('alias_candidate', 'scoped_alias', false, true, [target]);
    }

    // Identity/key match: deterministic exact duplicate.
    // Deterministic deduplication closes the duplicate CANDIDATE. Canonical
    // authority is untouched: `merged` and `authorityGranted` stay false.
    return finish('exact_duplicate', basis, true, false, [target]);
  }

  if (relation) {
    // An alias asserts same-concept identity, so it may only target a record in
    // the candidate's own scope. A related_distinct edge may legitimately cross
    // bounded contexts inside the same project.
    if (relation.relation === 'alias_candidate') {
      const outOfScope = relation.targets.filter((target) => !inScope.some((record) => record.knowledgeId === target));
      if (outOfScope.length > 0) {
        return fail([error('K3_ALIAS_SCOPE_VIOLATION', 'proposedRelation.targets', 'an alias may only target a record in the candidate scope')]);
      }
    }
    reasons.add('proposed_relation_validated');
    // deterministic: false — this outcome came from a proposer, not identity.
    return finish(relation.relation, 'proposed_relation', false, true, relation.targets);
  }

  // No accepted scoped identity applies: a new candidate, never an implicit merge.
  reasons.add('no_scoped_identity_match');
  return finish('new_concept', 'none', true, false, []);
}
