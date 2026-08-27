import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPILED_CONTEXT_L1_DEFAULT_MAX_BYTES,
  COMPILED_CONTEXT_L1_DEFAULT_MAX_ENTRIES,
  COMPILED_CONTEXT_L1_MAX_ENTRIES_CEILING,
  createCompiledContextL1Cache,
  type CompiledContextCacheEntry,
} from '../compiled-context-cache-l1.js';

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);

function entry(overrides: Partial<CompiledContextCacheEntry> = {}): CompiledContextCacheEntry {
  const payload = overrides.payload ?? '{"records":[]}';
  return {
    key: 'k'.repeat(64),
    payload,
    outputDigest: HEX_A,
    bytes: Buffer.byteLength(payload, 'utf8'),
    ...overrides,
  };
}

test('the ceilings are bounded, frozen constants', () => {
  assert.equal(COMPILED_CONTEXT_L1_DEFAULT_MAX_ENTRIES, 64);
  assert.equal(COMPILED_CONTEXT_L1_DEFAULT_MAX_BYTES, 8 * 1024 * 1024);
  assert.equal(COMPILED_CONTEXT_L1_MAX_ENTRIES_CEILING, 512);
});

test('a stored entry is returned on an exact key hit and counted', () => {
  const cache = createCompiledContextL1Cache();
  assert.equal(cache.get('missing'), null);
  assert.equal(cache.stats().misses, 1);

  const stored = entry({ key: 'key-1' });
  cache.set(stored);
  const hit = cache.get('key-1');
  assert.ok(hit);
  assert.equal(hit.payload, stored.payload);
  assert.equal(hit.outputDigest, stored.outputDigest);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().entries, 1);
});

test('a near-miss key never hits: lookup is exact, never prefix or fuzzy', () => {
  const cache = createCompiledContextL1Cache();
  cache.set(entry({ key: 'key-1' }));
  assert.equal(cache.get('key-'), null);
  assert.equal(cache.get('key-10'), null);
  assert.equal(cache.get('KEY-1'), null);
});

test('entries evict in least-recently-used order once the entry cap is reached', () => {
  const cache = createCompiledContextL1Cache({ maxEntries: 2 });
  cache.set(entry({ key: 'a' }));
  cache.set(entry({ key: 'b' }));
  // Touch 'a' so 'b' becomes least recently used.
  assert.ok(cache.get('a'));
  cache.set(entry({ key: 'c' }));

  assert.ok(cache.get('a'), 'recently used entry must survive');
  assert.equal(cache.get('b'), null, 'least recently used entry must evict');
  assert.ok(cache.get('c'));
  assert.equal(cache.stats().entries, 2);
  assert.equal(cache.stats().evictions, 1);
});

test('the byte cap bounds total retained payload, not just entry count', () => {
  const big = 'x'.repeat(1_000);
  const cache = createCompiledContextL1Cache({ maxEntries: 64, maxBytes: 2_500 });
  cache.set(entry({ key: 'a', payload: big }));
  cache.set(entry({ key: 'b', payload: big }));
  cache.set(entry({ key: 'c', payload: big }));

  const stats = cache.stats();
  assert.ok(stats.bytes <= 2_500, `retained ${stats.bytes} bytes above the cap`);
  assert.equal(stats.entries, 2);
  assert.equal(cache.get('a'), null);
});

test('an entry larger than the whole byte cap is refused rather than emptying the cache', () => {
  const cache = createCompiledContextL1Cache({ maxEntries: 8, maxBytes: 100 });
  cache.set(entry({ key: 'small', payload: 'y'.repeat(50) }));
  const accepted = cache.set(entry({ key: 'huge', payload: 'z'.repeat(500) }));

  assert.equal(accepted, false);
  assert.equal(cache.get('huge'), null);
  assert.ok(cache.get('small'), 'an oversized write must not evict healthy entries');
});

test('an entry whose reported bytes disagree with its payload is rejected as corrupt', () => {
  const cache = createCompiledContextL1Cache();
  const accepted = cache.set(entry({ key: 'bad', payload: 'abc', bytes: 999 }));
  assert.equal(accepted, false);
  assert.equal(cache.get('bad'), null);
  assert.equal(cache.stats().rejected, 1);
});

test('a malformed output digest is rejected rather than stored', () => {
  const cache = createCompiledContextL1Cache();
  assert.equal(cache.set(entry({ key: 'bad', outputDigest: 'nope' })), false);
  assert.equal(cache.set(entry({ key: 'bad2', outputDigest: 'A'.repeat(64) })), false);
  assert.equal(cache.stats().rejected, 2);
});

test('re-setting a key replaces its payload and does not double-count bytes', () => {
  const cache = createCompiledContextL1Cache();
  cache.set(entry({ key: 'a', payload: 'x'.repeat(100) }));
  const first = cache.stats().bytes;
  cache.set(entry({ key: 'a', payload: 'y'.repeat(100), outputDigest: HEX_B }));

  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, first);
  assert.equal(cache.get('a')?.outputDigest, HEX_B);
});

test('clear drops every entry and byte but keeps the cache usable', () => {
  const cache = createCompiledContextL1Cache();
  cache.set(entry({ key: 'a' }));
  cache.clear();

  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
  assert.equal(cache.get('a'), null);
  assert.equal(cache.set(entry({ key: 'b' })), true);
});

test('a returned entry is frozen so a caller cannot mutate cached state in place', () => {
  const cache = createCompiledContextL1Cache();
  cache.set(entry({ key: 'a', payload: 'original' }));
  const hit = cache.get('a');
  assert.ok(hit);
  assert.ok(Object.isFrozen(hit));
  assert.throws(() => {
    (hit as { payload: string }).payload = 'tampered';
  });
  assert.equal(cache.get('a')?.payload, 'original');
});

test('in-flight compiles for one key share a single promise', async () => {
  const cache = createCompiledContextL1Cache();
  let compiles = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const compile = async (): Promise<CompiledContextCacheEntry> => {
    compiles += 1;
    await gate;
    return entry({ key: 'shared' });
  };

  const first = cache.resolve('shared', compile);
  const second = cache.resolve('shared', compile);
  release();
  const [left, right] = await Promise.all([first, second]);

  assert.equal(compiles, 1, 'equal concurrent requests must not compile twice');
  assert.deepEqual(left, right);
  assert.equal(cache.stats().dedupes, 1);
});

test('resolve refuses a compiled entry whose key is not the key that was asked for', async () => {
  // A compiler that returns an entry keyed differently from the request is
  // broken. Storing it would file a payload under a key nobody asked for AND
  // answer the requested key with it, so one wrong compile poisons two keys.
  const cache = createCompiledContextL1Cache();
  await assert.rejects(
    cache.resolve('requested', async () => entry({ key: 'produced' })),
    /compiled_context_l1_key_mismatch/,
  );

  assert.equal(cache.get('requested'), null, 'the requested key must stay empty');
  assert.equal(cache.get('produced'), null, 'the produced key must never be stored either');
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
  assert.equal(cache.stats().rejected, 1);
});

test('a key mismatch does not evict or overwrite the healthy entry already held', async () => {
  const cache = createCompiledContextL1Cache();
  cache.set(entry({ key: 'healthy', payload: 'original' }));
  await assert.rejects(
    cache.resolve('requested', async () => entry({ key: 'healthy', payload: 'tampered' })),
    /compiled_context_l1_key_mismatch/,
  );
  assert.equal(cache.get('healthy')?.payload, 'original');
  assert.equal(cache.stats().entries, 1);
});

test('a failed in-flight compile is not cached and does not poison the next attempt', async () => {
  const cache = createCompiledContextL1Cache();
  await assert.rejects(
    cache.resolve('key', async () => {
      throw new Error('authority_unavailable');
    }),
    /authority_unavailable/,
  );
  assert.equal(cache.get('key'), null);
  assert.equal(cache.stats().entries, 0);

  const recovered = await cache.resolve('key', async () => entry({ key: 'key' }));
  assert.equal(recovered.key, 'key');
});

test('configuration above the ceiling or below one is refused', () => {
  assert.throws(() => createCompiledContextL1Cache({ maxEntries: 0 }));
  assert.throws(() =>
    createCompiledContextL1Cache({ maxEntries: COMPILED_CONTEXT_L1_MAX_ENTRIES_CEILING + 1 }),
  );
  assert.throws(() => createCompiledContextL1Cache({ maxBytes: 0 }));
  assert.throws(() => createCompiledContextL1Cache({ maxEntries: 1.5 }));
});
