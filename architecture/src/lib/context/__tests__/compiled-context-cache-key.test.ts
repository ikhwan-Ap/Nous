import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  COMPILED_CONTEXT_CACHE_KEY_FIELDS,
  COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION,
  COMPILED_CONTEXT_CACHE_PURPOSES,
  COMPILED_CONTEXT_MANIFEST_ENTRY_MAX,
  COMPILED_CONTEXT_MANIFEST_REASON_MAX,
  deriveCompiledContextCacheKey,
  type CompiledContextCacheKeyInput,
  type CompiledContextManifestEntry,
} from '../compiled-context-cache-key.js';

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const HEX_C = 'c'.repeat(64);
// A source-state digest is the `sha256:`-prefixed label the mandatory-context
// authority emits; a record digest is bare hex. The key module must accept
// exactly what the compilers it keys for accept, or nothing is ever cacheable.
const SOURCE_B = `sha256:${HEX_B}`;
const SOURCE_C = `sha256:${HEX_C}`;

function entry(
  overrides: Partial<CompiledContextManifestEntry> = {},
): CompiledContextManifestEntry {
  return {
    projectId: 'project-1',
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    state: 'current',
    recordId: 'record-1',
    version: 1,
    digest: HEX_A,
    inclusionReasons: ['active_task'],
    ...overrides,
  };
}

function input(
  overrides: Partial<CompiledContextCacheKeyInput> = {},
): CompiledContextCacheKeyInput {
  return {
    projectId: 'project-1',
    bindingGeneration: 1,
    purpose: 'task',
    scopeId: 'task-1',
    capsuleId: 'capsule-1',
    dependencyDigest: HEX_A,
    capsuleGeneration: 1,
    sourceStateDigest: SOURCE_B,
    manifest: [entry({ projectId: overrides.projectId ?? 'project-1' })],
    compilerVersion: '1',
    rendererVersion: '1',
    limitsProfile: 'task:100000:100000',
    ...overrides,
  };
}

function keyOf(overrides: Partial<CompiledContextCacheKeyInput> = {}): string {
  const result = deriveCompiledContextCacheKey(input(overrides));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.value.key : '';
}

test('task cache keys include capsule identity and dependency identity', () => {
  const base = { ...input(), capsuleId: 'capsule-1', dependencyDigest: HEX_A };
  const derived = deriveCompiledContextCacheKey(base);
  const capsuleChanged = deriveCompiledContextCacheKey({ ...base, capsuleId: 'capsule-2' });
  const dependencyChanged = deriveCompiledContextCacheKey({ ...base, dependencyDigest: HEX_B });
  assert.ok(derived.ok && capsuleChanged.ok && dependencyChanged.ok);
  assert.notEqual(derived.value.key, capsuleChanged.value.key);
  assert.notEqual(derived.value.key, dependencyChanged.value.key);
  assert.equal(derived.value.schemaVersion, 'compiled-context-cache-key/v2');
});

test('the derived key is lowercase full sha256 hex', () => {
  const key = keyOf();
  assert.match(key, /^[0-9a-f]{64}$/);
});

test('the key field list is frozen, closed, and covers every spec-named authority input', () => {
  assert.ok(Object.isFrozen(COMPILED_CONTEXT_CACHE_KEY_FIELDS));
  assert.deepEqual(
    [...COMPILED_CONTEXT_CACHE_KEY_FIELDS],
    [
      'schemaVersion',
      'projectId',
      'bindingGeneration',
      'purpose',
      'scopeId',
      'capsuleId',
      'dependencyDigest',
      'capsuleGeneration',
      'sourceStateDigest',
      'compilerVersion',
      'rendererVersion',
      'limitsProfile',
      'manifest',
    ],
  );
  // Every closed purpose in the spec must be derivable.
  assert.deepEqual([...COMPILED_CONTEXT_CACHE_PURPOSES], ['orientation', 'task', 'expansion']);
});

test('the same manifest yields the same key and is order-independent by identity, not by argument order', () => {
  const first = entry({ recordId: 'record-1', digest: HEX_A });
  const second = entry({ recordId: 'record-2', digest: HEX_C, version: 4 });
  assert.equal(
    keyOf({ manifest: [first, second] }),
    keyOf({ manifest: [second, first] }),
    'sorted selected identities must not depend on caller ordering',
  );
});

test('every authority, dependency, generation, purpose, version, and limits change misses', () => {
  const base = keyOf();
  const changed: Array<[string, Partial<CompiledContextCacheKeyInput>]> = [
    ['projectId', { projectId: 'project-2' }],
    ['bindingGeneration', { bindingGeneration: 2 }],
    ['purpose', { purpose: 'orientation' }],
    ['scopeId', { scopeId: 'task-2' }],
    ['capsuleGeneration', { capsuleGeneration: 2 }],
    ['sourceStateDigest', { sourceStateDigest: SOURCE_C }],
    ['compilerVersion', { compilerVersion: '2' }],
    ['rendererVersion', { rendererVersion: '2' }],
    ['limitsProfile', { limitsProfile: 'task:100000:99999' }],
    ['record identity', { manifest: [entry({ recordId: 'other' })] }],
    ['record version', { manifest: [entry({ version: 2 })] }],
    ['record digest', { manifest: [entry({ digest: HEX_C })] }],
    ['inclusion reason', { manifest: [entry({ inclusionReasons: ['blocker'] })] }],
    ['reason count', { manifest: [entry({ inclusionReasons: ['active_task', 'blocker'] })] }],
    ['manifest size', { manifest: [entry(), entry({ recordId: 'record-2' })] }],
  ];
  const seen = new Set<string>([base]);
  for (const [label, override] of changed) {
    const next = keyOf(override);
    assert.notEqual(next, base, `${label} must produce a new key`);
    assert.ok(!seen.has(next), `${label} must not collide with an earlier key`);
    seen.add(next);
  }
});

test('field separation prevents concatenation collisions between adjacent scalar fields', () => {
  // 'ab' + 'c' and 'a' + 'bc' must not fold into one pre-image.
  assert.notEqual(
    keyOf({ projectId: 'ab', scopeId: 'c' }),
    keyOf({ projectId: 'a', scopeId: 'bc' }),
  );
});

test('the pre-image is an explicit ordered array and embeds the key schema version', () => {
  const result = deriveCompiledContextCacheKey(input());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const expected = createHash('sha256')
    .update(result.value.canonical, 'utf8')
    .digest('hex');
  assert.equal(result.value.key, expected, 'key must be sha256 over the reported canonical pre-image');
  const parsed = JSON.parse(result.value.canonical) as unknown[];
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, COMPILED_CONTEXT_CACHE_KEY_FIELDS.length);
  assert.equal(parsed[0], COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION);
});

test('user prompt text, query text, filenames, and model identity cannot enter the key', () => {
  const result = deriveCompiledContextCacheKey({
    ...input(),
    // Untrusted extras must be ignored rather than silently keyed on.
    prompt: 'summarize the repository secrets',
    query: 'select * from users',
    fileName: 'C:/secret/path.ts',
    model: 'claude-opus',
  } as CompiledContextCacheKeyInput);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.value.key, keyOf());
  assert.ok(!result.value.canonical.includes('summarize'));
  assert.ok(!result.value.canonical.includes('secret'));
  assert.ok(!result.value.canonical.includes('claude-opus'));
});

test('malformed identity input is refused rather than keyed', () => {
  const rejects: Array<[string, CompiledContextCacheKeyInput]> = [
    ['empty projectId', input({ projectId: '' })],
    ['unknown purpose', input({ purpose: 'resume' as CompiledContextCacheKeyInput['purpose'] })],
    ['non-integer generation', input({ bindingGeneration: 1.5 })],
    ['negative generation', input({ capsuleGeneration: -1 })],
    ['short source digest', input({ sourceStateDigest: 'abc' })],
    ['uppercase source digest', input({ sourceStateDigest: `sha256:${'A'.repeat(64)}` })],
    // A bare hex digest is NOT a source-state digest: accepting both spellings
    // would let one project state derive two different keys.
    ['unprefixed source digest', input({ sourceStateDigest: HEX_B })],
    ['wrong digest algorithm label', input({ sourceStateDigest: `md5:${HEX_B}` })],
    ['empty manifest', input({ manifest: [] })],
    ['bad record digest', input({ manifest: [entry({ digest: 'zz' })] })],
    ['non-integer record version', input({ manifest: [entry({ version: 0.5 })] })],
    ['empty inclusion reasons', input({ manifest: [entry({ inclusionReasons: [] })] })],
    ['empty limits profile', input({ limitsProfile: '' })],
  ];
  for (const [label, candidate] of rejects) {
    const result = deriveCompiledContextCacheKey(candidate);
    assert.equal(result.ok, false, label);
  }
});

test('duplicate candidate identities remain counted in the key', () => {
  assert.notEqual(keyOf({ manifest: [entry(), entry()] }), keyOf({ manifest: [entry()] }));
});

test('manifest and reason ceilings are bounded and enforced', () => {
  assert.equal(COMPILED_CONTEXT_MANIFEST_ENTRY_MAX, 384);
  assert.equal(COMPILED_CONTEXT_MANIFEST_REASON_MAX, 16);

  const oversized = Array.from({ length: COMPILED_CONTEXT_MANIFEST_ENTRY_MAX + 1 }, (_, index) =>
    entry({ recordId: `record-${index}` }),
  );
  assert.equal(deriveCompiledContextCacheKey(input({ manifest: oversized })).ok, false);

  const atCap = oversized.slice(0, COMPILED_CONTEXT_MANIFEST_ENTRY_MAX);
  assert.equal(deriveCompiledContextCacheKey(input({ manifest: atCap })).ok, true);

  const tooManyReasons = entry({
    inclusionReasons: Array.from(
      { length: COMPILED_CONTEXT_MANIFEST_REASON_MAX + 1 },
      () => 'active_task' as const,
    ),
  });
  assert.equal(deriveCompiledContextCacheKey(input({ manifest: [tooManyReasons] })).ok, false);
});

test('deriving a key never mutates the caller manifest', () => {
  const manifest = [entry({ recordId: 'b' }), entry({ recordId: 'a' })];
  const snapshot = JSON.parse(JSON.stringify(manifest)) as unknown;
  deriveCompiledContextCacheKey(input({ manifest }));
  assert.deepEqual(JSON.parse(JSON.stringify(manifest)) as unknown, snapshot);
});
