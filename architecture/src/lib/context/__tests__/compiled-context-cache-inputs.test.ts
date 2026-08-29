/**
 * K5 — authoritative cache-key INPUTS, logic suite.
 *
 * `compiled-context-cache-key.ts` already knows how to hash ten declared
 * fields. What has never existed is the honest answer to a prior question:
 * WHERE does each of those ten values come from?
 *
 * That gap is why no production resolver can be wired. A resolver that filled
 * the ten fields from nothing in particular would be free to invent a
 * `bindingGeneration` of 0 or a `limitsProfile` of `'default'`, and either
 * invention silently merges two genuinely different compiles onto one key —
 * the exact failure a cache must never have, because the hit would return
 * context that authority would not currently produce.
 *
 * This suite pins the provenance contract:
 *
 *   - every key field is classified as compiler-sourced, authority-sourced, or
 *     unsourced, asserted BOTH ways against the accepted field list so a new
 *     key field cannot be added without classifying it;
 *   - `limitsProfile` is DERIVED from the limits a compiler actually emitted,
 *     never a label, so two different budgets can never share a profile token;
 *   - `bindingGeneration` has NO default: the task compiler does not emit it,
 *     so it must be supplied explicitly and a missing/invalid value is refused
 *     rather than filled in;
 *   - the manifest is a faithful projection of the compiler's SELECTED
 *     records, so any change to what was selected changes the key;
 *   - orientation and expansion are reported as structurally uncacheable under
 *     the v1 key schema rather than being forced into it.
 *
 * No database, no clock, no route, no cache instance. Compiler outputs are
 * produced by calling the real compilers, so these assertions cannot drift
 * away from what the compilers actually emit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPILED_CONTEXT_CACHE_KEY_FIELDS,
  COMPILED_CONTEXT_LIMITS_PROFILE,
  COMPILED_CONTEXT_LIMITS_PROFILE_MAX,
  deriveCompiledContextCacheKey,
} from '../compiled-context-cache-key.js';
import {
  TASK_CONTEXT_COMPILER_VERSION,
  TASK_CONTEXT_RENDERER_VERSION,
  compileTaskContext,
  type CompiledTaskContext,
} from '../task-context-compiler.js';
import {
  TASK_MAX_BYTES_CEILING,
  TASK_MAX_CHARS_CEILING,
  type TaskRecordInput,
} from '../task-context-limits.js';
import {
  COMPILED_CONTEXT_CACHE_KEY_INPUT_ORIGINS,
  COMPILED_CONTEXT_CACHE_KEY_INPUT_SOURCES,
  COMPILED_CONTEXT_CACHE_PURPOSE_COVERAGE,
  COMPILED_CONTEXT_UNSOURCED_KEY_FIELDS,
  canonicalTaskLimitsProfile,
  deriveTaskCacheKeyInputs,
} from '../compiled-context-cache-inputs.js';

const PROJECT_ID = 'nous.main';
const TASK_ID = 'task-483';
const CAPSULE_ID = 'capsule-task-483';
const DEPENDENCY = 'a'.repeat(64);
const SOURCE_STATE = `sha256:${'c'.repeat(64)}`;

let digestSeed = 0;
function nextDigest(): string {
  digestSeed += 1;
  return digestSeed.toString(16).padStart(64, '0');
}

/** One P0 lifecycle witness per floor role, exactly as the compiler demands. */
function floorRecords(): TaskRecordInput[] {
  return [
    {
      projectId: PROJECT_ID,
      recordId: TASK_ID,
      version: 1,
      digest: nextDigest(),
      priority: 'P0',
      authorityClass: 'lifecycle_state',
      inclusionReasons: ['active_task'],
      state: 'current',
    },
    {
      projectId: PROJECT_ID,
      recordId: 'task.acceptance.1',
      version: 1,
      digest: nextDigest(),
      priority: 'P0',
      authorityClass: 'lifecycle_state',
      inclusionReasons: ['acceptance_criterion'],
      state: 'current',
    },
    {
      projectId: PROJECT_ID,
      recordId: 'task.scope.1',
      version: 1,
      digest: nextDigest(),
      priority: 'P0',
      authorityClass: 'lifecycle_state',
      inclusionReasons: ['scope_bound'],
      state: 'current',
    },
    {
      projectId: PROJECT_ID,
      recordId: 'task.stop.1',
      version: 1,
      digest: nextDigest(),
      priority: 'P0',
      authorityClass: 'lifecycle_state',
      inclusionReasons: ['stop_condition'],
      state: 'current',
    },
  ];
}

function compiled(overrides: Record<string, unknown> = {}): CompiledTaskContext {
  digestSeed = 0;
  const result = compileTaskContext({
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    capsuleId: CAPSULE_ID,
    capsuleGeneration: 7,
    dependencyDigest: DEPENDENCY,
    sourceStateDigest: SOURCE_STATE,
    records: floorRecords(),
    ...overrides,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('expected task compilation success');
  return result.value;
}

function ok<T>(value: { ok: true; value: T } | { ok: false; gaps: readonly string[] }): T {
  assert.equal(value.ok, true, JSON.stringify(value));
  if (!value.ok) throw new Error('expected derivation success');
  return value.value;
}

// --- provenance table -------------------------------------------------------

test('every accepted cache key field is classified, both directions', () => {
  const classified = COMPILED_CONTEXT_CACHE_KEY_INPUT_SOURCES.map((entry) => entry.field);
  // Both ways: a new key field must be classified, and a classification may not
  // describe a field the key does not actually hash.
  assert.deepEqual([...classified].sort(), [...COMPILED_CONTEXT_CACHE_KEY_FIELDS].sort());
  for (const entry of COMPILED_CONTEXT_CACHE_KEY_INPUT_SOURCES) {
    assert.ok(
      (COMPILED_CONTEXT_CACHE_KEY_INPUT_ORIGINS as readonly string[]).includes(entry.origin),
      `unknown origin for ${entry.field}`,
    );
    // A sourced field must name the live symbol it came from; an unsourced one
    // must NOT, because a citation is exactly what it lacks.
    // `file.ts:Symbol` or `file.ts:Type.member` — a citation must name a file
    // AND something inside it, so a bare filename is not an acceptable source.
    if (entry.origin === 'unsourced') assert.equal(entry.symbol, null);
    else assert.match(String(entry.symbol), /^[\w./-]+\.ts:\w+(?:\.\w+)*$/);
  }
});

test('bindingGeneration is recorded as unsourced by any compiler', () => {
  assert.deepEqual([...COMPILED_CONTEXT_UNSOURCED_KEY_FIELDS], ['bindingGeneration']);
});

// --- limitsProfile is derived, never labelled -------------------------------

test('limits profile is derived from the compiler limits and stays a legal token', () => {
  const profile = canonicalTaskLimitsProfile(compiled().limits);
  assert.match(profile, COMPILED_CONTEXT_LIMITS_PROFILE);
  // The actual numbers must appear: a profile that did not encode the budget
  // could not distinguish two budgets.
  assert.ok(profile.includes('100000'));
});

test('different limits produce different profiles and therefore different keys', () => {
  const base = compiled();
  const widened = compiled({ limits: { maxBytes: 120_000, maxChars: 100_000 } });
  assert.notEqual(
    canonicalTaskLimitsProfile(base.limits),
    canonicalTaskLimitsProfile(widened.limits),
  );
  const keyA = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(base, { bindingGeneration: 3 })));
  const keyB = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(widened, { bindingGeneration: 3 })));
  assert.equal(keyA.ok && keyB.ok, true);
  if (!keyA.ok || !keyB.ok) throw new Error('expected both keys to derive');
  assert.notEqual(keyA.value.key, keyB.value.key);
});

test('limits profile stays within the accepted profile ceiling at maximum limits', () => {
  const profile = canonicalTaskLimitsProfile({
    maxBytes: TASK_MAX_BYTES_CEILING,
    maxChars: TASK_MAX_CHARS_CEILING,
  });
  assert.ok(profile.length <= COMPILED_CONTEXT_LIMITS_PROFILE_MAX, profile);
  assert.match(profile, COMPILED_CONTEXT_LIMITS_PROFILE);
});

// --- bindingGeneration has no default ---------------------------------------

test('task derivation refuses a missing binding generation instead of defaulting', () => {
  const result = deriveTaskCacheKeyInputs(compiled(), {} as { bindingGeneration: number });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('expected refusal');
  assert.deepEqual([...result.gaps], ['bindingGeneration']);
});

test('task derivation refuses a non-integer or negative binding generation', () => {
  for (const value of [-1, 1.5, Number.NaN, '3' as unknown as number]) {
    const result = deriveTaskCacheKeyInputs(compiled(), { bindingGeneration: value as number });
    assert.equal(result.ok, false, `accepted ${String(value)}`);
  }
});

test('a different binding generation yields a different key', () => {
  const base = compiled();
  const three = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(base, { bindingGeneration: 3 })));
  const four = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(base, { bindingGeneration: 4 })));
  assert.equal(three.ok && four.ok, true);
  if (!three.ok || !four.ok) throw new Error('expected both keys to derive');
  assert.notEqual(three.value.key, four.value.key);
});

// --- faithful projection of compiler output ---------------------------------

test('derived inputs carry the compiler identity verbatim', () => {
  const source = compiled();
  const inputs = ok(deriveTaskCacheKeyInputs(source, { bindingGeneration: 3 }));
  assert.equal(inputs.projectId, source.projectId);
  assert.equal(inputs.purpose, 'task');
  assert.equal(inputs.scopeId, source.taskId);
  assert.equal(inputs.capsuleGeneration, source.capsuleGeneration);
  assert.equal(inputs.sourceStateDigest, source.sourceStateDigest);
  // Versions come from the compiler's own exported constants, not from a
  // number this module chose.
  assert.equal(inputs.compilerVersion, TASK_CONTEXT_COMPILER_VERSION);
  assert.equal(inputs.rendererVersion, TASK_CONTEXT_RENDERER_VERSION);
});

test('the manifest is a faithful projection of the selected records', () => {
  const source = compiled();
  const inputs = ok(deriveTaskCacheKeyInputs(source, { bindingGeneration: 3 }));
  assert.equal(inputs.manifest.length, source.records.length);
  for (const record of source.records) {
    const entry = inputs.manifest.find((item) => item.recordId === record.recordId);
    assert.ok(entry, `missing manifest entry for ${record.recordId}`);
    assert.equal(entry.version, record.version);
    assert.equal(entry.digest, record.digest);
    assert.deepEqual([...entry.inclusionReasons], [...record.inclusionReasons]);
  }
});

test('derived inputs always produce a valid key for a compiled task context', () => {
  const derived = deriveCompiledContextCacheKey(
    ok(deriveTaskCacheKeyInputs(compiled(), { bindingGeneration: 3 })),
  );
  assert.equal(derived.ok, true, JSON.stringify(derived));
});

test('a changed selected record changes the key', () => {
  const base = compiled();
  const shifted = compiled({
    records: [
      ...floorRecords(),
      {
        projectId: PROJECT_ID,
        recordId: 'task.extra.1',
        version: 1,
        digest: nextDigest(),
        priority: 'P3',
        authorityClass: 'evidence_metadata',
        inclusionReasons: ['related_context'],
        state: 'current',
      },
    ],
  });
  const keyA = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(base, { bindingGeneration: 3 })));
  const keyB = deriveCompiledContextCacheKey(ok(deriveTaskCacheKeyInputs(shifted, { bindingGeneration: 3 })));
  assert.equal(keyA.ok && keyB.ok, true);
  if (!keyA.ok || !keyB.ok) throw new Error('expected both keys to derive');
  assert.notEqual(keyA.value.key, keyB.value.key);
});

test('derivation is pure: the compiled context is not mutated', () => {
  const source = compiled();
  const before = JSON.stringify(source);
  deriveTaskCacheKeyInputs(source, { bindingGeneration: 3 });
  assert.equal(JSON.stringify(source), before);
});

// --- purposes that cannot be keyed under v1 ---------------------------------

test('orientation and expansion are declared uncacheable with concrete reasons', () => {
  const coverage = COMPILED_CONTEXT_CACHE_PURPOSE_COVERAGE;
  assert.equal(coverage.task.supported, true);
  assert.equal(coverage.orientation.supported, false);
  assert.equal(coverage.expansion.supported, false);
  // A refusal without a reason is a TODO, not a contract.
  assert.ok(coverage.orientation.gaps.length > 0);
  assert.ok(coverage.expansion.gaps.length > 0);
  assert.ok(coverage.orientation.gaps.includes('capsuleGeneration'));
});
