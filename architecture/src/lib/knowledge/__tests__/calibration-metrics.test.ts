import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_CALIBRATED_TRIAGE_ENABLED,
  DEFAULT_ECE_BINS,
  DEFAULT_MIN_CALIBRATION_SAMPLES,
  DEFAULT_MIN_SAMPLES_PER_ECE_BIN,
  evaluateCalibrationGate,
  validateCalibrationSet,
  type CalibrationPrediction,
} from '../calibration-metrics.js';

function loadFixture(): unknown {
  const raw = readFileSync(new URL('../fixtures/k2-calibration-set.v1.json', import.meta.url), 'utf8');
  return JSON.parse(raw);
}

function makePredictions(
  total: number,
  options: {
    correctProbability?: number;
    ambiguousAbstainRate?: number;
    spreadAcrossBins?: boolean;
  } = {},
): CalibrationPrediction[] {
  const correctProbability = options.correctProbability ?? 0.9;
  const ambiguousAbstainRate = options.ambiguousAbstainRate ?? 0.95;
  const out: CalibrationPrediction[] = [];
  for (let idx = 0; idx < total; idx += 1) {
    const isAmbiguous = idx % 5 === 0;
    const binOffset = options.spreadAcrossBins === false
      ? 0
      : Math.floor(idx / Math.max(1, Math.floor(total / 5)));
    if (isAmbiguous) {
      const abstainedCorrectly = (idx / 5) < Math.round((total / 5) * ambiguousAbstainRate);
      out.push({
        capsuleDigest: idx.toString(16).padStart(64, '0'),
        pCalibrated: abstainedCorrectly ? 0.35 : 0.9,
        correct: false,
        isAmbiguous: true,
        abstained: abstainedCorrectly,
      });
      continue;
    }
    const baseProb = options.spreadAcrossBins === false
      ? correctProbability
      : [0.1, 0.3, 0.5, 0.7, 0.9][Math.min(4, binOffset)]!;
    const correct = baseProb >= 0.5
      ? (idx % 10) / 10 < baseProb
      : (idx % 10) / 10 < baseProb;
    out.push({
      capsuleDigest: idx.toString(16).padStart(64, 'a'),
      pCalibrated: baseProb,
      correct,
      isAmbiguous: false,
      abstained: baseProb < 0.5,
    });
  }
  return out;
}

test('versioned calibration fixture has 20 metadata-only entries with zero raw body or path keys', () => {
  const raw = loadFixture();
  const validated = validateCalibrationSet(raw);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.equal(validated.entries.length, 20);
  const serialized = JSON.stringify(raw);
  assert.doesNotMatch(
    serialized,
    /"(?:statement|sourceBody|prompt|transcript|path|token|credential|secret|model|provider)"/i,
  );
  for (const entry of validated.entries) {
    assert.match(entry.capsuleDigest, /^[0-9a-f]{64}$/);
    assert.ok(['band_1', 'band_2', 'band_3'].includes(entry.expectedBand));
    assert.ok(['eligible', 'ineligible'].includes(entry.prefilterOutcome));
    assert.equal(typeof entry.isAmbiguous, 'boolean');
  }
});

test('calibration gate defaults are conservative (n_min = 100, default-off = false)', () => {
  assert.equal(DEFAULT_MIN_CALIBRATION_SAMPLES, 100);
  assert.equal(DEFAULT_ECE_BINS, 5);
  assert.equal(DEFAULT_MIN_SAMPLES_PER_ECE_BIN, 10);
  assert.equal(DEFAULT_CALIBRATED_TRIAGE_ENABLED, false);
});

test('evaluates the 20-entry fixture and refuses promotion with insufficient_sample and null ECE', () => {
  const validated = validateCalibrationSet(loadFixture());
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const predictions: CalibrationPrediction[] = validated.entries.map((entry) => ({
    capsuleDigest: entry.capsuleDigest,
    pCalibrated: entry.expectedBand === 'band_3' ? 0.92 : entry.expectedBand === 'band_2' ? 0.68 : 0.35,
    correct: entry.expectedBand !== 'band_1',
    isAmbiguous: entry.isAmbiguous,
    abstained: entry.expectedBand === 'band_1',
  }));

  const gate = evaluateCalibrationGate(predictions, { brierScore: 0.45 });
  assert.equal(gate.sampleCount, 20);
  assert.equal(gate.nMin, 100);
  assert.equal(gate.passed, false);
  assert.equal(gate.reason, 'insufficient_sample');
  assert.equal(gate.ece, null);
  assert.equal(gate.eceStatus, 'insufficient_sample');
  assert.equal(gate.calibratedTriageEnabled, false);
  assert.equal(gate.triageActive, false);
});

test('synthetic n >= 100 well-calibrated suite passes gate, computes 5-bin ECE & 95% CIs, and still requires explicit enablement', () => {
  const predictions: CalibrationPrediction[] = [];
  // 5 ECE bins x 24 samples = 120 samples (>= 10 per bin)
  const bins = [
    { p: 0.1, hits: 2, total: 24 },
    { p: 0.3, hits: 7, total: 24 },
    { p: 0.5, hits: 12, total: 24 },
    { p: 0.7, hits: 17, total: 24 },
    { p: 0.9, hits: 22, total: 24 },
  ];
  let idx = 0;
  for (const bin of bins) {
    for (let i = 0; i < bin.total; i += 1) {
      const isAmbiguous = i < 4;
      predictions.push({
        capsuleDigest: idx.toString(16).padStart(64, 'b'),
        pCalibrated: bin.p,
        correct: i < bin.hits,
        isAmbiguous,
        abstained: bin.p < 0.5 ? true : isAmbiguous,
      });
      idx += 1;
    }
  }

  const defaultOff = evaluateCalibrationGate(predictions, { brierScore: 0.35 });
  assert.equal(defaultOff.sampleCount, 120);
  assert.equal(defaultOff.nMin, 100);
  assert.equal(defaultOff.passed, true);
  assert.equal(defaultOff.reason, 'calibrated');
  assert.equal(defaultOff.eceStatus, 'computed');
  assert.ok(defaultOff.ece !== null && defaultOff.ece < 0.1);
  assert.ok(defaultOff.brierCiUpper < 0.35);
  assert.ok(defaultOff.abstentionCiLower >= 0.75);
  assert.equal(defaultOff.calibratedTriageEnabled, false);
  assert.equal(defaultOff.triageActive, false);

  const optedIn = evaluateCalibrationGate(predictions, { brierScore: 0.35 }, { calibratedTriageEnabled: true });
  assert.equal(optedIn.passed, true);
  assert.equal(optedIn.calibratedTriageEnabled, true);
  assert.equal(optedIn.triageActive, true);
});

test('fails gate when populated bin has < 10 samples or when CI fails baseline/abstention threshold', () => {
  // 100 samples, all in one bin plus 2 stray samples in bin 0 (< 10)
  const sparseBin = makePredictions(100, { spreadAcrossBins: false, correctProbability: 0.92 });
  sparseBin[1] = { ...sparseBin[1]!, pCalibrated: 0.05, correct: false };
  const sparseRes = evaluateCalibrationGate(sparseBin, { brierScore: 0.4 });
  assert.equal(sparseRes.sampleCount, 100);
  assert.equal(sparseRes.ece, null);
  assert.equal(sparseRes.eceStatus, 'insufficient_sample');
  assert.equal(sparseRes.passed, false);
  assert.equal(sparseRes.reason, 'insufficient_bin_sample');

  // Poor Brier vs tight baseline
  const noisy = Array.from({ length: 100 }, (_, i) => ({
    capsuleDigest: i.toString(16).padStart(64, 'c'),
    pCalibrated: 0.95,
    correct: i % 2 === 0,
    isAmbiguous: i % 5 === 0,
    abstained: true,
  }));
  const failRes = evaluateCalibrationGate(noisy, { brierScore: 0.2 }, { minSamplesPerBin: 10 });
  assert.equal(failRes.passed, false);
  assert.equal(failRes.reason, 'brier_ci_exceeds_baseline');
});
