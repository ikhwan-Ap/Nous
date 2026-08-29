/**
 * K4 activation measurement — the deterministic metrics an activation decision
 * needs, computed from data the system ALREADY produces.
 *
 * WHAT THIS IS. A pure function from three things a caller already holds —
 * the `TruthAnswer[]` that `resolveProjectTruth` returned, the
 * `KnowledgeOverview` that `buildKnowledgeOverview` composed from them, and a
 * DECLARED expected set — to the numbers a reviewer needs in order to decide
 * whether K4 should flip from default-off to default-on.
 *
 * WHAT THIS IS NOT. It is not the decision. `activationEligible` is computed,
 * but it is computed as a floor and it is frozen `false` for anything this
 * module can see: no measurement performed here is sufficient evidence for
 * activation, because the corpus question (below) is not a metric. The
 * coordinator/PM decides; this module only reports.
 *
 * NO MODEL, NO CLOCK, NO I/O. Every metric is a ratio of counts over data
 * already in hand. The one metric that would normally require a clock —
 * latency — is deliberately reformulated as COUNTED WORK (`resolverInvocations`,
 * `listingQueries`, `databaseReads`, `modelCalls`) rather than elapsed
 * milliseconds. A wall-clock number measured on one workstation is not a
 * property of the system, it is a property of that machine on that afternoon;
 * counted work is deterministic, reproducible, and is what actually bounds the
 * startup path. The suite asserts no `elapsedMs`/`durationMs` field exists.
 *
 * WHY `corpusProvenance` IS MANDATORY. The lane's central honesty risk is a
 * synthetic fixture being reported as a reviewed project corpus. Provenance is
 * therefore a required, closed-vocabulary field on the INPUT and is carried
 * verbatim onto the measured surface. A `declared_fixture` corpus is blocked
 * from eligibility by construction, no matter how good its numbers look — the
 * suite proves a fixture reaching 100% recall is still `activationEligible:
 * false`. There is deliberately no provenance value that a caller can pass to
 * assert "this is a real reviewed corpus": establishing that is a reviewer act
 * with a durable publication behind it, not a string a measurement script sets.
 *
 * IT WIDENS NOTHING. Matching is done against the overview's ADMITTED items —
 * the ones `buildKnowledgeOverview` already accepted as authoritative — never
 * against the raw answers. A record the producer demoted (foreign project,
 * degraded freshness under an `answered` label, forbidden lookup text) stays
 * demoted here. This module can make a verdict worse or equal, never better.
 *
 * NO RAW VALUES. Only counts, ratios, digests, and closed vocabulary words
 * cross this surface. `normalizedStatement` and `displayLabel` are never read.
 */

import {
  OVERVIEW_MAX_BYTES,
  type KnowledgeOverview,
} from './knowledge-overview.js';
import type { TruthAnswer } from './truth-resolution.js';

export const K4_ACTIVATION_MEASUREMENT_CONTRACT = 'knowledge_activation_measurement/v1' as const;

/**
 * The largest declared expected set one measurement will accept.
 *
 * Matches the producer's own posture: a cap on the OUTPUT is a summary, but an
 * unbounded scan of the INPUT is unbounded work regardless of what it emits.
 */
export const MEASUREMENT_EXPECTED_MAX = 512;

/** The largest answer list one measurement will scan. */
export const MEASUREMENT_ANSWER_MAX = 4_096;

/** The byte ceiling of the serialized measurement itself. */
export const MEASUREMENT_MAX_BYTES = 8 * 1024;

/**
 * Corpus provenance — a closed, deliberately narrow vocabulary.
 *
 * `declared_fixture`     hand-built data. Labelled, never a project corpus.
 * `declared_pilot_metadata`
 *                        real metadata from a real repository that was NOT
 *                        established by reviewer publication — the shape the
 *                        Hermes pointer pilot actually had.
 *
 * There is no `reviewed_project` member. A reviewed corpus is established by a
 * durable publication under a reviewer identity, and a measurement module
 * asserting one for itself would be exactly the producer self-PASS the K3
 * tables refuse.
 */
export const MEASUREMENT_CORPUS_PROVENANCE = [
  'declared_fixture', 'declared_pilot_metadata',
] as const;
export type MeasurementCorpusProvenance = (typeof MEASUREMENT_CORPUS_PROVENANCE)[number];

/**
 * Why activation is blocked. Closed vocabulary, and every member is a fact this
 * module can actually observe.
 */
export const MEASUREMENT_ACTIVATION_BLOCKED_REASONS = [
  'corpus_is_declared_fixture',
  'corpus_is_not_reviewer_published',
  'single_project_sample',
  'recall_below_threshold',
  'precision_below_threshold',
  'provenance_coverage_below_threshold',
  'degraded_ratio_above_threshold',
  'fallback_rate_above_threshold',
  'capsule_over_budget',
  'human_activation_decision_required',
] as const;
export type MeasurementBlockedReason = (typeof MEASUREMENT_ACTIVATION_BLOCKED_REASONS)[number];

/**
 * A ratio carried as its own numerator and denominator plus a fixed-point
 * per-mille value.
 *
 * Integer per-mille rather than a float: a float ratio is engine-dependent in
 * its last bits, and this surface must be byte-identical for identical input.
 * Callers that want a percentage divide by ten; callers that want to re-derive
 * anything have the exact counts.
 */
export type MeasuredRatio = {
  numerator: number;
  denominator: number;
  perMille: number;
};

/**
 * Deterministic latency accounting: counted work, never elapsed time.
 *
 * `databaseReads` is the total bounded statement count on the measured path —
 * the two fixed listing statements `resolveOrientationKnowledgeOverview` issues
 * (project scope resolution + candidate listing) plus one K3 read per resolved
 * candidate. `modelCalls` exists to be asserted zero: the K4 delivery path is
 * required to perform no model call, and a metric that can only ever be zero is
 * still worth reporting, because a future edit that makes it non-zero fails a
 * test rather than shipping.
 */
export type MeasuredWork = {
  resolverInvocations: number;
  listingQueries: number;
  databaseReads: number;
  modelCalls: 0;
};

export const MEASUREMENT_KEYS = [
  'contractVersion', 'corpusLabel', 'corpusProvenance', 'projectId',
  'expectedCount', 'deliveredCount', 'consideredCount',
  'recall', 'precision', 'provenanceCoverage', 'degradedRatio', 'fallbackRate',
  'capsuleBytes', 'capsuleWithinLimit', 'measurementBytes',
  'work', 'thresholdsMet', 'activationEligible', 'activationBlockedReasons',
  'semanticLearningClaimed',
] as const;

export type MeasuredThresholds = {
  recall: boolean;
  precision: boolean;
  provenanceCoverage: boolean;
  degradedRatio: boolean;
  fallbackRate: boolean;
  capsule: boolean;
};

export type ActivationMeasurement = {
  contractVersion: typeof K4_ACTIVATION_MEASUREMENT_CONTRACT;
  /** A human label for the corpus. Never a path, body, or identifier of record. */
  corpusLabel: string;
  corpusProvenance: MeasurementCorpusProvenance;
  projectId: string;
  expectedCount: number;
  deliveredCount: number;
  consideredCount: number;
  recall: MeasuredRatio;
  /** Null when nothing was delivered: there is nothing to be right or wrong about. */
  precision: MeasuredRatio | null;
  provenanceCoverage: MeasuredRatio | null;
  degradedRatio: MeasuredRatio;
  fallbackRate: MeasuredRatio;
  capsuleBytes: number;
  capsuleWithinLimit: boolean;
  measurementBytes: number;
  work: MeasuredWork;
  thresholdsMet: MeasuredThresholds;
  /** Always false from this module. Activation is a reviewer decision. */
  activationEligible: false;
  activationBlockedReasons: readonly MeasurementBlockedReason[];
  /** Always false. No metric here observes semantic learning of any kind. */
  semanticLearningClaimed: false;
};

/**
 * The PROPOSED activation thresholds.
 *
 * These are a proposal for the coordinator/PM, not a decision made here. They
 * are expressed in integer per-mille so that comparison is exact.
 */
export const PROPOSED_THRESHOLDS = Object.freeze({
  /** ≥ 900‰. Missing one established record in ten is already a misleading overview. */
  recallMinPerMille: 900,
  /** = 1000‰. A delivered item that is not an expected one is a false authority claim. */
  precisionMinPerMille: 1000,
  /** = 1000‰. Every delivered item must carry complete provenance or it is not evidence. */
  provenanceCoverageMinPerMille: 1000,
  /** ≤ 200‰. Past a fifth degraded, the overview describes absence more than knowledge. */
  degradedRatioMaxPerMille: 200,
  /** ≤ 50‰. A fallback is an unobtainable state; it must be rare to be tolerable. */
  fallbackRateMaxPerMille: 50,
  /** The producer's own serialized ceiling, reused rather than forked. */
  capsuleMaxBytes: OVERVIEW_MAX_BYTES,
});

export type ActivationMeasurementInput = {
  corpusLabel: string;
  corpusProvenance: MeasurementCorpusProvenance;
  projectId: string;
  /** The declared expected `knowledgeId` set for this corpus. */
  expected: readonly string[];
  answers: readonly TruthAnswer[];
  overview: KnowledgeOverview;
};

export type MeasurementError = { code: string; field?: string; message: string };
export type ActivationMeasurementResult =
  | { ok: true; value: ActivationMeasurement }
  | { ok: false; errors: MeasurementError[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LABEL_MAX_BYTES = 200;

const PROVENANCE_SET = new Set<string>(MEASUREMENT_CORPUS_PROVENANCE);

function fail(errors: MeasurementError[]): ActivationMeasurementResult {
  return { ok: false, errors };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A plain, dense array with a stable data `length`. Mirrors the producer's law. */
function isPlainDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  if (Object.prototype.hasOwnProperty.call(value, Symbol.iterator)) return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!descriptor || descriptor.get || descriptor.set) return false;
  const declared = descriptor.value;
  if (!Number.isSafeInteger(declared) || declared < 0 || value.length !== declared) return false;
  for (let index = 0; index < declared; index += 1) {
    if (!Object.hasOwn(value, index)) return false;
  }
  return true;
}

/**
 * Build a ratio with exact integer per-mille.
 *
 * Rounds half away from zero on the integer numerator/denominator directly, so
 * the result never depends on float accumulation.
 */
function ratio(numerator: number, denominator: number): MeasuredRatio {
  const perMille = denominator === 0
    ? 0
    : Math.round((numerator * 1000) / denominator);
  return { numerator, denominator, perMille };
}

/**
 * Whether one overview item carries complete provenance.
 *
 * "Provenance coverage" is the honest substitute for a precision metric that
 * would otherwise need a semantic judgement. It asks a question that is fully
 * decidable from metadata already on the item: does this record carry the
 * version, review tier, reviewer clearance, and both digests that make it
 * traceable to a durable publication? An item missing any of them is delivered
 * authority without a trail, which is exactly what must not be shipped.
 */
function hasCompleteProvenance(item: KnowledgeOverview['items'][number]): boolean {
  return Number.isSafeInteger(item.versionNo) && item.versionNo >= 1
    && typeof item.tier === 'string' && item.tier.length > 0
    && typeof item.reviewerClearance === 'string' && item.reviewerClearance.length > 0
    && typeof item.statementDigest === 'string' && SHA256_RE.test(item.statementDigest)
    && typeof item.sourceDigest === 'string' && SHA256_RE.test(item.sourceDigest)
    && item.durableAuthority === true;
}

/**
 * Measure one corpus.
 *
 * Total and pure: the same input always yields a byte-identical measurement.
 * Refuses — rather than truncating — a malformed request or an oversized
 * declared set.
 */
export function measureActivation(input: ActivationMeasurementInput): ActivationMeasurementResult {
  if (!isPlainRecord(input)) {
    return fail([{ code: 'K4_MEASURE_INPUT_INVALID', message: 'measurement input must be a plain object' }]);
  }
  const { corpusLabel, corpusProvenance, projectId, expected, answers, overview } =
    input as Record<string, unknown>;

  if (typeof corpusLabel !== 'string' || corpusLabel.length === 0
    || Buffer.byteLength(corpusLabel, 'utf8') > LABEL_MAX_BYTES) {
    return fail([{ code: 'K4_MEASURE_LABEL_INVALID', field: 'corpusLabel', message: 'corpusLabel must be a bounded non-empty string' }]);
  }
  // Provenance is required and closed. An unlabelled corpus is exactly the
  // fixture that could later be read as a reviewed project.
  if (typeof corpusProvenance !== 'string' || !PROVENANCE_SET.has(corpusProvenance)) {
    return fail([{ code: 'K4_MEASURE_PROVENANCE_INVALID', field: 'corpusProvenance', message: 'corpusProvenance must be a declared provenance' }]);
  }
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    return fail([{ code: 'K4_MEASURE_PROJECT_ID_INVALID', field: 'projectId', message: 'projectId must be a lifecycle UUID' }]);
  }
  if (!isPlainDenseArray(expected)) {
    return fail([{ code: 'K4_MEASURE_EXPECTED_INVALID', field: 'expected', message: 'expected must be a plain dense array' }]);
  }
  if (expected.length > MEASUREMENT_EXPECTED_MAX) {
    return fail([{ code: 'K4_MEASURE_BOUNDS_EXCEEDED', field: 'expected', message: `expected must number at most ${MEASUREMENT_EXPECTED_MAX}` }]);
  }
  if (!isPlainDenseArray(answers)) {
    return fail([{ code: 'K4_MEASURE_ANSWERS_INVALID', field: 'answers', message: 'answers must be a plain dense array' }]);
  }
  if (answers.length > MEASUREMENT_ANSWER_MAX) {
    return fail([{ code: 'K4_MEASURE_BOUNDS_EXCEEDED', field: 'answers', message: `answers must number at most ${MEASUREMENT_ANSWER_MAX}` }]);
  }
  if (!isPlainRecord(overview) || !Array.isArray((overview as KnowledgeOverview).items)) {
    return fail([{ code: 'K4_MEASURE_OVERVIEW_INVALID', field: 'overview', message: 'overview must be a built KnowledgeOverview' }]);
  }
  const built = overview as unknown as KnowledgeOverview;
  // The overview must describe the project being measured. A body from another
  // project is not this project's evidence.
  if (built.projectId !== projectId) {
    return fail([{ code: 'K4_MEASURE_OVERVIEW_INVALID', field: 'overview', message: 'overview projectId must match the measured project' }]);
  }

  // The declared set, de-duplicated and shape-checked. A malformed id is
  // refused rather than counted as a miss: a miss is a finding about the
  // system, and a typo must never be reported as one.
  const expectedIds = new Set<string>();
  for (const id of expected) {
    if (typeof id !== 'string' || !KNOWLEDGE_ID_RE.test(id)) {
      return fail([{ code: 'K4_MEASURE_EXPECTED_INVALID', field: 'expected', message: 'expected entries must be canonical knowledge ids' }]);
    }
    expectedIds.add(id);
  }

  // Matching runs against ADMITTED items only. A record the producer demoted
  // stays demoted; this module never resurrects one into a match.
  const delivered = built.items;
  const deliveredIds = new Set<string>();
  let provenanceComplete = 0;
  for (const item of delivered) {
    deliveredIds.add(item.knowledgeId);
    if (hasCompleteProvenance(item)) provenanceComplete += 1;
  }

  let matched = 0;
  for (const id of expectedIds) {
    if (deliveredIds.has(id)) matched += 1;
  }

  // Degraded and fallback are read from the answers actually considered.
  // `unavailable` is the fallback case specifically: trustworthy state could
  // not be obtained, which is different from the store answering "nothing
  // current is established".
  const consideredCount = built.consideredCount;
  let fallbackCount = 0;
  for (const group of built.degraded) {
    if (group.outcome === 'unavailable') fallbackCount += group.count;
  }

  const recall = ratio(matched, expectedIds.size);
  const precision = deliveredIds.size === 0 ? null : ratio(matched, deliveredIds.size);
  const provenanceCoverage = delivered.length === 0
    ? null
    : ratio(provenanceComplete, delivered.length);
  const degradedRatio = ratio(built.degradedCount, consideredCount);
  const fallbackRate = ratio(fallbackCount, consideredCount);

  const capsuleBytes = Buffer.byteLength(JSON.stringify(built), 'utf8');
  const capsuleWithinLimit = capsuleBytes <= PROPOSED_THRESHOLDS.capsuleMaxBytes;

  // Counted work, not elapsed time. `resolveOrientationKnowledgeOverview`
  // issues exactly two fixed statements — project scope resolution and the
  // bounded candidate listing — then one K3 read per resolved candidate.
  const resolverInvocations = answers.length;
  const listingQueries = 2;
  const work: MeasuredWork = {
    resolverInvocations,
    listingQueries,
    databaseReads: resolverInvocations + listingQueries,
    modelCalls: 0,
  };

  const thresholdsMet: MeasuredThresholds = {
    recall: recall.perMille >= PROPOSED_THRESHOLDS.recallMinPerMille,
    precision: precision !== null && precision.perMille >= PROPOSED_THRESHOLDS.precisionMinPerMille,
    provenanceCoverage: provenanceCoverage !== null
      && provenanceCoverage.perMille >= PROPOSED_THRESHOLDS.provenanceCoverageMinPerMille,
    degradedRatio: degradedRatio.perMille <= PROPOSED_THRESHOLDS.degradedRatioMaxPerMille,
    fallbackRate: fallbackRate.perMille <= PROPOSED_THRESHOLDS.fallbackRateMaxPerMille,
    capsule: capsuleWithinLimit,
  };

  // Blockers are ordered by the vocabulary, so the list is deterministic.
  const blocked: MeasurementBlockedReason[] = [];
  if (corpusProvenance === 'declared_fixture') blocked.push('corpus_is_declared_fixture');
  // No provenance value in the vocabulary asserts reviewer publication, so this
  // blocker is always present. It is stated rather than assumed.
  blocked.push('corpus_is_not_reviewer_published');
  blocked.push('single_project_sample');
  if (!thresholdsMet.recall) blocked.push('recall_below_threshold');
  if (!thresholdsMet.precision) blocked.push('precision_below_threshold');
  if (!thresholdsMet.provenanceCoverage) blocked.push('provenance_coverage_below_threshold');
  if (!thresholdsMet.degradedRatio) blocked.push('degraded_ratio_above_threshold');
  if (!thresholdsMet.fallbackRate) blocked.push('fallback_rate_above_threshold');
  if (!thresholdsMet.capsule) blocked.push('capsule_over_budget');
  blocked.push('human_activation_decision_required');

  const compose = (measurementBytes: number): ActivationMeasurement => ({
    contractVersion: K4_ACTIVATION_MEASUREMENT_CONTRACT,
    corpusLabel,
    corpusProvenance: corpusProvenance as MeasurementCorpusProvenance,
    projectId,
    expectedCount: expectedIds.size,
    deliveredCount: deliveredIds.size,
    consideredCount,
    recall,
    precision,
    provenanceCoverage,
    degradedRatio,
    fallbackRate,
    capsuleBytes,
    capsuleWithinLimit,
    measurementBytes,
    work,
    thresholdsMet,
    // Frozen false. This module reports; it never decides.
    activationEligible: false,
    activationBlockedReasons: Object.freeze(blocked),
    semanticLearningClaimed: false,
  });

  // The measurement's own size is part of the measurement. Computed by
  // composing once with a placeholder, then re-composing with the settled
  // width so the reported number describes the returned body.
  const probe = JSON.stringify(compose(0));
  const measurementBytes = Buffer.byteLength(probe, 'utf8')
    // The placeholder `0` is one character; the real value replaces it.
    - 1 + String(Buffer.byteLength(probe, 'utf8')).length;
  const value = compose(measurementBytes);
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MEASUREMENT_MAX_BYTES) {
    return fail([{ code: 'K4_MEASURE_BOUNDS_EXCEEDED', message: 'serialized measurement exceeded its byte ceiling' }]);
  }

  return { ok: true, value: Object.freeze(value) };
}
