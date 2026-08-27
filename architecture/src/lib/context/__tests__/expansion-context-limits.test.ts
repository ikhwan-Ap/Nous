import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_AUTHORITY_CLASSES,
  TASK_INCLUSION_REASONS,
  TASK_PRIORITIES,
  TASK_STATES,
} from '../task-context-limits.js';
import {
  EXPANSION_CANDIDATE_MAX,
  EXPANSION_DEFAULT_MAX_BYTES,
  EXPANSION_INCLUSION_REASON_VOCABULARY_SIZE,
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
  EXPANSION_TOKEN_BYTES_PER_TOKEN,
  EXPANSION_TRUNCATION_REASONS,
  canonicalExpansionNeighborBytes,
  canonicalExpansionNeighborChars,
  estimateExpansionTokenCeiling,
  type ExpansionNeighborInput,
} from '../expansion-context-limits.js';

const HEX_A = 'a'.repeat(64);

function neighbor(overrides: Partial<ExpansionNeighborInput> = {}): ExpansionNeighborInput {
  return {
    projectId: 'nous.main',
    taskId: 'task-483',
    recordId: 'expansion.neighbor.1',
    version: 1,
    digest: HEX_A,
    relation: 'references',
    depth: 1,
    priority: 'P3',
    authorityClass: 'evidence_metadata',
    inclusionReasons: ['related_context'],
    state: 'current',
    ...overrides,
  };
}

test('expansion vocabularies are frozen and cannot be forged at runtime', () => {
  for (const vocabulary of [
    EXPANSION_RELATIONS,
    EXPANSION_REQUEST_REASONS,
    EXPANSION_TRUNCATION_REASONS,
    EXPANSION_NEIGHBOR_KEYS,
  ]) {
    assert.equal(Object.isFrozen(vocabulary), true);
    assert.throws(() => (vocabulary as unknown as unknown[]).push('forged'));
    assert.throws(() => {
      (vocabulary as unknown as unknown[])[0] = 'forged';
    });
  }
});

test('expansion reuses the ratified task vocabularies rather than redefining authority', () => {
  // Expansion is a same-project/same-task neighbourhood of the SAME records the
  // task capsule already speaks about. Redefining priority/authority/state here
  // would create a second, divergent authority ladder.
  const neighborKeys = new Set<string>(EXPANSION_NEIGHBOR_KEYS);
  assert.equal(neighborKeys.has('priority'), true);
  assert.equal(neighborKeys.has('authorityClass'), true);
  assert.equal(neighborKeys.has('state'), true);
  assert.equal(neighborKeys.has('inclusionReasons'), true);
  // Containment is expressed in the record surface itself, both dimensions.
  assert.equal(neighborKeys.has('projectId'), true);
  assert.equal(neighborKeys.has('taskId'), true);
  // And the anchor edge that makes this a neighbourhood, not a dump.
  assert.equal(neighborKeys.has('relation'), true);
  assert.equal(neighborKeys.has('depth'), true);

  assert.equal(TASK_PRIORITIES.length, 7);
  assert.equal(TASK_AUTHORITY_CLASSES.length, 8);
  assert.equal(TASK_STATES.length, 4);
  assert.equal(TASK_INCLUSION_REASONS.length, 15);
});

test('depth is a small frozen maximum, not an open traversal', () => {
  assert.equal(EXPANSION_DEPTH_MIN, 1);
  assert.equal(EXPANSION_DEPTH_MAX, 3);
  assert.equal(EXPANSION_DEPTH_MAX < 8, true);
});

test('count bounds are ordered and bounded', () => {
  assert.equal(EXPANSION_NEIGHBOR_MAX, 32);
  assert.equal(EXPANSION_CANDIDATE_MAX, 128);
  // A caller may offer more candidates than can be returned; that is exactly
  // how truncation becomes observable rather than silent.
  assert.equal(EXPANSION_CANDIDATE_MAX > EXPANSION_NEIGHBOR_MAX, true);
  assert.equal(EXPANSION_REASON_MAX, 16);

  // The reason cap must cover the whole closed vocabulary, or a record honestly
  // included for every reason would be refused for saying so. This is the exact
  // invariant EXPANSION_INCLUSION_REASON_VOCABULARY_SIZE exists to express, so
  // it is asserted here rather than left as an exported constant nothing reads.
  assert.equal(EXPANSION_INCLUSION_REASON_VOCABULARY_SIZE, TASK_INCLUSION_REASONS.length);
  assert.equal(EXPANSION_REASON_MAX >= EXPANSION_INCLUSION_REASON_VOCABULARY_SIZE, true);
});

test('byte and character bounds are ordered, separate, and expansion-specific', () => {
  assert.equal(EXPANSION_MIN_MAX_BYTES, 2_048);
  assert.equal(EXPANSION_MIN_MAX_CHARS, 2_048);
  assert.equal(EXPANSION_DEFAULT_MAX_BYTES, 40_000);
  assert.equal(EXPANSION_DEFAULT_MAX_CHARS, 40_000);
  assert.equal(EXPANSION_MAX_BYTES_CEILING, 65_536);
  assert.equal(EXPANSION_MAX_CHARS_CEILING, 65_536);
  assert.equal(EXPANSION_MIN_MAX_BYTES < EXPANSION_DEFAULT_MAX_BYTES, true);
  assert.equal(EXPANSION_DEFAULT_MAX_BYTES < EXPANSION_MAX_BYTES_CEILING, true);
  // Expansion is a SUPPLEMENT to a capsule, so its ceiling must stay well below
  // the task capsule's own 262,144-byte policy ceiling.
  assert.equal(EXPANSION_MAX_BYTES_CEILING < 262_144, true);
});

test('the minimum bound admits at least one worst-case neighbour', () => {
  // Measured, and measured on the neighbour the COMPILER will actually admit.
  // The worst admissible neighbour carries maySupportPass, which only a
  // graphify_hint may do (and must, as false). Measuring a variant without that
  // field understates the true maximum by 10 bytes, so the profile below is
  // derived from the largest admissible record rather than a convenient one.
  const worst = neighbor({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    recordId: 'r'.repeat(160),
    version: 100_000,
    relation: 'depended_on_by',
    depth: EXPANSION_DEPTH_MAX,
    priority: 'P5',
    authorityClass: 'graphify_hint',
    inclusionReasons: [...TASK_INCLUSION_REASONS],
    state: 'unavailable',
    maySupportPass: false,
  });
  const bytes = canonicalExpansionNeighborBytes([worst]);
  assert.equal(bytes, 1_044);
  assert.equal(bytes < EXPANSION_MIN_MAX_BYTES, true);

  // The understated variant, kept as a witness that the 10-byte gap is real and
  // that the floor conclusion does not depend on which of the two is measured.
  const withoutPass = neighbor({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    recordId: 'r'.repeat(160),
    version: 100_000,
    relation: 'depended_on_by',
    depth: EXPANSION_DEPTH_MAX,
    priority: 'P6',
    authorityClass: 'implementation_observation',
    inclusionReasons: [...TASK_INCLUSION_REASONS],
    state: 'unavailable',
  });
  assert.equal(canonicalExpansionNeighborBytes([withoutPass]), 1_034);
  assert.equal(bytes > canonicalExpansionNeighborBytes([withoutPass]), true);

  // Two worst-case neighbours exceed the floor, so "at least one fits" is the
  // exact guarantee the floor buys — no more, and it is not accidental slack.
  assert.equal(canonicalExpansionNeighborBytes([worst, worst]) > EXPANSION_MIN_MAX_BYTES, true);
});

test('the default bound holds a full worst-case neighbourhood with headroom', () => {
  const worst = Array.from({ length: EXPANSION_NEIGHBOR_MAX }, (_, index) => neighbor({
    projectId: 'p'.repeat(160),
    taskId: 't'.repeat(160),
    recordId: String(index).padEnd(160, 'r'),
    version: 100_000,
    relation: 'depended_on_by',
    depth: EXPANSION_DEPTH_MAX,
    priority: 'P5',
    authorityClass: 'graphify_hint',
    inclusionReasons: [...TASK_INCLUSION_REASONS],
    state: 'unavailable',
    maySupportPass: false,
  }));
  const bytes = canonicalExpansionNeighborBytes(worst);
  // 32 x the worst ADMISSIBLE neighbour, not 32 x a convenient one.
  assert.equal(bytes, 33_377);
  assert.equal(bytes < EXPANSION_DEFAULT_MAX_BYTES, true);
  assert.equal(bytes < EXPANSION_MAX_BYTES_CEILING, true);
  // The documented headroom, asserted rather than only written in a comment, so
  // it cannot silently go stale the way the previous figure did.
  assert.equal(EXPANSION_DEFAULT_MAX_BYTES - bytes, 6_623);
});

test('canonical serialization is independent of caller property order', () => {
  const forward = neighbor();
  const shuffled: Record<string, unknown> = {};
  for (const key of [...EXPANSION_NEIGHBOR_KEYS].reverse()) {
    if (key === 'maySupportPass') continue;
    shuffled[key] = (forward as unknown as Record<string, unknown>)[key];
  }
  assert.equal(
    canonicalExpansionNeighborBytes([forward]),
    canonicalExpansionNeighborBytes([shuffled as unknown as ExpansionNeighborInput]),
  );
});

test('bytes and characters are measured independently for multibyte metadata', () => {
  const ascii = neighbor({ recordId: 'aaaa' });
  const multibyte = neighbor({ recordId: 'éééé' });
  assert.equal(canonicalExpansionNeighborChars([ascii]), canonicalExpansionNeighborChars([multibyte]));
  assert.equal(
    canonicalExpansionNeighborBytes([multibyte]) > canonicalExpansionNeighborBytes([ascii]),
    true,
  );
});

test('the token ceiling stays a conservative model-neutral one-token-per-byte rule', () => {
  assert.equal(EXPANSION_TOKEN_BYTES_PER_TOKEN, 1);
  assert.equal(estimateExpansionTokenCeiling(0), 0);
  assert.equal(estimateExpansionTokenCeiling(-5), 0);
  assert.equal(estimateExpansionTokenCeiling(313), 313);
});

test('the limits module stays pure and exports no compiler, cache, or caller', async () => {
  const mod = await import('../expansion-context-limits.js');
  for (const name of [
    'compileExpansionContext',
    'resolveExpansion',
    'cacheExpansion',
    'fetchNeighbors',
    'expand',
  ]) {
    assert.equal((mod as Record<string, unknown>)[name], undefined);
  }
});
