import { createHash } from 'node:crypto';
import {
  COMPILED_CONTEXT_IDENTITY_FIELDS,
  type CompiledContextCacheIdentity,
} from './compiled-context-cache.js';

/**
 * The bounded READ decision for the compiled-context cache.
 *
 * Given one exact key, the identity just resolved from authority, and whatever
 * rows a store handed back, this decides which single row — if any — may be
 * served. It is deliberately separated from storage so the decision can be
 * proven without a database, and so no SQL detail can quietly become part of
 * the safety argument.
 *
 * The laws, in the order they bind:
 *
 *  1. EXACT equality. A candidate matches on `cacheKey === key`, full stop.
 *     There is no prefix, distance, similarity, or "closest" path anywhere in
 *     this file, and none may be added: a cache that guesses is a cache that
 *     returns context authority would not currently produce.
 *  2. Identity must AGREE. Key equality only proves a digest matched. A row
 *     written by a differently-configured process, a mis-derived pre-image, or
 *     a collision can all present bytes under the requested key while
 *     describing a different compile, so the row's own declared identity is
 *     compared field by field against the live resolution.
 *  3. Bytes must VERIFY. The payload must hash to the digest the row claims.
 *  4. Bounded. At most `COMPILED_CONTEXT_CANDIDATE_MAX` rows are inspected and
 *     no payload above `COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES` is
 *     served; both are refused rather than truncated.
 *  5. Ambiguity is REFUSED. Two distinct payloads under one key means
 *     determinism broke; choosing a winner would hide the breakage.
 *
 * Every rejection is safe: the caller recompiles from authority. That is why a
 * rejection carries a bounded reason token and never any payload text.
 *
 * This module is pure: no clock, no database, no filesystem, no model.
 */

/** Inspection ceiling. A correct store returns one row for an exact key; more
 * than a handful means the query was wrong, so the ceiling is deliberately low
 * and refusal is the answer rather than scanning. */
export const COMPILED_CONTEXT_CANDIDATE_MAX = 8;

/** Matches the durable payload ceiling in
 * `compiled-context-cache-store.ts:COMPILED_CONTEXT_PAYLOAD_MAX_BYTES`, so a
 * row that could never have been written legally is never served. */
export const COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES = 262_144;

export const COMPILED_CONTEXT_CANDIDATE_REJECTIONS = Object.freeze([
  'invalid_key',
  'invalid_candidates',
  'too_many_candidates',
  'identity_mismatch',
  'invalid_payload',
  'payload_too_large',
  'digest_mismatch',
  'ambiguous_candidates',
] as const);
export type CompiledContextCandidateRejection =
  (typeof COMPILED_CONTEXT_CANDIDATE_REJECTIONS)[number];

/**
 * One row as a store hands it back: the identity it declares, plus its bytes.
 * FLAT, matching `compiled-context-cache.ts:CompiledContextL2Entry` and the
 * store's own record shape, so no adapter sits in between — an adapter is
 * exactly where a renamed or defaulted field would manufacture agreement.
 */
export type CompiledContextCandidate = CompiledContextCacheIdentity & {
  cacheKey: string;
  payload: string;
  outputDigest: string;
};

export type CompiledContextCandidateSelection =
  | { status: 'hit'; entry: CompiledContextCandidate; inspected: number }
  | { status: 'miss'; inspected: number }
  | { status: 'rejected'; reason: CompiledContextCandidateRejection; inspected: number };

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compare the identity a row DECLARES with the identity authority resolved.
 *
 * Own-property reads only. A candidate crossing a trust boundary may carry
 * inherited properties, and letting a prototype satisfy this check would let a
 * crafted object borrow agreement it never actually stored.
 */
function identityAgrees(row: Record<string, unknown>, active: CompiledContextCacheIdentity): boolean {
  return COMPILED_CONTEXT_IDENTITY_FIELDS.every(
    (field) => Object.hasOwn(row, field) && row[field] === active[field],
  );
}

export function selectCompiledContextCandidate(
  key: string,
  identity: CompiledContextCacheIdentity,
  candidates: readonly CompiledContextCandidate[],
): CompiledContextCandidateSelection {
  // A malformed key can never be satisfied, so refuse before touching rows.
  if (typeof key !== 'string' || !LOWERCASE_SHA256.test(key)) {
    return { status: 'rejected', reason: 'invalid_key', inspected: 0 };
  }
  if (!Array.isArray(candidates)) {
    return { status: 'rejected', reason: 'invalid_candidates', inspected: 0 };
  }
  // Bound the work BEFORE iterating: the cap limits effort, not just output.
  if (candidates.length > COMPILED_CONTEXT_CANDIDATE_MAX) {
    return { status: 'rejected', reason: 'too_many_candidates', inspected: 0 };
  }

  let inspected = 0;
  let selected: CompiledContextCandidate | null = null;

  for (const raw of candidates) {
    inspected += 1;
    if (!isRecord(raw)) {
      return { status: 'rejected', reason: 'invalid_candidates', inspected };
    }
    // Exact equality. Anything else is not this key's row, and a non-matching
    // row is not an error — the store may legitimately return neighbours.
    if (raw.cacheKey !== key) continue;

    if (!identityAgrees(raw, identity)) {
      return { status: 'rejected', reason: 'identity_mismatch', inspected };
    }

    const payload = raw.payload;
    if (typeof payload !== 'string') {
      return { status: 'rejected', reason: 'invalid_payload', inspected };
    }
    // Bytes, not string length: a length check would admit ~2x its own ceiling
    // once the payload contains multi-byte characters.
    if (Buffer.byteLength(payload, 'utf8') > COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES) {
      return { status: 'rejected', reason: 'payload_too_large', inspected };
    }

    const declared = raw.outputDigest;
    if (typeof declared !== 'string' || !LOWERCASE_SHA256.test(declared)) {
      return { status: 'rejected', reason: 'digest_mismatch', inspected };
    }
    if (createHash('sha256').update(payload, 'utf8').digest('hex') !== declared) {
      return { status: 'rejected', reason: 'digest_mismatch', inspected };
    }

    const candidate = raw as CompiledContextCandidate;
    if (selected && selected.outputDigest !== candidate.outputDigest) {
      // Two verified rows disagreeing under one key means determinism broke.
      return { status: 'rejected', reason: 'ambiguous_candidates', inspected };
    }
    // Byte-identical duplicates are not ambiguity: keep the first and continue
    // scanning, because a later row may still contradict it.
    selected ??= candidate;
  }

  if (!selected) return { status: 'miss', inspected };
  return { status: 'hit', entry: selected, inspected };
}
