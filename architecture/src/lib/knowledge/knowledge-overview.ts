/**
 * K4 bounded knowledge overview — a pure projection for later orientation use.
 *
 * `NOUS_DEFINITION_OF_DONE.md` K4 requires that adapter startup delivery inject
 * "only a precomputed bounded orientation projection" performing "no evidence
 * scan, Graphify build, distillation, or model call". This module builds that
 * projection's BODY and nothing else. It is not the delivery, not the schedule,
 * and not an activation: it is the deterministic function from records already
 * resolved by K4 truth resolution to a capped, metadata-only summary.
 *
 * WHAT IT IS
 *
 * Input is a list of `TruthAnswer` values — the exact surface
 * `resolveProjectTruth` returns. Output is one `KnowledgeOverview` carrying:
 *
 *   - `items`     bounded identity/provenance metadata for AUTHORITATIVE
 *                 answered records only;
 *   - `degraded`  every other outcome, reduced to (outcome, nextAction, count)
 *                 groups that name no record;
 *   - `attention` the single worst attention state present;
 *   - explicit truncation flags when a cap bit.
 *
 * WHAT IT IS NOT
 *
 * No database client, no clock, no randomness, no filesystem, no worker lane, no
 * route, no schema, no activation. It opens nothing and schedules nothing. It is
 * synchronous and total by construction, which is what lets a startup path use
 * it without acquiring any of those dependencies.
 *
 * NO SECOND AUTHORITY LADDER
 *
 * Every verdict here is DERIVED from the K4 outcome the caller already holds.
 * This module ranks outcomes for display, but the ranking is a strict function
 * of `TRUTH_OUTCOMES`, which is itself a collapse of K3's `USABLE_STATE_SEVERITY`.
 * Nothing is re-derived from durable rows, no state is improved, and no
 * usable/PASS vocabulary is introduced. An `answered` outcome is carried
 * forward; anything else can only become a count.
 *
 * THE ANSWERED GATE IS NARROWER THAN THE INPUT
 *
 * `answered` is reachable in K4 only from K3 `usableState === 'current'`. A
 * record arriving here labelled `answered` while carrying a degraded
 * `freshnessState`, a null target, a null provenance, a foreign project, or a
 * forbidden lookup key is a broken or hostile upstream. Every one of those is
 * demoted into the degraded counts rather than published as authoritative
 * metadata. The projection can make an upstream verdict WORSE or equal, never
 * better.
 *
 * NO RAW VALUES
 *
 * `normalizedStatement` and `displayLabel` are deliberately absent from
 * `OverviewItem`. What a record SAYS is a body; that it EXISTS, under which
 * identity, version, review tier, and digest, is metadata. Only the metadata
 * crosses. Digests are carried because a digest is a fixed-width fingerprint,
 * not the text it fingerprints. Lookup keys pass `hasForbiddenLookupText` — the
 * K3 law, imported rather than re-copied — so a machine path or bare secret that
 * somehow reached a durable key never reaches an orientation surface.
 */

import { hasForbiddenLookupText } from './canonical-identity.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind } from './contracts.js';
import { deriveKnowledgeAssertionModality, NEXT_ACTIONS, type NextAction } from './freshness.js';
import { TRUTH_OUTCOMES, type TruthAnswer, type TruthOutcome } from './truth-resolution.js';
import type { ActorClearance, DecisionTier } from '../lifecycle/decision-authority.js';

export const K4_KNOWLEDGE_OVERVIEW_CONTRACT = 'knowledge_overview/v2' as const;

/**
 * The item ceiling. An orientation surface is a summary, not a corpus: past a
 * few dozen entries a reader is not oriented, and the projection stops being
 * bounded in any useful sense.
 */
export const OVERVIEW_ITEM_MAX = 32;

/**
 * The byte ceiling of the SERIALIZED projection, mirroring the K2 capsule's own
 * 64 KiB posture at a tighter setting because this body is injected at startup
 * rather than dispatched. The 18 KiB ceiling preserves the declared 32-item
 * product bound for realistic v2 metadata after `authorityClass` widened each
 * item, while still forcing near-limit keys through the independent byte cap.
 * Both caps are enforced: the item cap bounds count, the byte cap bounds width,
 * and neither alone bounds a list of near-limit keys.
 */
export const OVERVIEW_MAX_BYTES = 18 * 1024;

/**
 * The largest answer list this projection will scan. A caller handing over an
 * unbounded array is refused rather than silently walked — the same posture
 * every other K3/K4 surface takes toward caller-supplied counts.
 */
export const OVERVIEW_ANSWER_MAX = 4_096;

/**
 * The closed attention vocabulary, ordered from calm to severe.
 *
 * These are ORIENTATION states, not acceptance verdicts. `none` means every
 * record resolved as a current published answer; it is not a PASS and closes no
 * obligation. The three degraded members compress the five non-answered
 * outcomes into what a reader must actually do next:
 *
 *   - `review`      a record is usable only in scope, or nothing current is
 *                   established. A human decides.
 *   - `reconcile`   normative intent and verified implementation disagree.
 *   - `blocked`     meaning cannot be reconciled deterministically, or
 *                   trustworthy state could not be obtained at all.
 */
export const OVERVIEW_ATTENTION_STATES = ['none', 'review', 'reconcile', 'blocked'] as const;
export type OverviewAttentionState = (typeof OVERVIEW_ATTENTION_STATES)[number];

/** Why the projection is smaller than what was considered. Closed vocabulary. */
export const OVERVIEW_TRUNCATION_REASONS = ['item_cap', 'byte_cap'] as const;
export type OverviewTruncationReason = (typeof OVERVIEW_TRUNCATION_REASONS)[number];

/** The EXACT serialized surfaces, frozen. Asserted both ways by the suite. */
export const KNOWLEDGE_OVERVIEW_KEYS = [
  'contractVersion', 'projectId', 'items', 'degraded', 'attention',
  'consideredCount', 'authoritativeCount', 'degradedCount',
  'truncated', 'truncationReason',
] as const;
export type KnowledgeOverviewKey = (typeof KNOWLEDGE_OVERVIEW_KEYS)[number];

/**
 * Metadata only. `normalizedStatement` and `displayLabel` are absent BY
 * CONSTRUCTION, and the suite asserts this list both ways, so a future edit that
 * adds a body field fails a test before it ships.
 */
export const OVERVIEW_AUTHORITY_CLASSES = ['descriptive_knowledge'] as const;
export type OverviewAuthorityClass = (typeof OVERVIEW_AUTHORITY_CLASSES)[number];

export const OVERVIEW_ITEM_KEYS = [
  'projectId', 'knowledgeId', 'contextId', 'knowledgeKind', 'normalizedLocalKey',
  'outcome', 'versionNo', 'tier', 'reviewerClearance', 'durableAuthority',
  'statementDigest', 'sourceDigest', 'blocksAcceptance', 'authorityClass',
] as const;
export type OverviewItemKey = (typeof OVERVIEW_ITEM_KEYS)[number];

/** A degraded group names a shape and a count. It never names a record. */
export const OVERVIEW_DEGRADED_GROUP_KEYS = [
  'outcome', 'nextAction', 'attention', 'count',
] as const;
export type OverviewDegradedGroupKey = (typeof OVERVIEW_DEGRADED_GROUP_KEYS)[number];

export type OverviewItem = {
  projectId: string;
  knowledgeId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedLocalKey: string;
  outcome: 'answered';
  versionNo: number;
  tier: DecisionTier;
  reviewerClearance: ActorClearance;
  durableAuthority: boolean;
  statementDigest: string;
  sourceDigest: string;
  blocksAcceptance: boolean;
  authorityClass: OverviewAuthorityClass;
};

export type OverviewDegradedGroup = {
  outcome: TruthOutcome;
  nextAction: NextAction;
  attention: OverviewAttentionState;
  count: number;
};

export type KnowledgeOverview = {
  contractVersion: typeof K4_KNOWLEDGE_OVERVIEW_CONTRACT;
  projectId: string;
  items: readonly OverviewItem[];
  degraded: readonly OverviewDegradedGroup[];
  attention: OverviewAttentionState;
  /** Every answer supplied, including those dropped by a cap or a guard. */
  consideredCount: number;
  /** Answers admitted as authoritative BEFORE caps. Never less than `items`. */
  authoritativeCount: number;
  degradedCount: number;
  truncated: boolean;
  truncationReason: OverviewTruncationReason | null;
};

export type KnowledgeOverviewInput = {
  projectId: string;
  answers: readonly TruthAnswer[];
};

export type KnowledgeOverviewError = { code: string; field?: string; message: string };
export type KnowledgeOverviewResult =
  | { ok: true; value: KnowledgeOverview }
  | { ok: false; errors: KnowledgeOverviewError[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LOCAL_KEY_MAX_BYTES = 1_000;
const VERSION_MAX = 10_000;

const KNOWLEDGE_KIND_SET = new Set<string>(KNOWLEDGE_KINDS);
const TRUTH_OUTCOME_SET = new Set<string>(TRUTH_OUTCOMES);
const NEXT_ACTION_SET = new Set<string>(NEXT_ACTIONS);
const TIERS = new Set<string>(['A', 'B', 'C']);
const CLEARANCES = new Set<string>(['host', 'delegate', 'user']);

function fail(errors: KnowledgeOverviewError[]): KnowledgeOverviewResult {
  return { ok: false, errors };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedText(value: unknown, re: RegExp): string | null {
  return typeof value === 'string' && re.test(value) ? value : null;
}

/**
 * Attention rank. Higher is worse; the overview reports the maximum present.
 *
 * This is a DISPLAY ordering over the K4 outcome vocabulary, not a second
 * authority ladder: it decides which of four words a reader sees, and decides
 * nothing about whether a record may be consumed. That question was already
 * answered upstream by K3's `usableState` and K4's `outcome`, both of which are
 * preserved verbatim in the projection.
 */
const ATTENTION_RANK: Record<OverviewAttentionState, number> = {
  none: 0, review: 1, reconcile: 2, blocked: 3,
};

/**
 * K4 outcome → attention state.
 *
 * Total over `TRUTH_OUTCOMES`: the `Record` type makes a newly added outcome a
 * compile error here rather than a silent `none` at a call site.
 *
 * `answered` is the ONLY key mapping to `none`. `qualified` and `unknown` are
 * review questions — one is usable only in recorded scope, the other has nothing
 * current established, and both need a human. `drift` is a reconciliation. Both
 * `conflict` and `unavailable` are `blocked`: an irreconcilable meaning and an
 * unobtainable state are equally unusable right now, and neither may be quietly
 * read as "nothing to see".
 */
const ATTENTION_BY_OUTCOME: Record<TruthOutcome, OverviewAttentionState> = {
  answered: 'none',
  qualified: 'review',
  unknown: 'review',
  drift: 'reconcile',
  conflict: 'blocked',
  unavailable: 'blocked',
};

/**
 * Map a K4 outcome to its attention state, failing closed off-vocabulary.
 *
 * `ATTENTION_BY_OUTCOME` is an object literal, so its prototype chain carries
 * `constructor`, `toString`, and `__proto__`. A plain `table[key]` would return
 * a FUNCTION for `'constructor'` — not a member of the vocabulary, and it would
 * escape into a projection as though it were. `Object.hasOwn` restricts the
 * lookup to own keys; the result is then re-checked against the vocabulary.
 *
 * Off-vocabulary input resolves to `blocked` rather than throwing: a projection
 * whose whole purpose is deterministic orientation cannot fall back from an
 * exception, and an uninterpretable outcome is exactly the case where a reader
 * must not be told everything is fine. It is never `none`.
 */
export function overviewAttentionForOutcome(outcome: TruthOutcome): OverviewAttentionState {
  if (typeof outcome !== 'string' || !Object.hasOwn(ATTENTION_BY_OUTCOME, outcome)) return 'blocked';
  const value = ATTENTION_BY_OUTCOME[outcome];
  return (OVERVIEW_ATTENTION_STATES as readonly string[]).includes(value) ? value : 'blocked';
}

/**
 * Read one answer defensively.
 *
 * Every field access is wrapped, because an answer may be a hostile object whose
 * accessor throws, a prototype-backed object carrying no own properties, or a
 * non-object entirely. A throw here would turn a bounded projection into a
 * crash on a startup path, so an unreadable answer is treated as an
 * uninterpretable one and lands in the degraded counts as `unavailable`.
 */
type ReadAnswer = {
  outcome: TruthOutcome;
  nextAction: NextAction;
  item: OverviewItem | null;
};

function readAnswer(raw: unknown, projectId: string): ReadAnswer {
  if (!isPlainRecord(raw)) return { outcome: 'unavailable', nextAction: 'schedule_review', item: null };

  let outcome: TruthOutcome = 'unavailable';
  let nextAction: NextAction = 'schedule_review';
  let target: unknown;
  let provenance: unknown;
  let freshnessState: unknown;
  let blocksAcceptance = true;

  try {
    const rawOutcome = raw.outcome;
    outcome = typeof rawOutcome === 'string' && TRUTH_OUTCOME_SET.has(rawOutcome)
      ? (rawOutcome as TruthOutcome)
      : 'unavailable';
    const rawAction = raw.nextAction;
    nextAction = typeof rawAction === 'string' && NEXT_ACTION_SET.has(rawAction)
      ? (rawAction as NextAction)
      : 'schedule_review';
    target = raw.target;
    provenance = raw.provenance;
    freshnessState = raw.freshnessState;
    blocksAcceptance = raw.blocksAcceptance !== false;
  } catch {
    return { outcome: 'unavailable', nextAction: 'schedule_review', item: null };
  }

  // The authoritative gate. Everything below narrows `answered`; nothing widens.
  if (outcome !== 'answered') return { outcome, nextAction, item: null };

  // `answered` is reachable only from K3 `current`. A degraded freshness state
  // under an `answered` label is a broken upstream, demoted rather than served.
  if (freshnessState !== 'current') return { outcome: 'unknown', nextAction, item: null };
  if (!isPlainRecord(target) || !isPlainRecord(provenance)) {
    return { outcome: 'unknown', nextAction, item: null };
  }

  let item: OverviewItem | null = null;
  try {
    const itemProjectId = boundedText(target.projectId, UUID_RE);
    const knowledgeId = boundedText(target.knowledgeId, KNOWLEDGE_ID_RE);
    const contextId = boundedText(target.contextId, ID_RE);
    const rawKind = target.knowledgeKind;
    const knowledgeKind = typeof rawKind === 'string' && KNOWLEDGE_KIND_SET.has(rawKind)
      ? (rawKind as KnowledgeKind)
      : null;
    const localKey = typeof target.normalizedLocalKey === 'string' ? target.normalizedLocalKey : null;
    const versionNo = provenance.versionNo;
    const rawTier = provenance.tier;
    const rawClearance = provenance.reviewerClearance;
    const statementDigest = boundedText(provenance.statementDigest, SHA256_RE);
    const sourceDigest = boundedText(provenance.sourceDigest, SHA256_RE);
    const assertionClass = target.assertionClass;
    const governingDecisionId = provenance.governingDecisionId;
    const governingDecisionShapeValid = governingDecisionId === null
      || (typeof governingDecisionId === 'string' && governingDecisionId.length > 0);
    const modality = assertionClass === 'explicit_fact' && governingDecisionShapeValid
      ? deriveKnowledgeAssertionModality(assertionClass, governingDecisionId !== null)
      : null;
    // K3 deliberately keeps a governed normative assertion qualified after
    // durable reconciliation until authority can be independently verified.
    // The overview has no stronger authority fact, so it may expose only the
    // descriptive branch; presence of a governing id must never self-ratify an
    // item as normative on this later surface.
    const authorityClass: OverviewAuthorityClass | null = modality === 'descriptive'
      ? 'descriptive_knowledge'
      : null;

    const admissible = itemProjectId !== null
      // A record from another project is not this project's orientation.
      && itemProjectId === projectId
      && knowledgeId !== null
      && contextId !== null
      && knowledgeKind !== null
      && localKey !== null
      && localKey.length > 0
      && Buffer.byteLength(localKey, 'utf8') <= LOCAL_KEY_MAX_BYTES
      // The K3 law, imported rather than re-copied: a machine path or bare
      // secret that reached a durable key never reaches an orientation surface.
      && !hasForbiddenLookupText(localKey)
      && Number.isSafeInteger(versionNo) && (versionNo as number) >= 1 && (versionNo as number) <= VERSION_MAX
      && typeof rawTier === 'string' && TIERS.has(rawTier)
      && typeof rawClearance === 'string' && CLEARANCES.has(rawClearance)
      && statementDigest !== null
      && sourceDigest !== null
      && authorityClass !== null;

    if (admissible) {
      item = {
        projectId: itemProjectId!,
        knowledgeId: knowledgeId!,
        contextId: contextId!,
        knowledgeKind: knowledgeKind!,
        normalizedLocalKey: localKey!,
        outcome: 'answered',
        versionNo: versionNo as number,
        tier: rawTier as DecisionTier,
        reviewerClearance: rawClearance as ActorClearance,
        durableAuthority: provenance.durableAuthority === true,
        statementDigest: statementDigest!,
        sourceDigest: sourceDigest!,
        // Preserved from the answer rather than recomputed from the outcome.
        blocksAcceptance,
        authorityClass: authorityClass!,
        };
    }
  } catch {
    item = null;
  }

  return item ? { outcome, nextAction, item } : { outcome: 'unknown', nextAction, item: null };
}

/**
 * A total ordering over items that depends only on their own values.
 *
 * Input order is deliberately NOT a tiebreaker: a projection that reordered when
 * its caller reordered would produce a different startup body for the same
 * project state, and the truncation boundary would move with it. Context, kind,
 * key, and knowledgeId are compared in that order; the last is unique, so the
 * comparison is total and the sort is stable regardless of engine.
 */
function compareItems(a: OverviewItem, b: OverviewItem): number {
  return a.contextId < b.contextId ? -1 : a.contextId > b.contextId ? 1
    : a.knowledgeKind < b.knowledgeKind ? -1 : a.knowledgeKind > b.knowledgeKind ? 1
    : a.normalizedLocalKey < b.normalizedLocalKey ? -1 : a.normalizedLocalKey > b.normalizedLocalKey ? 1
    : a.knowledgeId < b.knowledgeId ? -1 : a.knowledgeId > b.knowledgeId ? 1 : 0;
}

/**
 * Build a bounded knowledge overview from already-resolved truth answers.
 *
 * Pure, synchronous, and deterministic: no I/O, no clock, no randomness, no
 * client. The same input always yields a byte-identical projection.
 *
 * Refuses — rather than truncating — a malformed request or an answer list past
 * `OVERVIEW_ANSWER_MAX`. A cap on the OUTPUT is a summary; an unbounded scan of
 * the INPUT is unbounded work regardless of what it emits.
 */
export function buildKnowledgeOverview(input: KnowledgeOverviewInput): KnowledgeOverviewResult {
  if (!isPlainRecord(input)) {
    return fail([{ code: 'K4_OVERVIEW_INPUT_INVALID', message: 'overview input must be a plain object' }]);
  }
  const { projectId, answers } = input as { projectId: unknown; answers: unknown };
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    return fail([{ code: 'K4_OVERVIEW_PROJECT_ID_INVALID', field: 'projectId', message: 'projectId must be a lifecycle UUID' }]);
  }
  // `Array.isArray` is TRUE for a Proxy wrapping an array and for a subclass,
  // so it is a necessary check and never a sufficient one. Require the exact
  // `Array.prototype`, exactly as `isPlainArray` does in the sibling K3 lanes.
  if (!Array.isArray(answers) || Object.getPrototypeOf(answers) !== Array.prototype) {
    return fail([{ code: 'K4_OVERVIEW_ANSWERS_INVALID', field: 'answers', message: 'answers must be a plain array' }]);
  }
  // A custom `Symbol.iterator` would let iteration yield values unrelated to the
  // indices the cap was computed from. Indexed reads below avoid the iterator
  // entirely, but an own iterator is itself evidence of a hostile shape.
  if (Object.prototype.hasOwnProperty.call(answers, Symbol.iterator)) {
    return fail([{ code: 'K4_OVERVIEW_ANSWERS_INVALID', field: 'answers', message: 'answers must not redefine iteration' }]);
  }
  // Snapshot the own non-configurable `length` DESCRIPTOR rather than trusting a
  // property read. A Proxy may lie through its `get` trap and return a small
  // length for the cap check and a huge one as a loop bound, but it cannot forge
  // a differing descriptor for an Array's non-configurable length without
  // violating Proxy invariants (which throws). Reject an accessor outright and
  // cross-check the plain read against the descriptor, failing closed on
  // disagreement. This is the single length observation the scan below uses.
  const lengthDescriptor = Object.getOwnPropertyDescriptor(answers, 'length');
  if (!lengthDescriptor || lengthDescriptor.get || lengthDescriptor.set) {
    return fail([{ code: 'K4_OVERVIEW_ANSWERS_INVALID', field: 'answers', message: 'answers length must be a data property' }]);
  }
  const declaredLength = lengthDescriptor.value;
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || answers.length !== declaredLength) {
    return fail([{ code: 'K4_OVERVIEW_ANSWERS_INVALID', field: 'answers', message: 'answers length must be a stable non-negative integer' }]);
  }
  if (declaredLength > OVERVIEW_ANSWER_MAX) {
    return fail([{ code: 'K4_OVERVIEW_BOUNDS_EXCEEDED', field: 'answers', message: `answers must number at most ${OVERVIEW_ANSWER_MAX}` }]);
  }

  const admitted: OverviewItem[] = [];
  // Null-prototype: group keys are derived from data, so an inherited member
  // must never be reachable as an accumulator slot.
  const groups = new Map<string, OverviewDegradedGroup>();

  // Indexed to exactly the SNAPSHOT length. `for...of` would re-read `.length`
  // on every step and hand a lying Proxy the unbounded scan the cap just
  // refused; this loop cannot exceed what was validated. A hole is refused
  // rather than read as `undefined`, so a sparse array cannot fabricate entries.
  let scanned = 0;
  for (let index = 0; index < declaredLength; index += 1) {
    if (!Object.hasOwn(answers, index)) {
      return fail([{ code: 'K4_OVERVIEW_ANSWERS_INVALID', field: 'answers', message: 'answers must be dense' }]);
    }
    const raw = answers[index];
    scanned += 1;
    const read = readAnswer(raw, projectId);
    if (read.item) {
      admitted.push(read.item);
      continue;
    }
    const outcome = read.outcome === 'answered' ? 'unknown' : read.outcome;
    const key = `${outcome}|${read.nextAction}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    groups.set(key, {
      outcome,
      nextAction: read.nextAction,
      attention: overviewAttentionForOutcome(outcome),
      count: 1,
    });
  }

  admitted.sort(compareItems);

  const degraded = [...groups.values()].sort((a, b) =>
    a.outcome < b.outcome ? -1 : a.outcome > b.outcome ? 1
      : a.nextAction < b.nextAction ? -1 : a.nextAction > b.nextAction ? 1 : 0);

  const authoritativeCount = admitted.length;
  const degradedCount = degraded.reduce((total, group) => total + group.count, 0);

  // Post-condition: what was actually collected cannot exceed what was
  // validated. The loop bound above already guarantees this, so a failure here
  // means an invariant this function relies on was broken rather than a caller
  // supplying bad data — refuse rather than emit a projection built from work
  // the cap did not authorize.
  if (scanned > declaredLength || authoritativeCount + degradedCount !== scanned
    || scanned > OVERVIEW_ANSWER_MAX) {
    return fail([{ code: 'K4_OVERVIEW_BOUNDS_EXCEEDED', field: 'answers', message: 'collected answers exceeded the validated bound' }]);
  }

  // Attention is the worst state present. Degraded groups always contribute;
  // an admitted item contributes `none` and so can never lower the maximum.
  let attention: OverviewAttentionState = 'none';
  for (const group of degraded) {
    if (ATTENTION_RANK[group.attention] > ATTENTION_RANK[attention]) attention = group.attention;
  }

  let items = admitted.slice(0, OVERVIEW_ITEM_MAX);
  let truncated = admitted.length > items.length;
  let truncationReason: OverviewTruncationReason | null = truncated ? 'item_cap' : null;

  const compose = (list: readonly OverviewItem[], flag: boolean, reason: OverviewTruncationReason | null): KnowledgeOverview => ({
    contractVersion: K4_KNOWLEDGE_OVERVIEW_CONTRACT,
    projectId,
    items: list,
    degraded,
    attention,
    // The validated snapshot, never a fresh `.length` read: re-reading here
    // would let a lying Proxy report a count unrelated to the work performed.
    consideredCount: scanned,
    authoritativeCount,
    degradedCount,
    truncated: flag,
    truncationReason: reason,
  });

  // The byte cap is enforced on the SERIALIZED body, because that is what a
  // consumer actually carries. Items are dropped from the deterministic tail
  // one at a time so the surviving prefix stays a function of the data alone;
  // the degraded counts and the attention state are never sacrificed, since
  // losing them would understate risk rather than merely showing less.
  while (
    items.length > 0
    && Buffer.byteLength(JSON.stringify(compose(items, true, 'byte_cap')), 'utf8') > OVERVIEW_MAX_BYTES
  ) {
    items = items.slice(0, items.length - 1);
    truncated = true;
    truncationReason = 'byte_cap';
  }

  return { ok: true, value: compose(items, truncated, truncationReason) };
}
