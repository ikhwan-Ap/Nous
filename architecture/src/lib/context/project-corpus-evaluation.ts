/**
 * Project-derived corpus evaluator — pure, deterministic, metadata-only.
 *
 * WHAT THIS MODULE IS
 *
 * A measurement surface over records DERIVED FROM A REAL PROJECT INVENTORY. The
 * caller supplies already-resolved artifact metadata — a content-addressed
 * identity, a content digest, and a mechanically assigned role — and this module
 * shapes it into task records, runs the FROZEN `compileTaskContext`, and reports
 * exactly what was observed: precision, recall, survival, invalidation, byte /
 * char / token accounting, fallback cleanliness, and a deterministic cost proxy.
 *
 * It is the project-derived counterpart to `task-corpus-evaluation.ts`, which
 * measures CONTRACT-derived shapes. That module names
 * `synthetic_contract_derived_corpus_only` as an activation blocker; this one
 * does not, because its records are bound to real committed content. It names
 * two DIFFERENT blockers instead, and they are the honest limit of this lane:
 * the roles are assigned by a mechanical rule no human reviewed, and the P0
 * lifecycle floor is declared by the lane rather than derived from the project.
 *
 * WHY THIS IS AN EXTENSION AND NOT A SEPARATE EVALUATOR
 *
 * Stated plainly because the alternative was seriously considered. The two
 * modules share the compiler, the limits, the drop law, and the P5/never-PASS
 * invariant, but they differ in the one thing an evaluator exists to establish —
 * WHERE THE RECORDS CAME FROM — and therefore in what may be concluded from a
 * green run. Folding project sampling into the contract-derived module would
 * have forced one `activationBlockedReasons` vocabulary to describe two
 * different provenance claims, and the first reader to see
 * `synthetic_contract_derived_corpus_only` absent from a shape would reasonably
 * conclude the real-project gate had moved. A separate module keeps each
 * provenance claim attached to the evidence that supports it. What is NOT
 * duplicated: no compiler, no limits, no drop order, no vocabulary is redefined
 * here — all are imported from the frozen modules.
 *
 * WHAT THIS MODULE IS NOT
 *
 * - Not an activation switch. `activationEligible` is a hard-coded `false` with
 *   a closed reason vocabulary. Only a human decision recorded elsewhere can
 *   enable default-on; this module reports evidence and never grants anything.
 * - Not a resolver, sampler, or reader. It opens no file, runs no process,
 *   touches no database, reads no clock or env, and performs no I/O of any kind.
 *   The caller resolves the inventory; this module measures it.
 * - Not a reviewer. `role` arrives already assigned. This module cannot tell a
 *   reviewed classification from a mechanical one, which is precisely why it
 *   reports the mechanical-classification blocker unconditionally rather than
 *   trying to detect review it has no way to observe.
 *
 * NO RAW ANYTHING CROSSES
 *
 * There is no field on this contract for file content, a path, a prompt, a
 * transcript, stdout/stderr, an evidence body, or a secret. Identities are
 * content-addressed and validated against a character class that admits no path
 * separator and no drive letter, so a caller that tries to smuggle a path in as
 * an identity is REFUSED rather than sanitized — sanitizing would let the caller
 * believe a path was accepted.
 *
 * LATENCY IS ABSENT; COST IS A DETERMINISTIC PROXY
 *
 * No value returned here is wall-clock derived. Absolute timing is
 * machine-dependent, flaky as an assertion, and would destroy the byte-identical
 * determinism this corpus exists to prove. `costProxyTokenCeiling` is the
 * compiler's own conservative one-token-per-byte ceiling — a deterministic
 * function of the compiled payload, and an upper bound rather than an estimate.
 * It is a SIZE proxy for cost, not a measured price, and no threshold gates it.
 */

import { createHash } from 'node:crypto';
import {
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_MANDATORY_PRIORITIES,
  TASK_MAX_BYTES_CEILING,
  TASK_MAX_CHARS_CEILING,
  TASK_MIN_MAX_BYTES,
  TASK_MIN_MAX_CHARS,
  canonicalTaskRecordBytes,
  canonicalTaskRecordChars,
  estimateTaskTokenCeiling,
  type TaskAuthorityClass,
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
export const PROJECT_CORPUS_CONTRACT = 'context_project_corpus/v1' as const;

// ---------------------------------------------------------------------------
// 1. The supplied artifact surface — metadata only.
// ---------------------------------------------------------------------------

/**
 * The mechanical role vocabulary.
 *
 * Closed, and deliberately NOT the K4 criterion vocabulary (domain, workflow,
 * data-authority, architecture-driver, risk, acceptance). These are structural
 * kinds a path rule can honestly produce; the K4 names describe reviewed
 * semantic judgements, and using them here would dress a path prefix in the
 * language of a review that never happened.
 */
export const PROJECT_ARTIFACT_ROLES = Object.freeze([
  'governance_doc',
  'architecture_doc',
  'schema_migration',
  'runtime_source',
  'test_source',
  'structure_hint',
  'config',
] as const);
export type ProjectArtifactRole = (typeof PROJECT_ARTIFACT_ROLES)[number];

export type ProjectArtifactInput = {
  /** Content-addressed identity. No path, no separator, no drive letter. */
  artifactId: string;
  /** Lowercase 64-hex content digest. */
  contentDigest: string;
  role: ProjectArtifactRole;
};

export const PROJECT_CORPUS_SHAPES = Object.freeze([
  'task_scoped_slice',
  'governance_dense_real',
  'structure_hint_retained_real',
  'optional_pressure_real',
  'mandatory_overflow_real',
  'input_bound_refusal_real',
] as const);
export type ProjectCorpusShape = (typeof PROJECT_CORPUS_SHAPES)[number];

/** The shapes built to REFUSE. Named so a caller cannot mistake one for a defect. */
export const PROJECT_CORPUS_REFUSING_SHAPES = Object.freeze([
  'mandatory_overflow_real',
  'input_bound_refusal_real',
] as const);

/**
 * Why default-on activation is NOT eligible.
 *
 * Closed identifier vocabulary, never free-form prose, so a reviewer cannot be
 * talked into activation by narrative. Each entry names evidence this lane does
 * not produce. `synthetic_contract_derived_corpus_only` is deliberately ABSENT:
 * these records are bound to real committed content, and claiming a blocker that
 * no longer applies would be as dishonest as dropping one that does.
 */
export const PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS = Object.freeze([
  'mechanical_unreviewed_role_classification',
  'lifecycle_floor_not_project_derived',
  'single_project_sample',
  'no_quality_recall_baseline',
  'no_latency_gate',
  'no_measured_cost',
  'human_activation_decision_required',
] as const);
export type ProjectCorpusActivationBlockedReason =
  (typeof PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS)[number];

/**
 * The explicit thresholds this lane asserts, and only these.
 *
 * Recall, precision, and invalidation sensitivity are exact-1 requirements
 * because each is a correctness property with no honest partial credit: a
 * dropped mandatory record, a record whose digest does not match the project it
 * claims to describe, or a source change that leaves the capsule digest
 * unmoved is a defect at any rate below 1.
 *
 * Optional survival and the cost proxy have NO threshold and appear nowhere in
 * this object. Survival is a property of the byte bound, not of quality, and the
 * cost proxy is a size upper bound rather than a measured price. Publishing a
 * number for either would manufacture a gate out of an observation.
 */
export const PROJECT_CORPUS_THRESHOLDS = Object.freeze({
  mandatoryRecall: 1,
  provenancePrecision: 1,
  invalidationSensitivity: 1,
} as const);

// ---------------------------------------------------------------------------
// 2. Validation — refuse, never sanitize.
// ---------------------------------------------------------------------------

/**
 * Admits the content-addressed identities this corpus mints and nothing else.
 * No `/`, no `\`, no `:` — so no POSIX path, no UNC path, and no drive letter
 * can spell itself as an identity.
 */
const ARTIFACT_ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const ROLES = new Set<string>(PROJECT_ARTIFACT_ROLES);
const MANDATORY = new Set<TaskPriority>(TASK_MANDATORY_PRIORITIES);

/**
 * Identities the lane OWNS, which an inventory artifact may therefore never use.
 *
 * WHY THIS IS A REFUSAL AND NOT A RENAME. The four P0 witnesses are declared by
 * this lane, so a project artifact arriving under one of those names produces two
 * records with one identity. The frozen compiler merges by identity, and the
 * merge is silent and lossy: `p0WitnessRecall` counted the merged record against
 * a four-witness denominator and reported values above 1 — measured at 2 — which
 * is not a recall at all. Worse, the aliased record then counted as BOTH a
 * lifecycle witness and project evidence, so `compiledProjectDerivedCount`,
 * `provenancePrecision`, and `optionalSurvivalRate` were all computed over
 * overlapping sets.
 *
 * Renaming the colliding artifact would hide a real ambiguity: the corpus cannot
 * know whether the caller meant the witness or the artifact. Refusing says so.
 *
 * `__proto__`, `constructor`, and `prototype` are reserved for a different
 * reason — this module builds identity-keyed lookups, and those names reach an
 * object's prototype chain rather than an own slot. They are not lifecycle
 * identities, but they are equally unusable as record identities.
 */
export const PROJECT_CORPUS_RESERVED_RECORD_IDS = Object.freeze([
  'task-486',
  'lifecycle.acceptance',
  'lifecycle.scope',
  'lifecycle.stop',
] as const);

const PROTOTYPE_SHAPED_IDS = Object.freeze(['__proto__', 'constructor', 'prototype'] as const);

const RESERVED_IDS = new Set<string>([
  ...PROJECT_CORPUS_RESERVED_RECORD_IDS,
  ...PROTOTYPE_SHAPED_IDS,
]);

/**
 * Does `text` name `identity` as a whole token?
 *
 * Identities are drawn from `[A-Za-z0-9_.-]`, so the boundary is any character
 * outside that class (or the string edge). Splitting on the complement is
 * cheaper and safer than building a RegExp per record — an identity is
 * caller-influenced text, and interpolating it into a pattern would be a
 * needless injection surface.
 */
function namesIdentity(text: string, identity: string): boolean {
  if (identity.length === 0) return false;
  return text.split(/[^A-Za-z0-9_.-]+/).includes(identity);
}

function assertInventory(artifacts: readonly ProjectArtifactInput[]): void {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    throw new Error('project corpus requires a non-empty artifact inventory');
  }
  // A Set, not an object map: keys come from caller data, and a plain object
  // would resolve `constructor` or `toString` to an inherited member. (Those
  // names are also reserved outright below, but the Set is what makes the check
  // correct rather than the reservation.)
  const seen = new Set<string>();
  for (const artifact of artifacts) {
    if (!artifact || typeof artifact !== 'object') {
      throw new Error('artifact entry must be an object');
    }
    if (typeof artifact.artifactId !== 'string' || !ARTIFACT_ID_RE.test(artifact.artifactId)) {
      // Refusal, not repair: a sanitized path is a path the caller believes was accepted.
      throw new Error('artifact identity must be content-addressed and path-free');
    }
    // Checked BEFORE any map is built, so a colliding identity can never reach
    // the compiler and be merged into a lifecycle witness.
    if (RESERVED_IDS.has(artifact.artifactId)) {
      throw new Error('artifact identity collides with a reserved lifecycle identity');
    }
    if (typeof artifact.contentDigest !== 'string' || !DIGEST_RE.test(artifact.contentDigest)) {
      throw new Error('artifact digest must be lowercase 64-hex');
    }
    if (typeof artifact.role !== 'string' || !ROLES.has(artifact.role)) {
      throw new Error('artifact role is outside the closed vocabulary');
    }
    if (seen.has(artifact.artifactId)) {
      throw new Error('artifact identity is duplicated in the inventory');
    }
    seen.add(artifact.artifactId);
  }
}

// ---------------------------------------------------------------------------
// 3. Ladder placement — mechanical, declared, and never a review.
// ---------------------------------------------------------------------------

/**
 * Role → ladder position.
 *
 * A structure hint is P5 `graphify_hint` with `maySupportPass: false`, which the
 * frozen compiler independently re-enforces; it can never reach a mandatory tier.
 * Test sources are P3 evidence METADATA — the identity and digest of a test
 * file, never its output, which would be stdout and is forbidden outright.
 */
const ROLE_LADDER: Readonly<Record<ProjectArtifactRole, {
  priority: TaskPriority;
  authorityClass: TaskAuthorityClass;
  reason: TaskInclusionReason;
}>> = Object.freeze({
  governance_doc: { priority: 'P1', authorityClass: 'decision', reason: 'governing_decision' },
  architecture_doc: {
    priority: 'P2',
    authorityClass: 'normative_knowledge',
    reason: 'exact_knowledge',
  },
  schema_migration: {
    priority: 'P2',
    authorityClass: 'normative_knowledge',
    reason: 'exact_knowledge',
  },
  runtime_source: {
    priority: 'P2',
    authorityClass: 'implementation_observation',
    reason: 'implementation_drift',
  },
  test_source: { priority: 'P3', authorityClass: 'evidence_metadata', reason: 'evidence_freshness' },
  structure_hint: { priority: 'P5', authorityClass: 'graphify_hint', reason: 'structural_hint' },
  config: { priority: 'P6', authorityClass: 'descriptive_knowledge', reason: 'related_context' },
});

const PROJECT_ID = 'nous.project.corpus';
const TASK_ID = 'task-486';

/**
 * The four role-distinct P0 witnesses. Declared by the lane, bound to the project.
 *
 * `recordId` is taken from the SAME frozen list the reservation check uses, so
 * the floor and the reservation cannot drift apart. The load-bearing property is
 * that every floor identity is reserved: if a witness were renamed to an
 * unreserved value, an inventory artifact could take the old name back and
 * reopen the merge that produced `p0WitnessRecall = 2`. The module-load
 * assertion below makes that divergence impossible to ship rather than merely
 * unlikely.
 */
const FLOOR_ROLES = Object.freeze([
  { recordId: PROJECT_CORPUS_RESERVED_RECORD_IDS[0], reason: 'active_task' },
  { recordId: PROJECT_CORPUS_RESERVED_RECORD_IDS[1], reason: 'acceptance_criterion' },
  { recordId: PROJECT_CORPUS_RESERVED_RECORD_IDS[2], reason: 'scope_bound' },
  { recordId: PROJECT_CORPUS_RESERVED_RECORD_IDS[3], reason: 'stop_condition' },
] as const);

// Self-consistency, checked once at module load. Cheap, total, and it converts a
// future refactor's silent collision back into an immediate, loud failure.
{
  const floorIds = FLOOR_ROLES.map((entry) => entry.recordId);
  if (new Set(floorIds).size !== floorIds.length) {
    throw new Error('project corpus lifecycle floor identities are not distinct');
  }
  if (!floorIds.every((id) => RESERVED_IDS.has(id))) {
    throw new Error('project corpus lifecycle floor identity is not reserved');
  }
  const reasons = FLOOR_ROLES.map((entry) => entry.reason);
  if (new Set(reasons).size !== reasons.length) {
    throw new Error('project corpus lifecycle floor reasons are not role-distinct');
  }
}

/**
 * One digest over the WHOLE supplied inventory, in supplied order-independent
 * form. Sorting first is what makes the evaluation invariant to caller ordering
 * while still responding to any content change.
 */
function inventoryDigest(artifacts: readonly ProjectArtifactInput[]): string {
  const canonical = [...artifacts]
    .map((artifact) => `${artifact.artifactId}|${artifact.contentDigest}|${artifact.role}`)
    .sort()
    .join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function toRecord(artifact: ProjectArtifactInput): TaskRecordInput {
  const ladder = ROLE_LADDER[artifact.role];
  return {
    projectId: PROJECT_ID,
    recordId: artifact.artifactId,
    version: 1,
    digest: artifact.contentDigest,
    priority: ladder.priority,
    authorityClass: ladder.authorityClass,
    inclusionReasons: [ladder.reason],
    state: 'current',
    ...(ladder.authorityClass === 'graphify_hint' ? { maySupportPass: false as const } : {}),
  };
}

/**
 * The lifecycle floor.
 *
 * The lane declares these four witnesses because no tracked file IS the active
 * task, its acceptance criterion, its scope bound, or its stop condition — those
 * are lifecycle facts, and inventing a file that plays one would be the very
 * fabrication this corpus exists to avoid. What they ARE bound to is the project
 * state: every witness digest is derived from the whole-inventory digest, so a
 * single changed artifact moves all four. `lifecycle_floor_not_project_derived`
 * stays in the blocked-reason vocabulary regardless, because binding a declared
 * record to project state is not the same as deriving it from project content.
 */
function floorRecords(stateDigest: string): TaskRecordInput[] {
  return FLOOR_ROLES.map((entry) => ({
    projectId: PROJECT_ID,
    recordId: entry.recordId,
    version: 1,
    digest: createHash('sha256').update(`${entry.recordId}|${stateDigest}`, 'utf8').digest('hex'),
    priority: 'P0' as const,
    authorityClass: 'lifecycle_state' as const,
    inclusionReasons: [entry.reason],
    state: 'current' as const,
  }));
}

// ---------------------------------------------------------------------------
// 4. Shape selection — deterministic slices of the real inventory.
// ---------------------------------------------------------------------------

/** Canonical order: role ladder position, then identity. Never caller order. */
function sortedByRole(artifacts: readonly ProjectArtifactInput[]): ProjectArtifactInput[] {
  return [...artifacts].sort((left, right) => {
    const byRole = PROJECT_ARTIFACT_ROLES.indexOf(left.role)
      - PROJECT_ARTIFACT_ROLES.indexOf(right.role);
    if (byRole !== 0) return byRole;
    return left.artifactId < right.artifactId ? -1 : left.artifactId > right.artifactId ? 1 : 0;
  });
}

function take(
  artifacts: readonly ProjectArtifactInput[],
  role: ProjectArtifactRole,
  count: number,
): ProjectArtifactInput[] {
  return sortedByRole(artifacts).filter((artifact) => artifact.role === role).slice(0, count);
}

function selectFor(
  shape: ProjectCorpusShape,
  artifacts: readonly ProjectArtifactInput[],
): ProjectArtifactInput[] {
  switch (shape) {
    // A realistic task slice at the default bound: governing docs, exact
    // architecture/schema knowledge, a little implementation and evidence.
    case 'task_scoped_slice':
      return [
        ...take(artifacts, 'governance_doc', 4),
        ...take(artifacts, 'architecture_doc', 6),
        ...take(artifacts, 'schema_migration', 6),
        ...take(artifacts, 'runtime_source', 8),
        ...take(artifacts, 'test_source', 4),
      ];

    // Governance/architecture heavy — mandatory-dominant but still fitting.
    case 'governance_dense_real':
      return [
        ...take(artifacts, 'governance_doc', 8),
        ...take(artifacts, 'architecture_doc', 12),
        ...take(artifacts, 'schema_migration', 24),
        ...take(artifacts, 'runtime_source', 24),
      ];

    // Modest hint population at the default bound, where nothing is dropped, so
    // the P5/never-PASS invariant is observed on records that actually compiled.
    case 'structure_hint_retained_real':
      return [
        ...take(artifacts, 'governance_doc', 2),
        ...take(artifacts, 'architecture_doc', 2),
        ...take(artifacts, 'structure_hint', 16),
        ...take(artifacts, 'config', 6),
      ];

    // Small mandatory core, large optional tail, run at the frozen MINIMUM bound
    // so the drop law actually bites on real records.
    case 'optional_pressure_real':
      return [
        ...take(artifacts, 'governance_doc', 2),
        ...take(artifacts, 'architecture_doc', 2),
        ...take(artifacts, 'test_source', 40),
        ...take(artifacts, 'structure_hint', 40),
        ...take(artifacts, 'config', 10),
      ];

    // A mandatory floor of real artifacts that cannot fit the minimum bound.
    case 'mandatory_overflow_real':
      return [
        ...take(artifacts, 'governance_doc', 12),
        ...take(artifacts, 'architecture_doc', 12),
        ...take(artifacts, 'schema_migration', 20),
        ...take(artifacts, 'runtime_source', 20),
      ];

    // The whole real project. Exceeds the frozen 384-record input bound, so the
    // compiler must refuse rather than trim.
    case 'input_bound_refusal_real':
      return sortedByRole(artifacts);
  }
}

function limitsFor(shape: ProjectCorpusShape): TaskContextLimits {
  switch (shape) {
    case 'optional_pressure_real':
    case 'mandatory_overflow_real':
      return { maxBytes: TASK_MIN_MAX_BYTES, maxChars: TASK_MIN_MAX_CHARS };
    default:
      return { maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS };
  }
}

export type ProjectCorpusShapeInput = {
  shape: ProjectCorpusShape;
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  sourceStateDigest: string;
  records: readonly TaskRecordInput[];
  limits: TaskContextLimits;
  /** Which records are the lane-declared floor rather than project evidence. */
  lifecycleFloorRecordIds: readonly string[];
  /** How many records came from the supplied inventory. */
  projectDerivedRecordCount: number;
};

/** Build one shape. Freshly allocated every call — no shared mutable corpus state. */
export function buildProjectCorpusShape(
  shape: ProjectCorpusShape,
  artifacts: readonly ProjectArtifactInput[],
): ProjectCorpusShapeInput {
  assertInventory(artifacts);
  const stateDigest = inventoryDigest(artifacts);
  const floor = floorRecords(stateDigest);
  const selected = selectFor(shape, artifacts);
  return {
    shape,
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    capsuleId: `capsule-${shape}`,
    capsuleGeneration: 1,
    dependencyDigest: createHash('sha256').update(`dependency|${stateDigest}`, 'utf8').digest('hex'),
    sourceStateDigest: `sha256:${stateDigest}`,
    records: [...floor, ...selected.map(toRecord)],
    limits: limitsFor(shape),
    lifecycleFloorRecordIds: floor.map((record) => record.recordId),
    projectDerivedRecordCount: selected.length,
  };
}

// ---------------------------------------------------------------------------
// 5. Measurement — observed by calling the frozen compiler.
// ---------------------------------------------------------------------------

export type ProjectCorpusMeasured = {
  inputRecordCount: number;
  projectDerivedRecordCount: number;
  mandatoryFloorCount: number;
  mandatoryFloorBytes: number;
  mandatoryFloorChars: number;
  mandatoryFloorTokenCeiling: number;
  limits: TaskContextLimits;
  compiled: boolean;
  failureCode: TaskContextFailureCode | null;
  /**
   * Derived from the payload, never a literal mirroring `compiled`.
   *
   * FORWARD GUARD on the ok-branch. The compiler refuses an empty record list
   * and always emits a digest, so a compiled capsule always has a body — a
   * sweep over every shape at inventory sizes 1..70 and every role rotation
   * observed only `true`. It is still derived rather than hardcoded so that a
   * future compiler returning an ok result with an empty body is reported
   * honestly instead of being described as executable. On the refusal branch it
   * is meaningfully false and asserted there.
   */
  hasExecutableBody: boolean;
  /**
   * A refusal left no partial body AND no partial accounting. Meaningful only on
   * the refusing branch, where it is the field that would expose a truncated
   * remnant leaking through; `true` on a compile means only "nothing to fall
   * back from".
   */
  fallbackClean: boolean;
  consideredCount: number | null;
  uniqueCount: number | null;
  selectedCount: number | null;
  bytes: number | null;
  chars: number | null;
  tokenCeiling: number | null;
  /**
   * Deterministic SIZE proxy for cost — the compiler's own one-token-per-byte
   * conservative ceiling over the compiled payload. An upper bound, not a price,
   * and no threshold gates it.
   */
  costProxyTokenCeiling: number | null;
  /**
   * Whether the compiled payload sits inside the frozen ABSOLUTE ceilings.
   *
   * FORWARD GUARDS on the ok-branch, and structurally so: the compiler already
   * enforces `bytes <= limits.maxBytes`, and every configurable bound is itself
   * validated at or below the absolute ceiling, so a compiled capsule cannot
   * exceed it. A sweep over every shape at inventory sizes 1..70 and every role
   * rotation observed only `true`, with the largest compiled payload roughly an
   * order of magnitude below the absolute ceiling.
   *
   * No exact byte figure is quoted here on purpose: it is a property of whatever
   * inventory the sweep happened to build, so a literal would rot silently the
   * first time a shape or a role mix changed. The load-bearing claim is the
   * INEQUALITY the compiler enforces, not the margin observed on one run.
   *
   * They are computed rather than hardcoded for two reasons: a refusal must
   * report `false` (asserted), and a future profile that raised a configurable
   * bound above the ceiling would be caught here rather than silently admitted.
   * Do not read a `true` as evidence that the ceiling was approached.
   */
  withinByteCeiling: boolean;
  withinCharCeiling: boolean;
  withinTokenCeiling: boolean;
  capsuleDigest: string | null;
  droppedOptionalCount: number | null;
  droppedOptionalPriorities: readonly TaskPriority[];
  /**
   * 1 means every one of the four role-distinct P0 witnesses survived.
   *
   * FORWARD GUARD. The frozen compiler refuses to compile at all unless all four
   * witnesses are present, so on the ok-branch this is always 1 — the same sweep
   * described under `mandatoryRecall` observed no other value. Counted from the
   * COMPILED output as records that are genuinely P0 `lifecycle_state`, so a
   * witness compiled at the wrong ladder position would not silently score.
   */
  p0WitnessRecall: number | null;
  /**
   * 1 means every mandatory P0-P2 record survived selection.
   *
   * FORWARD GUARD, and measurably so: a sweep over every shape at inventory
   * sizes 1..70 and every role rotation produced only the value 1.
   * `TASK_MANDATORY_PRIORITIES` and `TASK_OPTIONAL_DROP_ORDER` are disjoint, so
   * the drop law cannot reach a mandatory record, and a non-current mandatory
   * record makes the compiler refuse rather than compile with partial recall.
   * Read this as "no future compiler change may drop mandatory records
   * silently", never as evidence that partial recall was exercised.
   */
  mandatoryRecall: number | null;
  /**
   * Share of compiled project-derived records whose identity AND digest match
   * the supplied inventory. Computed against the PROVENANCE SET the caller
   * passed in, never against the records this module just built — reading it off
   * the built records would re-check values `toRecord` had just written.
   * `null` when nothing compiled or no project-derived record survived.
   */
  provenancePrecision: number | null;
  /** Share of optional-tier input records that survived. Reported, not gated. */
  optionalSurvivalRate: number | null;
  compiledProjectDerivedCount: number | null;
  graphifyHintCount: number;
  compiledGraphifyHintCount: number | null;
  /**
   * Three-valued on purpose. `true` only over a NON-EMPTY set of compiled hints,
   * so an all-dropped corpus cannot manufacture a pass from `every([])`. `null`
   * means the invariant was not observed, which a caller must not read as
   * verification.
   */
  compiledGraphifyHintsAllP5NeverPass: boolean | null;
};

export type ProjectCorpusShapeEvaluation = {
  contract: typeof PROJECT_CORPUS_CONTRACT;
  shape: ProjectCorpusShape;
  /** What was OBSERVED. Says nothing about whether default-on may be enabled. */
  measured: ProjectCorpusMeasured;
  /** Hard `false`. Measurement never implies activation. */
  activationEligible: false;
  activationBlockedReasons: readonly ProjectCorpusActivationBlockedReason[];
};

export type ProjectCorpusEvaluation = {
  contract: typeof PROJECT_CORPUS_CONTRACT;
  shapes: readonly ProjectCorpusShapeEvaluation[];
  activationEligible: false;
  activationBlockedReasons: readonly ProjectCorpusActivationBlockedReason[];
};

/**
 * Freeze one evaluation before it leaves this module.
 *
 * `activationEligible: false` is a promise about what this evidence licenses,
 * and a type-level `false` is erased at runtime — a consumer holding the object
 * could simply assign `true` and hand the mutated result onward as though the
 * evaluator had produced it. Freezing makes that assignment throw in strict mode
 * instead of silently succeeding. The nested `measured` object and the
 * blocked-reason array are frozen for the same reason: a shortened reason list
 * would understate why activation is withheld.
 */
function freezeShapeEvaluation(
  evaluation: ProjectCorpusShapeEvaluation,
): ProjectCorpusShapeEvaluation {
  Object.freeze(evaluation.measured.droppedOptionalPriorities);
  Object.freeze(evaluation.measured.limits);
  Object.freeze(evaluation.measured);
  return Object.freeze(evaluation);
}

/**
 * Evaluate one shape.
 *
 * `provenance` defaults to the same inventory the shape was built from, which is
 * the honest case. A caller may pass a DIFFERENT set to verify the compiled
 * records against an independent provenance claim — that is what makes
 * `provenancePrecision` a real measurement rather than a tautology, and the
 * suite exercises exactly that path.
 */
export function evaluateProjectCorpusShape(
  shape: ProjectCorpusShape,
  artifacts: readonly ProjectArtifactInput[],
  provenance: readonly ProjectArtifactInput[] = artifacts,
): ProjectCorpusShapeEvaluation {
  const built = buildProjectCorpusShape(shape, artifacts);
  const {
    shape: _shape,
    lifecycleFloorRecordIds,
    projectDerivedRecordCount,
    ...request
  } = built;
  const result = compileTaskContext(request);

  const floorIds = new Set(lifecycleFloorRecordIds);
  const mandatoryInput = built.records.filter((record) => MANDATORY.has(record.priority));
  const optionalInput = built.records.filter((record) => !MANDATORY.has(record.priority));
  const mandatoryFloorBytes = canonicalTaskRecordBytes(mandatoryInput);
  const graphifyHints = built.records.filter(
    (record) => record.authorityClass === 'graphify_hint',
  );

  const base = {
    contract: PROJECT_CORPUS_CONTRACT,
    shape,
    activationEligible: false as const,
    activationBlockedReasons: PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS,
  };
  const inputFacts = {
    inputRecordCount: built.records.length,
    projectDerivedRecordCount,
    mandatoryFloorCount: mandatoryInput.length,
    mandatoryFloorBytes,
    mandatoryFloorChars: canonicalTaskRecordChars(mandatoryInput),
    mandatoryFloorTokenCeiling: estimateTaskTokenCeiling(mandatoryFloorBytes),
    limits: built.limits,
    graphifyHintCount: graphifyHints.length,
  };

  if (!result.ok) {
    return freezeShapeEvaluation({
      ...base,
      measured: {
        ...inputFacts,
        compiled: false,
        failureCode: result.code,
        hasExecutableBody: false,
        // A refusal is clean when it carried no body AND no error that names a
        // record identity. Both the message and the `field` are scanned: `field`
        // is the more likely leak of the two, since it is the slot a future
        // compiler would most plausibly use to say WHICH record failed.
        //
        // Matched on whole TOKENS, not substrings. A bare `includes` finds a
        // one-character identity like `d` inside the fixed message "mandatory
        // task context exceeds the configured bounds", reporting a leak that
        // never happened — and a false alarm here would train a reader to
        // ignore the flag that exists to catch a real one.
        //
        // FORWARD GUARD. The frozen compiler builds its messages from fixed
        // strings and never interpolates a caller value, so this is true today
        // for every shape. It pins that a later compiler may not start echoing
        // record identities into refusals, which travel further than successes.
        fallbackClean: result.errors.every((error) => !built.records.some(
          (record) => namesIdentity(error.message, record.recordId)
            || (error.field !== undefined && namesIdentity(error.field, record.recordId)),
        )),
        consideredCount: null,
        uniqueCount: null,
        selectedCount: null,
        bytes: null,
        chars: null,
        tokenCeiling: null,
        costProxyTokenCeiling: null,
        withinByteCeiling: false,
        withinCharCeiling: false,
        withinTokenCeiling: false,
        capsuleDigest: null,
        droppedOptionalCount: null,
        droppedOptionalPriorities: [],
        p0WitnessRecall: null,
        mandatoryRecall: null,
        provenancePrecision: null,
        optionalSurvivalRate: null,
        compiledProjectDerivedCount: null,
        compiledGraphifyHintCount: null,
        compiledGraphifyHintsAllP5NeverPass: null,
      },
    });
  }

  const compiled = result.value;
  const selectedIds = new Set(compiled.records.map((record) => record.recordId));

  // Observed on the compiler's OUTPUT throughout. Reading any of this off
  // `built.records` would only re-check what this module just wrote.
  const compiledGraphifyHints = compiled.records.filter(
    (record) => record.authorityClass === 'graphify_hint',
  );
  const compiledProjectDerived = compiled.records.filter(
    (record) => !floorIds.has(record.recordId),
  );
  const provenanceByDigest = new Map(
    provenance.map((artifact) => [artifact.artifactId, artifact.contentDigest]),
  );
  const attributable = compiledProjectDerived.filter(
    (record) => provenanceByDigest.get(record.recordId) === record.digest,
  );

  // Counted from the COMPILED selection, not from the built shape. Reading the
  // built records would re-check what `floorRecords` just wrote and could never
  // observe a witness that failed to survive.
  const survivingWitnesses = compiled.records.filter(
    (record) => floorIds.has(record.recordId)
      && record.priority === 'P0'
      && record.authorityClass === 'lifecycle_state',
  );
  const survivingMandatory = mandatoryInput.filter((record) => selectedIds.has(record.recordId));
  const survivingOptional = optionalInput.filter((record) => selectedIds.has(record.recordId));

  return freezeShapeEvaluation({
    ...base,
    measured: {
      ...inputFacts,
      compiled: true,
      failureCode: null,
      hasExecutableBody: compiled.records.length > 0 && compiled.capsuleDigest.length > 0,
      fallbackClean: true,
      consideredCount: compiled.consideredCount,
      uniqueCount: compiled.uniqueCount,
      selectedCount: compiled.selectedCount,
      bytes: compiled.bytes,
      chars: compiled.chars,
      tokenCeiling: compiled.tokenCeiling,
      costProxyTokenCeiling: compiled.tokenCeiling,
      withinByteCeiling: compiled.bytes <= TASK_MAX_BYTES_CEILING,
      withinCharCeiling: compiled.chars <= TASK_MAX_CHARS_CEILING,
      // Compared through the frozen token LAW applied to the byte ceiling, not
      // against the byte constant itself. Those coincide only while the divisor
      // is one token per byte; hardcoding the byte number would silently become
      // the wrong ceiling the moment that profile is retuned.
      withinTokenCeiling: compiled.tokenCeiling <= estimateTaskTokenCeiling(TASK_MAX_BYTES_CEILING),
      capsuleDigest: compiled.capsuleDigest,
      droppedOptionalCount: compiled.droppedOptionalCount,
      droppedOptionalPriorities: compiled.droppedOptionalPriorities,
      p0WitnessRecall: lifecycleFloorRecordIds.length === 0
        ? null
        : survivingWitnesses.length / lifecycleFloorRecordIds.length,
      mandatoryRecall: mandatoryInput.length === 0
        ? null
        : survivingMandatory.length / mandatoryInput.length,
      // `null`, never 1, over an empty set: precision unobserved is not precision
      // achieved.
      provenancePrecision: compiledProjectDerived.length === 0
        ? null
        : attributable.length / compiledProjectDerived.length,
      optionalSurvivalRate: optionalInput.length === 0
        ? null
        : survivingOptional.length / optionalInput.length,
      compiledProjectDerivedCount: compiledProjectDerived.length,
      compiledGraphifyHintCount: compiledGraphifyHints.length,
      compiledGraphifyHintsAllP5NeverPass: compiledGraphifyHints.length === 0
        ? null
        : compiledGraphifyHints.every(
          (record) => record.priority === 'P5' && record.maySupportPass === false,
        ),
    },
  });
}

export function evaluateProjectCorpus(
  artifacts: readonly ProjectArtifactInput[],
): ProjectCorpusEvaluation {
  return Object.freeze({
    contract: PROJECT_CORPUS_CONTRACT,
    shapes: Object.freeze(
      PROJECT_CORPUS_SHAPES.map((shape) => evaluateProjectCorpusShape(shape, artifacts)),
    ),
    activationEligible: false as const,
    activationBlockedReasons: PROJECT_CORPUS_ACTIVATION_BLOCKED_REASONS,
  });
}

// ---------------------------------------------------------------------------
// 6. Invalidation.
// ---------------------------------------------------------------------------

export type ProjectCorpusInvalidationProof = {
  contract: typeof PROJECT_CORPUS_CONTRACT;
  observedShape: ProjectCorpusShape;
  baselineCompiled: boolean;
  mutatedCompiled: boolean;
  /**
   * Whether the mutated artifact genuinely reached the compiled selection. If it
   * did not, a changed digest would prove nothing about source sensitivity, so
   * this is a stated precondition rather than an afterthought.
   */
  mutatedRecordWasSelected: boolean;
  baselineDigest: string | null;
  repeatedBaselineDigest: string | null;
  mutatedDigest: string | null;
  /** 1 when a source change moved the capsule digest. 0 when it did not. */
  invalidationSensitivity: number;
};

/**
 * Prove that changing one real artifact's content invalidates the capsule.
 *
 * The mutation targets an artifact that SURVIVES into the compiled selection,
 * chosen from the compiled output rather than guessed, so the proof cannot
 * silently degrade into "we changed something the capsule never carried".
 */
export function proveProjectCorpusInvalidation(
  artifacts: readonly ProjectArtifactInput[],
): ProjectCorpusInvalidationProof {
  const shape: ProjectCorpusShape = 'task_scoped_slice';
  const baseline = evaluateProjectCorpusShape(shape, artifacts);
  const built = buildProjectCorpusShape(shape, artifacts);
  const floorIds = new Set(built.lifecycleFloorRecordIds);

  const { shape: _s, lifecycleFloorRecordIds: _f, projectDerivedRecordCount: _c, ...request } = built;
  const compiled = compileTaskContext(request);
  const targetId = compiled.ok
    ? compiled.value.records.find((record) => !floorIds.has(record.recordId))?.recordId ?? null
    : null;

  const mutatedInventory = artifacts.map((artifact) => (artifact.artifactId === targetId
    ? {
      ...artifact,
      contentDigest: createHash('sha256')
        .update(`mutated|${artifact.contentDigest}`, 'utf8')
        .digest('hex'),
    }
    : artifact));
  const mutated = evaluateProjectCorpusShape(shape, mutatedInventory);

  const baselineDigest = baseline.measured.capsuleDigest;
  const mutatedDigest = mutated.measured.capsuleDigest;

  return {
    contract: PROJECT_CORPUS_CONTRACT,
    observedShape: shape,
    baselineCompiled: baseline.measured.compiled,
    mutatedCompiled: mutated.measured.compiled,
    mutatedRecordWasSelected: targetId !== null,
    baselineDigest,
    repeatedBaselineDigest: evaluateProjectCorpusShape(shape, artifacts).measured.capsuleDigest,
    mutatedDigest,
    invalidationSensitivity: baselineDigest !== null
      && mutatedDigest !== null
      && baselineDigest !== mutatedDigest
      ? 1
      : 0,
  };
}
