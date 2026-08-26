/**
 * K5 — the deterministic orientation compiler core.
 *
 * `NOUS_CONTEXT_AND_CACHE_SPEC.md` §1 ratifies three closed output purposes:
 * `orientation`, `task`, and `expansion`. This module builds the FIRST of them
 * and deliberately makes the other two unreachable. The purpose vocabulary here
 * has exactly one member, so a caller asking for a surface that does not exist
 * is refused with `context_incomplete` rather than quietly served an
 * orientation body wearing another purpose's name. A compiler that answered
 * every purpose with the one it had built would be the exact dishonesty the
 * spec's "three closed output purposes" clause exists to prevent.
 *
 * WHAT IT IS
 *
 * A pure, synchronous, total function from an already-resolved set of typed
 * record identities to one bounded, canonically ordered, digest-bound body.
 * Input is metadata a caller has ALREADY resolved from authority; output is a
 * selection, an ordering, an accounting, and a SHA-256 identity over both.
 *
 * WHAT IT IS NOT
 *
 * It is not the resolver, the cache, the renderer's delivery path, or a lane.
 * It opens no database, reads no file, spawns no process, calls no host, reads
 * no clock, and consults no environment. It performs no authority resolution:
 * every record's project binding, version, digest, and authority class arrives
 * decided, and this module can only preserve, order, deduplicate, drop, or
 * refuse. It can never improve a record's standing.
 *
 * NO HOST TOKEN BACKEND IN THE COMPILED IDENTITY
 *
 * The spec is explicit that Nous "does not depend on a selected model tokenizer
 * or context window" and that the host "remains authority for actual capacity".
 * Budgeting here is therefore a hard BYTE bound over the serialized selected
 * records, and `ORIENTATION_DIGEST_FIELDS` is a closed list that contains no
 * token-derived field at all. This matters beyond tidiness: the byte estimator
 * in this repository can switch backends at runtime, and if an estimate entered
 * the digest then the same project state would compile to two different
 * identities depending on which backend happened to load — silently splitting
 * every downstream cache key. Bytes are observer-independent; estimates are not.
 *
 * MANDATORY NEVER YIELDS TO OPTIONAL
 *
 * P0–P2 (project/task/acceptance/blockers/stop conditions, active safety and
 * governing decisions, exact knowledge and known conflict/drift) are mandatory.
 * P3–P6 shrink first, from the least authoritative end. When the mandatory
 * floor alone will not fit, the answer is `context_overflow` and NOTHING else:
 * no body, no partial record list, no digest. A truncated mandatory contract
 * that still looked like a successful compilation is precisely what "it never
 * executes a truncated contract" forbids.
 */

import { createHash } from 'node:crypto';

export const ORIENTATION_COMPILER_CONTRACT = 'context_orientation/v1' as const;
export const ORIENTATION_COMPILER_VERSION = 'orientation-compiler/1.0.0' as const;
export const ORIENTATION_RENDERER_VERSION = 'orientation-renderer/1.0.0' as const;

/**
 * The closed purpose vocabulary — one member, on purpose.
 *
 * `task` and `expansion` are ratified but unbuilt. Listing them here would make
 * this compiler look like it answered them; K5 stays open precisely because it
 * does not.
 */
export const ORIENTATION_PURPOSES = ['orientation'] as const;
export type OrientationPurpose = (typeof ORIENTATION_PURPOSES)[number];
export const ORIENTATION_PURPOSE: OrientationPurpose = 'orientation';

/** The ratified priority ladder, most authoritative first. */
export const ORIENTATION_PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6'] as const;
export type OrientationPriority = (typeof ORIENTATION_PRIORITIES)[number];

/**
 * The tiers that never silently drop: project identity, acceptance, blockers,
 * stop conditions, active safety/governing decisions, exact knowledge, and
 * known conflict/drift.
 */
export const ORIENTATION_MANDATORY_PRIORITIES = ['P0', 'P1', 'P2'] as const;
export type OrientationMandatoryPriority = (typeof ORIENTATION_MANDATORY_PRIORITIES)[number];

/**
 * The order optional tiers surrender in: related summaries, then structural
 * hints, then checkpoint continuity, then evidence freshness. Least
 * authoritative leaves first, so what survives is always the more authoritative
 * prefix of the optional range rather than an arbitrary subset.
 */
export const ORIENTATION_OPTIONAL_DROP_ORDER = ['P6', 'P5', 'P4', 'P3'] as const;

/**
 * The authority classes, preserved rather than flattened into one confident
 * narrative. Order is authority order, and it is the second sort key, so a
 * decision always precedes a structural hint at equal priority.
 */
export const ORIENTATION_AUTHORITY_CLASSES = [
  'lifecycle_state',
  'decision',
  'normative_knowledge',
  'descriptive_knowledge',
  'evidence_metadata',
  'implementation_observation',
  'checkpoint_continuity',
  'graphify_hint',
] as const;
export type OrientationAuthorityClass = (typeof ORIENTATION_AUTHORITY_CLASSES)[number];

/**
 * Why a record was included. A closed identifier vocabulary, never free-form
 * text: an inclusion reason is displayed to a reader and enters the compiled
 * identity, so an open string would be both an injection surface and a way to
 * fork a digest on prose.
 *
 * The DECLARATION ORDER is load-bearing. Merged reason lists are emitted in
 * this order, which makes a deduplicated record's reasons a function of the
 * record alone rather than of the order its references happened to arrive in.
 * Sorting the strings instead would be equally stable but would scatter related
 * reasons; this keeps the most authoritative reason first.
 */
export const ORIENTATION_INCLUSION_REASONS = [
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
] as const;
export type OrientationInclusionReason = (typeof ORIENTATION_INCLUSION_REASONS)[number];

/**
 * The two ratified refusals.
 *
 * `context_overflow` means the mandatory floor exceeded the byte bound: the
 * caller must split the work or request an explicit bounded continuation.
 * `context_incomplete` means the request could not be interpreted or its inputs
 * could not be trusted. Neither is a degraded success.
 */
export const ORIENTATION_FAILURE_CODES = ['context_overflow', 'context_incomplete'] as const;
export type OrientationFailureCode = (typeof ORIENTATION_FAILURE_CODES)[number];

/**
 * The exact ingredients of the compiled identity, in canonical order.
 *
 * This list is load-bearing rather than documentation: the digest is computed
 * by walking it, so adding a field here changes the identity and removing one
 * removes it from the identity. No entry is token-, model-, provider-, clock-,
 * or host-derived.
 */
export const ORIENTATION_DIGEST_FIELDS = [
  'contract',
  'projectId',
  'purpose',
  'sourceStateDigest',
  'compilerVersion',
  'rendererVersion',
  'limits',
  'records',
] as const;
export type OrientationDigestField = (typeof ORIENTATION_DIGEST_FIELDS)[number];

/** The exact accepted request surface. Any other own key fails closed. */
export const ORIENTATION_INPUT_KEYS = [
  'projectId',
  'purpose',
  'sourceStateDigest',
  'records',
  'limits',
] as const;
export type OrientationInputKey = (typeof ORIENTATION_INPUT_KEYS)[number];

/** `limits` is a profile, not a grab bag. One bound, declared. */
export const ORIENTATION_LIMITS_KEYS = ['maxBytes'] as const;

/**
 * The exact record surface, for BOTH the accepted input and the emitted
 * selection. One closed set rather than two keeps the compiler from inventing
 * an output field the caller never supplied, and keeps a caller from smuggling
 * a body field past a laxer input check.
 *
 * Every name is metadata. There is no field here for a statement, body, prompt,
 * source text, or path: what a record SAYS stays behind its identity, and the
 * host reads current bytes through its own permissioned tools.
 */
export const ORIENTATION_RECORD_KEYS = [
  'projectId',
  'recordId',
  'version',
  'digest',
  'priority',
  'authorityClass',
  'inclusionReasons',
] as const;
export type OrientationRecordKey = (typeof ORIENTATION_RECORD_KEYS)[number];

/** The exact compiled surface. */
export const COMPILED_ORIENTATION_KEYS = [
  'contractVersion',
  'projectId',
  'purpose',
  'sourceStateDigest',
  'compilerVersion',
  'rendererVersion',
  'limits',
  'records',
  'digest',
  'bytes',
  'consideredCount',
  'uniqueCount',
  'selectedCount',
  'droppedOptionalCount',
  'droppedOptionalPriorities',
] as const;
export type CompiledOrientationKey = (typeof COMPILED_ORIENTATION_KEYS)[number];

/**
 * The largest reference list one request may carry. A request past this is
 * REFUSED, not trimmed: a cap on the output is a summary, but an unbounded scan
 * of the input is unbounded work no matter how little it emits.
 */
export const ORIENTATION_RECORD_MAX = 256;

/**
 * The largest raw reason list on a single reference. The vocabulary is finite
 * and smaller than this, so the only way to exceed it is repetition — which a
 * caller may legitimately do once or twice and never hundreds of times.
 */
export const ORIENTATION_REASON_MAX = 16;

/**
 * Closed byte-bound profile for this pure slice.
 *
 * The minimum and ceiling bound caller configuration; they are policy limits,
 * not claims about the serialized size of every possible mandatory selection.
 * Actual fit is measured from canonical selected-record bytes below. A valid
 * bound may still produce `context_overflow` when its mandatory floor is larger.
 */
export const ORIENTATION_MIN_MAX_BYTES = 1_024;
export const ORIENTATION_DEFAULT_MAX_BYTES = 16 * 1024;
export const ORIENTATION_MAX_BYTES_CEILING = 64 * 1024;

export type OrientationLimits = { maxBytes: number };

export type OrientationRecordInput = {
  projectId: string;
  recordId: string;
  version: number;
  digest: string;
  priority: OrientationPriority;
  authorityClass: OrientationAuthorityClass;
  inclusionReasons: readonly OrientationInclusionReason[];
};

/** Identical shape to the input: the compiler preserves, it does not decorate. */
export type OrientationRecord = OrientationRecordInput;

export type OrientationCompileInput = {
  projectId: string;
  purpose: OrientationPurpose;
  sourceStateDigest: string;
  records: readonly OrientationRecordInput[];
  limits?: OrientationLimits;
};

export type CompiledOrientation = {
  contractVersion: typeof ORIENTATION_COMPILER_CONTRACT;
  projectId: string;
  purpose: OrientationPurpose;
  sourceStateDigest: string;
  compilerVersion: typeof ORIENTATION_COMPILER_VERSION;
  rendererVersion: typeof ORIENTATION_RENDERER_VERSION;
  limits: OrientationLimits;
  records: readonly OrientationRecord[];
  /** Lowercase full SHA-256 over `ORIENTATION_DIGEST_FIELDS`. */
  digest: string;
  /** Serialized size of the SELECTED records — the quantity the bound governs. */
  bytes: number;
  /** References supplied, before deduplication. */
  consideredCount: number;
  /** Distinct identities after deduplication, before budgeting. */
  uniqueCount: number;
  selectedCount: number;
  droppedOptionalCount: number;
  /** Which optional tiers lost members, in ladder order. Never mandatory. */
  droppedOptionalPriorities: readonly OrientationPriority[];
};

export type OrientationCompileError = { field?: string; message: string };

export type OrientationCompileResult =
  | { ok: true; value: CompiledOrientation }
  | { ok: false; code: OrientationFailureCode; errors: readonly OrientationCompileError[] };

/** Lifecycle TEXT identity: same regex as orientation-projection-worker ID_RE. */
const PROJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SOURCE_STATE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_MAX = 100_000;

const PURPOSE_SET = new Set<string>(ORIENTATION_PURPOSES);
const PRIORITY_SET = new Set<string>(ORIENTATION_PRIORITIES);
const AUTHORITY_CLASS_SET = new Set<string>(ORIENTATION_AUTHORITY_CLASSES);
const REASON_SET = new Set<string>(ORIENTATION_INCLUSION_REASONS);
const INPUT_KEY_SET = new Set<string>(ORIENTATION_INPUT_KEYS);
const RECORD_KEY_SET = new Set<string>(ORIENTATION_RECORD_KEYS);
const LIMITS_KEY_SET = new Set<string>(ORIENTATION_LIMITS_KEYS);

/** Every request key except the optional limits profile. */
const REQUIRED_INPUT_KEYS: readonly OrientationInputKey[] = ORIENTATION_INPUT_KEYS
  .filter((key) => key !== 'limits');

function incomplete(errors: OrientationCompileError[]): OrientationCompileResult {
  return { ok: false, code: 'context_incomplete', errors };
}

function overflow(errors: OrientationCompileError[]): OrientationCompileResult {
  return { ok: false, code: 'context_overflow', errors };
}

function refuse(message: string, field?: string): OrientationCompileResult {
  return incomplete([field === undefined ? { message } : { field, message }]);
}

/**
 * TOTALITY UNDER HOSTILE PROXIES.
 *
 * The validators below are themselves observable. A `Proxy` can trap
 * `getPrototypeOf`, `ownKeys`, `getOwnPropertyDescriptor`, and `get`, so the
 * very act of CHECKING an input can raise — an exception thrown by the guard
 * rather than by reading caller data. This module promises to be total, and it
 * is meant to be callable from a startup path, so a throw here would take down
 * the caller instead of declining one malformed request.
 *
 * Every trappable reflection operation therefore goes through one of the
 * wrappers below. Each fails CLOSED: a trap that throws yields the same answer
 * as a genuinely malformed value, which is the honest reading — an object whose
 * own shape cannot be observed is exactly an object we cannot interpret.
 */

/** `Object.getPrototypeOf`, where a throwing trap reads as "not inspectable". */
function safeGetPrototypeOf(value: object): unknown {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    // Deliberately not `null`: null is a LEGITIMATE prototype that
    // `isPlainRecord` accepts. A sentinel keeps an unreadable prototype from
    // being mistaken for a null-prototype object literal.
    return UNINSPECTABLE;
  }
}

/** Distinct from every real prototype, including `null`. */
const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

/** `Object.keys`, which trips BOTH `ownKeys` and `getOwnPropertyDescriptor`. */
function safeOwnKeys(value: object): string[] | null {
  try {
    return Object.keys(value);
  } catch {
    return null;
  }
}

/** `Object.hasOwn`, which trips `getOwnPropertyDescriptor`. */
function safeHasOwn(value: object, key: PropertyKey): boolean {
  try {
    return Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

/** A property read, which trips `get`. */
function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

/**
 * An array's length, which also trips `get`.
 *
 * A Proxy wrapping a real array passes the prototype check — its prototype
 * genuinely IS `Array.prototype` — so `isPlainArray` cannot screen out a
 * throwing `get` trap. The length is read exactly once here and then used as a
 * fixed loop bound, which both contains the trap and stops a lying `get` from
 * reporting one length to the cap check and another to the loop.
 */
function safeLength(value: readonly unknown[]): number | null {
  const read = safeGet(value, 'length');
  if (!read.ok) return null;
  const length = read.value;
  return Number.isSafeInteger(length) && (length as number) >= 0 ? (length as number) : null;
}

/**
 * `Array.isArray`, guarded.
 *
 * This one has no user-supplied handler, so it looks trap-free — but it is not
 * exception-free. `Array.isArray` performs the `IsArray` abstract operation,
 * which unwraps a proxy to inspect its TARGET, and a REVOKED proxy has no
 * target left to reach. The result is a `TypeError` raised by the check itself,
 * with no handler anywhere in sight. Since this is the very first predicate the
 * validators call, an unguarded version makes the whole module non-total
 * against a single revoked object.
 */
function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    // A value we cannot even classify is not an array we can walk.
    return false;
  }
}

/**
 * An array carrying ONLY its canonical index keys.
 *
 * This is the array counterpart of the "unknown keys fail closed" rule the
 * record objects already obey: a list handed to this compiler is a sequence,
 * and an extra own enumerable property on it is data the validators would never
 * look at but a later reader might. Rejecting it keeps the accepted shape equal
 * to the shape that was actually checked.
 *
 * `Object.keys` on an array yields only enumerable own properties, and `length`
 * is non-enumerable, so a well-formed dense array of N entries yields exactly
 * "0".."N-1". Holes are absent from that list, which is why a sparse array
 * fails here rather than being silently read as `undefined` later.
 */
function hasOnlyIndexKeys(value: readonly unknown[], length: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return true;
}

/**
 * A record carried by data, not by inheritance.
 *
 * A class instance is refused alongside the obvious non-objects: its accessors
 * and prototype methods are code the compiler would be reading as though it
 * were caller data, and a deterministic core cannot own that risk. A
 * null-prototype object is accepted — it carries strictly less than a plain
 * object literal, never more. A Proxy whose prototype cannot be read is
 * refused, because an unreadable shape is an uninterpretable one.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A genuine dense array literal.
 *
 * `Array.isArray` alone is true for a subclass and for a Proxy wrapping an
 * array, so it is necessary and never sufficient. Requiring the exact prototype
 * keeps an overridden iterator or accessor from yielding values unrelated to
 * the indices the cap was computed against — and a prototype that cannot be
 * observed at all fails the same way.
 */
function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isText(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

const priorityRank = (priority: OrientationPriority): number =>
  ORIENTATION_PRIORITIES.indexOf(priority);
const authorityRank = (authorityClass: OrientationAuthorityClass): number =>
  ORIENTATION_AUTHORITY_CLASSES.indexOf(authorityClass);
/**
 * The ONE canonical form of an inclusion-reason list.
 *
 * Deduplicated, and ordered by the vocabulary's own declaration order. Every
 * emitted record passes through here exactly once — the first-seen path and the
 * merge path both call it — so a record's reason list is a function of the
 * record alone. It cannot depend on how many references produced it, which
 * order those references arrived in, or how the caller happened to spell the
 * list. That independence is what makes the compiled digest stable, so this is
 * a determinism guarantee rather than cosmetic tidying.
 *
 * Filtering the vocabulary (rather than sorting the input) is deliberate: the
 * result is ordered by construction, so it cannot be affected by an unstable
 * comparator or by an off-vocabulary member whose rank would be -1.
 */
function canonicalizeReasons(
  reasons: readonly OrientationInclusionReason[],
): OrientationInclusionReason[] {
  const present = new Set<OrientationInclusionReason>(reasons);
  return ORIENTATION_INCLUSION_REASONS.filter((reason) => present.has(reason));
}

/**
 * The canonical total order: priority, then authority class, then record id,
 * then version.
 *
 * Caller order is deliberately NOT a tiebreaker. A compiler that reordered when
 * its caller reordered would move the drop boundary and the compiled digest for
 * an unchanged project state, which is the whole property this module exists to
 * provide. Identity is unique on (recordId, version, digest) after
 * deduplication, and id+version is unique among survivors of the authority-class
 * conflict check, so the order is total.
 */
function compareRecords(a: OrientationRecord, b: OrientationRecord): number {
  const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
  if (byPriority !== 0) return byPriority;
  const byAuthority = authorityRank(a.authorityClass) - authorityRank(b.authorityClass);
  if (byAuthority !== 0) return byAuthority;
  if (a.recordId !== b.recordId) return a.recordId < b.recordId ? -1 : 1;
  if (a.version !== b.version) return a.version - b.version;
  return a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0;
}

/** Serialized size of the selection — the exact quantity the byte bound governs. */
function serializedBytes(records: readonly OrientationRecord[]): number {
  return Buffer.byteLength(JSON.stringify(records), 'utf8');
}

/**
 * The compiled identity.
 *
 * Built by walking `ORIENTATION_DIGEST_FIELDS` so the declared list IS the
 * contract rather than a comment beside one. Records contribute their identity,
 * version, digest, priority, authority class, and merged reasons — the same
 * ingredients the spec names — and nothing token-, clock-, or host-derived
 * enters at any point.
 */
function computeOrientationDigest(
  value: Omit<CompiledOrientation, 'digest' | 'bytes' | 'contractVersion'
    | 'consideredCount' | 'uniqueCount' | 'selectedCount'
    | 'droppedOptionalCount' | 'droppedOptionalPriorities'>,
): string {
  const source: Record<OrientationDigestField, unknown> = {
    contract: ORIENTATION_COMPILER_CONTRACT,
    projectId: value.projectId,
    purpose: value.purpose,
    sourceStateDigest: value.sourceStateDigest,
    compilerVersion: value.compilerVersion,
    rendererVersion: value.rendererVersion,
    limits: [value.limits.maxBytes],
    records: value.records.map((record) => [
      record.recordId,
      record.version,
      record.digest,
      record.priority,
      record.authorityClass,
      [...record.inclusionReasons],
    ]),
  };
  const canonical = `[${ORIENTATION_DIGEST_FIELDS.map((field) => JSON.stringify(source[field])).join(',')}]`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** One validated reference, before identities are merged. */
type ParsedRecord = {
  recordId: string;
  version: number;
  digest: string;
  priority: OrientationPriority;
  authorityClass: OrientationAuthorityClass;
  reasons: OrientationInclusionReason[];
};

function parseRecord(raw: unknown, projectId: string, index: number): ParsedRecord | OrientationCompileError {
  const field = `records[${index}]`;
  if (!isPlainRecord(raw)) return { field, message: 'each record must be a plain object' };

  const keys = safeOwnKeys(raw);
  if (keys === null) return { field, message: 'record keys could not be read' };
  for (const key of keys) {
    if (!RECORD_KEY_SET.has(key)) return { field, message: 'record carries an unknown key' };
  }
  for (const key of ORIENTATION_RECORD_KEYS) {
    if (!safeHasOwn(raw, key)) return { field, message: 'record is missing a required key' };
  }

  const read = (key: OrientationRecordKey): { ok: true; value: unknown } | { ok: false } =>
    safeGet(raw, key);
  const projectIdRead = read('projectId');
  const recordIdRead = read('recordId');
  const versionRead = read('version');
  const digestRead = read('digest');
  const priorityRead = read('priority');
  const authorityClassRead = read('authorityClass');
  const reasonsRead = read('inclusionReasons');
  if (!projectIdRead.ok || !recordIdRead.ok || !versionRead.ok || !digestRead.ok
    || !priorityRead.ok || !authorityClassRead.ok || !reasonsRead.ok) {
    return { field, message: 'record fields could not be read' };
  }
  const recordProjectId: unknown = projectIdRead.value;
  const recordId: unknown = recordIdRead.value;
  const version: unknown = versionRead.value;
  const digest: unknown = digestRead.value;
  const priority: unknown = priorityRead.value;
  const authorityClass: unknown = authorityClassRead.value;
  const inclusionReasons: unknown = reasonsRead.value;

  if (!isText(recordProjectId, PROJECT_ID_RE)) {
    return { field, message: 'record projectId must be a lifecycle TEXT identity' };
  }
  // A record from another project is not this project's orientation. It is
  // REJECTED rather than dropped: excluding an identity for budget is a
  // different act from refusing one that was never ours to compile, and the
  // spec forbids cross-project selection outright.
  if (recordProjectId !== projectId) {
    return { field, message: 'record belongs to another project' };
  }
  if (!isText(recordId, ID_RE)) return { field, message: 'record id is missing or malformed' };
  if (!isBoundedInteger(version, 1, VERSION_MAX)) {
    return { field, message: 'record version must be a bounded positive integer' };
  }
  if (!isText(digest, DIGEST_RE)) {
    return { field, message: 'record digest must be lowercase full sha256 hex' };
  }
  // Vocabulary membership is a Set lookup, never an object index: a plain index
  // would resolve `constructor` or `toString` to an inherited function and let
  // an off-vocabulary value pass as though it were a declared member.
  if (typeof priority !== 'string' || !PRIORITY_SET.has(priority)) {
    return { field, message: 'record priority is outside the ratified ladder' };
  }
  if (typeof authorityClass !== 'string' || !AUTHORITY_CLASS_SET.has(authorityClass)) {
    return { field, message: 'record authority class is outside the closed vocabulary' };
  }
  if (!isPlainArray(inclusionReasons)) {
    return { field, message: 'inclusion reasons must be a plain array' };
  }
  const reasonCount = safeLength(inclusionReasons);
  if (reasonCount === null) return { field, message: 'inclusion reasons could not be read' };
  if (reasonCount === 0) {
    return { field, message: 'a record must declare why it was included' };
  }
  if (reasonCount > ORIENTATION_REASON_MAX) {
    return { field, message: 'inclusion reasons exceed the ratified bound' };
  }
  if (!hasOnlyIndexKeys(inclusionReasons, reasonCount)) {
    return { field, message: 'inclusion reasons must be a dense list of index keys only' };
  }
  const reasons: OrientationInclusionReason[] = [];
  for (let index2 = 0; index2 < reasonCount; index2 += 1) {
    if (!safeHasOwn(inclusionReasons, index2)) {
      return { field, message: 'inclusion reasons must be dense' };
    }
    const reasonRead = safeGet(inclusionReasons, index2);
    if (!reasonRead.ok) return { field, message: 'inclusion reasons could not be read' };
    const reason = reasonRead.value;
    if (typeof reason !== 'string' || !REASON_SET.has(reason)) {
      return { field, message: 'inclusion reason is outside the closed vocabulary' };
    }
    reasons.push(reason as OrientationInclusionReason);
  }

  return {
    recordId,
    version,
    digest,
    priority: priority as OrientationPriority,
    authorityClass: authorityClass as OrientationAuthorityClass,
    reasons,
  };
}

/**
 * Discriminates this module's OWN two internal shapes.
 *
 * The argument is always a value `parseRecord` just constructed, never caller
 * data, so a plain `Object.hasOwn` is safe here — there is no proxy to trap.
 */
function isParsed(value: ParsedRecord | OrientationCompileError): value is ParsedRecord {
  return Object.hasOwn(value, 'recordId');
}

/**
 * Compile one bounded orientation, or refuse.
 *
 * Pure, synchronous, and total: the same validated request always yields a
 * byte-identical body and the same digest. There is no partial success — a
 * refusal carries a code and errors, never a body.
 */
export function compileOrientation(input: OrientationCompileInput): OrientationCompileResult {
  if (!isPlainRecord(input)) return refuse('orientation request must be a plain object');

  const inputKeys = safeOwnKeys(input);
  if (inputKeys === null) return refuse('orientation request keys could not be read');
  // Unknown keys fail closed rather than being ignored. An ignored key is a
  // caller believing it configured something it did not — and the one field a
  // caller would most plausibly try to add here is a host capacity or token
  // setting, which this compiler must never honour.
  for (const key of inputKeys) {
    if (!INPUT_KEY_SET.has(key)) return refuse('orientation request carries an unknown key', key);
  }
  for (const key of REQUIRED_INPUT_KEYS) {
    if (!safeHasOwn(input, key)) return refuse('orientation request is missing a required key', key);
  }

  // A hostile accessor or trap is a refusal, never a thrown exception: a
  // deterministic core that crashed on bad input would be neither total nor
  // safely callable from a startup path.
  const projectIdRead = safeGet(input, 'projectId');
  const purposeRead = safeGet(input, 'purpose');
  const sourceStateRead = safeGet(input, 'sourceStateDigest');
  const recordsRead = safeGet(input, 'records');
  const hasLimits = safeHasOwn(input, 'limits');
  const limitsRead = hasLimits ? safeGet(input, 'limits') : ({ ok: true, value: undefined } as const);
  if (!projectIdRead.ok || !purposeRead.ok || !sourceStateRead.ok || !recordsRead.ok || !limitsRead.ok) {
    return refuse('orientation request fields could not be read');
  }
  const projectId: unknown = projectIdRead.value;
  const purpose: unknown = purposeRead.value;
  const sourceStateDigest: unknown = sourceStateRead.value;
  const rawRecords: unknown = recordsRead.value;
  const rawLimits: unknown = limitsRead.value;

  // The closed purpose. `task` and `expansion` are ratified but unbuilt, so
  // they are refused here rather than answered with an orientation body.
  if (typeof purpose !== 'string' || !PURPOSE_SET.has(purpose)) {
    return refuse('purpose is outside the closed compiled vocabulary', 'purpose');
  }
  if (!isText(projectId, PROJECT_ID_RE)) {
    return refuse('projectId must be a lifecycle TEXT identity', 'projectId');
  }
  if (!isText(sourceStateDigest, SOURCE_STATE_DIGEST_RE)) {
    return refuse('sourceStateDigest must be sha256:<64 lowercase hex>', 'sourceStateDigest');
  }

  let maxBytes = ORIENTATION_DEFAULT_MAX_BYTES;
  if (rawLimits !== undefined) {
    if (!isPlainRecord(rawLimits)) return refuse('limits must be a plain object', 'limits');
    const limitKeys = safeOwnKeys(rawLimits);
    if (limitKeys === null) return refuse('limits keys could not be read', 'limits');
    for (const key of limitKeys) {
      if (!LIMITS_KEY_SET.has(key)) return refuse('limits carries an unknown key', 'limits');
    }
    const limitRead = safeGet(rawLimits, 'maxBytes');
    if (!limitRead.ok) return refuse('limits fields could not be read', 'limits');
    const candidate: unknown = limitRead.value;
    if (!isBoundedInteger(candidate, ORIENTATION_MIN_MAX_BYTES, ORIENTATION_MAX_BYTES_CEILING)) {
      return refuse('maxBytes is outside the ratified range', 'limits');
    }
    maxBytes = candidate;
  }

  if (!isPlainArray(rawRecords)) return refuse('records must be a plain array', 'records');
  const recordCount = safeLength(rawRecords);
  if (recordCount === null) return refuse('records could not be read', 'records');
  if (recordCount > ORIENTATION_RECORD_MAX) {
    // Refused rather than trimmed: the cap bounds work, not just output.
    return refuse('records exceed the ratified bound', 'records');
  }
  if (!hasOnlyIndexKeys(rawRecords, recordCount)) {
    return refuse('records must be a dense list of index keys only', 'records');
  }

  const parsed: ParsedRecord[] = [];
  for (let index = 0; index < recordCount; index += 1) {
    if (!safeHasOwn(rawRecords, index)) {
      return refuse('records must be dense', 'records');
    }
    const entryRead = safeGet(rawRecords, index);
    if (!entryRead.ok) return refuse('records could not be read', 'records');
    const outcome = parseRecord(entryRead.value, projectId, index);
    if (!isParsed(outcome)) return incomplete([outcome]);
    parsed.push(outcome);
  }

  // Deduplication is by stable identity + version + digest, exactly as ratified.
  // A differing version or digest is a DIFFERENT record, not a duplicate: those
  // are the fields that make two references to the same name disagree about
  // what they saw.
  const merged = new Map<string, OrientationRecord>();
  for (const record of parsed) {
    const key = `${record.recordId}\u0000${record.version}\u0000${record.digest}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        projectId,
        recordId: record.recordId,
        version: record.version,
        digest: record.digest,
        priority: record.priority,
        authorityClass: record.authorityClass,
        // Canonicalized on the FIRST-SEEN path too, not only on merge. A record
        // referenced once is the commonest shape there is, and leaving its
        // caller's ordering and duplicates intact would let the same logical
        // record compile to different bytes and a different digest purely
        // because of how its reasons happened to be listed.
        inclusionReasons: canonicalizeReasons(record.reasons),
      });
      continue;
    }
    // The same bytes cannot hold two authority classes. Silently keeping one
    // would let a structural hint be read as a decision (or the reverse), so
    // the disagreement is refused rather than resolved by arrival order.
    if (existing.authorityClass !== record.authorityClass) {
      return refuse('one record identity declares conflicting authority classes', 'records');
    }
    // A record that is mandatory under ANY reason stays mandatory. Taking the
    // more authoritative tier is the only safe direction: the opposite would
    // let an incidental optional reference demote a blocker into a tier the
    // budget is allowed to drop.
    const priority = priorityRank(record.priority) < priorityRank(existing.priority)
      ? record.priority
      : existing.priority;
    merged.set(key, {
      ...existing,
      priority,
      // The SAME canonicalization the first-seen path applied. One law: a
      // record's reason list is a function of the record, never of how many
      // references produced it or which order they arrived in.
      inclusionReasons: canonicalizeReasons([...existing.inclusionReasons, ...record.reasons]),
    });
  }

  const unique = [...merged.values()].sort(compareRecords);

  // An orientation without a P0 record has no position to orient from: no
  // project/task binding, no acceptance, no blocker, no stop condition. That is
  // an incomplete input, not a small one.
  if (!unique.some((record) => record.priority === 'P0')) {
    return refuse('orientation requires at least one mandatory P0 record', 'records');
  }

  // Graphify can NEVER satisfy mandatory P0. `graphify_hint` remains accepted at
  // other priorities; only pairing it with the P0 floor violates this contract.
  for (const record of unique) {
    if (record.priority === 'P0' && record.authorityClass === 'graphify_hint') {
      return refuse('mandatory P0 records cannot carry graphify_hint authority', 'records');
    }
  }

  // Optional tiers surrender from the least authoritative end, one whole tier
  // at a time in the ratified order, so the survivors are always an
  // authority-ordered prefix rather than an arbitrary subset.
  let selected = unique;
  const dropped: OrientationRecord[] = [];
  for (const priority of ORIENTATION_OPTIONAL_DROP_ORDER) {
    if (serializedBytes(selected) <= maxBytes) break;
    const kept: OrientationRecord[] = [];
    for (const record of selected) {
      if (record.priority === priority) dropped.push(record);
      else kept.push(record);
    }
    selected = kept;
  }

  const bytes = serializedBytes(selected);
  if (bytes > maxBytes) {
    // Every droppable tier is gone and the mandatory floor still does not fit.
    // The answer is the refusal alone: no body, no partial record list, no
    // digest, and no record identity in the message.
    return overflow([{
      field: 'records',
      message: 'mandatory context exceeds the byte bound; split the task or request a bounded continuation',
    }]);
  }

  const droppedOptionalPriorities = ORIENTATION_PRIORITIES
    .filter((priority) => dropped.some((record) => record.priority === priority));

  const identity = {
    projectId,
    purpose: purpose as OrientationPurpose,
    sourceStateDigest,
    compilerVersion: ORIENTATION_COMPILER_VERSION,
    rendererVersion: ORIENTATION_RENDERER_VERSION,
    limits: { maxBytes },
    records: selected,
  };

  return {
    ok: true,
    value: {
      contractVersion: ORIENTATION_COMPILER_CONTRACT,
      projectId: identity.projectId,
      purpose: identity.purpose,
      sourceStateDigest: identity.sourceStateDigest,
      compilerVersion: identity.compilerVersion,
      rendererVersion: identity.rendererVersion,
      limits: identity.limits,
      records: selected,
      digest: computeOrientationDigest(identity),
      bytes,
      consideredCount: parsed.length,
      uniqueCount: unique.length,
      selectedCount: selected.length,
      droppedOptionalCount: dropped.length,
      droppedOptionalPriorities,
    },
  };
}
