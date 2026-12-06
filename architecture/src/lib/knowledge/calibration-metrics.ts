import { DISCOVERY_DELTA_CLASSES, type DiscoveryDeltaClass } from './contracts.js';

export const K2_CALIBRATION_SET_VERSION = 'k2_calibration_set/v1' as const;
export const DEFAULT_MIN_CALIBRATION_SAMPLES = 100 as const;
export const DEFAULT_ECE_BINS = 5 as const;
export const DEFAULT_MIN_SAMPLES_PER_ECE_BIN = 10 as const;
export const DEFAULT_CALIBRATED_TRIAGE_ENABLED = false as const;
export const DEFAULT_MIN_ABSTENTION_CI_LOWER = 0.65 as const;
export const DEFAULT_MAX_ECE = 0.15 as const;

const Z_95 = 1.959963984540054;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ENTRY_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

export const CALIBRATION_BANDS = ['band_1', 'band_2', 'band_3'] as const;
export type CalibrationBand = (typeof CALIBRATION_BANDS)[number];

export type CalibrationSetEntry = {
  entryId: string;
  capsuleDigest: string;
  expectedDeltaClass: DiscoveryDeltaClass;
  expectedBand: CalibrationBand;
  isAmbiguous: boolean;
  prefilterOutcome: 'eligible' | 'ineligible';
};

export type CalibrationSetDocument = {
  version: typeof K2_CALIBRATION_SET_VERSION;
  entries: CalibrationSetEntry[];
};

export type CalibrationPrediction = {
  capsuleDigest: string;
  pCalibrated: number;
  correct: boolean;
  isAmbiguous: boolean;
  abstained: boolean;
};

export type CalibrationBaseline = {
  brierScore: number;
  abstentionAccuracy?: number;
};

export type CalibrationGateOptions = {
  nMin?: number;
  eceBins?: number;
  minSamplesPerBin?: number;
  minAbstentionCiLower?: number;
  maxEce?: number;
  calibratedTriageEnabled?: boolean;
};

export type CalibrationGateReason =
  | 'calibrated'
  | 'invalid_input'
  | 'insufficient_sample'
  | 'insufficient_bin_sample'
  | 'brier_ci_exceeds_baseline'
  | 'abstention_ci_below_threshold'
  | 'ece_exceeds_threshold';

export type CalibrationGateResult = {
  sampleCount: number;
  nMin: number;
  brierScore: number;
  brierCiUpper: number;
  abstentionAccuracy: number;
  abstentionCiLower: number;
  ece: number | null;
  eceStatus: 'computed' | 'insufficient_sample';
  passed: boolean;
  reason: CalibrationGateReason;
  calibratedTriageEnabled: boolean;
  triageActive: boolean;
};

const SET_ENTRY_KEYS = new Set([
  'entryId',
  'capsuleDigest',
  'expectedDeltaClass',
  'expectedBand',
  'isAmbiguous',
  'prefilterOutcome',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateCalibrationSet(
  input: unknown,
): { ok: true; entries: CalibrationSetEntry[] } | { ok: false; error: string } {
  if (!isPlainRecord(input)) return { ok: false, error: 'invalid_calibration_set' };
  const keys = Object.keys(input);
  if (keys.length !== 2 || input.version !== K2_CALIBRATION_SET_VERSION || !Array.isArray(input.entries)) {
    return { ok: false, error: 'invalid_calibration_set' };
  }
  const seenDigests = new Set<string>();
  const entries: CalibrationSetEntry[] = [];
  for (const raw of input.entries) {
    if (!isPlainRecord(raw)) return { ok: false, error: 'invalid_calibration_entry' };
    const entryKeys = Object.keys(raw);
    if (entryKeys.length !== SET_ENTRY_KEYS.size || entryKeys.some((k) => !SET_ENTRY_KEYS.has(k))) {
      return { ok: false, error: 'invalid_calibration_entry' };
    }
    if (
      typeof raw.entryId !== 'string' || !ENTRY_ID_RE.test(raw.entryId)
      || typeof raw.capsuleDigest !== 'string' || !SHA256_RE.test(raw.capsuleDigest)
      || seenDigests.has(raw.capsuleDigest)
      || typeof raw.expectedDeltaClass !== 'string'
      || !(DISCOVERY_DELTA_CLASSES as readonly string[]).includes(raw.expectedDeltaClass)
      || typeof raw.expectedBand !== 'string'
      || !(CALIBRATION_BANDS as readonly string[]).includes(raw.expectedBand)
      || typeof raw.isAmbiguous !== 'boolean'
      || (raw.prefilterOutcome !== 'eligible' && raw.prefilterOutcome !== 'ineligible')
    ) {
      return { ok: false, error: 'invalid_calibration_entry' };
    }
    seenDigests.add(raw.capsuleDigest);
    entries.push({
      entryId: raw.entryId,
      capsuleDigest: raw.capsuleDigest,
      expectedDeltaClass: raw.expectedDeltaClass as DiscoveryDeltaClass,
      expectedBand: raw.expectedBand as CalibrationBand,
      isAmbiguous: raw.isAmbiguous,
      prefilterOutcome: raw.prefilterOutcome,
    });
  }
  return { ok: true, entries };
}

function wilsonLowerBound(successes: number, total: number): number {
  if (total <= 0) return 0;
  const p = successes / total;
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = Z_95 * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return Math.max(0, (center - margin) / denom);
}

/**
 * Deterministic statistical calibration gate for K2 probability outputs.
 * Records sample size `n`, requires `n >= nMin` (default 100) and `>= 10`
 * samples per populated ECE bin, computes 95% confidence bounds, and keeps
 * live calibrated triage default-OFF unless explicitly enabled.
 */
export function evaluateCalibrationGate(
  predictions: readonly CalibrationPrediction[],
  baselinePrefilter: CalibrationBaseline,
  options: CalibrationGateOptions = {},
): CalibrationGateResult {
  const nMin = typeof options.nMin === 'number' && Number.isSafeInteger(options.nMin) && options.nMin >= 1
    ? options.nMin
    : DEFAULT_MIN_CALIBRATION_SAMPLES;
  const eceBins = typeof options.eceBins === 'number' && Number.isSafeInteger(options.eceBins) && options.eceBins >= 2
    ? options.eceBins
    : DEFAULT_ECE_BINS;
  const minSamplesPerBin = typeof options.minSamplesPerBin === 'number'
    && Number.isSafeInteger(options.minSamplesPerBin)
    && options.minSamplesPerBin >= 1
    ? options.minSamplesPerBin
    : DEFAULT_MIN_SAMPLES_PER_ECE_BIN;
  const minAbstentionCiLower = typeof options.minAbstentionCiLower === 'number' && Number.isFinite(options.minAbstentionCiLower)
    ? options.minAbstentionCiLower
    : DEFAULT_MIN_ABSTENTION_CI_LOWER;
  const maxEce = typeof options.maxEce === 'number' && Number.isFinite(options.maxEce)
    ? options.maxEce
    : DEFAULT_MAX_ECE;
  const calibratedTriageEnabled = options.calibratedTriageEnabled === true;

  if (
    !Array.isArray(predictions)
    || !baselinePrefilter
    || typeof baselinePrefilter.brierScore !== 'number'
    || !Number.isFinite(baselinePrefilter.brierScore)
    || baselinePrefilter.brierScore < 0
    || baselinePrefilter.brierScore > 1
  ) {
    return {
      sampleCount: 0,
      nMin,
      brierScore: 1,
      brierCiUpper: 1,
      abstentionAccuracy: 0,
      abstentionCiLower: 0,
      ece: null,
      eceStatus: 'insufficient_sample',
      passed: false,
      reason: 'invalid_input',
      calibratedTriageEnabled,
      triageActive: false,
    };
  }

  const sampleCount = predictions.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      nMin,
      brierScore: 1,
      brierCiUpper: 1,
      abstentionAccuracy: 0,
      abstentionCiLower: 0,
      ece: null,
      eceStatus: 'insufficient_sample',
      passed: false,
      reason: 'insufficient_sample',
      calibratedTriageEnabled,
      triageActive: false,
    };
  }

  const errors: number[] = [];
  const bins = Array.from({ length: eceBins }, () => ({ count: 0, sumProb: 0, sumCorrect: 0 }));
  let ambiguousCount = 0;
  let ambiguousAbstained = 0;

  for (const item of predictions) {
    if (
      !item
      || typeof item.capsuleDigest !== 'string' || !SHA256_RE.test(item.capsuleDigest)
      || typeof item.pCalibrated !== 'number' || !Number.isFinite(item.pCalibrated)
      || item.pCalibrated < 0 || item.pCalibrated > 1
      || typeof item.correct !== 'boolean'
      || typeof item.isAmbiguous !== 'boolean'
      || typeof item.abstained !== 'boolean'
    ) {
      return {
        sampleCount,
        nMin,
        brierScore: 1,
        brierCiUpper: 1,
        abstentionAccuracy: 0,
        abstentionCiLower: 0,
        ece: null,
        eceStatus: 'insufficient_sample',
        passed: false,
        reason: 'invalid_input',
        calibratedTriageEnabled,
        triageActive: false,
      };
    }

    const y = item.correct ? 1 : 0;
    const sqErr = (item.pCalibrated - y) ** 2;
    errors.push(sqErr);

    const binIndex = Math.min(eceBins - 1, Math.floor(item.pCalibrated * eceBins));
    const bin = bins[binIndex]!;
    bin.count += 1;
    bin.sumProb += item.pCalibrated;
    bin.sumCorrect += y;

    if (item.isAmbiguous) {
      ambiguousCount += 1;
      if (item.abstained) ambiguousAbstained += 1;
    }
  }

  const brierScore = errors.reduce((acc, v) => acc + v, 0) / sampleCount;
  const brierCiUpper = sampleCount > 1
    ? (() => {
        const variance = errors.reduce((acc, v) => acc + (v - brierScore) ** 2, 0) / (sampleCount - 1);
        const se = Math.sqrt(variance / sampleCount);
        return Math.min(1, brierScore + Z_95 * se);
      })()
    : 1;

  const abstentionAccuracy = ambiguousCount > 0 ? ambiguousAbstained / ambiguousCount : 0;
  const abstentionCiLower = wilsonLowerBound(ambiguousAbstained, ambiguousCount);

  const populatedBins = bins.filter((bin) => bin.count > 0);
  const binsMeetFloor = populatedBins.length > 0 && populatedBins.every((bin) => bin.count >= minSamplesPerBin);
  const ece = binsMeetFloor
    ? populatedBins.reduce((acc, bin) => {
        const avgConf = bin.sumProb / bin.count;
        const avgAcc = bin.sumCorrect / bin.count;
        return acc + (bin.count / sampleCount) * Math.abs(avgAcc - avgConf);
      }, 0)
    : null;
  const eceStatus: 'computed' | 'insufficient_sample' = ece === null ? 'insufficient_sample' : 'computed';

  let reason: CalibrationGateReason = 'calibrated';
  let passed = false;
  if (sampleCount < nMin) {
    reason = 'insufficient_sample';
  } else if (ece === null) {
    reason = 'insufficient_bin_sample';
  } else if (brierCiUpper >= baselinePrefilter.brierScore) {
    reason = 'brier_ci_exceeds_baseline';
  } else if (abstentionCiLower < minAbstentionCiLower) {
    reason = 'abstention_ci_below_threshold';
  } else if (ece > maxEce) {
    reason = 'ece_exceeds_threshold';
  } else {
    passed = true;
  }

  return {
    sampleCount,
    nMin,
    brierScore,
    brierCiUpper,
    abstentionAccuracy,
    abstentionCiLower,
    ece,
    eceStatus,
    passed,
    reason,
    calibratedTriageEnabled,
    triageActive: passed && calibratedTriageEnabled,
  };
}
