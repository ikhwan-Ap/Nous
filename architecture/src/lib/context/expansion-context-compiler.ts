/**
 * Pure frozen expansion-context compiler.
 *
 * `NOUS_CONTEXT_AND_CACHE_SPEC.md` §1 line 24 defines `expansion` as "an
 * on-demand capped same-project/same-task neighborhood for one explicit
 * record/relation/reason when the initial capsule is insufficient", and line 47
 * requires "active project/task/capsule generation, exact source
 * record/relation, reason, bounded depth/count/bytes, and current source-state
 * digest. It returns continuation explicitly at limits. It cannot request an
 * unrestricted project dump or broaden write/permission scope."
 *
 * THE ANTI-DUMP GUARANTEE
 *
 * Exactly one anchor. One source record identity, one relation, one closed
 * reason. An anchorless expansion is a project dump wearing a different name,
 * so a missing, plural, or wildcard anchor is refused rather than defaulted.
 *
 * CONTAINMENT IS TWO INDEPENDENT ASSERTIONS
 *
 * Every neighbour must match the requesting project AND the requesting task.
 * A same-project/other-task record would pass a project-only check, so both are
 * asserted separately and a violation REFUSES rather than filtering silently:
 * silent filtering would let a caller believe a foreign record was never there.
 *
 * TRUNCATION IS VISIBLE OR IT IS A LIE
 *
 * A short neighbourhood that does not announce its own shortness reads as a
 * complete one. Every bound that bites is named in `truncationReasons`, counted
 * in `remainingCount`, and resumable through an exact-identity `continuation`.
 *
 * WHAT THIS MODULE IS NOT
 *
 * - No resolver, caller, cache, persistence, traversal, or graph walk. The
 *   caller supplies already-resolved candidates; this compiler validates,
 *   bounds, orders, and binds them to a digest.
 * - No I/O, clock, env, network, randomness, tokenizer, model, or provider.
 * - No write scope, permission, approval, or authority grant. Expansion
 *   narrows; it never widens.
 */

import { createHash } from 'node:crypto';
import {
  TASK_AUTHORITY_CLASSES,
  TASK_INCLUSION_REASONS,
  TASK_PRIORITIES,
  TASK_STATES,
  type TaskAuthorityClass,
  type TaskInclusionReason,
  type TaskPriority,
  type TaskState,
} from './task-context-limits.js';
import {
  EXPANSION_CANDIDATE_MAX,
  EXPANSION_DEFAULT_MAX_BYTES,
  EXPANSION_DEFAULT_MAX_CHARS,
  EXPANSION_DEPTH_MAX,
  EXPANSION_DEPTH_MIN,
  EXPANSION_MAX_BYTES_CEILING,
  EXPANSION_MAX_CHARS_CEILING,
  EXPANSION_MIN_MAX_BYTES,
  EXPANSION_MIN_MAX_CHARS,
  EXPANSION_NEIGHBOR_KEYS,
  EXPANSION_NEIGHBOR_MAX,
  EXPANSION_REASON_MAX,
  EXPANSION_RELATIONS,
  EXPANSION_REQUEST_REASONS,
  canonicalExpansionNeighborBytes,
  canonicalExpansionNeighborChars,
  estimateExpansionTokenCeiling,
  type ExpansionNeighborInput,
  type ExpansionRelation,
  type ExpansionRequestReason,
  type ExpansionTruncationReason,
} from './expansion-context-limits.js';

export const EXPANSION_CONTEXT_COMPILER_CONTRACT = 'context_expansion/v1' as const;
export const EXPANSION_CONTEXT_PURPOSE = 'expansion' as const;
export const EXPANSION_CONTEXT_COMPILER_VERSION = '1' as const;
export const EXPANSION_CONTEXT_RENDERER_VERSION = '1' as const;

/**
 * Failure codes. `context_stale` is expansion-specific: a generation or
 * source-state mismatch is not a malformed request, it is a request about a
 * world that has already moved on.
 */
export const EXPANSION_CONTEXT_FAILURE_CODES = Object.freeze([
  'context_incomplete',
  'context_stale',
  'context_overflow',
] as const);
export type ExpansionContextFailureCode = (typeof EXPANSION_CONTEXT_FAILURE_CODES)[number];

export const EXPANSION_CONTEXT_INPUT_KEYS = Object.freeze([
  'projectId',
  'taskId',
  'capsuleId',
  'bindingGeneration',
  'capsuleGeneration',
  'sourceStateDigest',
  'anchor',
  'candidates',
  'limits',
] as const);

export const EXPANSION_CONTEXT_ANCHOR_KEYS = Object.freeze([
  'recordId',
  'version',
  'digest',
  'relation',
  'reason',
  'capsuleGeneration',
  'sourceStateDigest',
] as const);

export const EXPANSION_CONTEXT_LIMIT_KEYS = Object.freeze([
  'maxDepth',
  'maxNeighbors',
  'maxBytes',
  'maxChars',
] as const);

export type ExpansionContextLimits = {
  maxDepth: number;
  maxNeighbors: number;
  maxBytes: number;
  maxChars: number;
};

export type ExpansionAnchor = {
  recordId: string;
  version: number;
  digest: string;
  relation: ExpansionRelation;
  reason: ExpansionRequestReason;
  capsuleGeneration: number;
  sourceStateDigest: string;
};

export type ExpansionContinuation = {
  afterRecordId: string;
  afterVersion: number;
  afterDigest: string;
  remainingCount: number;
};

export type CompiledExpansionContext = {
  contractVersion: typeof EXPANSION_CONTEXT_COMPILER_CONTRACT;
  purpose: typeof EXPANSION_CONTEXT_PURPOSE;
  projectId: string;
  taskId: string;
  capsuleId: string;
  bindingGeneration: number;
  capsuleGeneration: number;
  sourceStateDigest: string;
  compilerVersion: typeof EXPANSION_CONTEXT_COMPILER_VERSION;
  rendererVersion: typeof EXPANSION_CONTEXT_RENDERER_VERSION;
  anchor: ExpansionAnchor;
  limits: ExpansionContextLimits;
  neighbors: readonly ExpansionNeighborInput[];
  expansionDigest: string;
  bytes: number;
  chars: number;
  tokenCeiling: number;
  consideredCount: number;
  availableCount: number;
  selectedCount: number;
  remainingCount: number;
  truncated: boolean;
  truncationReasons: readonly ExpansionTruncationReason[];
  continuation: ExpansionContinuation | null;
};

export type ExpansionContextCompileError = { field?: string; message: string };
export type ExpansionContextCompileResult =
  | { ok: true; value: CompiledExpansionContext }
  | {
    ok: false;
    code: ExpansionContextFailureCode;
    errors: readonly ExpansionContextCompileError[];
  };

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const SOURCE_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const VERSION_MAX = 100_000;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

const INPUT_KEYS = new Set<string>(EXPANSION_CONTEXT_INPUT_KEYS);
const ANCHOR_KEYS = new Set<string>(EXPANSION_CONTEXT_ANCHOR_KEYS);
const LIMIT_KEYS = new Set<string>(EXPANSION_CONTEXT_LIMIT_KEYS);
const NEIGHBOR_KEYS = new Set<string>(EXPANSION_NEIGHBOR_KEYS);
const RELATIONS = new Set<string>(EXPANSION_RELATIONS);
const REQUEST_REASONS = new Set<string>(EXPANSION_REQUEST_REASONS);
const PRIORITIES = new Set<string>(TASK_PRIORITIES);
const AUTHORITIES = new Set<string>(TASK_AUTHORITY_CLASSES);
const REASONS = new Set<string>(TASK_INCLUSION_REASONS);
const STATES = new Set<string>(TASK_STATES);

// ---------------------------------------------------------------------------
// Hostile-input primitives. A caller may hand us a Proxy whose traps throw, a
// prototype-polluted object, or a sparse array. None of that may produce a
// throw or a partial success.
// ---------------------------------------------------------------------------

const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try { return Object.getPrototypeOf(value); } catch { return UNINSPECTABLE; }
}
function safeOwnKeys(value: object): PropertyKey[] | null {
  try { return Reflect.ownKeys(value); } catch { return null; }
}
function safeHasOwn(value: object, key: PropertyKey): boolean {
  try { return Object.hasOwn(value, key); } catch { return false; }
}
function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] }; }
  catch { return { ok: false }; }
}
function safeIsArray(value: unknown): value is unknown[] {
  try { return Array.isArray(value); } catch { return false; }
}
function safeLength(value: readonly unknown[]): number | null {
  const result = safeGet(value, 'length');
  if (!result.ok || !Number.isSafeInteger(result.value) || Number(result.value) < 0) return null;
  return Number(result.value);
}
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}
/** Rejects sparse and index-decorated arrays: exactly 0..n-1 plus `length`. */
function hasOnlyIndexKeys(value: readonly unknown[], length: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== length + 1) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return keys[length] === 'length';
}
function keysExactly(value: object, allowed: ReadonlySet<string>, count: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== count) return false;
  return keys.every((key) => typeof key === 'string' && allowed.has(key));
}
function isText(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}
function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

// ---------------------------------------------------------------------------
// Failure constructors. Messages are fixed strings and never interpolate a
// caller value: an error message is an easy place to echo untrusted content
// back into a log or a prompt.
// ---------------------------------------------------------------------------

function fail(
  code: ExpansionContextFailureCode,
  message: string,
  field?: string,
): ExpansionContextCompileResult {
  return {
    ok: false,
    code,
    errors: [field === undefined ? { message } : { field, message }],
  };
}
function incomplete(message: string, field?: string): ExpansionContextCompileResult {
  return fail('context_incomplete', message, field);
}
function stale(message: string, field?: string): ExpansionContextCompileResult {
  return fail('context_stale', message, field);
}

// ---------------------------------------------------------------------------
// Canonical ordering. Nearest first, then authority, then stable identity.
// ---------------------------------------------------------------------------

function canonicalReasons(reasons: readonly TaskInclusionReason[]): TaskInclusionReason[] {
  const present = new Set(reasons);
  return TASK_INCLUSION_REASONS.filter((reason) => present.has(reason));
}
function priorityRank(priority: TaskPriority): number {
  return TASK_PRIORITIES.indexOf(priority);
}
function authorityRank(authority: TaskAuthorityClass): number {
  return TASK_AUTHORITY_CLASSES.indexOf(authority);
}
function compareNeighbors(left: ExpansionNeighborInput, right: ExpansionNeighborInput): number {
  // Depth first: an expansion answers "what is nearest to my anchor".
  if (left.depth !== right.depth) return left.depth - right.depth;
  const byPriority = priorityRank(left.priority) - priorityRank(right.priority);
  if (byPriority !== 0) return byPriority;
  const byAuthority = authorityRank(left.authorityClass) - authorityRank(right.authorityClass);
  if (byAuthority !== 0) return byAuthority;
  if (left.recordId !== right.recordId) return left.recordId < right.recordId ? -1 : 1;
  if (left.version !== right.version) return left.version - right.version;
  return left.digest < right.digest ? -1 : left.digest > right.digest ? 1 : 0;
}

function parseInclusionReasons(value: unknown): TaskInclusionReason[] | null {
  if (!isPlainArray(value)) return null;
  const count = safeLength(value);
  if (count === null || count < 1 || count > EXPANSION_REASON_MAX
    || !hasOnlyIndexKeys(value, count)) return null;
  const parsed: TaskInclusionReason[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!safeHasOwn(value, index)) return null;
    const read = safeGet(value, index);
    if (!read.ok || typeof read.value !== 'string' || !REASONS.has(read.value)) return null;
    parsed.push(read.value as TaskInclusionReason);
  }
  return canonicalReasons(parsed);
}

/**
 * Parse one candidate neighbour.
 *
 * Containment is checked here against BOTH the requesting project and the
 * requesting task, and a mismatch returns null so the caller refuses the whole
 * request rather than quietly dropping the record.
 */
function parseNeighbor(
  raw: unknown,
  projectId: string,
  taskId: string,
  maxDepth: number,
): ExpansionNeighborInput | null {
  if (!isPlainRecord(raw)) return null;
  const keys = safeOwnKeys(raw);
  if (keys === null
    || keys.some((key) => typeof key !== 'string' || !NEIGHBOR_KEYS.has(key))) return null;
  const requiredKeys = EXPANSION_NEIGHBOR_KEYS.filter((key) => key !== 'maySupportPass');
  if (keys.length !== requiredKeys.length
    && keys.length !== EXPANSION_NEIGHBOR_KEYS.length) return null;
  for (const key of requiredKeys) {
    if (!safeHasOwn(raw, key)) return null;
  }

  const project = safeGet(raw, 'projectId');
  const task = safeGet(raw, 'taskId');
  const id = safeGet(raw, 'recordId');
  const version = safeGet(raw, 'version');
  const digest = safeGet(raw, 'digest');
  const relation = safeGet(raw, 'relation');
  const depth = safeGet(raw, 'depth');
  const priority = safeGet(raw, 'priority');
  const authority = safeGet(raw, 'authorityClass');
  const reasons = safeGet(raw, 'inclusionReasons');
  const state = safeGet(raw, 'state');
  const maySupportPass = safeHasOwn(raw, 'maySupportPass')
    ? safeGet(raw, 'maySupportPass')
    : { ok: true as const, value: undefined };
  if (!project.ok || !task.ok || !id.ok || !version.ok || !digest.ok || !relation.ok
    || !depth.ok || !priority.ok || !authority.ok || !reasons.ok || !state.ok
    || !maySupportPass.ok) return null;

  // Containment assertion one: same project.
  if (!isText(project.value, ID_RE) || project.value !== projectId) return null;
  // Containment assertion two: same task. Deliberately independent of the
  // project check above — passing one is not passing the other.
  if (!isText(task.value, ID_RE) || task.value !== taskId) return null;

  if (!isText(id.value, ID_RE)) return null;
  if (!isBoundedInteger(version.value, 1, VERSION_MAX)) return null;
  if (!isText(digest.value, DIGEST_RE)) return null;
  if (typeof relation.value !== 'string' || !RELATIONS.has(relation.value)) return null;
  if (!isBoundedInteger(depth.value, EXPANSION_DEPTH_MIN, maxDepth)) return null;
  if (typeof priority.value !== 'string' || !PRIORITIES.has(priority.value)) return null;
  if (typeof authority.value !== 'string' || !AUTHORITIES.has(authority.value)) return null;
  if (typeof state.value !== 'string' || !STATES.has(state.value)) return null;
  const parsedReasons = parseInclusionReasons(reasons.value);
  if (!parsedReasons) return null;

  const neighborPriority = priority.value as TaskPriority;
  const neighborAuthority = authority.value as TaskAuthorityClass;
  const passValue = maySupportPass.value;
  if (passValue !== undefined && typeof passValue !== 'boolean') return null;
  // Graphify hints are structural and explicitly never PASS support. Any other
  // class asserting maySupportPass at all is a widening attempt.
  if (neighborAuthority === 'graphify_hint') {
    if (neighborPriority !== 'P5' || passValue !== false) return null;
  } else if (passValue !== undefined) {
    return null;
  }

  return {
    projectId,
    taskId,
    recordId: id.value,
    version: version.value,
    digest: digest.value,
    relation: relation.value as ExpansionRelation,
    depth: depth.value,
    priority: neighborPriority,
    authorityClass: neighborAuthority,
    inclusionReasons: parsedReasons,
    state: state.value as TaskState,
    ...(passValue === undefined ? {} : { maySupportPass: passValue }),
  };
}

/**
 * Deduplicate by exact identity, retaining all inclusion reasons.
 *
 * The merge draws one line, and it is the difference between a CONTRADICTION
 * and two compatible observations.
 *
 * REFUSED — contradictory claims. `authorityClass`, `state`, `relation`,
 * `maySupportPass`, and `priority` are single-valued facts about a record. Two
 * different values for one identity cannot both be true, so picking a winner
 * would invent a record neither caller claim supports. `priority` belongs in
 * this list specifically because promoting it is not a tie-break but an
 * authority grant: a P6 "related context" claim merged with a P0 "acceptance
 * criterion" claim would yield a P0 acceptance-criterion record, and since
 * priority is the primary sort key after depth in `compareNeighbors`, that
 * invented authority would also buy survival past `maxNeighbors`. Expansion
 * narrows; a merge path that can raise a record's authority widens.
 *
 * RECONCILED — compatible observations. `depth` and `inclusionReasons` are the
 * two fields where differing values are BOTH true rather than in conflict. One
 * record can genuinely sit on several paths from one anchor, so the nearest
 * observed depth is reconciled in (never report a record as further away than
 * it actually is), and reasons accumulate because a record included for two
 * reasons was included for two reasons. Neither reconciliation can raise a
 * record's authority.
 *
 * Reconciled depth CAN change position past a bound. `compareNeighbors` orders
 * depth before priority, so collapsing a duplicate to its nearest claim moves
 * that neighbour up the list — far enough that a merged P6 can displace a P0
 * past `maxNeighbors`. That is safe for a narrower reason than "it only moves
 * nearer": the merged result is byte-identical to the result of a caller
 * submitting one candidate per identity at the minimum depth it claimed, so
 * merging grants no outcome the caller could not have requested directly. It
 * also cannot launder a neighbour past `maxDepth`, because the merged depth is
 * always a depth the caller actually claimed and every claim is bounded.
 */
function mergeNeighbors(
  neighbors: readonly ExpansionNeighborInput[],
): ExpansionNeighborInput[] | null {
  const merged = new Map<string, ExpansionNeighborInput>();
  for (const neighbor of neighbors) {
    const key = `${neighbor.recordId}\0${neighbor.version}\0${neighbor.digest}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, neighbor);
      continue;
    }
    if (existing.authorityClass !== neighbor.authorityClass
      || existing.state !== neighbor.state
      || existing.relation !== neighbor.relation
      || existing.maySupportPass !== neighbor.maySupportPass
      // Refused, never promoted: a merge may not grant authority.
      || existing.priority !== neighbor.priority) return null;
    merged.set(key, {
      ...existing,
      // Nearest observed depth wins: never report a record as further away
      // from the anchor than it actually is.
      depth: Math.min(existing.depth, neighbor.depth),
      inclusionReasons: canonicalReasons([
        ...existing.inclusionReasons,
        ...neighbor.inclusionReasons,
      ]),
    });
  }
  return [...merged.values()].sort(compareNeighbors);
}

function digestFor(input: {
  projectId: string;
  taskId: string;
  capsuleId: string;
  bindingGeneration: number;
  capsuleGeneration: number;
  sourceStateDigest: string;
  anchor: ExpansionAnchor;
  limits: ExpansionContextLimits;
  neighbors: readonly ExpansionNeighborInput[];
  truncated: boolean;
  truncationReasons: readonly ExpansionTruncationReason[];
  remainingCount: number;
}): string {
  const canonical = JSON.stringify([
    EXPANSION_CONTEXT_COMPILER_CONTRACT,
    EXPANSION_CONTEXT_PURPOSE,
    input.projectId,
    input.taskId,
    input.capsuleId,
    input.bindingGeneration,
    input.capsuleGeneration,
    input.sourceStateDigest,
    EXPANSION_CONTEXT_COMPILER_VERSION,
    EXPANSION_CONTEXT_RENDERER_VERSION,
    EXPANSION_CONTEXT_ANCHOR_KEYS.map((key) => input.anchor[key]),
    EXPANSION_CONTEXT_LIMIT_KEYS.map((key) => input.limits[key]),
    input.neighbors.map((neighbor) => EXPANSION_NEIGHBOR_KEYS.map((key) =>
      key === 'inclusionReasons' ? [...neighbor.inclusionReasons] : neighbor[key])),
    // Continuation state is part of the identity: a truncated neighbourhood is
    // a different answer from a complete one with the same visible records.
    input.truncated,
    [...input.truncationReasons],
    input.remainingCount,
    // DELIBERATELY NOT DIGESTED: `consideredCount` and `availableCount`.
    //
    // The digest binds the ANSWER, not the search that produced it. Those two
    // fields describe the caller's input pile — how many candidates were
    // offered, how many survived dedup — and two requests that offer different
    // piles but yield the same neighbours, bounds, and continuation state have
    // genuinely produced the same answer and SHOULD share a cache key. Binding
    // them would fragment the cache on a distinction with no effect on content.
    //
    // This is safe only because they are reporting fields, never authority: no
    // consumer may decide anything from them that the digested fields do not
    // already justify. `remainingCount` — the one count a caller acts on, since
    // it says whether to resume — is digested above.
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function parseAnchor(
  raw: unknown,
  capsuleGeneration: number,
  sourceStateDigest: string,
): { ok: true; value: ExpansionAnchor } | { ok: false; result: ExpansionContextCompileResult } {
  // Exactly one anchor object. Not an array, not null, not absent.
  if (!isPlainRecord(raw)) {
    return { ok: false, result: incomplete('expansion requires exactly one anchor object', 'anchor') };
  }
  if (!keysExactly(raw, ANCHOR_KEYS, EXPANSION_CONTEXT_ANCHOR_KEYS.length)) {
    return {
      ok: false,
      result: incomplete('anchor must carry exactly the closed anchor key set', 'anchor'),
    };
  }
  const id = safeGet(raw, 'recordId');
  const version = safeGet(raw, 'version');
  const digest = safeGet(raw, 'digest');
  const relation = safeGet(raw, 'relation');
  const reason = safeGet(raw, 'reason');
  const generation = safeGet(raw, 'capsuleGeneration');
  const source = safeGet(raw, 'sourceStateDigest');
  if (!id.ok || !version.ok || !digest.ok || !relation.ok || !reason.ok
    || !generation.ok || !source.ok) {
    return { ok: false, result: incomplete('anchor fields could not be read', 'anchor') };
  }
  // ID_RE admits no `*`, `%`, or empty string, so a wildcard anchor cannot
  // spell itself here. This is the anti-dump line.
  if (!isText(id.value, ID_RE)) {
    return { ok: false, result: incomplete('anchor requires one exact source record identity', 'anchor.recordId') };
  }
  if (!isBoundedInteger(version.value, 1, VERSION_MAX)) {
    return { ok: false, result: incomplete('anchor record version is invalid', 'anchor.version') };
  }
  if (!isText(digest.value, DIGEST_RE)) {
    return { ok: false, result: incomplete('anchor record digest is invalid', 'anchor.digest') };
  }
  if (typeof relation.value !== 'string' || !RELATIONS.has(relation.value)) {
    return { ok: false, result: incomplete('anchor requires one closed relation', 'anchor.relation') };
  }
  if (typeof reason.value !== 'string' || !REQUEST_REASONS.has(reason.value)) {
    return { ok: false, result: incomplete('anchor requires one closed expansion reason', 'anchor.reason') };
  }
  if (!isBoundedInteger(generation.value, 1, POSTGRES_INTEGER_MAX)) {
    return { ok: false, result: incomplete('anchor capsule generation is outside the durable range', 'anchor.capsuleGeneration') };
  }
  if (!isText(source.value, SOURCE_DIGEST_RE)) {
    return { ok: false, result: incomplete('anchor source-state digest is invalid', 'anchor.sourceStateDigest') };
  }
  // Generation binding: the anchor was resolved under the generation the
  // request claims to be operating in, or the world has moved on.
  if (generation.value !== capsuleGeneration) {
    return { ok: false, result: stale('anchor capsule generation does not match the request', 'anchor.capsuleGeneration') };
  }
  // Source-state binding: refuse rather than return possibly-stale neighbours.
  if (source.value !== sourceStateDigest) {
    return { ok: false, result: stale('anchor source-state digest does not match the request', 'anchor.sourceStateDigest') };
  }
  return {
    ok: true,
    value: {
      recordId: id.value,
      version: version.value,
      digest: digest.value,
      relation: relation.value as ExpansionRelation,
      reason: reason.value as ExpansionRequestReason,
      capsuleGeneration: generation.value,
      sourceStateDigest: source.value,
    },
  };
}

/**
 * Compile one capped same-project/same-task expansion neighbourhood.
 *
 * Total: every input, however hostile, produces either a success value or a
 * fail-closed error result. It never throws and never partially succeeds.
 */
export function compileExpansionContext(input: unknown): ExpansionContextCompileResult {
  if (!isPlainRecord(input)) return incomplete('expansion request must be a plain object');
  const inputKeys = safeOwnKeys(input);
  if (inputKeys === null) return incomplete('expansion request keys could not be read');
  for (const key of inputKeys) {
    if (typeof key !== 'string' || !INPUT_KEYS.has(key)) {
      // Refuses `anchors` and any other plural/unknown surface outright.
      return incomplete('expansion request carries an unknown key', 'request');
    }
  }
  const required = EXPANSION_CONTEXT_INPUT_KEYS.filter((key) => key !== 'limits');
  for (const key of required) {
    if (!safeHasOwn(input, key)) {
      return incomplete('expansion request is missing a required key', key);
    }
  }

  const project = safeGet(input, 'projectId');
  const task = safeGet(input, 'taskId');
  const capsule = safeGet(input, 'capsuleId');
  const binding = safeGet(input, 'bindingGeneration');
  const generation = safeGet(input, 'capsuleGeneration');
  const source = safeGet(input, 'sourceStateDigest');
  const anchorRead = safeGet(input, 'anchor');
  const candidatesRead = safeGet(input, 'candidates');
  const hasLimits = safeHasOwn(input, 'limits');
  const limitsRead = hasLimits ? safeGet(input, 'limits') : { ok: true as const, value: undefined };
  if (!project.ok || !task.ok || !capsule.ok || !binding.ok || !generation.ok
    || !source.ok || !anchorRead.ok || !candidatesRead.ok || !limitsRead.ok) {
    return incomplete('expansion request fields could not be read');
  }

  if (!isText(project.value, ID_RE)) return incomplete('project identity is invalid', 'projectId');
  if (!isText(task.value, ID_RE)) return incomplete('task identity is invalid', 'taskId');
  if (!isText(capsule.value, ID_RE)) return incomplete('capsule identity is invalid', 'capsuleId');
  if (!isBoundedInteger(binding.value, 1, POSTGRES_INTEGER_MAX)) {
    return incomplete('binding generation is outside the durable range', 'bindingGeneration');
  }
  if (!isBoundedInteger(generation.value, 1, POSTGRES_INTEGER_MAX)) {
    return incomplete('capsule generation is outside the durable range', 'capsuleGeneration');
  }
  if (!isText(source.value, SOURCE_DIGEST_RE)) {
    return incomplete('source-state digest is invalid', 'sourceStateDigest');
  }

  const anchor = parseAnchor(anchorRead.value, generation.value, source.value);
  if (!anchor.ok) return anchor.result;

  let limits: ExpansionContextLimits = {
    maxDepth: EXPANSION_DEPTH_MAX,
    maxNeighbors: EXPANSION_NEIGHBOR_MAX,
    maxBytes: EXPANSION_DEFAULT_MAX_BYTES,
    maxChars: EXPANSION_DEFAULT_MAX_CHARS,
  };
  if (limitsRead.value !== undefined) {
    const candidate = limitsRead.value;
    if (!isPlainRecord(candidate)
      || !keysExactly(candidate, LIMIT_KEYS, EXPANSION_CONTEXT_LIMIT_KEYS.length)) {
      return incomplete('limits must carry exactly the closed limit key set', 'limits');
    }
    const depth = safeGet(candidate, 'maxDepth');
    const neighbors = safeGet(candidate, 'maxNeighbors');
    const bytes = safeGet(candidate, 'maxBytes');
    const chars = safeGet(candidate, 'maxChars');
    if (!depth.ok || !neighbors.ok || !bytes.ok || !chars.ok
      || !isBoundedInteger(depth.value, EXPANSION_DEPTH_MIN, EXPANSION_DEPTH_MAX)
      // At least 1. A zero-capacity expansion could only ever answer
      // "truncated, with nothing to resume after", which is not an answer.
      || !isBoundedInteger(neighbors.value, 1, EXPANSION_NEIGHBOR_MAX)
      || !isBoundedInteger(bytes.value, EXPANSION_MIN_MAX_BYTES, EXPANSION_MAX_BYTES_CEILING)
      || !isBoundedInteger(chars.value, EXPANSION_MIN_MAX_CHARS, EXPANSION_MAX_CHARS_CEILING)) {
      return incomplete('limits are outside the frozen expansion profile', 'limits');
    }
    limits = {
      maxDepth: depth.value,
      maxNeighbors: neighbors.value,
      maxBytes: bytes.value,
      maxChars: chars.value,
    };
  }

  const rawCandidates = candidatesRead.value;
  if (!isPlainArray(rawCandidates)) {
    return incomplete('candidates must be a plain array', 'candidates');
  }
  const consideredCount = safeLength(rawCandidates);
  if (consideredCount === null || consideredCount > EXPANSION_CANDIDATE_MAX
    || !hasOnlyIndexKeys(rawCandidates, consideredCount)) {
    return incomplete('candidates exceed or violate the frozen input bound', 'candidates');
  }

  const parsed: ExpansionNeighborInput[] = [];
  for (let index = 0; index < consideredCount; index += 1) {
    if (!safeHasOwn(rawCandidates, index)) return incomplete('candidates must be dense', 'candidates');
    const read = safeGet(rawCandidates, index);
    if (!read.ok) return incomplete('candidates could not be read', 'candidates');
    const neighbor = parseNeighbor(read.value, project.value, task.value, limits.maxDepth);
    // Refusal, not a silent filter: a foreign or malformed neighbour must not
    // vanish into a shorter list the caller reads as complete.
    if (!neighbor) {
      return incomplete('a candidate violates the expansion containment or metadata contract', 'candidates');
    }
    // The anchor is the question, never part of the answer.
    if (neighbor.recordId === anchor.value.recordId
      && neighbor.version === anchor.value.version
      && neighbor.digest === anchor.value.digest) {
      return incomplete('the anchor record cannot also be its own neighbour', 'candidates');
    }
    // Containment assertion three: the anchored relation. Line 24 grants ONE
    // explicit record/relation/reason, so the named relation bounds the answer
    // exactly as the named project and task do. Admitting other edges would let
    // one request return the whole typed neighbourhood of the anchor — the
    // project dump line 47 forbids, reached one relation at a time. Refusal
    // rather than filtering, for the same reason containment refuses.
    if (neighbor.relation !== anchor.value.relation) {
      return incomplete('a candidate does not lie on the anchored relation', 'candidates');
    }
    parsed.push(neighbor);
  }

  const available = mergeNeighbors(parsed);
  if (!available) {
    return incomplete('one neighbour identity carries conflicting metadata', 'candidates');
  }

  // Bound independently: count first, then bytes and characters as separate
  // hard limits so multibyte metadata is charged honestly.
  const truncationReasons: ExpansionTruncationReason[] = [];
  let selected = available;
  if (selected.length > limits.maxNeighbors) {
    selected = selected.slice(0, limits.maxNeighbors);
    truncationReasons.push('neighbor_count_bound');
  }
  let byteBound = false;
  let charBound = false;
  while (selected.length > 0) {
    const overBytes = canonicalExpansionNeighborBytes(selected) > limits.maxBytes;
    const overChars = canonicalExpansionNeighborChars(selected) > limits.maxChars;
    if (!overBytes && !overChars) break;
    if (overBytes) byteBound = true;
    if (overChars) charBound = true;
    selected = selected.slice(0, selected.length - 1);
  }
  if (byteBound) truncationReasons.push('byte_bound');
  if (charBound) truncationReasons.push('char_bound');

  const remainingCount = available.length - selected.length;
  const truncated = remainingCount > 0;
  const last = selected.length > 0 ? selected[selected.length - 1] : null;

  // Invariant: truncated implies resumable. The frozen 2,048-byte floor exceeds
  // the 1,044-byte worst ADMISSIBLE single neighbour (measured by enumerating
  // every admissible field combination; the maximum is a graphify_hint carrying
  // maySupportPass:false), and the smallest legal maxNeighbors is 1, so at
  // least one neighbour always fits and this branch is unreachable today. It is
  // kept because the alternative to an explicit refusal is a result that reports
  // "there is more" while offering no way to reach it — a silent dead end if the
  // profile is ever retuned.
  if (truncated && last === null) {
    return fail(
      'context_overflow',
      'no neighbour fits the requested bounds, so no continuation can be offered',
      'limits',
    );
  }

  // Continuation is an exact identity cursor, so a follow-up request resumes
  // deterministically instead of guessing a numeric offset into a list that
  // may have been reordered.
  const continuation: ExpansionContinuation | null = truncated && last !== null
    ? Object.freeze({
      afterRecordId: last.recordId,
      afterVersion: last.version,
      afterDigest: last.digest,
      remainingCount,
    })
    : null;

  const bytes = canonicalExpansionNeighborBytes(selected);
  const chars = canonicalExpansionNeighborChars(selected);

  // Freeze the selected content BEFORE the digest is taken over it. The digest
  // is a promise that the result equals what was hashed; a mutable result would
  // let that promise be broken after the fact, and a cache keyed on it would
  // then be keyed on a lie.
  const frozenNeighbors = Object.freeze(selected.map((neighbor) => Object.freeze({
    ...neighbor,
    inclusionReasons: Object.freeze([...neighbor.inclusionReasons]),
  })));
  const frozenAnchor = Object.freeze(anchor.value);
  const frozenLimits = Object.freeze(limits);
  const frozenTruncationReasons = Object.freeze(truncationReasons);

  return {
    ok: true,
    value: Object.freeze({
      contractVersion: EXPANSION_CONTEXT_COMPILER_CONTRACT,
      purpose: EXPANSION_CONTEXT_PURPOSE,
      projectId: project.value,
      taskId: task.value,
      capsuleId: capsule.value,
      bindingGeneration: binding.value,
      capsuleGeneration: generation.value,
      sourceStateDigest: source.value,
      compilerVersion: EXPANSION_CONTEXT_COMPILER_VERSION,
      rendererVersion: EXPANSION_CONTEXT_RENDERER_VERSION,
      anchor: frozenAnchor,
      limits: frozenLimits,
      neighbors: frozenNeighbors,
      expansionDigest: digestFor({
        projectId: project.value,
        taskId: task.value,
        capsuleId: capsule.value,
        bindingGeneration: binding.value,
        capsuleGeneration: generation.value,
        sourceStateDigest: source.value,
        anchor: frozenAnchor,
        limits: frozenLimits,
        neighbors: frozenNeighbors,
        truncated,
        truncationReasons: frozenTruncationReasons,
        remainingCount,
      }),
      bytes,
      chars,
      tokenCeiling: estimateExpansionTokenCeiling(bytes),
      consideredCount,
      availableCount: available.length,
      selectedCount: frozenNeighbors.length,
      remainingCount,
      truncated,
      truncationReasons: frozenTruncationReasons,
      continuation,
    }),
  };
}
