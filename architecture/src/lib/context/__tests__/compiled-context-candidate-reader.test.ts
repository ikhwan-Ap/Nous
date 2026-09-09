/**
 * K5 — bounded candidate reader, logic suite.
 *
 * A cache read is not "find something similar". It is: given ONE exact key and
 * a set of rows a store handed back, decide which single row — if any — may be
 * served. This module is that decision, isolated from storage so it can be
 * proven without a database.
 *
 * The laws it must not break:
 *
 *   - EXACT equality only. A candidate whose key differs by one character is
 *     rejected. There is no prefix, distance, or "closest" match anywhere.
 *   - Identity must agree field-by-field with the resolution just read from
 *     authority, because key equality alone only proves a digest matched, not
 *     that the row describes THIS compile.
 *   - Payload bytes must hash to the digest the row claims.
 *   - Bounded: the reader inspects at most a fixed number of candidates and
 *     refuses an oversized payload rather than loading it.
 *   - Ambiguity is refused, not resolved. Two distinct payloads under one key
 *     means determinism broke; picking a winner would hide that.
 *   - A rejection is reported with a reason and never as a hit, so a caller
 *     cannot mistake "nothing safe" for "nothing there" in a way that changes
 *     correctness — both must lead to recompilation.
 *
 * No database, no clock, no network. Every candidate is built by hand.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compiledContextOutputDigest } from '../compiled-context-cache-store.js';
import type { CompiledContextCacheIdentity } from '../compiled-context-cache.js';
import {
  COMPILED_CONTEXT_CANDIDATE_MAX,
  COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES,
  COMPILED_CONTEXT_CANDIDATE_REJECTIONS,
  selectCompiledContextCandidate,
  type CompiledContextCandidate,
} from '../compiled-context-candidate-reader.js';

const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);
const PAYLOAD = '{"context":"compiled"}';

const IDENTITY: CompiledContextCacheIdentity = {
  projectId: 'nous.main',
  bindingGeneration: 3,
  purpose: 'task',
  scopeId: 'task-483',
  capsuleId: 'capsule-483',
  dependencyDigest: 'd'.repeat(64),
  capsuleGeneration: 7,
  sourceStateDigest: `sha256:${'c'.repeat(64)}`,
  compilerVersion: '1',
  rendererVersion: '1',
  limitsProfile: 'task/b100000/c100000',
};

function candidate(overrides: Partial<CompiledContextCandidate> = {}): CompiledContextCandidate {
  return {
    cacheKey: KEY,
    payload: PAYLOAD,
    outputDigest: compiledContextOutputDigest(PAYLOAD),
    ...IDENTITY,
    ...overrides,
  };
}

function hit(result: ReturnType<typeof selectCompiledContextCandidate>) {
  assert.equal(result.status, 'hit', JSON.stringify(result));
  if (result.status !== 'hit') throw new Error('expected a hit');
  return result;
}

function rejected(result: ReturnType<typeof selectCompiledContextCandidate>, reason: string) {
  assert.equal(result.status, 'rejected', JSON.stringify(result));
  if (result.status !== 'rejected') throw new Error('expected a rejection');
  assert.equal(result.reason, reason);
  return result;
}

// --- the happy path is exactly one row --------------------------------------

test('an exact, digest-verified, identity-matching candidate is served', () => {
  const result = hit(selectCompiledContextCandidate(KEY, IDENTITY, [candidate()]));
  assert.equal(result.entry.payload, PAYLOAD);
  assert.equal(result.entry.outputDigest, compiledContextOutputDigest(PAYLOAD));
  assert.equal(result.inspected, 1);
});

test('an empty candidate list is a miss, not a rejection', () => {
  const result = selectCompiledContextCandidate(KEY, IDENTITY, []);
  assert.equal(result.status, 'miss');
});

// --- exact-equality fencing -------------------------------------------------

test('a candidate under a different key is never served', () => {
  const result = selectCompiledContextCandidate(KEY, IDENTITY, [candidate({ cacheKey: OTHER_KEY })]);
  assert.equal(result.status, 'miss');
});

test('a one-character key difference is rejected, not fuzzily matched', () => {
  const near = `${KEY.slice(0, 63)}b`;
  const result = selectCompiledContextCandidate(KEY, IDENTITY, [candidate({ cacheKey: near })]);
  assert.equal(result.status, 'miss');
});

test('a key that is a prefix of the requested key is not a match', () => {
  const result = selectCompiledContextCandidate(KEY, IDENTITY, [candidate({ cacheKey: KEY.slice(0, 32) })]);
  assert.equal(result.status, 'miss');
});

test('a malformed requested key is refused before any candidate is inspected', () => {
  rejected(selectCompiledContextCandidate('not-a-key', IDENTITY, [candidate()]), 'invalid_key');
});

// --- identity fencing -------------------------------------------------------

test('every identity field disagreement rejects the candidate', () => {
  const variants: Array<Partial<CompiledContextCandidate>> = [
    { projectId: 'other.project' },
    { bindingGeneration: 4 },
    { purpose: 'orientation' },
    { scopeId: 'task-999' },
    { capsuleId: 'capsule-other' },
    { dependencyDigest: 'e'.repeat(64) },
    { capsuleGeneration: 8 },
    { sourceStateDigest: `sha256:${'d'.repeat(64)}` },
    { compilerVersion: '2' },
    { rendererVersion: '2' },
    { limitsProfile: 'task/b120000/c100000' },
  ];
  for (const variant of variants) {
    const result = selectCompiledContextCandidate(KEY, IDENTITY, [candidate(variant)]);
    rejected(result, 'identity_mismatch');
  }
  // Both ways: the variant list must cover every field the identity declares,
  // so a new identity field cannot silently go unchecked here.
  assert.equal(variants.length, Object.keys(IDENTITY).length);
});

test('a candidate missing an identity field is rejected rather than defaulted', () => {
  const partial = candidate();
  delete (partial as Partial<CompiledContextCandidate>).limitsProfile;
  rejected(selectCompiledContextCandidate(KEY, IDENTITY, [partial]), 'identity_mismatch');
});

// --- payload verification ---------------------------------------------------

test('a payload that does not hash to its declared digest is rejected', () => {
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, [candidate({ payload: 'tampered' })]),
    'digest_mismatch',
  );
});

test('a candidate whose digest is not lowercase sha256 hex is rejected', () => {
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, [candidate({ outputDigest: 'nope' })]),
    'digest_mismatch',
  );
});

test('a non-string payload is rejected without hashing', () => {
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, [
      candidate({ payload: 42 as unknown as string }),
    ]),
    'invalid_payload',
  );
});

// --- bounds -----------------------------------------------------------------

test('a payload above the read ceiling is refused rather than served', () => {
  const big = 'x'.repeat(COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES + 1);
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, [
      candidate({ payload: big, outputDigest: compiledContextOutputDigest(big) }),
    ]),
    'payload_too_large',
  );
});

test('a payload exactly at the read ceiling is still served', () => {
  const exact = 'x'.repeat(COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES);
  const result = hit(
    selectCompiledContextCandidate(KEY, IDENTITY, [
      candidate({ payload: exact, outputDigest: compiledContextOutputDigest(exact) }),
    ]),
  );
  assert.equal(result.entry.payload.length, COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES);
});

test('multi-byte characters are bounded by BYTES, not by string length', () => {
  // 'é' is two UTF-8 bytes: a length-based check would let this through.
  const over = 'é'.repeat(COMPILED_CONTEXT_CANDIDATE_PAYLOAD_MAX_BYTES);
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, [
      candidate({ payload: over, outputDigest: compiledContextOutputDigest(over) }),
    ]),
    'payload_too_large',
  );
});

test('a candidate list above the inspection ceiling is refused', () => {
  const many = Array.from({ length: COMPILED_CONTEXT_CANDIDATE_MAX + 1 }, () =>
    candidate({ cacheKey: OTHER_KEY }),
  );
  rejected(selectCompiledContextCandidate(KEY, IDENTITY, many), 'too_many_candidates');
});

test('a candidate list exactly at the ceiling is still inspected', () => {
  const many = Array.from({ length: COMPILED_CONTEXT_CANDIDATE_MAX - 1 }, () =>
    candidate({ cacheKey: OTHER_KEY }),
  );
  const result = hit(selectCompiledContextCandidate(KEY, IDENTITY, [...many, candidate()]));
  assert.equal(result.inspected, COMPILED_CONTEXT_CANDIDATE_MAX);
});

// --- ambiguity is refused ---------------------------------------------------

test('two different payloads under one key refuse rather than pick a winner', () => {
  const other = '{"context":"different"}';
  const result = selectCompiledContextCandidate(KEY, IDENTITY, [
    candidate(),
    candidate({ payload: other, outputDigest: compiledContextOutputDigest(other) }),
  ]);
  rejected(result, 'ambiguous_candidates');
});

test('byte-identical duplicates under one key are not ambiguous', () => {
  const result = hit(selectCompiledContextCandidate(KEY, IDENTITY, [candidate(), candidate()]));
  assert.equal(result.entry.payload, PAYLOAD);
});

// --- hostile input ----------------------------------------------------------

test('non-object and null candidates are rejected, never dereferenced', () => {
  for (const value of [null, undefined, 'row', 7]) {
    const result = selectCompiledContextCandidate(KEY, IDENTITY, [
      value as unknown as CompiledContextCandidate,
    ]);
    assert.equal(result.status, 'rejected', `accepted ${String(value)}`);
  }
});

test('a non-array candidate set is refused', () => {
  rejected(
    selectCompiledContextCandidate(KEY, IDENTITY, null as unknown as CompiledContextCandidate[]),
    'invalid_candidates',
  );
});

test('a prototype-polluted candidate cannot inherit its way to a hit', () => {
  // Identity fields on the PROTOTYPE, not the row. Reading them as own values
  // is what stops a crafted object from borrowing agreement it never stored.
  const poisoned = Object.create(IDENTITY) as CompiledContextCandidate;
  Object.assign(poisoned, {
    cacheKey: KEY,
    payload: PAYLOAD,
    outputDigest: compiledContextOutputDigest(PAYLOAD),
  });
  rejected(selectCompiledContextCandidate(KEY, IDENTITY, [poisoned]), 'identity_mismatch');
});

// --- reason vocabulary ------------------------------------------------------

test('the rejection vocabulary is closed and every member is reachable', () => {
  assert.deepEqual(
    [...COMPILED_CONTEXT_CANDIDATE_REJECTIONS].sort(),
    [
      'ambiguous_candidates',
      'digest_mismatch',
      'identity_mismatch',
      'invalid_candidates',
      'invalid_key',
      'invalid_payload',
      'payload_too_large',
      'too_many_candidates',
    ].sort(),
  );
});

test('no raw payload text leaks into a rejection', () => {
  const secret = 'SECRET-TOKEN-should-not-appear';
  const result = selectCompiledContextCandidate(KEY, IDENTITY, [
    candidate({ payload: secret }),
  ]);
  assert.equal(result.status, 'rejected');
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('the reader does not mutate the candidates it was given', () => {
  const rows = [candidate(), candidate({ cacheKey: OTHER_KEY })];
  const before = JSON.stringify(rows);
  selectCompiledContextCandidate(KEY, IDENTITY, rows);
  assert.equal(JSON.stringify(rows), before);
});

test('a served payload is byte-identical to the stored bytes', () => {
  const tricky = '{"a":"\\u0000\\n\\t✓"}';
  const result = hit(
    selectCompiledContextCandidate(KEY, IDENTITY, [
      candidate({ payload: tricky, outputDigest: compiledContextOutputDigest(tricky) }),
    ]),
  );
  assert.equal(result.entry.payload, tricky);
  assert.equal(
    createHash('sha256').update(result.entry.payload, 'utf8').digest('hex'),
    compiledContextOutputDigest(tricky),
  );
});
