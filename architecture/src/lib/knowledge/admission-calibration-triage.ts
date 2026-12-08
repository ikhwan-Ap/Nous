/**
 * WP-10 additive 3-band calibrated probability triage for K3-B admission
 * classification (default-off + deterministic identity/conflict rules win).
 *
 * Extracted from architecture/src/lib/knowledge/admission-classification.ts (US-12a).
 */
import type { KnowledgeError } from './contracts.js';
import type { CalibratedProbability, ProposalReviewRequest } from './result-validation.js';
import {
  CALIBRATED_BAND_1_MAX_PROBABILITY,
  CALIBRATED_BAND_2_MAX_PROBABILITY,
  CALIBRATED_MIN_TOP2_MARGIN,
  CALIBRATION_KEYS,
  ID_RE,
  error,
  isPlainRecord,
  unknownKeys,
  type AdmissionCalibrationContext,
  type AdmissionClass,
  type KnowledgeAdmissionDecisionTier,
  type ReviewPriority,
} from './admission-types.js';

export function checkCalibration(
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

export function top2ProbabilityMargin(calibrated: CalibratedProbability): number {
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

export interface CalibratedTriageInput {
  classification: AdmissionClass;
  calibratedProbability?: CalibratedProbability;
  calibration?: AdmissionCalibrationContext;
  decisionTier?: KnowledgeAdmissionDecisionTier;
  producerReviewRequest?: ProposalReviewRequest;
  requiresReview: boolean;
  reviewPriority: ReviewPriority;
  reviewRequest?: ProposalReviewRequest;
  reasons: Set<string>;
}

export interface CalibratedTriageOutcome {
  requiresReview: boolean;
  reviewPriority: ReviewPriority;
  reviewRequest?: ProposalReviewRequest;
}

export function applyCalibratedTriage(input: CalibratedTriageInput): CalibratedTriageOutcome {
  let { requiresReview, reviewPriority, reviewRequest } = input;
  const calibratedPathUsed = input.calibratedProbability !== undefined || input.calibration !== undefined;

  // Deterministic identity/conflict rules beat calibrated probabilities:
  // `exact_duplicate` and `conflict_or_ambiguous` keep their deterministic outcome.
  if (input.classification === 'new_concept' && (calibratedPathUsed || input.decisionTier === 'C')) {
    const gateActive = input.calibration?.passed === true && input.calibration?.calibratedTriageEnabled === true;
    if (input.decisionTier === 'C') {
      requiresReview = true;
      reviewPriority = 'elevated';
      reviewRequest = reviewRequest ?? { kind: 'discussion_required', reason: 'high_impact' };
      input.reasons.add('tier_c_human_gated');
    } else if (!gateActive || !input.calibratedProbability) {
      requiresReview = true;
      reviewPriority = 'elevated';
      reviewRequest = reviewRequest?.kind === 'discussion_required'
        ? reviewRequest
        : { kind: 'discussion_required', reason: 'insufficient_context' };
      input.reasons.add('calibration_gate_inactive_band_1');
    } else {
      const margin = top2ProbabilityMargin(input.calibratedProbability);
      const pCalibrated = input.calibratedProbability.pCalibrated;
      if (pCalibrated < CALIBRATED_BAND_1_MAX_PROBABILITY || margin < CALIBRATED_MIN_TOP2_MARGIN) {
        requiresReview = true;
        reviewPriority = 'elevated';
        reviewRequest = reviewRequest?.kind === 'discussion_required'
          ? reviewRequest
          : { kind: 'discussion_required', reason: 'insufficient_context' };
        input.reasons.add('calibrated_band_1_hold');
      } else if (pCalibrated < CALIBRATED_BAND_2_MAX_PROBABILITY) {
        requiresReview = true;
        reviewPriority = 'elevated';
        reviewRequest = reviewRequest ?? { kind: 'review_required', reason: 'ambiguous_meaning' };
        input.reasons.add('calibrated_band_2_delegated_review');
      } else {
        reviewPriority = 'normal';
        requiresReview = input.producerReviewRequest !== undefined;
        input.reasons.add('calibrated_band_3_normal');
      }
    }
  }

  return { requiresReview, reviewPriority, reviewRequest };
}
