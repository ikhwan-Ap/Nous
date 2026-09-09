import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planCompiledContextCacheRetention,
  type CompiledContextCacheRetentionEntry,
  type CompiledContextCacheRetentionInput,
} from '../compiled-context-cache-retention.js';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const KEY_C = 'c'.repeat(64);
const KEY_D = 'd'.repeat(64);
const KEY_E = 'e'.repeat(64);
const KEY_F = 'f'.repeat(64);

function entry(
  overrides: Partial<CompiledContextCacheRetentionEntry> = {},
): CompiledContextCacheRetentionEntry {
  return {
    cacheKey: KEY_A,
    projectId: 'project-1',
    bindingGeneration: 4,
    purpose: 'task',
    scopeId: 'task-1',
    capsuleId: 'capsule-1', dependencyDigest: 'e'.repeat(64),
    sourceStateDigest: `sha256:${'a'.repeat(64)}`,
    capsuleGeneration: 2,
    keySchemaVersion: 'compiled-context-cache-key/v1',
    compilerVersion: 'context-task/v1',
    rendererVersion: 'context-task-json/v1',
    limitsProfile: 'task:262144:262144',
    lastUsedAtEpochMs: 5_000,
    outputBytes: 100,
    ...overrides,
  };
}

function input(
  overrides: Partial<CompiledContextCacheRetentionInput> = {},
): CompiledContextCacheRetentionInput {
  return {
    projectId: 'project-1',
    currentBindingGeneration: 4,
    currentKeySchemaVersion: 'compiled-context-cache-key/v1',
    currentCompilerVersion: 'context-task/v1',
    currentRendererVersion: 'context-task-json/v1',
    currentLimitsProfile: 'task:262144:262144',
    activeScopes: [{ purpose: 'task', scopeId: 'task-1', capsuleGeneration: 2 }],
    staleBeforeEpochMs: 1_000,
    maxEntries: 10,
    maxBytes: 10_000,
    maxDeletes: 10,
    entries: [],
    ...overrides,
  };
}

test('planner handles the frozen 10000 metadata-row ceiling in one bounded batch', () => {
  const entries = Array.from({ length: 10000 }, (_, i) => entry({
    cacheKey: i.toString(16).padStart(64, '0'), bindingGeneration: 1,
  }));
  const start = performance.now();
  const result = planCompiledContextCacheRetention(input({ entries, maxDeletes: 512 }));
  assert.ok(result.ok);
  assert.equal(result.value.deletions.length, 512);
  assert.equal(result.value.truncated, true);
  assert.ok(performance.now() - start < 5000, 'bounded metadata planning must not stall one-shot worker');
});

test('active plans with distinct binding generations retain their exact capsule scopes', () => {
  const a = entry();
  const b = entry({ cacheKey: KEY_B, bindingGeneration: 9, capsuleId: 'capsule-2' });
  const stale = entry({ cacheKey: KEY_C, capsuleId: 'old-capsule' });
  const result = planCompiledContextCacheRetention(input({
    currentBindingGeneration: undefined,
    activeScopes: [a, b].map((row) => ({ purpose: row.purpose, scopeId: row.scopeId,
      bindingGeneration: row.bindingGeneration, capsuleId: row.capsuleId,
      capsuleGeneration: row.capsuleGeneration, dependencyDigest: row.dependencyDigest,
      sourceStateDigest: row.sourceStateDigest })),
    entries: [a, b, stale],
  }));
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.deletions, [{ cacheKey: KEY_C, reason: 'inactive_scope' }]);
  assert.equal(result.value.retainedEntries, 2);
});

test('scoped retention rejects missing or malformed source-state identity on either side', () => {
  for (const sourceStateDigest of [undefined, '', 'a'.repeat(64), `sha256:${'A'.repeat(64)}`]) {
    for (const side of ['entry', 'scope'] as const) {
      const row = entry(side === 'entry' ? { sourceStateDigest } : {});
      const scope = entry(side === 'scope' ? { sourceStateDigest } : {});
      assert.deepEqual(planCompiledContextCacheRetention(input({
        currentBindingGeneration: undefined, entries: [row], activeScopes: [scope],
      })), { ok: false, code: 'invalid_input' }, `${side}: ${sourceStateDigest}`);
    }
  }
});

test('scoped retention does not alias two floor snapshots of the same capsule', () => {
  const active = entry();
  const stale = entry({ cacheKey: KEY_B, sourceStateDigest: `sha256:${'b'.repeat(64)}` });
  const result = planCompiledContextCacheRetention(input({
    currentBindingGeneration: undefined, activeScopes: [active], entries: [active, stale],
  }));
  assert.ok(result.ok);
  assert.deepEqual(result.value.deletions, [{ cacheKey: KEY_B, reason: 'inactive_scope' }]);
  assert.equal(result.value.retainedEntries, 1);
});

test('plans invalid generation, retired version, inactive scope, and age before byte pressure', () => {
  const result = planCompiledContextCacheRetention(input({
    maxEntries: 2,
    maxBytes: 250,
    entries: [
      entry({ cacheKey: KEY_F, lastUsedAtEpochMs: 6_000 }),
      entry({ cacheKey: KEY_E, lastUsedAtEpochMs: 5_500 }),
      entry({ cacheKey: KEY_A, bindingGeneration: 3, lastUsedAtEpochMs: 4_000 }),
      entry({ cacheKey: KEY_B, compilerVersion: 'context-task/v0', lastUsedAtEpochMs: 3_000 }),
      entry({ cacheKey: KEY_C, scopeId: 'task-closed', lastUsedAtEpochMs: 2_000 }),
      entry({ cacheKey: KEY_D, lastUsedAtEpochMs: 900 }),
    ],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [
    { cacheKey: KEY_A, reason: 'generation_mismatch' },
    { cacheKey: KEY_B, reason: 'retired_version' },
    { cacheKey: KEY_C, reason: 'inactive_scope' },
    { cacheKey: KEY_D, reason: 'expired' },
  ]);
  assert.equal(result.value.truncated, false);
  assert.equal(result.value.retainedEntries, 2);
  assert.equal(result.value.retainedBytes, 200);
});

test('uses deterministic oldest-first pressure eviction with cache key as the tie breaker', () => {
  const result = planCompiledContextCacheRetention(input({
    maxEntries: 2,
    maxBytes: 250,
    entries: [
      entry({ cacheKey: KEY_D, lastUsedAtEpochMs: 4_000 }),
      entry({ cacheKey: KEY_C, lastUsedAtEpochMs: 4_000 }),
      entry({ cacheKey: KEY_B, lastUsedAtEpochMs: 5_000 }),
      entry({ cacheKey: KEY_A, lastUsedAtEpochMs: 6_000 }),
    ],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [
    { cacheKey: KEY_C, reason: 'pressure' },
    { cacheKey: KEY_D, reason: 'pressure' },
  ]);
  assert.equal(result.value.retainedEntries, 2);
  assert.equal(result.value.retainedBytes, 200);
});

test('keeps current active fresh entries when the cache is below its caps', () => {
  const result = planCompiledContextCacheRetention(input({
    entries: [entry({ cacheKey: KEY_A }), entry({ cacheKey: KEY_B })],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, []);
  assert.equal(result.value.retainedEntries, 2);
  assert.equal(result.value.retainedBytes, 200);
});

test('never plans a deletion across project scope', () => {
  const result = planCompiledContextCacheRetention(input({
    entries: [entry({ projectId: 'project-2', bindingGeneration: 1 })],
  }));

  assert.deepEqual(result, { ok: false, code: 'cross_project_entry' });
});

test('bounds each plan and reports remaining eligible work', () => {
  const result = planCompiledContextCacheRetention(input({
    maxDeletes: 2,
    entries: [
      entry({ cacheKey: KEY_C, bindingGeneration: 1 }),
      entry({ cacheKey: KEY_B, bindingGeneration: 2 }),
      entry({ cacheKey: KEY_A, bindingGeneration: 3 }),
    ],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [
    { cacheKey: KEY_A, reason: 'generation_mismatch' },
    { cacheKey: KEY_B, reason: 'generation_mismatch' },
  ]);
  assert.equal(result.value.truncated, true);
  assert.equal(result.value.retainedEntries, 1);
  assert.equal(result.value.retainedBytes, 100);
});

test('refuses malformed bounds, duplicate keys, and unbounded candidate sets', () => {
  assert.deepEqual(
    planCompiledContextCacheRetention(input({ maxDeletes: 0 })),
    { ok: false, code: 'invalid_limits' },
  );
  assert.deepEqual(
    planCompiledContextCacheRetention(input({ maxBytes: -1 })),
    { ok: false, code: 'invalid_limits' },
  );
  assert.deepEqual(
    planCompiledContextCacheRetention(input({
      entries: [entry({ cacheKey: KEY_A }), entry({ cacheKey: KEY_A })],
    })),
    { ok: false, code: 'duplicate_cache_key' },
  );
  assert.deepEqual(
    planCompiledContextCacheRetention(input({
      entries: Array.from({ length: 10_001 }, (_, index) => entry({
        cacheKey: index.toString(16).padStart(64, '0'),
      })),
    })),
    { ok: false, code: 'too_many_entries' },
  );
});

test('snapshots each candidate before validation so a getter cannot swap the deletion target', () => {
  let cacheKeyReads = 0;
  let generationReads = 0;
  const candidate = entry({ bindingGeneration: 3 });
  Object.defineProperties(candidate, {
    cacheKey: {
      enumerable: true,
      get() {
        cacheKeyReads += 1;
        return cacheKeyReads === 1 ? KEY_A : 'not-a-cache-key';
      },
    },
    bindingGeneration: {
      enumerable: true,
      get() {
        generationReads += 1;
        return generationReads === 1 ? 3 : 4;
      },
    },
  });

  const result = planCompiledContextCacheRetention(input({ entries: [candidate] }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [
    { cacheKey: KEY_A, reason: 'generation_mismatch' },
  ]);
  assert.equal(cacheKeyReads, 1);
  assert.equal(generationReads, 1);
});

test('refuses an uncloneable proxy instead of planning from mutable live input', () => {
  const candidate = new Proxy(entry({ bindingGeneration: 3 }), {});
  assert.deepEqual(
    planCompiledContextCacheRetention(input({ entries: [candidate] })),
    { ok: false, code: 'invalid_input' },
  );
});

test('bounds active scopes as well as candidate entries', () => {
  const activeScopes = Array.from({ length: 10_001 }, (_, index) => ({
    purpose: 'task' as const,
    scopeId: `task-${index}`,
    capsuleGeneration: 1,
  }));
  assert.deepEqual(
    planCompiledContextCacheRetention(input({ activeScopes })),
    { ok: false, code: 'too_many_active_scopes' },
  );
});

test('refuses impossible stored byte counts before accounting loses precision', () => {
  assert.deepEqual(
    planCompiledContextCacheRetention(input({
      entries: [entry({ outputBytes: Number.MAX_SAFE_INTEGER })],
    })),
    { ok: false, code: 'invalid_input' },
  );
});

test('reports pressure truncation when the delete cap cannot reach the hard cache cap', () => {
  const result = planCompiledContextCacheRetention(input({
    maxEntries: 1,
    maxDeletes: 1,
    entries: [
      entry({ cacheKey: KEY_A, lastUsedAtEpochMs: 2_000 }),
      entry({ cacheKey: KEY_B, lastUsedAtEpochMs: 3_000 }),
      entry({ cacheKey: KEY_C, lastUsedAtEpochMs: 4_000 }),
    ],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [{ cacheKey: KEY_A, reason: 'pressure' }]);
  assert.equal(result.value.retainedEntries, 2);
  assert.equal(result.value.truncated, true);
});

test('retains an entry exactly on the expiry boundary and includes purpose in active scope identity', () => {
  const result = planCompiledContextCacheRetention(input({
    entries: [
      entry({ cacheKey: KEY_A, lastUsedAtEpochMs: 1_000 }),
      entry({ cacheKey: KEY_B, purpose: 'orientation', lastUsedAtEpochMs: 1_001 }),
    ],
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.value.deletions, [{ cacheKey: KEY_B, reason: 'inactive_scope' }]);
});

test('returns a deeply frozen plan detached from caller-owned arrays', () => {
  const entries = [entry({ cacheKey: KEY_A, bindingGeneration: 3 })];
  const result = planCompiledContextCacheRetention(input({ entries }));

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  entries[0]!.cacheKey = KEY_B;
  assert.equal(result.value.deletions[0]?.cacheKey, KEY_A);
  assert.ok(Object.isFrozen(result.value));
  assert.ok(Object.isFrozen(result.value.deletions));
  assert.ok(Object.isFrozen(result.value.deletions[0]));
});
