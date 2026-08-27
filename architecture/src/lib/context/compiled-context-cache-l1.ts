/**
 * L1: bounded process-memory compiled-context cache with promise dedupe.
 *
 * This level is disposable acceleration and never authority. It is exact-key
 * only, bounded by both entry count and retained bytes, and it holds nothing
 * across a restart. Losing it must change no truth: every miss simply falls
 * through to L2 or a deterministic recompile.
 *
 * Exact LRU lives here rather than in L2 on purpose. Recency is cheap in
 * memory and would cost a durable write on every hit in PostgreSQL.
 */

export const COMPILED_CONTEXT_L1_DEFAULT_MAX_ENTRIES = 64;
export const COMPILED_CONTEXT_L1_DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
export const COMPILED_CONTEXT_L1_MAX_ENTRIES_CEILING = 512;

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;

export type CompiledContextCacheEntry = {
  key: string;
  payload: string;
  outputDigest: string;
  bytes: number;
};

export type CompiledContextL1Stats = {
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  evictions: number;
  rejected: number;
  dedupes: number;
};

export type CompiledContextL1Options = {
  maxEntries?: number;
  maxBytes?: number;
};

export type CompiledContextL1Cache = {
  get(key: string): Readonly<CompiledContextCacheEntry> | null;
  set(entry: CompiledContextCacheEntry): boolean;
  resolve(
    key: string,
    compile: () => Promise<CompiledContextCacheEntry>,
  ): Promise<Readonly<CompiledContextCacheEntry>>;
  clear(): void;
  stats(): CompiledContextL1Stats;
};

function requirePositiveInteger(value: number, label: string, ceiling: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) {
    throw new Error(`compiled_context_l1_invalid_${label}`);
  }
  return value;
}

export function createCompiledContextL1Cache(
  options: CompiledContextL1Options = {},
): CompiledContextL1Cache {
  const maxEntries = requirePositiveInteger(
    options.maxEntries ?? COMPILED_CONTEXT_L1_DEFAULT_MAX_ENTRIES,
    'max_entries',
    COMPILED_CONTEXT_L1_MAX_ENTRIES_CEILING,
  );
  const maxBytes = requirePositiveInteger(
    options.maxBytes ?? COMPILED_CONTEXT_L1_DEFAULT_MAX_BYTES,
    'max_bytes',
    Number.MAX_SAFE_INTEGER,
  );

  // A Map preserves insertion order, so delete+set moves a key to the most
  // recent position and the first key is always the least recently used.
  const entries = new Map<string, Readonly<CompiledContextCacheEntry>>();
  const inFlight = new Map<string, Promise<Readonly<CompiledContextCacheEntry>>>();
  let bytes = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let rejected = 0;
  let dedupes = 0;

  function drop(key: string): void {
    const existing = entries.get(key);
    if (!existing) return;
    entries.delete(key);
    bytes -= existing.bytes;
  }

  function get(key: string): Readonly<CompiledContextCacheEntry> | null {
    const found = typeof key === 'string' ? entries.get(key) : undefined;
    if (!found) {
      misses += 1;
      return null;
    }
    // Refresh recency.
    entries.delete(key);
    entries.set(key, found);
    hits += 1;
    return found;
  }

  function set(entry: CompiledContextCacheEntry): boolean {
    // Validate before touching any accounting: a corrupt candidate must not
    // be able to evict a healthy entry as a side effect of being rejected.
    if (
      !entry ||
      typeof entry.key !== 'string' ||
      entry.key.length === 0 ||
      typeof entry.payload !== 'string' ||
      typeof entry.outputDigest !== 'string' ||
      !LOWERCASE_SHA256.test(entry.outputDigest) ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes < 0 ||
      entry.bytes !== Buffer.byteLength(entry.payload, 'utf8')
    ) {
      rejected += 1;
      return false;
    }
    if (entry.bytes > maxBytes) {
      rejected += 1;
      return false;
    }

    drop(entry.key);
    const frozen = Object.freeze({ ...entry });
    entries.set(frozen.key, frozen);
    bytes += frozen.bytes;

    while (entries.size > maxEntries || bytes > maxBytes) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      // Never evict the entry just written: it is the most recent, and the
      // oversize case is already refused above.
      if (oldest.value === frozen.key && entries.size === 1) break;
      drop(oldest.value);
      evictions += 1;
    }
    return true;
  }

  async function resolve(
    key: string,
    compile: () => Promise<CompiledContextCacheEntry>,
  ): Promise<Readonly<CompiledContextCacheEntry>> {
    const cached = entries.get(key);
    if (cached) {
      entries.delete(key);
      entries.set(key, cached);
      hits += 1;
      return cached;
    }
    const pending = inFlight.get(key);
    if (pending) {
      dedupes += 1;
      return pending;
    }

    const task = (async () => {
      const produced = await compile();
      // A compiler that answers a DIFFERENT key than the one requested is
      // broken, and the damage is doubled if the result is stored: the payload
      // would be filed under a key nobody asked for AND handed back as the
      // answer to the requested key. Refuse without storing, and surface the
      // failure rather than silently serving a mismatched payload — unlike a
      // capacity rejection, this is not a cache miss, it is a broken compile.
      if (!produced || typeof produced.key !== 'string' || produced.key !== key) {
        rejected += 1;
        throw new Error('compiled_context_l1_key_mismatch');
      }
      set(produced);
      // Return the frozen stored copy when it was accepted, otherwise the
      // compiled value itself: a rejected cache write must not fail the
      // caller's compile, because caching is acceleration, not authority.
      return entries.get(produced.key) ?? Object.freeze({ ...produced });
    })().finally(() => {
      inFlight.delete(key);
    });

    inFlight.set(key, task);
    return task;
  }

  function clear(): void {
    entries.clear();
    bytes = 0;
  }

  function stats(): CompiledContextL1Stats {
    return { entries: entries.size, bytes, hits, misses, evictions, rejected, dedupes };
  }

  return { get, set, resolve, clear, stats };
}
