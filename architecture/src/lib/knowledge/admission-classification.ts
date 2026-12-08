/**
 * K3-B — schema-free knowledge admission classification (pure logic, no I/O).
 *
 * Orchestrator + public barrel re-exports. Types/constants live in
 * `admission-types.ts`, neighborhood/relation validation and normalization in
 * `admission-neighborhood-match.ts`, and WP-10 3-band calibrated triage in
 * `admission-calibration-triage.ts`.
 */

import { createHash } from 'node:crypto';
import { KNOWLEDGE_KINDS, KNOWLEDGE_SCHEMA_VERSION, type KnowledgeError, type KnowledgeKind, type KnowledgeResult } from './contracts.js';
import {
  REVIEW_REQUEST_KINDS,
  REVIEW_REQUEST_REASONS,
  checkCalibratedProbability,
  type ProposalProvenance,
  type ProposalReviewRequest,
} from './result-validation.js';
import {
  CAPSULE_MAX_BYTES,
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  canonicalizeSemanticCapsule,
  type SemanticCapsule,
} from './semantic-capsule.js';
import {
  CAPSULE_ID_RE,
  CONFIDENCE_ELEVATED_REVIEW_BELOW,
  ID_RE,
  INPUT_KEYS,
  JOB_ID_RE,
  K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
  MACHINE_PATH_RE,
  PROVENANCE_KEYS,
  SCOPE_KEYS,
  SHA256_RE,
  error,
  fail,
  isPlainRecord,
  unknownKeys,
  type AdmissionClass,
  type CandidateSnapshot,
  type KnowledgeAdmissionClassification,
  type KnowledgeAdmissionDecisionTier,
  type KnowledgeAdmissionInput,
  type MatchBasis,
  type ReviewPriority,
} from './admission-types.js';
import {
  checkContextId,
  checkNeighborhood,
  checkRelation,
  checkStableIdentity,
  checkTerm,
  normalizeTerm,
} from './admission-neighborhood-match.js';
import { applyCalibratedTriage, checkCalibration } from './admission-calibration-triage.js';

export {
  K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
  ADMISSION_CLASSES,
  PROPOSABLE_ADMISSION_CLASSES,
  MATCH_BASES,
  REVIEW_PRIORITIES,
  NEIGHBORHOOD_MAX_RECORDS,
  ALIAS_MAX_PER_RECORD,
  RELATION_TARGET_MAX,
  TERM_MAX_BYTES,
  CONFIDENCE_ELEVATED_REVIEW_BELOW,
  PROVENANCE_KEYS,
  CALIBRATED_BAND_1_MAX_PROBABILITY,
  CALIBRATED_BAND_2_MAX_PROBABILITY,
  CALIBRATED_MIN_TOP2_MARGIN,
  type AdmissionClass,
  type ProposableAdmissionClass,
  type MatchBasis,
  type ReviewPriority,
  type NeighborhoodRecord,
  type AdmissionScope,
  type ProposedRelation,
  type AdmissionCalibrationContext,
  type KnowledgeAdmissionDecisionTier,
  type KnowledgeAdmissionInput,
  type KnowledgeAdmissionClassification,
} from './admission-types.js';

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
 */
function checkCapsule(capsule: unknown, provenance: ProposalProvenance, errors: KnowledgeError[]): boolean {
  if (!isPlainRecord(capsule)) {
    errors.push(error('K3_CAPSULE_INVALID', 'capsule', 'an issuing capsule is required'));
    return false;
  }

  // Read every field EXACTLY ONCE.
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

  // Fully detached deep snapshot of EXACTLY the bytes that were hashed.
  const snapshot = JSON.parse(canonical) as Record<string, unknown>;
  const source = snapshot.source;
  const binding = snapshot.binding;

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

/**
 * The candidate must be an intact `candidate`-state product of the frozen K2
 * validator.
 */
function checkCandidate(candidate: unknown, errors: KnowledgeError[]): CandidateSnapshot | null {
  if (!isPlainRecord(candidate)) {
    errors.push(error('K3_CANDIDATE_INVALID', 'candidate', 'candidate must be a validated semantic proposal'));
    return null;
  }

  // Read every field EXACTLY ONCE into locals before validating.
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

  return {
    proposalId,
    knowledgeKind: knowledgeKind as KnowledgeKind,
    ...(reviewRequest !== undefined ? { reviewRequest } : {}),
    ...(calibratedProbability !== undefined ? { calibratedProbability } : {}),
    provenance,
  };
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
export function classifyKnowledgeAdmission(
  input: KnowledgeAdmissionInput,
): KnowledgeResult<KnowledgeAdmissionClassification> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_INPUT_INVALID', undefined, 'input must be a plain object')]);
  }

  const errors: KnowledgeError[] = [];
  unknownKeys(input, INPUT_KEYS, 'input', errors);

  // Snapshot every top-level field exactly once before validation/use.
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

  if (!checkCapsule(rawCapsule, candidate.provenance, errors)) return fail(errors);

  if (!isPlainRecord(rawScope)) {
    errors.push(error('K3_SCOPE_INVALID', 'scope', 'scope must be a plain object'));
    return fail(errors);
  }
  unknownKeys(rawScope, SCOPE_KEYS, 'scope', errors);

  // Snapshot every scope field EXACTLY ONCE before validation/use.
  const scopeRawContextId = rawScope.contextId;
  const scopeStableIdentity = rawScope.stableIdentity;
  const scopeLocalKey = rawScope.localKey;

  const contextId = checkContextId(scopeRawContextId, 'scope.contextId', errors);
  const candidateIdentity = checkStableIdentity(scopeStableIdentity, 'scope.stableIdentity', errors);
  const candidateKey = checkTerm(scopeLocalKey, 'scope.localKey', errors);
  if (scopeStableIdentity === undefined && scopeLocalKey === undefined) {
    errors.push(error('K3_SCOPE_IDENTITY_REQUIRED', 'scope', 'a scope must carry a stable identity or a local key'));
  }

  const neighborhood = checkNeighborhood(rawNeighborhood, projectId, errors);
  if (!neighborhood || contextId === undefined) return fail(errors);

  const snapshots = neighborhood;
  const known = new Map(snapshots.map((record) => [record.knowledgeId, record]));
  const relation = rawProposedRelation === undefined ? null : checkRelation(rawProposedRelation, known, errors);
  if (errors.length) return fail(errors);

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

  const identityMatches = candidateIdentity === undefined
    ? []
    : inScope.filter((record) => record.stableIdentity === candidateIdentity);
  const keyMatches = normalizedKey === undefined
    ? []
    : inScope.filter((record) => record.localKey !== undefined && normalizeTerm(record.localKey, kind) === normalizedKey);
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
    const baseRequiresReview = classificationRequiresReview || candidate.reviewRequest !== undefined;
    const baseReviewPriority: ReviewPriority = classificationRequiresReview
      && relation?.confidence !== undefined
      && relation.confidence < CONFIDENCE_ELEVATED_REVIEW_BELOW
      ? 'elevated'
      : 'normal';
    const baseReviewRequest = candidate.reviewRequest !== undefined
      ? { ...candidate.reviewRequest }
      : undefined;

    const triaged = applyCalibratedTriage({
      classification,
      calibratedProbability: candidate.calibratedProbability,
      calibration,
      decisionTier,
      producerReviewRequest: candidate.reviewRequest,
      requiresReview: baseRequiresReview,
      reviewPriority: baseReviewPriority,
      reviewRequest: baseReviewRequest,
      reasons,
    });

    return {
      ok: true,
      value: {
        contractVersion: K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
        classification,
        matchBasis,
        deterministic,
        requiresReview: triaged.requiresReview,
        reviewPriority: triaged.reviewPriority,
        ...(triaged.reviewRequest !== undefined ? { reviewRequest: triaged.reviewRequest } : {}),
        targets: [...new Set(targets)].sort(),
        reasonCodes: [...reasons].sort(),
        proposalId,
        knowledgeKind: kind,
        projectId,
        contextId,
        provenance: { ...candidate.provenance },
        merged: false,
        authorityGranted: false,
      },
    };
  };

  if (matchedIds.size > 1) {
    reasons.add('ambiguous_multiple_scoped_matches');
    if (identityIds.size > 0 && keyIds.size > 0 && [...identityIds].some((id) => !keyIds.has(id))) {
      reasons.add('ambiguous_identity_disagreement');
    }
    const ambiguousBasis: MatchBasis = identityIds.size > 0
      ? 'stable_identity'
      : keyIds.size > 0 ? 'normalized_local_key' : 'scoped_alias';
    return finish('conflict_or_ambiguous', ambiguousBasis, true, true, matchedIds);
  }

  if (matchedIds.size === 1) {
    const [matchedId] = [...matchedIds];
    const target = matchedId!;

    const aliasOnly = aliasIds.has(target) && !identityIds.has(target) && !keyIds.has(target);
    const basis: MatchBasis = identityIds.has(target)
      ? 'stable_identity'
      : keyIds.has(target) ? 'normalized_local_key' : 'scoped_alias';
    reasons.add(identityIds.has(target)
      ? 'scoped_stable_identity_match'
      : keyIds.has(target) ? 'scoped_normalized_key_match' : 'scoped_alias_term_match');

    if (relation) {
      if (relation.targets.includes(target)) {
        if (relation.relation !== 'alias_candidate') {
          reasons.add('proposal_contradicts_deterministic_duplicate');
          return finish('conflict_or_ambiguous', basis, false, true, [target]);
        }
      }

      const otherTargets = relation.targets.filter((id) => id !== target);
      if (otherTargets.length > 0) {
        reasons.add('proposal_targets_other_records');
        return finish('conflict_or_ambiguous', basis, false, true, [target, ...otherTargets]);
      }
    }

    if (aliasOnly) {
      return finish('alias_candidate', 'scoped_alias', false, true, [target]);
    }

    return finish('exact_duplicate', basis, true, false, [target]);
  }

  if (relation) {
    if (relation.relation === 'alias_candidate') {
      const outOfScope = relation.targets.filter((target) => !inScope.some((record) => record.knowledgeId === target));
      if (outOfScope.length > 0) {
        return fail([error('K3_ALIAS_SCOPE_VIOLATION', 'proposedRelation.targets', 'an alias may only target a record in the candidate scope')]);
      }
    }
    reasons.add('proposed_relation_validated');
    return finish(relation.relation, 'proposed_relation', false, true, relation.targets);
  }

  reasons.add('no_scoped_identity_match');
  return finish('new_concept', 'none', true, false, []);
}
