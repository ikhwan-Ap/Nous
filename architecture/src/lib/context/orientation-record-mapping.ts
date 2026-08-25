/**
 * K4 → K5 orientation record mapping.
 *
 * A pure, synchronous, total function from one already-validated K4
 * `KnowledgeOverview` to the `OrientationRecordInput` values the K5 compiler
 * accepts. It carries identity forward and decides nothing.
 *
 * WHAT IT IS
 *
 * A translation across two contracts that were designed independently. The
 * overview speaks the knowledge lane's vocabulary (knowledgeId, versionNo,
 * statementDigest, a durable project UUID); the compiler speaks the context
 * lane's (recordId, version, digest, a lifecycle TEXT identity). Every value
 * that crosses is carried VERBATIM. Nothing is normalized, recomputed,
 * re-cased, re-hashed, or improved.
 *
 * WHAT IT IS NOT
 *
 * Not a resolver, not a selection policy, not a compiler, not a lane, not a
 * cache. It opens no database, reads no file, spawns no process, calls no host,
 * reads no clock, consults no environment, and computes no digest. It cannot
 * make a record more authoritative than the overview already found it.
 *
 * WHY EVERY MAPPED RECORD IS P2, AND ONLY P2
 *
 * The compiler's ladder places "exact knowledge and known conflict/drift" at
 * P2. A K4 overview item is exactly that: a published, current, authoritative
 * knowledge record. It is not a project/task binding, an acceptance criterion,
 * a blocker, or a stop condition (P0), and it is not an active safety or
 * governing decision (P1). Mapping it anywhere else would inflate its standing.
 *
 * The consequence is deliberate and is proven by the suite: a mapping of this
 * kind can NEVER satisfy the compiler's mandatory P0 floor on its own. This
 * module produces one INGREDIENT of an orientation, and the compiler's refusal
 * of a P2-only record set is the honest report that the rest is still missing.
 *
 * WHY NON-EMPTY INPUT REFUSES
 *
 * `authorityClass` is the one compiler field the overview cannot honestly
 * supply. `OverviewItem` does not expose one. Nor can a caller fill the gap:
 * caller-selected normative/descriptive is authority laundering, and a choice
 * bound only to knowledgeId is not bound to the exact version and digest being
 * mapped.
 *
 * Existing source vocabularies also do not map. `TruthTarget.assertionClass` is
 * `explicit_fact | inference | unknown`; K3 freshness separately uses
 * `normative | descriptive | historical | proposed | unknown | assumption`.
 * Neither is the compiler's two knowledge authority classes, and translating
 * between them here would invent policy this mapper does not own.
 *
 * `knowledgeKind`, tier, and reviewer clearance are no substitutes. Kind is
 * taxonomy, while tier/clearance grade provenance. None says whether bytes are
 * binding intent or observation. Defaulting to descriptive would silently
 * demote normative knowledge; defaulting normative would inflate observation.
 *
 * Therefore every structurally valid NON-EMPTY overview returns
 * `authority_class_undecided` with no records. Empty or degraded-only overviews
 * can truthfully return an empty successful mapping because no class is needed.
 * Emission becomes possible only when an upstream source-native field carries
 * normative/descriptive authority bound to the same knowledgeId, versionNo,
 * and statementDigest. Until then, identity/version/digest are validated and
 * retained only as the future mapping ceiling, never emitted.
 *
 * TWO PROJECT NAMESPACES, NEVER INTERCHANGED
 *
 * The overview is bound to the durable knowledge UUID. The compiler is bound to
 * the lifecycle TEXT identity. These are different namespaces for the same
 * project, and the compiler's `PROJECT_ID_RE` would happily ACCEPT a UUID —
 * nothing downstream would catch the substitution. So the boundary is enforced
 * here: the UUID is used only to verify that every item belongs to the overview
 * it arrived in, it never reaches an emitted record, and a UUID offered AS the
 * lifecycle identity is refused rather than passed along.
 */

import { hasForbiddenLookupText } from '../knowledge/canonical-identity.js';
import { KNOWLEDGE_KINDS } from '../knowledge/contracts.js';
import { NEXT_ACTIONS } from '../knowledge/freshness.js';
import {
  KNOWLEDGE_OVERVIEW_KEYS,
  OVERVIEW_ITEM_KEYS,
  OVERVIEW_DEGRADED_GROUP_KEYS,
  OVERVIEW_ATTENTION_STATES,
  OVERVIEW_TRUNCATION_REASONS,
  OVERVIEW_ITEM_MAX,
  OVERVIEW_ANSWER_MAX,
  OVERVIEW_MAX_BYTES,
  K4_KNOWLEDGE_OVERVIEW_CONTRACT,
  overviewAttentionForOutcome,
} from '../knowledge/knowledge-overview.js';
import { TRUTH_OUTCOMES } from '../knowledge/truth-resolution.js';
import type { OrientationRecordInput } from './orientation-compiler.js';

export const ORIENTATION_RECORD_MAPPING_CONTRACT = 'context_orientation_record_mapping/v1' as const;

/**
 * Maximum distinct degraded groups K4 can produce.
 *
 * Producer groups by `(outcome, nextAction)`. `answered` becomes an item, never
 * a degraded group, leaving five non-answered truth outcomes. Every group action
 * belongs to the ten-member `NEXT_ACTIONS` vocabulary. Their product (5 × 10)
 * is the smallest bound implied by the actual producer contract; a broader cap
 * would admit a group list K4 itself cannot construct.
 */
export const ORIENTATION_DEGRADED_GROUP_MAX =
  (TRUTH_OUTCOMES.length - 1) * NEXT_ACTIONS.length;

/**
 * The single ladder position a K4 overview item may occupy.
 *
 * Exact knowledge is mandatory (P0–P2 never silently drop) but is not the
 * position a reader orients FROM. See the module note above.
 */
export const ORIENTATION_MAPPED_PRIORITY = 'P2' as const;

/** The single inclusion reason. A published current record is exact knowledge. */
export const ORIENTATION_MAPPED_INCLUSION_REASON = 'exact_knowledge' as const;

/**
 * The two refusals, kept distinct on purpose.
 *
 * `authority_class_undecided` is not a malformed input: the overview is
 * well-formed and the caller simply has not stated a class this module is
 * forbidden to guess. Collapsing it into `mapping_input_invalid` would hide the
 * one condition a caller can actually fix.
 */
export const ORIENTATION_RECORD_MAPPING_REFUSALS = [
  'mapping_input_invalid',
  'authority_class_undecided',
] as const;
export type OrientationRecordMappingRefusal = (typeof ORIENTATION_RECORD_MAPPING_REFUSALS)[number];

/** The exact accepted request surface. Any other own key fails closed. */
export const ORIENTATION_RECORD_MAPPING_INPUT_KEYS = [
  'lifecycleProjectId',
  'overview',
] as const;
export type OrientationRecordMappingInputKey = (typeof ORIENTATION_RECORD_MAPPING_INPUT_KEYS)[number];

export type OrientationRecordMappingInput = {
  /** The lifecycle TEXT identity. Supplied explicitly; never derived here. */
  lifecycleProjectId: string;
  overview: import('../knowledge/knowledge-overview.js').KnowledgeOverview;
};

export type OrientationRecordMapping = {
  contractVersion: typeof ORIENTATION_RECORD_MAPPING_CONTRACT;
  records: readonly OrientationRecordInput[];
  /** Items that became records. Equal to `records.length` by construction. */
  mappedCount: number;
  /** Degraded GROUPS present. They name no record and never become one. */
  degradedGroupCount: number;
  /** Answers behind those groups. Carried as a count, never as an identity. */
  degradedCount: number;
};

export type OrientationRecordMappingError = { field?: string; message: string };

export type OrientationRecordMappingResult =
  | { ok: true; value: OrientationRecordMapping }
  | {
    ok: false;
    code: OrientationRecordMappingRefusal;
    errors: readonly OrientationRecordMappingError[];
  };

/** The durable knowledge namespace. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The lifecycle TEXT namespace, matching the compiler's own identity regex. */
const PROJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LOCAL_KEY_MAX_BYTES = 1_000;
/** The K4 bound, not the compiler's looser one: the item is a K4 value. */
const VERSION_MAX = 10_000;

const INPUT_KEY_SET = new Set<string>(ORIENTATION_RECORD_MAPPING_INPUT_KEYS);
const OVERVIEW_KEY_SET = new Set<string>(KNOWLEDGE_OVERVIEW_KEYS);
const ITEM_KEY_SET = new Set<string>(OVERVIEW_ITEM_KEYS);
const DEGRADED_GROUP_KEY_SET = new Set<string>(OVERVIEW_DEGRADED_GROUP_KEYS);
const KNOWLEDGE_KIND_SET = new Set<string>(KNOWLEDGE_KINDS);
const TRUTH_OUTCOME_SET = new Set<string>(TRUTH_OUTCOMES);
const NEXT_ACTION_SET = new Set<string>(NEXT_ACTIONS);
const ATTENTION_SET = new Set<string>(OVERVIEW_ATTENTION_STATES);
const TRUNCATION_REASON_SET = new Set<string>(OVERVIEW_TRUNCATION_REASONS);
const TIER_SET = new Set<string>(['A', 'B', 'C']);
const CLEARANCE_SET = new Set<string>(['host', 'delegate', 'user']);

/**
 * TOTALITY UNDER HOSTILE PROXIES.
 *
 * The same posture the compiler core takes, and for the same reason: the act of
 * CHECKING an input is itself observable. A `Proxy` can trap `getPrototypeOf`,
 * `ownKeys`, `getOwnPropertyDescriptor`, and `get`, so a guard can raise on
 * input it was written to reject. Every trappable reflection therefore goes
 * through a wrapper that fails CLOSED — a value whose own shape cannot be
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

function safeOwnKeys(value: object): string[] | null {
  try {
    return Object.keys(value);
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
  if (keys === null || keys.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return true;
}

function isText(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function invalid(message: string, field?: string): OrientationRecordMappingResult {
  return {
    ok: false,
    code: 'mapping_input_invalid',
    errors: [field === undefined ? { message } : { field, message }],
  };
}

function undecided(message: string, field?: string): OrientationRecordMappingResult {
  return {
    ok: false,
    code: 'authority_class_undecided',
    errors: [field === undefined ? { message } : { field, message }],
  };
}

/**
 * Read a validated list of own keys, or `null` when the shape is unreadable or
 * carries a key outside the closed set.
 */
function keysWithin(value: object, allowed: ReadonlySet<string>): string[] | null {
  const keys = safeOwnKeys(value);
  if (keys === null) return null;
  for (const key of keys) {
    if (!allowed.has(key)) return null;
  }
  return keys;
}

/** One validated item, reduced to exactly what crosses into a record. */
type AdmittedItem = { knowledgeId: string; version: number; digest: string };

/**
 * Map an already-validated K4 overview into P2 orientation records, or refuse.
 *
 * Pure, synchronous, and total: the same request always yields the same result,
 * and no request yields an exception. There is no partial success — a refusal
 * carries a code and errors, never a record list.
 */
export function mapOverviewToOrientationRecords(
  input: OrientationRecordMappingInput,
): OrientationRecordMappingResult {
  if (!isPlainRecord(input)) return invalid('mapping request must be a plain object');

  if (keysWithin(input, INPUT_KEY_SET) === null) {
    return invalid('mapping request keys are unreadable or carry an unknown key');
  }
  for (const key of ORIENTATION_RECORD_MAPPING_INPUT_KEYS) {
    if (!safeHasOwn(input, key)) return invalid('mapping request is missing a required key', key);
  }

  const lifecycleRead = safeGet(input, 'lifecycleProjectId');
  const overviewRead = safeGet(input, 'overview');
  if (!lifecycleRead.ok || !overviewRead.ok) {
    return invalid('mapping request fields could not be read');
  }
  const lifecycleProjectId: unknown = lifecycleRead.value;
  const rawOverview: unknown = overviewRead.value;

  if (!isText(lifecycleProjectId, PROJECT_ID_RE)) {
    return invalid('lifecycleProjectId must be a lifecycle TEXT identity', 'lifecycleProjectId');
  }
  // The namespace boundary. A UUID satisfies the TEXT regex above and every
  // check the compiler performs, so if it is not refused here it is never
  // refused at all — and the compiled body would silently carry the durable
  // knowledge identity as though it were the lifecycle one.
  if (UUID_RE.test(lifecycleProjectId)) {
    return invalid('lifecycleProjectId must not be a durable knowledge UUID', 'lifecycleProjectId');
  }

  if (!isPlainRecord(rawOverview)) return invalid('overview must be a plain object', 'overview');
  if (keysWithin(rawOverview, OVERVIEW_KEY_SET) === null) {
    return invalid('overview keys are unreadable or carry an unknown key', 'overview');
  }

  for (const key of KNOWLEDGE_OVERVIEW_KEYS) {
    if (!safeHasOwn(rawOverview, key)) return invalid('overview is missing a required key', 'overview');
  }
  const contractRead = safeGet(rawOverview, 'contractVersion');
  const overviewProjectRead = safeGet(rawOverview, 'projectId');
  const itemsRead = safeGet(rawOverview, 'items');
  const degradedRead = safeGet(rawOverview, 'degraded');
  const attentionRead = safeGet(rawOverview, 'attention');
  const consideredRead = safeGet(rawOverview, 'consideredCount');
  const authoritativeRead = safeGet(rawOverview, 'authoritativeCount');
  const degradedCountRead = safeGet(rawOverview, 'degradedCount');
  const truncatedRead = safeGet(rawOverview, 'truncated');
  const truncationReasonRead = safeGet(rawOverview, 'truncationReason');
  if (!contractRead.ok || !overviewProjectRead.ok || !itemsRead.ok || !degradedRead.ok
    || !attentionRead.ok || !consideredRead.ok || !authoritativeRead.ok
    || !degradedCountRead.ok || !truncatedRead.ok || !truncationReasonRead.ok) {
    return invalid('overview fields could not be read', 'overview');
  }

  // A foreign contract version is refused rather than best-effort interpreted:
  // this module maps one exact upstream shape.
  if (contractRead.value !== K4_KNOWLEDGE_OVERVIEW_CONTRACT) {
    return invalid('overview contract version is not the mapped K4 contract', 'overview');
  }
  const overviewProjectId: unknown = overviewProjectRead.value;
  if (!isText(overviewProjectId, UUID_RE)) {
    return invalid('overview projectId must be a durable knowledge UUID', 'overview');
  }
  if (typeof attentionRead.value !== 'string' || !ATTENTION_SET.has(attentionRead.value)) {
    return invalid('overview attention is outside the K4 vocabulary', 'overview');
  }
  if (!isBoundedInteger(consideredRead.value, 0, OVERVIEW_ANSWER_MAX)
    || !isBoundedInteger(authoritativeRead.value, 0, OVERVIEW_ANSWER_MAX)
    || !isBoundedInteger(degradedCountRead.value, 0, OVERVIEW_ANSWER_MAX)) {
    return invalid('overview aggregate counts must be bounded non-negative integers', 'overview');
  }
  if (typeof truncatedRead.value !== 'boolean') {
    return invalid('overview truncated must be boolean', 'overview');
  }
  const truncationReason = truncationReasonRead.value;
  if (truncationReason !== null
    && (typeof truncationReason !== 'string' || !TRUNCATION_REASON_SET.has(truncationReason))) {
    return invalid('overview truncationReason is outside the K4 vocabulary', 'overview');
  }
  if ((truncatedRead.value && truncationReason === null)
    || (!truncatedRead.value && truncationReason !== null)) {
    return invalid('overview truncation flag and reason disagree', 'overview');
  }
  // K4 caps the SERIALIZED projection. This check validates producer output,
  // not mapper budgeting, and remains bounded by the field/list ceilings below.
  let serializedOverviewBytes: number;
  try {
    serializedOverviewBytes = Buffer.byteLength(JSON.stringify(rawOverview), 'utf8');
  } catch {
    return invalid('overview could not be serialized for its K4 byte bound', 'overview');
  }
  if (serializedOverviewBytes > OVERVIEW_MAX_BYTES) {
    return invalid('overview exceeds the K4 serialized byte ceiling', 'overview');
  }

  // ---- items --------------------------------------------------------------

  const rawItems: unknown = itemsRead.value;
  if (!isPlainArray(rawItems)) return invalid('overview items must be a plain array', 'overview');
  const itemCount = safeLength(rawItems);
  if (itemCount === null) return invalid('overview items could not be read', 'overview');
  // Refused rather than trimmed: the K4 ceiling bounds the projection, and an
  // overview past it is a broken upstream rather than a large one.
  if (itemCount > OVERVIEW_ITEM_MAX) {
    return invalid('overview items exceed the K4 ceiling', 'overview');
  }
  if (!hasOnlyIndexKeys(rawItems, itemCount)) {
    return invalid('overview items must be a dense list of index keys only', 'overview');
  }

  const admitted: AdmittedItem[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < itemCount; index += 1) {
    const field = `overview.items[${index}]`;
    if (!safeHasOwn(rawItems, index)) return invalid('overview items must be dense', field);
    const entryRead = safeGet(rawItems, index);
    if (!entryRead.ok) return invalid('overview item could not be read', field);
    const raw = entryRead.value;
    if (!isPlainRecord(raw)) return invalid('each overview item must be a plain object', field);
    if (keysWithin(raw, ITEM_KEY_SET) === null) {
      return invalid('overview item keys are unreadable or carry an unknown key', field);
    }
    for (const key of OVERVIEW_ITEM_KEYS) {
      if (!safeHasOwn(raw, key)) return invalid('overview item is missing a required key', field);
    }

    const reads = Object.fromEntries(OVERVIEW_ITEM_KEYS.map((key) => [key, safeGet(raw, key)])) as
      Record<(typeof OVERVIEW_ITEM_KEYS)[number], ReturnType<typeof safeGet>>;
    if (OVERVIEW_ITEM_KEYS.some((key) => !reads[key].ok)) {
      return invalid('overview item fields could not be read', field);
    }
    const value = (key: (typeof OVERVIEW_ITEM_KEYS)[number]): unknown =>
      (reads[key] as { ok: true; value: unknown }).value;

    if (value('outcome') !== 'answered') {
      return invalid('overview item outcome must be answered', field);
    }
    if (value('projectId') !== overviewProjectId) {
      return invalid('overview item belongs to another project', field);
    }

    const knowledgeId = value('knowledgeId');
    const versionNo = value('versionNo');
    const statementDigest = value('statementDigest');
    const localKey = value('normalizedLocalKey');
    if (!isText(knowledgeId, KNOWLEDGE_ID_RE)
      || !isText(value('contextId'), ID_RE)
      || typeof value('knowledgeKind') !== 'string'
      || !KNOWLEDGE_KIND_SET.has(value('knowledgeKind') as string)
      || typeof localKey !== 'string' || localKey.length === 0
      || Buffer.byteLength(localKey, 'utf8') > LOCAL_KEY_MAX_BYTES
      || hasForbiddenLookupText(localKey)
      || !isBoundedInteger(versionNo, 1, VERSION_MAX)
      || typeof value('tier') !== 'string' || !TIER_SET.has(value('tier') as string)
      || typeof value('reviewerClearance') !== 'string'
      || !CLEARANCE_SET.has(value('reviewerClearance') as string)
      || typeof value('durableAuthority') !== 'boolean'
      || !isText(statementDigest, SHA256_RE)
      || !isText(value('sourceDigest'), SHA256_RE)
      || typeof value('blocksAcceptance') !== 'boolean') {
      return invalid('overview item does not satisfy the complete K4 item contract', field);
    }
    // Deduplication is the compiler's ratified job over its own identity key.
    // Collapsing a repeat here would hide an upstream projection defect behind
    // a silently shorter list.
    if (seen.has(knowledgeId)) {
      return invalid('overview items repeat one knowledge identity', field);
    }
    seen.add(knowledgeId);

    admitted.push({ knowledgeId, version: versionNo, digest: statementDigest });
  }

  // ---- degraded groups ----------------------------------------------------

  const rawDegraded: unknown = degradedRead.value;
  if (!isPlainArray(rawDegraded)) {
    return invalid('overview degraded groups must be a plain array', 'overview');
  }
  const degradedGroupCount = safeLength(rawDegraded);
  if (degradedGroupCount === null) {
    return invalid('overview degraded groups could not be read', 'overview');
  }
  // Bound BEFORE iteration. This is the maximum number of distinct group keys
  // the K4 producer can create, not a new policy ceiling.
  if (degradedGroupCount > ORIENTATION_DEGRADED_GROUP_MAX) {
    return invalid('overview degraded groups exceed the producer-derived ceiling', 'overview');
  }
  if (!hasOnlyIndexKeys(rawDegraded, degradedGroupCount)) {
    return invalid('overview degraded groups must be a dense list of index keys only', 'overview');
  }

  // A degraded group names no record. Its complete shape is still validated:
  // accepting only `count` would let a fabricated outcome/action pair pose as a
  // value the K4 producer emitted.
  let degradedCount = 0;
  const degradedKeys = new Set<string>();
  let worstAttention = 'none';
  const attentionRank = new Map<string, number>(OVERVIEW_ATTENTION_STATES.map((state, index) => [state, index]));
  for (let index = 0; index < degradedGroupCount; index += 1) {
    const field = `overview.degraded[${index}]`;
    if (!safeHasOwn(rawDegraded, index)) return invalid('degraded groups must be dense', field);
    const groupRead = safeGet(rawDegraded, index);
    if (!groupRead.ok) return invalid('degraded group could not be read', field);
    const group = groupRead.value;
    if (!isPlainRecord(group)) return invalid('each degraded group must be a plain object', field);
    if (keysWithin(group, DEGRADED_GROUP_KEY_SET) === null) {
      return invalid('degraded group keys are unreadable or carry an unknown key', field);
    }
    for (const key of OVERVIEW_DEGRADED_GROUP_KEYS) {
      if (!safeHasOwn(group, key)) return invalid('degraded group is missing a required key', field);
    }
    const outcomeRead = safeGet(group, 'outcome');
    const actionRead = safeGet(group, 'nextAction');
    const attentionGroupRead = safeGet(group, 'attention');
    const countRead = safeGet(group, 'count');
    if (!outcomeRead.ok || !actionRead.ok || !attentionGroupRead.ok || !countRead.ok) {
      return invalid('degraded group fields could not be read', field);
    }
    const outcome = outcomeRead.value;
    const action = actionRead.value;
    const attention = attentionGroupRead.value;
    if (typeof outcome !== 'string' || outcome === 'answered' || !TRUTH_OUTCOME_SET.has(outcome)
      || typeof action !== 'string' || !NEXT_ACTION_SET.has(action)
      || typeof attention !== 'string' || !ATTENTION_SET.has(attention)
      || attention !== overviewAttentionForOutcome(outcome as never)
      || !isBoundedInteger(countRead.value, 1, OVERVIEW_ANSWER_MAX - degradedCount)) {
      return invalid('degraded group does not satisfy the complete K4 group contract', field);
    }
    const key = `${outcome}|${action}`;
    if (degradedKeys.has(key)) return invalid('degraded group key is duplicated', field);
    degradedKeys.add(key);
    degradedCount += countRead.value;
    if ((attentionRank.get(attention) ?? -1) > (attentionRank.get(worstAttention) ?? -1)) {
      worstAttention = attention;
    }
  }

  // Complete overview aggregate invariants. Truncation may make `items.length`
  // less than authoritativeCount, but never greater; degraded records are never
  // truncated and therefore must equal the sum just observed.
  const authoritativeCount = authoritativeRead.value as number;
  const truncationAccountingValid = !truncatedRead.value
    // No cap means every authoritative record must be visible.
    ? authoritativeCount === itemCount
    : truncationReason === 'item_cap'
      // Item-cap producer always preserves the complete 32-item prefix and
      // reports at least one additional authoritative record behind it.
      ? itemCount === OVERVIEW_ITEM_MAX && authoritativeCount > itemCount
      // Byte-cap producer may preserve any shorter prefix, but the cap must
      // have omitted at least one authoritative record.
      : truncationReason === 'byte_cap' && authoritativeCount > itemCount;
  if (authoritativeCount < itemCount
    || degradedCountRead.value !== degradedCount
    || consideredRead.value !== authoritativeCount + degradedCount
    || ((attentionRead.value as string) !== worstAttention)
    || !truncationAccountingValid) {
    return invalid('overview aggregate fields disagree with its bounded contents', 'overview');
  }

  // Every admitted item has now had its future identity tuple validated, but no
  // source-native compiler authority class exists. Refuse the whole non-empty
  // mapping: no caller field can mint one, and no partial record list escapes.
  if (admitted.length > 0) {
    return undecided(
      'K4 overview items lack version-bound normative/descriptive authority class',
      'overview.items',
    );
  }

  // Empty and degraded-only overviews need no authority decision. Degraded
  // groups remain counts only and produce no records.
  const records: OrientationRecordInput[] = [];
  return {
    ok: true,
    value: {
      contractVersion: ORIENTATION_RECORD_MAPPING_CONTRACT,
      records,
      mappedCount: 0,
      degradedGroupCount,
      degradedCount,
    },
  };
}
