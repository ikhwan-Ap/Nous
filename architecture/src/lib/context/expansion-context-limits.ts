/**
 * Expansion-purpose context limits contract — frozen bounds and pure measurement law.
 *
 * `NOUS_CONTEXT_AND_CACHE_SPEC.md` §1 line 24 ratifies `expansion` as:
 *
 *   "an on-demand capped same-project/same-task neighborhood for one explicit
 *    record/relation/reason when the initial capsule is insufficient."
 *
 * and line 47 fixes its preconditions:
 *
 *   "Expansion requires active project/task/capsule generation, exact source
 *    record/relation, reason, bounded depth/count/bytes, and current
 *    source-state digest. It returns continuation explicitly at limits. It
 *    cannot request an unrestricted project dump or broaden write/permission
 *    scope."
 *
 * WHAT THIS MODULE IS
 *
 * - The closed expansion-specific vocabularies (relations, request reasons,
 *   truncation reasons) and the canonical neighbour field surface;
 * - The frozen depth/count/byte/character bounds, each justified by a measured
 *   canonical envelope rather than copied from the task profile;
 * - Pure synchronous canonical serialization and a conservative model-neutral
 *   token ceiling.
 *
 * WHAT THIS MODULE IS NOT
 *
 * - No compiler, resolver, caller, cache, persistence, or traversal engine.
 *   It never walks a graph; a caller supplies already-resolved candidates and
 *   this slice bounds and measures them.
 * - No I/O, clock, env, tokenizer, model, provider, database, filesystem, or
 *   network access.
 *
 * AUTHORITY IS REUSED, NOT REDEFINED
 *
 * Priority, authority class, state, and inclusion reasons come from
 * `task-context-limits.ts`. Expansion returns a neighbourhood of the SAME
 * records the task capsule already speaks about, so a second divergent
 * authority ladder here would be a correctness hazard, not a feature.
 */

import {
  TASK_INCLUSION_REASONS,
  type TaskAuthorityClass,
  type TaskInclusionReason,
  type TaskPriority,
  type TaskState,
} from './task-context-limits.js';

// ---------------------------------------------------------------------------
// 1. Closed expansion-specific vocabularies.
// ---------------------------------------------------------------------------

/**
 * The typed edges an expansion may traverse from its single anchor.
 *
 * Closed on purpose: an open relation string is an open query, and an open
 * query over a project is the project dump line 47 forbids.
 */
export const EXPANSION_RELATIONS = Object.freeze([
  'references',
  'referenced_by',
  'depends_on',
  'depended_on_by',
  'governs',
  'governed_by',
  'supersedes',
  'superseded_by',
  'evidences',
  'evidenced_by',
] as const);
export type ExpansionRelation = (typeof EXPANSION_RELATIONS)[number];

/**
 * Why the caller says the initial capsule was insufficient.
 *
 * Closed identifier vocabulary, never free-form text: free-form reason text
 * would be untrusted project content arriving on a lifecycle control path.
 */
export const EXPANSION_REQUEST_REASONS = Object.freeze([
  'insufficient_acceptance_detail',
  'insufficient_scope_detail',
  'unresolved_blocker',
  'unresolved_conflict',
  'missing_governing_decision',
  'missing_evidence_metadata',
  'missing_dependency_detail',
  'structural_hint_followup',
] as const);
export type ExpansionRequestReason = (typeof EXPANSION_REQUEST_REASONS)[number];

/**
 * Why a neighbourhood stopped short. Continuation is explicit, per line 47.
 *
 * A silently short neighbourhood reads as a complete one, which would let a
 * caller conclude "there is nothing else" from a bound it never saw.
 */
export const EXPANSION_TRUNCATION_REASONS = Object.freeze([
  'neighbor_count_bound',
  'byte_bound',
  'char_bound',
] as const);
export type ExpansionTruncationReason = (typeof EXPANSION_TRUNCATION_REASONS)[number];

// ---------------------------------------------------------------------------
// 2. Frozen bounds — depth, count, bytes/characters, each independently justified.
// ---------------------------------------------------------------------------

/**
 * Depth bounds. Depth 1 is the direct neighbourhood of the anchor.
 *
 * 3 is a small frozen maximum: at the measured worst-case branching this
 * already admits a neighbourhood far larger than the count bound permits, so
 * depth stops being the binding constraint before it stops being small.
 */
export const EXPANSION_DEPTH_MIN = 1;
export const EXPANSION_DEPTH_MAX = 3;

/**
 * Maximum neighbours RETURNED in one expansion.
 *
 * 32 worst-case neighbours serialize to 33,377 measured UTF-8 bytes, which sits
 * inside the 40,000-byte default with headroom. This is a supplement to a
 * capsule the caller already holds, not a second capsule.
 *
 * "Worst case" here means the worst ADMISSIBLE neighbour — see the floor note
 * below — not merely a large one.
 */
export const EXPANSION_NEIGHBOR_MAX = 32;

/**
 * Maximum candidates a caller may OFFER for bounding in one request.
 *
 * 4x the return bound. A caller must be able to present more than fits, or
 * truncation could never be detected and reported honestly.
 */
export const EXPANSION_CANDIDATE_MAX = 128;

/** Maximum inclusion reasons per neighbour — the closed vocabulary has 15. */
export const EXPANSION_REASON_MAX = 16;

/**
 * Minimum configurable byte/character bound.
 *
 * 2,048 exceeds the measured 1,044-byte worst-case single neighbour, so the
 * smallest legal request can still return at least one neighbour rather than
 * being a guaranteed overflow.
 *
 * The 1,044-byte figure is the worst ADMISSIBLE neighbour, established by
 * enumerating every admissible combination of relation, authority class,
 * priority, state, and maySupportPass at maximum-length identities with all 15
 * inclusion reasons. The unique maximum is a `graphify_hint` on
 * `depended_on_by` in state `unavailable` — the graphify_hint case matters
 * because it is the ONLY class permitted to carry `maySupportPass`, which it
 * must, adding 10 bytes over the largest neighbour that omits the field
 * (1,034). Measuring the omitting variant understates the true admissible
 * maximum, so the floor is justified against the larger figure.
 */
export const EXPANSION_MIN_MAX_BYTES = 2_048;
export const EXPANSION_MIN_MAX_CHARS = 2_048;

/**
 * Default byte/character bound.
 *
 * The largest measured envelope (32 worst-admissible neighbours at 1,044 bytes
 * each) is 33,377 bytes; 40,000 leaves 6,623 bytes (16.6%) of headroom.
 */
export const EXPANSION_DEFAULT_MAX_BYTES = 40_000;
export const EXPANSION_DEFAULT_MAX_CHARS = 40_000;

/**
 * Absolute byte/character ceiling — a bounded 64KiB policy ceiling.
 *
 * Deliberately one quarter of the task capsule's 262,144-byte ceiling.
 * Expansion supplements a capsule; it must never be able to out-weigh the
 * capsule it supplements. Raising it requires a new measured profile.
 */
export const EXPANSION_MAX_BYTES_CEILING = 65_536;
export const EXPANSION_MAX_CHARS_CEILING = 65_536;

/**
 * Conservative model-neutral token estimate: one token per UTF-8 byte.
 *
 * Loose by design. Larger divisors are tokenizer-specific averages and can
 * undercount; Nous selects no tokenizer.
 */
export const EXPANSION_TOKEN_BYTES_PER_TOKEN = 1;

// ---------------------------------------------------------------------------
// 3. Canonical neighbour surface — metadata-only, no raw bodies.
// ---------------------------------------------------------------------------

/**
 * The exact neighbour surface, closed and ordered for canonical serialization.
 *
 * `projectId` AND `taskId` both appear because containment is two independent
 * assertions: a record from the right project but the wrong task is still
 * outside the requested neighbourhood.
 *
 * Forbidden here and everywhere downstream: raw prompts, transcripts,
 * source/evidence bodies, arbitrary file bodies, secrets/tokens/credentials,
 * unrestricted paths, and model/provider identity.
 */
export const EXPANSION_NEIGHBOR_KEYS = Object.freeze([
  'projectId',
  'taskId',
  'recordId',
  'version',
  'digest',
  'relation',
  'depth',
  'priority',
  'authorityClass',
  'inclusionReasons',
  'state',
  'maySupportPass',
] as const);
export type ExpansionNeighborKey = (typeof EXPANSION_NEIGHBOR_KEYS)[number];

/** A single expansion neighbour. Metadata-only, no body fields. */
export type ExpansionNeighborInput = {
  projectId: string;
  taskId: string;
  recordId: string;
  version: number;
  digest: string;
  relation: ExpansionRelation;
  depth: number;
  priority: TaskPriority;
  authorityClass: TaskAuthorityClass;
  inclusionReasons: readonly TaskInclusionReason[];
  state: TaskState;
  maySupportPass?: boolean;
};

// ---------------------------------------------------------------------------
// 4. Pure deterministic measurement helpers.
// ---------------------------------------------------------------------------

/**
 * Serialize neighbours canonically.
 *
 * Field order is fixed by EXPANSION_NEIGHBOR_KEYS, so two neighbours with equal
 * values produce identical bytes regardless of caller property insertion order.
 */
function canonicalExpansionNeighborsJson(
  neighbors: ReadonlyArray<ExpansionNeighborInput>,
): string {
  const canonical = neighbors.map((neighbor) => {
    const value: Record<string, unknown> = {};
    for (const key of EXPANSION_NEIGHBOR_KEYS) {
      if (key === 'inclusionReasons') {
        value[key] = [...neighbor.inclusionReasons];
      } else if (key === 'maySupportPass') {
        if (neighbor.maySupportPass !== undefined) value[key] = neighbor.maySupportPass;
      } else {
        value[key] = neighbor[key];
      }
    }
    return value;
  });
  return JSON.stringify(canonical);
}

export function canonicalExpansionNeighborBytes(
  neighbors: ReadonlyArray<ExpansionNeighborInput>,
): number {
  return Buffer.byteLength(canonicalExpansionNeighborsJson(neighbors), 'utf8');
}

export function canonicalExpansionNeighborChars(
  neighbors: ReadonlyArray<ExpansionNeighborInput>,
): number {
  return canonicalExpansionNeighborsJson(neighbors).length;
}

/**
 * Estimate the maximum token ceiling from serialized bytes.
 *
 * Model-neutral, no tokenizer dependency.
 */
export function estimateExpansionTokenCeiling(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.ceil(bytes / EXPANSION_TOKEN_BYTES_PER_TOKEN);
}

/** Re-exported for callers asserting the reason cap covers the closed vocabulary. */
export const EXPANSION_INCLUSION_REASON_VOCABULARY_SIZE = TASK_INCLUSION_REASONS.length;
