/**
 * Task-purpose context limits contract — constants and pure measurement law.
 *
 * Freezes a measured, deterministic task-purpose context limits profile that
 * Task #479 will consume. There is intentionally no task compiler yet: this
 * module provides ONLY the LIMITS profile and the pure measurement/accounting
 * law over canonical METADATA-ONLY fixture envelopes.
 *
 * WHAT THIS MODULE IS
 *
 * - A closed, model-neutral profile of task-purpose limits derived from actual
 *   measurements of all required fixture families;
 * - Pure synchronous functions to serialize records canonically, estimate token
 *   ceilings conservatively from bytes, and measure fixtures with explicit
 *   mandatory floor accounting and optional drop behavior;
 * - The metadata-only field vocabulary for task records (bounded identities,
 *   versions, digests, authority class, priority, closed inclusion reasons,
 *   state flags, maySupportPass).
 *
 * WHAT THIS MODULE IS NOT
 *
 * - No compiler: no `compileTask`, no capsule builder, no expansion compiler,
 *   no cache, no K4 consumption/caller;
 * - No I/O, clock, env, tokenizer, model, provider, database, filesystem, or
 *   network access;
 * - Not orientation-specific; all numbers are independently justified by task
 *   purpose measurements, not copied from orientation's 256/1_024/16KiB/64KiB.
 *
 * MANDATORY NEVER YIELDS TO OPTIONAL
 *
 * P0–P2 are mandatory. P3–P6 shrink first, from the least authoritative end.
 * When the mandatory floor alone will not fit, the answer is overflow with NO
 * partial success: no body, no truncated record list.
 */

// ---------------------------------------------------------------------------
// 1. Closed vocabularies — task-purpose, identical priority ladder to orientation.
// ---------------------------------------------------------------------------

/** Wire wrapper name, kept pure so hook validation never imports its resolver. */
export const MANDATORY_TASK_PROJECTION_CONTRACT = 'context_mandatory_task_projection/v1' as const;

/** The ratified priority ladder, most authoritative first. */
export const TASK_PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6'] as const);
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/**
 * The tiers that never silently drop: project identity, acceptance, blockers,
 * stop conditions, active safety/governing decisions, exact knowledge, and
 * known conflict/drift.
 */
export const TASK_MANDATORY_PRIORITIES = Object.freeze(['P0', 'P1', 'P2'] as const);
export type TaskMandatoryPriority = (typeof TASK_MANDATORY_PRIORITIES)[number];

/**
 * The order optional tiers surrender in: related summaries, then structural
 * hints, then checkpoint continuity, then evidence freshness. Least
 * authoritative leaves first.
 */
export const TASK_OPTIONAL_DROP_ORDER = Object.freeze(['P6', 'P5', 'P4', 'P3'] as const);

/**
 * The authority classes, preserved rather than flattened into one confident
 * narrative. Order is authority order, used as sort key.
 */
export const TASK_AUTHORITY_CLASSES = Object.freeze([
  'lifecycle_state',
  'decision',
  'normative_knowledge',
  'descriptive_knowledge',
  'evidence_metadata',
  'implementation_observation',
  'checkpoint_continuity',
  'graphify_hint',
] as const);
export type TaskAuthorityClass = (typeof TASK_AUTHORITY_CLASSES)[number];

/**
 * Why a record was included. Closed identifier vocabulary, never free-form text.
 */
export const TASK_INCLUSION_REASONS = Object.freeze([
  'active_task',
  'acceptance_criterion',
  'blocker',
  'stop_condition',
  'scope_bound',
  'safety_policy',
  'governing_decision',
  'exact_knowledge',
  'known_conflict',
  'implementation_drift',
  'evidence_freshness',
  'live_verification',
  'checkpoint_continuity',
  'structural_hint',
  'related_context',
] as const);
export type TaskInclusionReason = (typeof TASK_INCLUSION_REASONS)[number];

/**
 * Explicit warning/state flags — how we represent degradation without silence.
 */
export const TASK_STATES = Object.freeze(['current', 'stale', 'unavailable', 'conflicted'] as const);
export type TaskState = (typeof TASK_STATES)[number];

// ---------------------------------------------------------------------------
// 2. Limits profile — derived from measured fixture envelopes (no orientation copy).
// ---------------------------------------------------------------------------

/**
 * Maximum input record/item count.
 *
 * Derived from measurements: optional_heavy peaks at 320 records. We use 384
 * to provide headroom while staying bounded. Orientation uses 256.
 */
export const TASK_RECORD_MAX = 384;

/**
 * Maximum inclusion reasons per record.
 *
 * Matches the rationale closure — smaller than this but we cap repeats.
 * Same as orientation's 16.
 */
export const TASK_REASON_MAX = 16;

/**
 * Closed byte-bound profile for this pure slice.
 *
 * Minimum configurable bound — below this, a meaningful mandatory floor cannot
 * fit. Derived from worst-case single-record size (847 bytes) + typical small
 * fixture.
 */
export const TASK_MIN_MAX_BYTES = 4_096;
export const TASK_MIN_MAX_CHARS = 4_096;

/**
 * Default maximum serialized size.
 *
 * The largest measured synthetic metadata envelope is 84,640 UTF-8 bytes. The
 * 100,000-byte/character default leaves 15,360 bytes (18.1%) of headroom, while
 * the largest measured mandatory floor is 58,550 bytes. Orientation uses 16KiB.
 */
export const TASK_DEFAULT_MAX_BYTES = 100_000;
export const TASK_DEFAULT_MAX_CHARS = 100_000;

/**
 * Absolute serialized-size ceiling.
 *
 * 256KiB is a bounded policy ceiling, not an observed fixture requirement. It
 * leaves room for later representative-project calibration without allowing an
 * unrestricted task payload. Raising it requires a new measured limits profile.
 */
export const TASK_MAX_BYTES_CEILING = 262_144;
export const TASK_MAX_CHARS_CEILING = 262_144;

/**
 * Conservative model-neutral token estimate rule derived only from bytes.
 *
 * One token per UTF-8 byte is deliberately loose, but it is the only honest
 * model-neutral ceiling available without selecting a tokenizer vocabulary.
 * Larger divisors are useful average-case estimates, not guaranteed ceilings.
 */
export const TASK_TOKEN_BYTES_PER_TOKEN = 1;

// ---------------------------------------------------------------------------
// 3. Canonical record surface — metadata-only, no raw bodies.
// ---------------------------------------------------------------------------

/**
 * The exact record surface, closed and ordered for canonical serialization.
 *
 * Every name is metadata: bounded canonical identities, versions, digests,
 * authority class, priority, closed inclusion reasons, explicit state flags,
 * and maySupportPass. Forbidden: raw prompts, transcripts, source/evidence
 * bodies, arbitrary file bodies, secrets/tokens/credentials, unrestricted paths,
 * model/provider identity.
 */
export const TASK_RECORD_KEYS = Object.freeze([
  'projectId',
  'recordId',
  'version',
  'digest',
  'priority',
  'authorityClass',
  'inclusionReasons',
  'state',
  'maySupportPass',
] as const);
export type TaskRecordKey = (typeof TASK_RECORD_KEYS)[number];

/**
 * A single task-purpose record. Metadata-only, no body fields.
 */
export type TaskRecordInput = {
  projectId: string;
  recordId: string;
  version: number;
  digest: string;
  priority: TaskPriority;
  authorityClass: TaskAuthorityClass;
  inclusionReasons: readonly TaskInclusionReason[];
  state: TaskState;
  maySupportPass?: boolean;
};

// ---------------------------------------------------------------------------
// 4. Pure deterministic measurement helpers — canonical serialization, token ceiling, fixture accounting.
// ---------------------------------------------------------------------------

/**
 * Serialize records canonically to UTF-8 bytes.
 *
 * Field order is fixed by TASK_RECORD_KEYS, so two records with equal values
 * produce the same size regardless of caller object-property insertion order.
 * List/reason ordering is intentionally preserved for this measurement slice;
 * the compiler owns canonical selection ordering in Task #479.
 */
function canonicalTaskRecordsJson(records: ReadonlyArray<TaskRecordInput>): string {
  const canonical = records.map((record) => {
    const value: Record<string, unknown> = {};
    for (const key of TASK_RECORD_KEYS) {
      if (key === 'inclusionReasons') {
        value[key] = [...record.inclusionReasons];
      } else if (key === 'maySupportPass') {
        if (record.maySupportPass !== undefined) value[key] = record.maySupportPass;
      } else {
        value[key] = record[key];
      }
    }
    return value;
  });
  return JSON.stringify(canonical);
}

export function canonicalTaskRecordBytes(records: ReadonlyArray<TaskRecordInput>): number {
  return Buffer.byteLength(canonicalTaskRecordsJson(records), 'utf8');
}

export function canonicalTaskRecordChars(records: ReadonlyArray<TaskRecordInput>): number {
  return canonicalTaskRecordsJson(records).length;
}

/**
 * Estimate maximum tokens from serialized bytes using the conservative divisor.
 *
 * Model-neutral, no tokenizer dependency. Returns ceil(bytes / TASK_TOKEN_BYTES_PER_TOKEN).
 */
export function estimateTaskTokenCeiling(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.ceil(bytes / TASK_TOKEN_BYTES_PER_TOKEN);
}

/**
 * Measurement result for a fixture family or arbitrary record set.
 */
export type TaskMeasurementResult = {
  considered: number;
  mandatory: number;
  optional: number;
  mandatoryBytes: number;
  mandatoryChars: number;
  totalBytes: number;
  totalChars: number;
  finalBytes: number;
  finalChars: number;
  tokenCeiling: number;
  fitsDefaultProfile: boolean;
  fitsMaxProfile: boolean;
  exceedsByteBound: boolean;
  droppedOptionalCount: number;
  droppedPriorities: TaskPriority[];
  conflictedCount: number;
  staleCount: number;
  unavailableCount: number;
  graphifyHintWithMaySupportPassFalse: number;
  warnings: string[];
};

type ProfileLimits = { maxBytes: number; maxChars?: number };

/**
 * Measure a fixture family deterministically.
 *
 * Reports per-family accounting: considered/mandatory/optional counts, mandatory
 * bytes, total bytes, conservative estimated token ceiling, whether the default/
 * max profile fits, and explicit warning states (degraded/truncated handling).
 *
 * Applies the drop law P6→P5→P4→P3 when constrained.
 */
export function measureTaskFixture(
  records: ReadonlyArray<TaskRecordInput>,
  limits: ProfileLimits,
): TaskMeasurementResult {
  const considered = records.length;
  const mandSet = new Set<TaskPriority>(TASK_MANDATORY_PRIORITIES);
  const mandRecords: TaskRecordInput[] = [];
  const optRecords: TaskRecordInput[] = [];
  let conflictedCount = 0;
  let staleCount = 0;
  let unavailableCount = 0;
  let graphifyHintWithMaySupportPassFalse = 0;

  for (const r of records) {
    if (mandSet.has(r.priority)) {
      mandRecords.push(r);
    } else {
      optRecords.push(r);
    }
    if (r.state === 'conflicted') conflictedCount++;
    if (r.state === 'stale') staleCount++;
    if (r.state === 'unavailable') unavailableCount++;
    if (r.authorityClass === 'graphify_hint' && r.maySupportPass === false) {
      graphifyHintWithMaySupportPassFalse++;
    }
  }

  const mandatoryBytes = canonicalTaskRecordBytes(mandRecords);
  const mandatoryChars = canonicalTaskRecordChars(mandRecords);
  const currentLimits = {
    maxBytes: limits.maxBytes,
    maxChars: limits.maxChars ?? limits.maxBytes,
  };

  // Measure one combined envelope. Summing two independently serialized arrays
  // counts `[]` framing twice and is not the payload the compiler will select.
  let current = [...mandRecords, ...optRecords];
  const totalBytes = canonicalTaskRecordBytes(current);
  const totalChars = canonicalTaskRecordChars(current);
  const tokenCeiling = estimateTaskTokenCeiling(totalBytes);

  // Drop law: remove optional tiers from least authoritative until BOTH hard
  // bounds hold. UTF-8 bytes and JavaScript characters differ for non-ASCII IDs.
  const fitsProvidedBounds = (selection: readonly TaskRecordInput[]): boolean =>
    canonicalTaskRecordBytes(selection) <= currentLimits.maxBytes
    && canonicalTaskRecordChars(selection) <= currentLimits.maxChars;
  const droppedPriorities: TaskPriority[] = [];
  for (const p of TASK_OPTIONAL_DROP_ORDER) {
    if (fitsProvidedBounds(current)) break;
    const kept: TaskRecordInput[] = [];
    const dropped: TaskRecordInput[] = [];
    for (const r of current) {
      if (r.priority === p) dropped.push(r);
      else kept.push(r);
    }
    if (dropped.length > 0) {
      droppedPriorities.push(p);
    }
    current = kept;
  }

  const finalBytes = canonicalTaskRecordBytes(current);
  const finalChars = canonicalTaskRecordChars(current);
  const droppedOptionalCount = records.length - current.length;

  const fitsDefaultProfile = totalBytes <= TASK_DEFAULT_MAX_BYTES
    && totalChars <= TASK_DEFAULT_MAX_CHARS;
  const fitsMaxProfile = totalBytes <= TASK_MAX_BYTES_CEILING
    && totalChars <= TASK_MAX_CHARS_CEILING;
  // Overflow is a statement about the PROVIDED bounds: after every optional tier
  // has surrendered, the mandatory floor still does not fit. It is measured
  // from the post-drop selection, never from the global ceiling.
  const exceedsByteBound = finalBytes > currentLimits.maxBytes
    || finalChars > currentLimits.maxChars;

  const warnings: string[] = [];
  if (staleCount > 0) warnings.push(`stale:${staleCount}`);
  if (unavailableCount > 0) warnings.push(`unavailable:${unavailableCount}`);
  if (exceedsByteBound) warnings.push('overflow:mandatory_exceeds_capacity');

  return {
    considered,
    mandatory: mandRecords.length,
    optional: optRecords.length,
    mandatoryBytes,
    mandatoryChars,
    totalBytes,
    totalChars,
    finalBytes,
    finalChars,
    tokenCeiling,
    fitsDefaultProfile,
    fitsMaxProfile,
    exceedsByteBound,
    droppedOptionalCount,
    droppedPriorities,
    conflictedCount,
    staleCount,
    unavailableCount,
    graphifyHintWithMaySupportPassFalse,
    warnings,
  };
}
