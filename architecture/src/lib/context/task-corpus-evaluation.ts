/**
 * Task-purpose representative corpus evaluator — pure, deterministic, metadata-only.
 *
 * WHAT THIS MODULE IS
 *
 * - Five contract-derived project SHAPES built exclusively from the closed
 *   vocabularies frozen in `task-context-limits.ts`;
 * - A pure evaluator that MEASURES each shape by actually calling the frozen
 *   `compileTaskContext` and reporting the observed accounting: considered /
 *   unique / selected counts, bytes, chars, token ceiling, mandatory-floor size,
 *   dropped optional count, the exact dropped priorities in drop order, and the
 *   degradation counts;
 * - An explicit, closed statement that measurement DOES NOT imply activation.
 *
 * WHAT THIS MODULE IS NOT
 *
 * - Not an activation switch. Nothing here enables default-on, reads an env
 *   flag, or mutates a feature flag. `activationEligible` is a hard-coded
 *   `false` with a closed reason vocabulary. A future HUMAN decision enables
 *   activation; this module only reports evidence.
 * - Not a real-project sampler. These shapes are derived from the frozen
 *   CONTRACT, not drawn from live repositories, so they do not by themselves
 *   satisfy the representative real-project corpus proof that
 *   `NOUS_CONTEXT_AND_CACHE_SPEC.md` §1.1 leaves open.
 * - No database, resolver, cache, filesystem, network, clock-dependent
 *   branching, env, model, or provider dependency. No raw prompts, transcripts,
 *   source bodies, evidence bodies, credentials, tokens, or secrets — bounded
 *   metadata identities, versions, and digests only.
 *
 * LATENCY IS RECORDED BUT NON-GATING
 *
 * Wall-clock timing is deliberately ABSENT from every value returned by
 * `evaluateTaskCorpus` / `evaluateTaskCorpusShape`. Two reasons: absolute
 * wall-clock thresholds are machine-dependent and flaky as assertions, and a
 * timing field inside the result would destroy the byte-identical determinism
 * that this corpus exists to prove. Callers that want a timing sample must opt
 * in through `sampleTaskCorpusLatencyNs`, which is explicitly non-gating,
 * non-deterministic, and must never appear in a pass/fail path.
 */

import { createHash } from 'node:crypto';
import {
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_MANDATORY_PRIORITIES,
  TASK_MIN_MAX_BYTES,
  TASK_MIN_MAX_CHARS,
  TASK_OPTIONAL_DROP_ORDER,
  canonicalTaskRecordBytes,
  canonicalTaskRecordChars,
  estimateTaskTokenCeiling,
  type TaskInclusionReason,
  type TaskPriority,
  type TaskRecordInput,
} from './task-context-limits.js';
import {
  compileTaskContext,
  type TaskContextFailureCode,
  type TaskContextLimits,
} from './task-context-compiler.js';

/** Contract identity for this measurement surface. */
export const TASK_CORPUS_CONTRACT = 'context_task_corpus/v1' as const;

// ---------------------------------------------------------------------------
// 1. The five contract-derived shapes.
// ---------------------------------------------------------------------------

export const TASK_CORPUS_SHAPES = Object.freeze([
  'minimal_viable_task',
  'standard_governed_task',
  'optional_heavy_graphify',
  'graphify_hints_retained',
  'degraded_conflict_drift',
  'mandatory_overflow_stress',
] as const);
export type TaskCorpusShape = (typeof TASK_CORPUS_SHAPES)[number];

/**
 * Why default-on activation is NOT eligible. Closed identifier vocabulary,
 * never free-form text, so a reviewer cannot be talked into activation by
 * prose. Every entry names evidence this module does not produce.
 */
export const TASK_CORPUS_ACTIVATION_BLOCKED_REASONS = Object.freeze([
  'synthetic_contract_derived_corpus_only',
  'no_real_project_sampling',
  'no_quality_recall_baseline',
  'no_latency_gate',
  'no_cost_measurement',
  'human_activation_decision_required',
] as const);
export type TaskCorpusActivationBlockedReason =
  (typeof TASK_CORPUS_ACTIVATION_BLOCKED_REASONS)[number];

const PROJECT_ID = 'nous.corpus';
const TASK_ID = 'task-482';

/** Deterministic 64-hex digest derived only from the shape and record identity. */
function digestOf(shape: TaskCorpusShape, recordId: string): string {
  return createHash('sha256').update(`${shape} ${recordId}`, 'utf8').digest('hex');
}

type RecordSeed = {
  recordId: string;
  priority: TaskRecordInput['priority'];
  authorityClass: TaskRecordInput['authorityClass'];
  inclusionReasons: readonly TaskInclusionReason[];
  state?: TaskRecordInput['state'];
};

function materialize(shape: TaskCorpusShape, seeds: readonly RecordSeed[]): TaskRecordInput[] {
  return seeds.map((seed, index) => ({
    projectId: PROJECT_ID,
    recordId: seed.recordId,
    version: index + 1,
    digest: digestOf(shape, seed.recordId),
    priority: seed.priority,
    authorityClass: seed.authorityClass,
    inclusionReasons: [...seed.inclusionReasons],
    state: seed.state ?? 'current',
    // The compiler refuses `maySupportPass` on anything except a Graphify hint,
    // and refuses a Graphify hint that omits it or sets it true.
    ...(seed.authorityClass === 'graphify_hint' ? { maySupportPass: false as const } : {}),
  }));
}

/** The four role-distinct P0 lifecycle witnesses every compiling shape must carry. */
const P0_FLOOR: readonly RecordSeed[] = Object.freeze([
  { recordId: TASK_ID, priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['active_task'] },
  { recordId: 'task.acceptance.corpus', priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['acceptance_criterion'] },
  { recordId: 'task.scope.owned-paths', priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['scope_bound'] },
  { recordId: 'task.stop.measured', priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['stop_condition'] },
]);

function repeat(count: number, make: (index: number) => RecordSeed): RecordSeed[] {
  return Array.from({ length: count }, (_, index) => make(index));
}

function seedsFor(shape: TaskCorpusShape): RecordSeed[] {
  switch (shape) {
    // The bare P0 lifecycle floor and little else.
    case 'minimal_viable_task':
      return [
        ...P0_FLOOR,
        { recordId: 'task.blocker.none', priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['blocker'] },
      ];

    // P0 floor + P1 governing/safety decisions + P2 exact knowledge.
    case 'standard_governed_task':
      return [
        ...P0_FLOOR,
        { recordId: 'task.blocker.none', priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: ['blocker'] },
        ...repeat(4, (index) => ({
          recordId: `decision.safety.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['safety_policy'] as const,
        })),
        ...repeat(4, (index) => ({
          recordId: `decision.governing.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['governing_decision'] as const,
        })),
        ...repeat(6, (index) => ({
          recordId: `knowledge.exact.${index}`,
          priority: 'P2' as const,
          authorityClass: 'normative_knowledge' as const,
          inclusionReasons: ['exact_knowledge'] as const,
        })),
        ...repeat(3, (index) => ({
          recordId: `evidence.fresh.${index}`,
          priority: 'P3' as const,
          authorityClass: 'evidence_metadata' as const,
          inclusionReasons: ['evidence_freshness'] as const,
        })),
      ];

    // Small mandatory floor, large P5 graphify_hint / P6 related_context tail.
    case 'optional_heavy_graphify':
      return [
        ...P0_FLOOR,
        ...repeat(2, (index) => ({
          recordId: `decision.governing.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['governing_decision'] as const,
        })),
        ...repeat(2, (index) => ({
          recordId: `knowledge.exact.${index}`,
          priority: 'P2' as const,
          authorityClass: 'normative_knowledge' as const,
          inclusionReasons: ['exact_knowledge'] as const,
        })),
        ...repeat(4, (index) => ({
          recordId: `evidence.fresh.${index}`,
          priority: 'P3' as const,
          authorityClass: 'evidence_metadata' as const,
          inclusionReasons: ['evidence_freshness'] as const,
        })),
        ...repeat(4, (index) => ({
          recordId: `checkpoint.${index}`,
          priority: 'P4' as const,
          authorityClass: 'checkpoint_continuity' as const,
          inclusionReasons: ['checkpoint_continuity'] as const,
        })),
        ...repeat(60, (index) => ({
          recordId: `graphify.node.${index}`,
          priority: 'P5' as const,
          authorityClass: 'graphify_hint' as const,
          inclusionReasons: ['structural_hint'] as const,
        })),
        ...repeat(40, (index) => ({
          recordId: `related.${index}`,
          priority: 'P6' as const,
          authorityClass: 'descriptive_knowledge' as const,
          inclusionReasons: ['related_context'] as const,
        })),
      ];

    // The RETENTION counterpart to `optional_heavy_graphify`.
    //
    // `optional_heavy_graphify` runs at the frozen MINIMUM bound on purpose, so
    // its whole P5 tier — every Graphify hint — is dropped by the drop law. That
    // makes it the right shape for proving drop pressure and the WRONG shape for
    // proving anything about a hint that SURVIVES: `every([])` observes nothing.
    //
    // This shape carries a modest hint population at the default bound, where
    // nothing is dropped, so the "stays P5, never supports PASS" constraint is
    // observed on records that actually reached the compiled capsule.
    case 'graphify_hints_retained':
      return [
        ...P0_FLOOR,
        ...repeat(2, (index) => ({
          recordId: `decision.governing.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['governing_decision'] as const,
        })),
        ...repeat(2, (index) => ({
          recordId: `knowledge.exact.${index}`,
          priority: 'P2' as const,
          authorityClass: 'normative_knowledge' as const,
          inclusionReasons: ['exact_knowledge'] as const,
        })),
        ...repeat(12, (index) => ({
          recordId: `graphify.retained.${index}`,
          priority: 'P5' as const,
          authorityClass: 'graphify_hint' as const,
          inclusionReasons: ['structural_hint'] as const,
        })),
      ];

    // Meaningful populations of stale/unavailable/conflicted records and
    // known_conflict/implementation_drift reasons.
    //
    // The mandatory tiers stay `current` on purpose: the frozen compiler fails
    // closed on any non-current P0-P2 record, so a KNOWN conflict is carried as
    // a current mandatory record that NAMES the conflict, while the degraded
    // states live in the optional tail where they can be dropped and counted.
    case 'degraded_conflict_drift':
      return [
        ...P0_FLOOR,
        ...repeat(3, (index) => ({
          recordId: `decision.conflict.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['governing_decision', 'known_conflict'] as const,
        })),
        ...repeat(3, (index) => ({
          recordId: `knowledge.conflict.${index}`,
          priority: 'P2' as const,
          authorityClass: 'normative_knowledge' as const,
          inclusionReasons: ['exact_knowledge', 'known_conflict'] as const,
        })),
        ...repeat(4, (index) => ({
          recordId: `observation.drift.${index}`,
          priority: 'P2' as const,
          authorityClass: 'implementation_observation' as const,
          inclusionReasons: ['implementation_drift'] as const,
        })),
        // Optional tail carrying real degradation, one tier per state mix.
        ...repeat(6, (index) => ({
          recordId: `evidence.stale.${index}`,
          priority: 'P3' as const,
          authorityClass: 'evidence_metadata' as const,
          inclusionReasons: ['evidence_freshness'] as const,
          state: 'stale' as const,
        })),
        ...repeat(5, (index) => ({
          recordId: `checkpoint.unavailable.${index}`,
          priority: 'P4' as const,
          authorityClass: 'checkpoint_continuity' as const,
          inclusionReasons: ['checkpoint_continuity'] as const,
          state: 'unavailable' as const,
        })),
        ...repeat(4, (index) => ({
          recordId: `graphify.conflicted.${index}`,
          priority: 'P5' as const,
          authorityClass: 'graphify_hint' as const,
          inclusionReasons: ['structural_hint'] as const,
          state: 'conflicted' as const,
        })),
        ...repeat(3, (index) => ({
          recordId: `related.conflicted.${index}`,
          priority: 'P6' as const,
          authorityClass: 'descriptive_knowledge' as const,
          inclusionReasons: ['related_context'] as const,
          state: 'conflicted' as const,
        })),
        ...repeat(3, (index) => ({
          recordId: `related.stale.${index}`,
          priority: 'P6' as const,
          authorityClass: 'descriptive_knowledge' as const,
          inclusionReasons: ['related_context'] as const,
          state: 'stale' as const,
        })),
        ...repeat(2, (index) => ({
          recordId: `evidence.unavailable.${index}`,
          priority: 'P3' as const,
          authorityClass: 'evidence_metadata' as const,
          inclusionReasons: ['live_verification'] as const,
          state: 'unavailable' as const,
        })),
      ];

    // A mandatory floor that cannot fit the supplied bounds.
    case 'mandatory_overflow_stress':
      return [
        ...P0_FLOOR,
        ...repeat(20, (index) => ({
          recordId: `knowledge.exact.overflow.${index}`,
          priority: 'P2' as const,
          authorityClass: 'normative_knowledge' as const,
          inclusionReasons: ['exact_knowledge'] as const,
        })),
        ...repeat(20, (index) => ({
          recordId: `decision.governing.overflow.${index}`,
          priority: 'P1' as const,
          authorityClass: 'decision' as const,
          inclusionReasons: ['governing_decision', 'safety_policy'] as const,
        })),
      ];
  }
}

/**
 * Bounds supplied per shape.
 *
 * `minimal_viable_task`, `standard_governed_task`, and `graphify_hints_retained`
 * run at the frozen default profile because they are expected to fit whole —
 * the retained-hint shape depends on that, since its whole point is a P5 tier
 * that is NOT dropped. The constrained shapes run at the frozen MINIMUM
 * configurable bound, which is the only bound that provokes the drop law and the
 * overflow refusal without inventing a new profile.
 */
function limitsFor(shape: TaskCorpusShape): TaskContextLimits {
  switch (shape) {
    case 'minimal_viable_task':
    case 'standard_governed_task':
    case 'graphify_hints_retained':
      return { maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS };
    default:
      return { maxBytes: TASK_MIN_MAX_BYTES, maxChars: TASK_MIN_MAX_CHARS };
  }
}

export type TaskCorpusShapeInput = {
  shape: TaskCorpusShape;
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  sourceStateDigest: string;
  records: readonly TaskRecordInput[];
  limits: TaskContextLimits;
};

/**
 * Build one shape. Returns freshly allocated records every call so a caller
 * cannot corrupt shared corpus state or observe another caller's mutation.
 */
export function buildTaskCorpusShape(shape: TaskCorpusShape): TaskCorpusShapeInput {
  return {
    shape,
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    capsuleId: `capsule-${shape}`,
    capsuleGeneration: 1,
    dependencyDigest: digestOf(shape, 'dependency'),
    sourceStateDigest: `sha256:${digestOf(shape, 'source-state')}`,
    records: materialize(shape, seedsFor(shape)),
    limits: limitsFor(shape),
  };
}

const MANDATORY = new Set<TaskPriority>(TASK_MANDATORY_PRIORITIES);
const P0_FLOOR_REASONS: readonly TaskInclusionReason[] = Object.freeze([
  'active_task',
  'acceptance_criterion',
  'scope_bound',
  'stop_condition',
] as const);

// ---------------------------------------------------------------------------
// 2. Measurement — observed by calling the frozen compiler, never hand-written.
// ---------------------------------------------------------------------------

export type TaskCorpusMeasured = {
  inputRecordCount: number;
  mandatoryFloorCount: number;
  mandatoryFloorBytes: number;
  mandatoryFloorChars: number;
  mandatoryFloorTokenCeiling: number;
  limits: TaskContextLimits;
  compiled: boolean;
  failureCode: TaskContextFailureCode | null;
  /**
   * Whether a usable body actually exists — DERIVED from the compiled payload,
   * not a literal mirroring `compiled`. A refusal must yield no partial body, so
   * this is the field that would expose a truncated remnant leaking through.
   *
   * FORWARD GUARD, not a present measurement. Against the frozen compiler this
   * cannot currently go false on the ok-branch: `records: []` is refused and the
   * four mandatory P0 witnesses are required, so a compiled capsule always
   * carries records and a digest. Read it as "no future compiler change may
   * return an ok result with an empty body", not as evidence that emptiness was
   * observed and ruled out here.
   */
  hasExecutableBody: boolean;
  consideredCount: number | null;
  uniqueCount: number | null;
  selectedCount: number | null;
  bytes: number | null;
  chars: number | null;
  tokenCeiling: number | null;
  capsuleDigest: string | null;
  droppedOptionalCount: number | null;
  droppedOptionalPriorities: readonly TaskPriority[];
  droppedStaleCount: number | null;
  droppedUnavailableCount: number | null;
  droppedConflictedCount: number | null;
  /**
   * 1 means every one of the four role-distinct P0 witnesses survived.
   *
   * FORWARD GUARD, like `hasExecutableBody`: the frozen compiler refuses to
   * compile at all unless all four witnesses are present, so on the ok-branch
   * this is always 1 and never observes a partial-recall corpus. It pins that a
   * later compiler may not start dropping mandatory witnesses silently.
   */
  p0WitnessRecall: number | null;
  /** 1 means every mandatory P0-P2 record survived selection. */
  mandatoryRecall: number | null;
  /** Graphify hints present in the INPUT fixture. Says nothing about survival. */
  graphifyHintCount: number;
  /**
   * Graphify hints that actually SURVIVED into the compiled capsule.
   * `null` when the shape did not compile at all.
   */
  compiledGraphifyHintCount: number | null;
  /**
   * Whether every COMPILED Graphify hint stayed P5 and carried
   * `maySupportPass: false`.
   *
   * Deliberately three-valued. `true` is only ever reported over a NON-EMPTY set
   * of compiled hints, so a corpus in which every hint was dropped cannot
   * manufacture a passing verdict out of `every([]) === true`. `null` means the
   * invariant was not observed here — either the shape failed to compile, or no
   * hint survived selection — and a caller must not read that as verification.
   */
  compiledGraphifyHintsAllP5NeverPass: boolean | null;
};

export type TaskCorpusShapeEvaluation = {
  contract: typeof TASK_CORPUS_CONTRACT;
  shape: TaskCorpusShape;
  /** What was OBSERVED. Says nothing about whether default-on may be enabled. */
  measured: TaskCorpusMeasured;
  /**
   * Hard `false`. Measurement never implies activation. This module cannot set
   * this true; only a human decision recorded elsewhere can enable default-on.
   */
  activationEligible: false;
  activationBlockedReasons: readonly TaskCorpusActivationBlockedReason[];
};

export type TaskCorpusEvaluation = {
  contract: typeof TASK_CORPUS_CONTRACT;
  shapes: readonly TaskCorpusShapeEvaluation[];
  activationEligible: false;
  activationBlockedReasons: readonly TaskCorpusActivationBlockedReason[];
};

export function evaluateTaskCorpusShape(shape: TaskCorpusShape): TaskCorpusShapeEvaluation {
  const built = buildTaskCorpusShape(shape);
  const { shape: _shape, ...request } = built;
  const result = compileTaskContext(request);

  const mandatoryInput = built.records.filter((record) => MANDATORY.has(record.priority));
  const mandatoryFloorBytes = canonicalTaskRecordBytes(mandatoryInput);
  const graphifyHints = built.records.filter((record) => record.authorityClass === 'graphify_hint');

  const base = {
    contract: TASK_CORPUS_CONTRACT,
    shape,
    activationEligible: false as const,
    activationBlockedReasons: TASK_CORPUS_ACTIVATION_BLOCKED_REASONS,
  };
  const inputFacts = {
    inputRecordCount: built.records.length,
    mandatoryFloorCount: mandatoryInput.length,
    mandatoryFloorBytes,
    mandatoryFloorChars: canonicalTaskRecordChars(mandatoryInput),
    mandatoryFloorTokenCeiling: estimateTaskTokenCeiling(mandatoryFloorBytes),
    limits: built.limits,
    graphifyHintCount: graphifyHints.length,
  };

  if (!result.ok) {
    return {
      ...base,
      measured: {
        ...inputFacts,
        compiled: false,
        failureCode: result.code,
        hasExecutableBody: false,
        consideredCount: null,
        uniqueCount: null,
        selectedCount: null,
        bytes: null,
        chars: null,
        tokenCeiling: null,
        capsuleDigest: null,
        droppedOptionalCount: null,
        droppedOptionalPriorities: [],
        droppedStaleCount: null,
        droppedUnavailableCount: null,
        droppedConflictedCount: null,
        p0WitnessRecall: null,
        mandatoryRecall: null,
        // Nothing compiled, so the invariant was not observed. Never `true`.
        compiledGraphifyHintCount: null,
        compiledGraphifyHintsAllP5NeverPass: null,
      },
    };
  }

  const compiled = result.value;
  const selectedIds = new Set(compiled.records.map((record) => record.recordId));
  // Observed on the compiler's OUTPUT. Reading this off `built.records` would
  // only re-check the values `materialize` just wrote, which proves nothing
  // about what compilation preserved.
  const compiledGraphifyHints = compiled.records.filter(
    (record) => record.authorityClass === 'graphify_hint',
  );
  const expectedWitnesses = built.records.filter((record) => record.priority === 'P0'
    && record.authorityClass === 'lifecycle_state'
    && record.inclusionReasons.some((reason) => P0_FLOOR_REASONS.includes(reason)));
  const survivingWitnesses = expectedWitnesses.filter((record) => selectedIds.has(record.recordId));
  const survivingMandatory = mandatoryInput.filter((record) => selectedIds.has(record.recordId));

  return {
    ...base,
    measured: {
      ...inputFacts,
      compiled: true,
      failureCode: null,
      // Observed from the payload: a capsule is only executable if it actually
      // carries selected records and a digest over them.
      hasExecutableBody: compiled.records.length > 0 && compiled.capsuleDigest.length > 0,
      consideredCount: compiled.consideredCount,
      uniqueCount: compiled.uniqueCount,
      selectedCount: compiled.selectedCount,
      bytes: compiled.bytes,
      chars: compiled.chars,
      tokenCeiling: compiled.tokenCeiling,
      capsuleDigest: compiled.capsuleDigest,
      droppedOptionalCount: compiled.droppedOptionalCount,
      droppedOptionalPriorities: compiled.droppedOptionalPriorities,
      droppedStaleCount: compiled.droppedStaleCount,
      droppedUnavailableCount: compiled.droppedUnavailableCount,
      droppedConflictedCount: compiled.droppedConflictedCount,
      p0WitnessRecall: expectedWitnesses.length === 0
        ? null
        : survivingWitnesses.length / expectedWitnesses.length,
      mandatoryRecall: mandatoryInput.length === 0
        ? null
        : survivingMandatory.length / mandatoryInput.length,
      compiledGraphifyHintCount: compiledGraphifyHints.length,
      // `null`, never `true`, when no hint survived: an empty set is an
      // unobserved invariant, not a satisfied one.
      compiledGraphifyHintsAllP5NeverPass: compiledGraphifyHints.length === 0
        ? null
        : compiledGraphifyHints.every(
          (record) => record.priority === 'P5' && record.maySupportPass === false,
        ),
    },
  };
}

export function evaluateTaskCorpus(): TaskCorpusEvaluation {
  return {
    contract: TASK_CORPUS_CONTRACT,
    shapes: TASK_CORPUS_SHAPES.map(evaluateTaskCorpusShape),
    activationEligible: false,
    activationBlockedReasons: TASK_CORPUS_ACTIVATION_BLOCKED_REASONS,
  };
}

/** The frozen optional drop order this corpus measures against. */
export const TASK_CORPUS_DROP_ORDER = TASK_OPTIONAL_DROP_ORDER;

/**
 * NON-GATING latency sample. Deliberately outside every deterministic result.
 *
 * Wall-clock is machine-dependent: never assert an absolute threshold on this
 * value, never branch on it, and never let it decide pass/fail. It exists so a
 * reviewer can eyeball order-of-magnitude cost, nothing more.
 */
export function sampleTaskCorpusLatencyNs(shape: TaskCorpusShape): bigint {
  const started = process.hrtime.bigint();
  evaluateTaskCorpusShape(shape);
  return process.hrtime.bigint() - started;
}
