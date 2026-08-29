/**
 * K4 activation measurement — logic suite.
 *
 * Proves the pure, deterministic function from data K4 ALREADY produces
 * (`TruthAnswer[]` from `resolveProjectTruth`, `KnowledgeOverview` from
 * `buildKnowledgeOverview`) plus a DECLARED expected set, to the activation
 * metrics an activation decision needs.
 *
 * No database, no clock, no randomness, no model. Every input is built by hand
 * in the exact shape the producers return, so this suite exercises the
 * measurement law and nothing else.
 *
 * Fixtures here are LABELLED FIXTURES, never real project corpora. The
 * `corpusProvenance` field is part of the measured surface precisely so a
 * fixture can never be read as a reviewed project.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K4_ACTIVATION_MEASUREMENT_CONTRACT,
  MEASUREMENT_EXPECTED_MAX,
  measureActivation,
} from '../activation-measurement.js';
import { buildKnowledgeOverview } from '../knowledge-overview.js';
import { K4_TRUTH_RESOLUTION_CONTRACT, type TruthAnswer } from '../truth-resolution.js';

const PROJECT_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_PROJECT_ID = '99999999-8888-7777-6666-555555555555';

const digest = (character: string) => character.repeat(64);
const knowledgeId = (suffix: string) => `know_${suffix.repeat(32).slice(0, 32)}`;

/** An `answered` answer in the exact shape `resolveProjectTruth` returns. */
function answered(id: string, localKey: string): TruthAnswer {
  return {
    contractVersion: K4_TRUTH_RESOLUTION_CONTRACT,
    outcome: 'answered',
    target: {
      projectId: PROJECT_ID,
      knowledgeId: id,
      contextId: 'ctx.main',
      knowledgeKind: 'constraint',
      normalizedLocalKey: localKey,
      displayLabel: 'label',
      normalizedStatement: 'statement',
      assertionClass: 'explicit_fact',
    },
    provenance: {
      publicationId: 'pub.1',
      versionNo: 1,
      tier: 'A',
      reviewerId: 'reviewer.1',
      reviewerClearance: 'user',
      durableAuthority: true,
      governingDecisionId: null,
      batchId: 'batch.1',
      statementDigest: digest('a'),
      sourceDigest: digest('b'),
      unpublishedVersionsAhead: 0,
      conflictRelationsDeclared: 0,
    },
    freshnessState: 'current',
    resolverReason: 'publication_authority_active',
    nextAction: 'none',
    blocksAcceptance: false,
    refusal: null,
  } as TruthAnswer;
}

/** A degraded answer: the store answered, nothing current is established. */
function degradedAnswer(): TruthAnswer {
  return {
    contractVersion: K4_TRUTH_RESOLUTION_CONTRACT,
    outcome: 'unknown',
    target: null,
    provenance: null,
    freshnessState: null,
    resolverReason: null,
    nextAction: 'schedule_review',
    blocksAcceptance: true,
    refusal: 'no_current_publication',
  } as TruthAnswer;
}

/** A refusal: trustworthy state could not be obtained at all. */
function unavailableAnswer(): TruthAnswer {
  return {
    contractVersion: K4_TRUTH_RESOLUTION_CONTRACT,
    outcome: 'unavailable',
    target: null,
    provenance: null,
    freshnessState: null,
    resolverReason: null,
    nextAction: 'restore_required_dependency',
    blocksAcceptance: true,
    refusal: 'resolution_failed',
  } as TruthAnswer;
}

function overviewFor(answers: readonly TruthAnswer[]) {
  const built = buildKnowledgeOverview({ projectId: PROJECT_ID, answers });
  assert.equal(built.ok, true, JSON.stringify(built));
  if (!built.ok) throw new Error('unreachable');
  return built.value;
}

// ---------------------------------------------------------------------------
// Core metrics
// ---------------------------------------------------------------------------

test('measures recall, precision, provenance coverage, degraded ratio, and fallback rate from producer output', () => {
  const found = answered(knowledgeId('a'), 'alpha');
  const alsoFound = answered(knowledgeId('b'), 'bravo');
  const answers = [found, alsoFound, degradedAnswer(), unavailableAnswer()];
  const overview = overviewFor(answers);

  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    // Three expected, two of which the resolver actually established.
    expected: [knowledgeId('a'), knowledgeId('b'), knowledgeId('c')],
    answers,
    overview,
  });

  assert.equal(measured.ok, true, JSON.stringify(measured));
  if (!measured.ok) return;
  const value = measured.value;

  assert.equal(value.contractVersion, K4_ACTIVATION_MEASUREMENT_CONTRACT);
  assert.equal(value.corpusProvenance, 'declared_fixture');

  // Recall: matched / expected = 2/3.
  assert.deepEqual(value.recall, { numerator: 2, denominator: 3, perMille: 667 });
  // Precision: matched / authoritative delivered = 2/2.
  assert.deepEqual(value.precision, { numerator: 2, denominator: 2, perMille: 1000 });
  // Provenance coverage: every delivered item carries complete provenance.
  assert.deepEqual(value.provenanceCoverage, { numerator: 2, denominator: 2, perMille: 1000 });
  // Degraded vs considered: 2 of 4 answers degraded.
  assert.deepEqual(value.degradedRatio, { numerator: 2, denominator: 4, perMille: 500 });
  // Fallback: only the refusal that could not obtain trustworthy state.
  assert.deepEqual(value.fallbackRate, { numerator: 1, denominator: 4, perMille: 250 });
});

test('capsule size and deterministic latency accounting are counted, never timed', () => {
  const answers = [answered(knowledgeId('a'), 'alpha'), degradedAnswer()];
  const overview = overviewFor(answers);
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview,
  });
  assert.equal(measured.ok, true, JSON.stringify(measured));
  if (!measured.ok) return;
  const value = measured.value;

  // Capsule size is the serialized projection a consumer actually carries.
  assert.equal(value.capsuleBytes, Buffer.byteLength(JSON.stringify(overview), 'utf8'));
  assert.equal(value.capsuleWithinLimit, true);

  // Latency accounting is COUNTED WORK, not elapsed time: one bounded K3 read
  // per listed candidate plus the two fixed listing statements.
  assert.equal(value.work.resolverInvocations, 2);
  assert.equal(value.work.listingQueries, 2);
  assert.equal(value.work.databaseReads, 4);
  assert.equal(value.work.modelCalls, 0);
  // No wall-clock field may exist on the measured surface.
  assert.equal(Object.hasOwn(value.work, 'elapsedMs'), false);
  assert.equal(Object.hasOwn(value.work, 'durationMs'), false);
});

test('the same input always produces a byte-identical measurement', () => {
  const answers = [answered(knowledgeId('a'), 'alpha'), unavailableAnswer()];
  const overview = overviewFor(answers);
  const input = {
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture' as const,
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview,
  };
  const first = measureActivation(input);
  const second = measureActivation(input);
  assert.equal(first.ok && second.ok, true);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

// ---------------------------------------------------------------------------
// Honesty: absence must read as absence, never as success
// ---------------------------------------------------------------------------

test('a corpus with zero overlap measures zero recall and never reports activation eligibility', () => {
  // This is the SHAPE the real Hermes pointer pilot found: every eligible
  // candidate degraded, nothing authoritative, no overlap at all.
  const answers = [degradedAnswer(), degradedAnswer(), degradedAnswer()];
  const overview = overviewFor(answers);
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: [knowledgeId('a'), knowledgeId('b')],
    answers,
    overview,
  });
  assert.equal(measured.ok, true, JSON.stringify(measured));
  if (!measured.ok) return;

  assert.deepEqual(measured.value.recall, { numerator: 0, denominator: 2, perMille: 0 });
  // Precision has no denominator: nothing was delivered to be right or wrong about.
  assert.equal(measured.value.precision, null);
  assert.deepEqual(measured.value.degradedRatio, { numerator: 3, denominator: 3, perMille: 1000 });
  assert.equal(measured.value.activationEligible, false);
  assert.equal(measured.value.thresholdsMet.recall, false);
});

test('a measurement never claims semantic learning and never asserts a real corpus for a fixture', () => {
  const answers = [answered(knowledgeId('a'), 'alpha')];
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview: overviewFor(answers),
  });
  assert.equal(measured.ok, true);
  if (!measured.ok) return;
  assert.equal(measured.value.semanticLearningClaimed, false);
  // A fixture can reach perfect metrics and STILL not be activation evidence.
  assert.deepEqual(measured.value.recall, { numerator: 1, denominator: 1, perMille: 1000 });
  assert.equal(measured.value.activationEligible, false);
  assert.equal(
    measured.value.activationBlockedReasons.includes('corpus_is_declared_fixture'),
    true,
  );
});

// ---------------------------------------------------------------------------
// The authoritative gate is never widened by measurement
// ---------------------------------------------------------------------------

test('an item from a foreign project is never counted as a match', () => {
  const foreign = answered(knowledgeId('a'), 'alpha');
  (foreign.target as { projectId: string }).projectId = OTHER_PROJECT_ID;
  const answers = [foreign];
  const overview = overviewFor(answers);
  // The builder already demoted it; the measurement must not resurrect it.
  assert.equal(overview.items.length, 0);

  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview,
  });
  assert.equal(measured.ok, true);
  if (!measured.ok) return;
  assert.deepEqual(measured.value.recall, { numerator: 0, denominator: 1, perMille: 0 });
});

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

test('an expected set past the corpus cap is refused rather than silently truncated', () => {
  const expected = Array.from(
    { length: MEASUREMENT_EXPECTED_MAX + 1 },
    (_, index) => knowledgeId(String(index % 10)),
  );
  const answers = [answered(knowledgeId('a'), 'alpha')];
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected,
    answers,
    overview: overviewFor(answers),
  });
  assert.equal(measured.ok, false);
  assert.equal(
    measured.ok ? '' : measured.errors.some((error) => error.code === 'K4_MEASURE_BOUNDS_EXCEEDED'),
    true,
  );
});

test('a malformed request is refused, and refusal is never a passing measurement', () => {
  const answers = [answered(knowledgeId('a'), 'alpha')];
  const overview = overviewFor(answers);
  const base = {
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture' as const,
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview,
  };
  assert.equal(measureActivation(null as never).ok, false);
  assert.equal(measureActivation({ ...base, projectId: 'not-a-uuid' }).ok, false);
  assert.equal(measureActivation({ ...base, expected: 'nope' as never }).ok, false);
  assert.equal(measureActivation({ ...base, answers: 'nope' as never }).ok, false);
  // An unlabelled corpus provenance is refused: an unlabelled corpus is exactly
  // the fixture that could later be read as a reviewed project.
  assert.equal(measureActivation({ ...base, corpusProvenance: 'real' as never }).ok, false);
});

test('the serialized measurement stays inside its own byte ceiling', () => {
  const answers = Array.from({ length: 32 }, (_, index) =>
    answered(knowledgeId(String(index % 10)), `key-${index}`));
  const overview = overviewFor(answers);
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: answers.map((answer) => answer.target!.knowledgeId),
    answers,
    overview,
  });
  assert.equal(measured.ok, true, JSON.stringify(measured).slice(0, 400));
  if (!measured.ok) return;
  assert.equal(measured.value.measurementBytes <= 8 * 1024, true);
  assert.equal(
    Buffer.byteLength(JSON.stringify(measured.value), 'utf8') <= 8 * 1024,
    true,
  );
});

// ---------------------------------------------------------------------------
// No raw bodies cross the measurement surface
// ---------------------------------------------------------------------------

test('no statement, label, prompt, or source body reaches the measured surface', () => {
  // Sentinels are planted in exactly the fields that carry a BODY. If any of
  // them appears in the serialized measurement, a body crossed the surface.
  const carrier = answered(knowledgeId('a'), 'alpha');
  (carrier.target as { normalizedStatement: string }).normalizedStatement =
    'private-statement-sentinel';
  (carrier.target as { displayLabel: string }).displayLabel = 'private-label-sentinel';
  const answers = [carrier, degradedAnswer()];
  const measured = measureActivation({
    corpusLabel: 'labelled unit fixture',
    corpusProvenance: 'declared_fixture',
    projectId: PROJECT_ID,
    expected: [knowledgeId('a')],
    answers,
    overview: overviewFor(answers),
  });
  assert.equal(measured.ok, true);
  if (!measured.ok) return;
  const serialized = JSON.stringify(measured.value);
  assert.doesNotMatch(serialized, /private-statement-sentinel/);
  assert.doesNotMatch(serialized, /private-label-sentinel/);
  // The body-carrying KEYS are absent from the surface entirely.
  assert.doesNotMatch(serialized, /normalizedStatement|displayLabel|normalizedLocalKey/);
  assert.doesNotMatch(serialized, /prompt|transcript|stdout|stderr|secret|credential/i);
});
