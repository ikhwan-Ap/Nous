/**
 * Mandatory orientation records — the P0 floor, built from exact attestations.
 *
 * A pure, synchronous, total function from a set of ALREADY-RESOLVED record
 * attestations to the `OrientationRecordInput` values the K5 compiler accepts.
 * It is the counterpart of the K4→K5 mapper: that module supplies P2 exact
 * knowledge and can never satisfy the compiler's mandatory floor, and this one
 * supplies the floor itself.
 *
 * WHAT IT IS
 *
 * A selection and an accounting over metadata. Every attestation arrives with
 * its project binding, identity, version, digest, and availability already
 * decided by whoever resolved it. This module can only preserve, classify,
 * exclude, count, or refuse. It can never improve a record's standing, and it
 * never resolves anything itself.
 *
 * WHAT IT IS NOT
 *
 * Not a resolver, not a cache, not a lane, not a renderer, and emphatically not
 * a capsule builder. It opens no database, reads no file, spawns no process,
 * calls no host, reads no clock, consults no environment, and computes no
 * digest. The deleted `task-capsule` builder is not restored here in any form.
 *
 * METADATA ONLY — WHAT A RECORD SAYS NEVER CROSSES
 *
 * There is no field on this contract for a task prompt, a role description, a
 * capability list, a source body, a filesystem path, an evidence body, or any
 * other free-form text. A record is an IDENTITY plus the facts needed to place
 * it on the ladder. What it SAYS stays behind that identity, and the host reads
 * current bytes through its own permissioned tools. This is why the source
 * guard in the suite asserts the absence of those field names rather than
 * trusting the shape to stay honest on its own: a prose field added here would
 * be a durable raw-data sink, which the workspace rules forbid outright.
 *
 * MANDATORY COVERAGE IS A CLAIM ABOUT COMPLETENESS, NOT ABOUT SIZE
 *
 * An orientation without an active task, at least one acceptance criterion, a
 * scope bound, and a stop condition does not describe a position a reader can
 * work from. When any of those is missing — or present but STALE or UNAVAILABLE
 * — the answer is `context_incomplete` and nothing else. A stale acceptance
 * criterion is not a smaller orientation; it is an orientation whose contract
 * cannot be trusted, and serving it would be the exact "never executes a
 * truncated contract" failure the ladder exists to prevent.
 *
 * Blockers and known conflicts are different. Their absence can be TRUTHFUL —
 * a project may genuinely have none — so a missing one is not a defect. When
 * one is present but degraded it is excluded and reported as a COUNT, never as
 * an identity: the reader learns that something is being withheld without the
 * withheld thing being named.
 *
 * NO RECORD IDENTITY EVER APPEARS IN A REFUSAL
 *
 * Refusal messages name a KIND at most. A refusal that quoted the record id or
 * digest of the stale attestation that caused it would leak exactly the
 * identity the availability check just declined to trust, and refusals travel
 * further than successes do.
 *
 * ONE BUDGET AUTHORITY
 *
 * This module performs NO byte budgeting and drops nothing for size. It emits
 * every current attestation it admits, and `compileOrientation` remains the
 * sole authority over the byte bound and the sole source of `context_overflow`.
 * The input count is bounded — a request past the bound is REFUSED as
 * `context_incomplete` rather than trimmed, because a cap on the output is a
 * summary but an unbounded scan of the input is unbounded work regardless of
 * how little it emits. That refusal is deliberately NOT `context_overflow`:
 * overflow is a statement about compiled bytes, and this module never measures
 * them.
 *
 * ACCOUNTING IS AN EXACT PARTITION
 *
 * `consideredCount = includedCount + excludedCount`, always. `degradedCount` is
 * a CLASSIFICATION of members already inside `excludedCount` — the ones dropped
 * for availability rather than for any other reason — so it is bounded by it
 * and is never added to it. Publishing it as a third bucket would double-count
 * every degraded source and make the totals disagree with the record list.
 */

import {
  ORIENTATION_RECORD_MAX,
  type OrientationAuthorityClass,
  type OrientationInclusionReason,
  type OrientationPriority,
  type OrientationRecordInput,
} from './orientation-compiler.js';
import { OVERVIEW_ITEM_MAX } from '../knowledge/knowledge-overview.js';

export const MANDATORY_ORIENTATION_CONTRACT = 'context_mandatory_orientation/v1' as const;

/** The exact accepted request surface. Any other own key fails closed. */
export const MANDATORY_ORIENTATION_INPUT_KEYS = [
  'projectId',
  'sourceStateDigest',
  'sources',
] as const;
export type MandatoryOrientationInputKey = (typeof MANDATORY_ORIENTATION_INPUT_KEYS)[number];

/**
 * The exact attestation surface.
 *
 * Every name is metadata. There is no field for what the record says, where it
 * lives, or who wrote it — see the module note above.
 */
export const MANDATORY_ORIENTATION_SOURCE_KEYS = [
  'kind',
  'projectId',
  'recordId',
  'version',
  'digest',
  'availability',
] as const;
export type MandatoryOrientationSourceKey = (typeof MANDATORY_ORIENTATION_SOURCE_KEYS)[number];

/**
 * The closed kind vocabulary.
 *
 * Declaration order is required-then-optional, and it is load-bearing for the
 * two derived lists below rather than cosmetic.
 */
export const MANDATORY_ORIENTATION_SOURCE_KINDS = [
  'active_task',
  'acceptance_criterion',
  'scope_bound',
  'stop_condition',
  'blocker',
  'known_conflict',
] as const;
export type MandatoryOrientationSourceKind = (typeof MANDATORY_ORIENTATION_SOURCE_KINDS)[number];

/**
 * Coverage that must be present AND current. Absence or degradation of any one
 * of these is `context_incomplete`.
 */
export const MANDATORY_ORIENTATION_REQUIRED_KINDS = [
  'active_task',
  'acceptance_criterion',
  'scope_bound',
  'stop_condition',
] as const;
export type MandatoryOrientationRequiredKind =
  (typeof MANDATORY_ORIENTATION_REQUIRED_KINDS)[number];

/** Kinds whose absence may be truthful. Degradation excludes; it never refuses. */
export const MANDATORY_ORIENTATION_OPTIONAL_KINDS = ['blocker', 'known_conflict'] as const;
export type MandatoryOrientationOptionalKind =
  (typeof MANDATORY_ORIENTATION_OPTIONAL_KINDS)[number];

/**
 * The closed availability vocabulary, as already decided by the resolver.
 *
 * `stale` and `unavailable` are kept DISTINCT on input even though this module
 * treats them identically, because collapsing them would discard a fact the
 * resolver established and would make the input contract lossy for any future
 * reader that needs the difference.
 */
export const MANDATORY_ORIENTATION_AVAILABILITY = ['current', 'stale', 'unavailable'] as const;
export type MandatoryOrientationAvailability =
  (typeof MANDATORY_ORIENTATION_AVAILABILITY)[number];

/**
 * The single refusal.
 *
 * `context_overflow` is deliberately absent: it is a statement about compiled
 * bytes, and this module never measures them. See "ONE BUDGET AUTHORITY".
 */
export const MANDATORY_ORIENTATION_FAILURE_CODES = ['context_incomplete'] as const;
export type MandatoryOrientationFailureCode =
  (typeof MANDATORY_ORIENTATION_FAILURE_CODES)[number];

/** Complete K4 exact-record capacity reserved for later P2 composition. */
export const MANDATORY_ORIENTATION_RESERVED_MAPPED_RECORDS = OVERVIEW_ITEM_MAX;

/**
 * Largest attestation list one request may carry.
 *
 * Provider reserves complete K4 mapper capacity inside compiler record ceiling.
 * This bounds count composition only; compiler still owns final count validation,
 * deduplication, byte budgeting, and every `context_overflow` refusal.
 */
export const MANDATORY_ORIENTATION_SOURCE_MAX =
  ORIENTATION_RECORD_MAX - MANDATORY_ORIENTATION_RESERVED_MAPPED_RECORDS;

export type MandatoryOrientationSource = {
  kind: MandatoryOrientationSourceKind;
  projectId: string;
  recordId: string;
  version: number;
  digest: string;
  availability: MandatoryOrientationAvailability;
};

export type MandatoryOrientationInput = {
  projectId: string;
  sourceStateDigest: string;
  sources: readonly MandatoryOrientationSource[];
};

export type MandatoryOrientationBuild = {
  /** Provider output is records only. The compiler owns everything downstream. */
  records: readonly OrientationRecordInput[];
  /** Attestations supplied. Equal to `includedCount + excludedCount`, always. */
  consideredCount: number;
  /** Attestations that became records. Equal to `records.length`. */
  includedCount: number;
  /** Attestations that did not. The complement of `includedCount`. */
  excludedCount: number;
  /**
   * How many of the EXCLUDED were excluded for availability. A subset of
   * `excludedCount`, never a third bucket, and never an identity.
   */
  degradedCount: number;
};

export type MandatoryOrientationError = { field?: string; message: string };

export type MandatoryOrientationResult =
  | { ok: true; value: MandatoryOrientationBuild }
  | {
    ok: false;
    code: MandatoryOrientationFailureCode;
    errors: readonly MandatoryOrientationError[];
  };

/** Lifecycle TEXT identity — the same regex the compiler applies. */
const PROJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SOURCE_STATE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** The compiler's own version ceiling, so an admitted record cannot fail there. */
const VERSION_MAX = 100_000;

const INPUT_KEY_SET = new Set<string>(MANDATORY_ORIENTATION_INPUT_KEYS);
const SOURCE_KEY_SET = new Set<string>(MANDATORY_ORIENTATION_SOURCE_KEYS);
const KIND_SET = new Set<string>(MANDATORY_ORIENTATION_SOURCE_KINDS);
const AVAILABILITY_SET = new Set<string>(MANDATORY_ORIENTATION_AVAILABILITY);
const REQUIRED_KIND_SET = new Set<string>(MANDATORY_ORIENTATION_REQUIRED_KINDS);

/**
 * The ladder position and authority class each kind occupies, plus the single
 * inclusion reason that matches it.
 *
 * Every reason here is an EXISTING member of the compiler's closed vocabulary;
 * this module mints none. The five lifecycle kinds sit at P0 `lifecycle_state`
 * because they are the position a reader orients FROM. A known conflict is not:
 * it is exact knowledge ABOUT the work, which the ladder places at P2
 * `normative_knowledge` alongside conflict and drift. Promoting it to P0 would
 * let a conflict record stand in for the task binding it merely comments on,
 * and the required-coverage check below is what makes that impossible in
 * practice — a P2 can never contribute to the mandatory floor.
 */
const KIND_MAPPING: Readonly<Record<MandatoryOrientationSourceKind, {
  priority: OrientationPriority;
  authorityClass: OrientationAuthorityClass;
  reason: OrientationInclusionReason;
}>> = {
  active_task: { priority: 'P0', authorityClass: 'lifecycle_state', reason: 'active_task' },
  acceptance_criterion: {
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    reason: 'acceptance_criterion',
  },
  scope_bound: { priority: 'P0', authorityClass: 'lifecycle_state', reason: 'scope_bound' },
  stop_condition: { priority: 'P0', authorityClass: 'lifecycle_state', reason: 'stop_condition' },
  blocker: { priority: 'P0', authorityClass: 'lifecycle_state', reason: 'blocker' },
  known_conflict: {
    priority: 'P2',
    authorityClass: 'normative_knowledge',
    reason: 'known_conflict',
  },
};

/**
 * TOTALITY UNDER HOSTILE PROXIES.
 *
 * The same posture the compiler core and the K4 mapper take, for the same
 * reason: the act of CHECKING an input is itself observable. A `Proxy` can trap
 * `getPrototypeOf`, `ownKeys`, `getOwnPropertyDescriptor`, and `get`, so a
 * guard can raise on input it was written to reject. Every trappable reflection
 * goes through a wrapper that fails CLOSED — a value whose own shape cannot be
 * observed is exactly a value that cannot be interpreted.
 */

/** Distinct from every real prototype, including the legitimate `null`. */
const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    return UNINSPECTABLE;
  }
}

function safeOwnKeys(value: object): PropertyKey[] | null {
  try {
    return Reflect.ownKeys(value);
  } catch {
    return null;
  }
}

function safeHasOwn(value: object, key: PropertyKey): boolean {
  try {
    return Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

/**
 * `Array.isArray`, guarded — it unwraps a proxy to inspect its target, and a
 * REVOKED proxy has no target left, so the check itself raises a `TypeError`.
 */
function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * An array's length, read exactly once and then used as a fixed loop bound.
 *
 * Reading it once both contains a throwing `get` trap and stops a lying trap
 * from reporting one length to the cap check and another to the loop.
 */
function safeLength(value: readonly unknown[]): number | null {
  const read = safeGet(value, 'length');
  if (!read.ok) return null;
  const length = read.value;
  return Number.isSafeInteger(length) && (length as number) >= 0 ? (length as number) : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}

/**
 * A dense list carrying only its canonical index keys.
 *
 * Holes are absent from `Object.keys`, so a sparse array fails here rather than
 * being read as `undefined` later, and an extra own enumerable property is
 * refused because it is data the validators would never inspect.
 */
function hasOnlyIndexKeys(value: readonly unknown[], length: number): boolean {
  const keys = safeOwnKeys(value);
  // `Reflect.ownKeys` includes the canonical non-enumerable `length` property.
  // Every other own key must be one dense string index; symbols and hidden
  // extras therefore fail closed instead of bypassing validation.
  if (keys === null || keys.length !== length + 1) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return keys[length] === 'length';
}

function isText(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/**
 * Every refusal from this module.
 *
 * The message is fixed prose chosen at the call site and the optional field
 * names a request key or a KIND — never a record id, digest, version, or index.
 */
function incomplete(message: string, field?: string): MandatoryOrientationResult {
  return {
    ok: false,
    code: 'context_incomplete',
    errors: [field === undefined ? { message } : { field, message }],
  };
}

/** One validated attestation, reduced to exactly what the decision needs. */
type ParsedSource = {
  kind: MandatoryOrientationSourceKind;
  recordId: string;
  version: number;
  digest: string;
  availability: MandatoryOrientationAvailability;
};

/**
 * Validate one attestation.
 *
 * Returns `null` for any malformed shape. The caller turns that into a refusal
 * that names neither the offending index nor any field of it: an index is a
 * positional identity, and a caller that learns "entry 3 was the stale one"
 * learns which record was withheld.
 */
function parseSource(raw: unknown, projectId: string): ParsedSource | null {
  if (!isPlainRecord(raw)) return null;

  const keys = safeOwnKeys(raw);
  if (keys === null) return null;
  for (const key of keys) {
    if (typeof key !== 'string' || !SOURCE_KEY_SET.has(key)) return null;
  }
  for (const key of MANDATORY_ORIENTATION_SOURCE_KEYS) {
    if (!safeHasOwn(raw, key)) return null;
  }

  const kindRead = safeGet(raw, 'kind');
  const projectIdRead = safeGet(raw, 'projectId');
  const recordIdRead = safeGet(raw, 'recordId');
  const versionRead = safeGet(raw, 'version');
  const digestRead = safeGet(raw, 'digest');
  const availabilityRead = safeGet(raw, 'availability');
  if (!kindRead.ok || !projectIdRead.ok || !recordIdRead.ok
    || !versionRead.ok || !digestRead.ok || !availabilityRead.ok) {
    return null;
  }

  const kind: unknown = kindRead.value;
  const sourceProjectId: unknown = projectIdRead.value;
  const recordId: unknown = recordIdRead.value;
  const version: unknown = versionRead.value;
  const digest: unknown = digestRead.value;
  const availability: unknown = availabilityRead.value;

  // Vocabulary membership is a Set lookup, never an object index: a plain index
  // would resolve `constructor` or `toString` to an inherited function and let
  // an off-vocabulary value pass as though it were a declared member.
  if (typeof kind !== 'string' || !KIND_SET.has(kind)) return null;
  if (typeof availability !== 'string' || !AVAILABILITY_SET.has(availability)) return null;
  if (!isText(sourceProjectId, PROJECT_ID_RE)) return null;
  // A record from another project is not this project's orientation. The caller
  // REFUSES on this rather than excluding it: dropping an identity for
  // availability is a different act from one that was never ours to build from.
  if (sourceProjectId !== projectId) return null;
  if (!isText(recordId, ID_RE)) return null;
  if (!isBoundedInteger(version, 1, VERSION_MAX)) return null;
  if (!isText(digest, DIGEST_RE)) return null;

  return {
    kind: kind as MandatoryOrientationSourceKind,
    recordId,
    version,
    digest,
    availability: availability as MandatoryOrientationAvailability,
  };
}

/**
 * The canonical total order: ladder position, then kind, then record id, then
 * version, then digest.
 *
 * Caller order is deliberately NOT a tiebreaker. A provider that reordered when
 * its caller reordered would hand the compiler a different list — and therefore
 * a different compiled digest — for an unchanged project state.
 */
function compareParsed(a: ParsedSource, b: ParsedSource): number {
  const kindRank = (kind: MandatoryOrientationSourceKind): number =>
    MANDATORY_ORIENTATION_SOURCE_KINDS.indexOf(kind);
  const byKind = kindRank(a.kind) - kindRank(b.kind);
  if (byKind !== 0) return byKind;
  if (a.recordId !== b.recordId) return a.recordId < b.recordId ? -1 : 1;
  if (a.version !== b.version) return a.version - b.version;
  return a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0;
}

/**
 * Build the mandatory orientation floor, or refuse.
 *
 * Pure, synchronous, and total: the same request always yields the same result,
 * and no request yields an exception. There is no partial success — a refusal
 * carries a code and errors, never a record list.
 */
export function buildMandatoryOrientationRecords(
  input: MandatoryOrientationInput,
): MandatoryOrientationResult {
  if (!isPlainRecord(input)) return incomplete('orientation request must be a plain object');

  const inputKeys = safeOwnKeys(input);
  if (inputKeys === null) return incomplete('orientation request keys could not be read');
  // Unknown keys fail closed rather than being ignored. An ignored key is a
  // caller believing it configured something it did not — and the fields a
  // caller would most plausibly try to add here are a byte budget or a prose
  // body, neither of which this module may honour.
  for (const key of inputKeys) {
    if (typeof key !== 'string' || !INPUT_KEY_SET.has(key)) {
      // Caller-controlled key text must not cross into refusal metadata.
      return incomplete('orientation request carries an unknown key', 'request');
    }
  }
  for (const key of MANDATORY_ORIENTATION_INPUT_KEYS) {
    if (!safeHasOwn(input, key)) {
      return incomplete('orientation request is missing a required key', key);
    }
  }

  const projectIdRead = safeGet(input, 'projectId');
  const sourceStateRead = safeGet(input, 'sourceStateDigest');
  const sourcesRead = safeGet(input, 'sources');
  if (!projectIdRead.ok || !sourceStateRead.ok || !sourcesRead.ok) {
    return incomplete('orientation request fields could not be read');
  }
  const projectId: unknown = projectIdRead.value;
  const sourceStateDigest: unknown = sourceStateRead.value;
  const rawSources: unknown = sourcesRead.value;

  if (!isText(projectId, PROJECT_ID_RE)) {
    return incomplete('projectId must be a lifecycle TEXT identity', 'projectId');
  }
  // Validated and never emitted. The compiler binds the compiled body to this
  // value; carrying it here would duplicate an identity this module does not own.
  if (!isText(sourceStateDigest, SOURCE_STATE_DIGEST_RE)) {
    return incomplete('sourceStateDigest must be sha256:<64 lowercase hex>', 'sourceStateDigest');
  }

  if (!isPlainArray(rawSources)) return incomplete('sources must be a plain array', 'sources');
  const sourceCount = safeLength(rawSources);
  if (sourceCount === null) return incomplete('sources could not be read', 'sources');
  // Refused rather than trimmed, and refused as INCOMPLETE rather than as an
  // overflow: the cap bounds work, and overflow is a claim about compiled bytes
  // that only the compiler is entitled to make.
  if (sourceCount > MANDATORY_ORIENTATION_SOURCE_MAX) {
    return incomplete('sources exceed the ratified bound', 'sources');
  }
  if (!hasOnlyIndexKeys(rawSources, sourceCount)) {
    return incomplete('sources must be a dense list of index keys only', 'sources');
  }

  const parsed: ParsedSource[] = [];
  for (let index = 0; index < sourceCount; index += 1) {
    if (!safeHasOwn(rawSources, index)) return incomplete('sources must be dense', 'sources');
    const entryRead = safeGet(rawSources, index);
    if (!entryRead.ok) return incomplete('sources could not be read', 'sources');
    const outcome = parseSource(entryRead.value, projectId);
    // The index is withheld deliberately — see `parseSource`.
    if (outcome === null) {
      return incomplete('a source does not satisfy the attestation contract', 'sources');
    }
    parsed.push(outcome);
  }

  // Every mandatory attestation must itself be current. A current sibling cannot
  // launder a stale one: the input claims both exact records belong to the floor,
  // and silently excluding either would execute a truncated contract. Neither
  // refusal names the record that caused it, so the message carries the kind and
  // nothing else.
  for (const kind of MANDATORY_ORIENTATION_REQUIRED_KINDS) {
    const candidates = parsed.filter((entry) => entry.kind === kind);
    const covered = candidates.length > 0
      && candidates.every((entry) => entry.availability === 'current');
    if (!covered) {
      return incomplete('mandatory orientation coverage is missing or not current', kind);
    }
  }

  // Optional kinds never gate. A degraded one is excluded and counted; an absent
  // one is simply absent, which may be the truth.
  const included: ParsedSource[] = [];
  let degradedCount = 0;
  for (const entry of parsed) {
    if (entry.availability === 'current') {
      included.push(entry);
      continue;
    }
    // Only optional kinds can reach here: every required kind was proven current
    // above, and a degraded required attestation alongside a current sibling is
    // still an excluded optional-shaped duplicate rather than a coverage gap.
    degradedCount += 1;
  }

  included.sort(compareParsed);

  const records: OrientationRecordInput[] = included.map((entry) => {
    const mapping = KIND_MAPPING[entry.kind];
    return {
      projectId,
      recordId: entry.recordId,
      version: entry.version,
      digest: entry.digest,
      priority: mapping.priority,
      authorityClass: mapping.authorityClass,
      inclusionReasons: [mapping.reason],
    };
  });

  // The partition, stated once. `excludedCount` is the complement of the
  // included set, and `degradedCount` classifies members already inside it.
  const includedCount = records.length;
  const excludedCount = parsed.length - includedCount;

  return {
    ok: true,
    value: {
      records,
      consideredCount: parsed.length,
      includedCount,
      excludedCount,
      degradedCount,
    },
  };
}
