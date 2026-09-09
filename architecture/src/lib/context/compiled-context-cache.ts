import {
  deriveCompiledContextCacheKey,
  type CompiledContextCachePurpose,
  type CompiledContextManifestEntry,
} from './compiled-context-cache-key.js';
import {
  createCompiledContextL1Cache,
  type CompiledContextL1Cache,
  type CompiledContextL1Options,
} from './compiled-context-cache-l1.js';
import {
  compiledContextOutputDigest, readCompiledContextCacheEntry, writeCompiledContextCacheEntry,
  COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION_CURRENT, type QueryClient,
} from './compiled-context-cache-store.js';
import { withNousEventClient } from '../events/store.js';
import { selectCompiledContextCandidate } from './compiled-context-candidate-reader.js';

/**
 * The read path that binds authority resolution, L1, L2, and deterministic
 * recompilation into one fail-closed flow:
 *
 *   resolve current trusted project/generation + source manifest
 *     -> derive exact key
 *     -> L1 lookup (exact key, verified digest)
 *     -> L2 lookup (verified payload digest/bytes)
 *     -> hit: return
 *     -> miss/reject: compile deterministically
 *     -> idempotent L2 insert, fill L1, return
 *
 * Two laws dominate every branch:
 *
 *  1. Authority first. The manifest is resolved from PostgreSQL authority
 *     BEFORE any cache is consulted, so an authority outage can never be
 *     answered from a cached payload. Cache is acceleration, not a fallback
 *     for missing truth.
 *  2. Cached output equals uncached output, byte for byte. Nothing here
 *     rewrites, re-renders, or re-serializes a payload; a cached payload is
 *     returned as the exact bytes the compiler produced, and any stored byte
 *     that fails verification is discarded rather than served.
 */

export type CompiledContextManifestResolution = {
  projectId: string;
  bindingGeneration: number;
  purpose: CompiledContextCachePurpose;
  scopeId: string;
  capsuleId: string;
  dependencyDigest: string;
  capsuleGeneration: number;
  sourceStateDigest: string;
  manifest: readonly CompiledContextManifestEntry[];
  compilerVersion: string;
  rendererVersion: string;
  limitsProfile: string;
};

export type CompiledContextAuthority = {
  resolve(): Promise<
    { ok: true; value: CompiledContextManifestResolution } | { ok: false; error: string }
  >;
};

export type CompiledContextCompileOutcome =
  | { ok: true; payload: string }
  | { ok: false; code: string };

export type CompiledContextPayloadValidator = (payload: string) => boolean;

export type CompiledContextCompile = () =>
  | CompiledContextCompileOutcome
  | Promise<CompiledContextCompileOutcome>;

/**
 * The nine identity columns a stored row declares about the compile it came
 * from. The manifest is deliberately NOT among them: it is already folded into
 * the key, and re-comparing a 384-entry array on every read would cost more
 * than the recompile the cache exists to avoid. These nine are the scalars that
 * make a payload's provenance checkable at a glance.
 */
export const COMPILED_CONTEXT_IDENTITY_FIELDS = Object.freeze([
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
] as const);

export type CompiledContextCacheIdentity = {
  projectId: string;
  bindingGeneration: number;
  purpose: CompiledContextCachePurpose;
  scopeId: string;
  capsuleId: string;
  dependencyDigest: string;
  capsuleGeneration: number;
  sourceStateDigest: string;
  compilerVersion: string;
  rendererVersion: string;
  limitsProfile: string;
};

/** Project a resolution down to the identity a stored row must agree with. */
export function compiledContextCacheIdentity(
  resolution: CompiledContextManifestResolution,
): CompiledContextCacheIdentity {
  return {
    projectId: resolution.projectId,
    bindingGeneration: resolution.bindingGeneration,
    purpose: resolution.purpose,
    scopeId: resolution.scopeId,
    capsuleId: resolution.capsuleId,
    dependencyDigest: resolution.dependencyDigest,
    capsuleGeneration: resolution.capsuleGeneration,
    sourceStateDigest: resolution.sourceStateDigest,
    compilerVersion: resolution.compilerVersion,
    rendererVersion: resolution.rendererVersion,
    limitsProfile: resolution.limitsProfile,
  };
}

/**
 * Exact, field-by-field agreement between a stored row's declared identity and
 * the resolution just read from authority.
 *
 * The cache key is a digest, so key equality alone is an ASSUMPTION that the
 * pre-image matched. A row written by a differently-configured process, a
 * truncated or mis-derived pre-image, or an outright digest collision can all
 * present bytes under a key the caller asked for while describing a different
 * compile. Comparing the identity the row itself carries turns that assumption
 * into a check, and a row that fails it is discarded rather than served.
 */
export function compiledContextIdentityMatches(
  // Accepts a loose shape deliberately: the value crosses a boundary from a
  // durable row, so it is validated rather than trusted, even though the L2
  // contract declares it required.
  stored: Partial<CompiledContextCacheIdentity> | null | undefined,
  active: CompiledContextCacheIdentity,
): boolean {
  if (!stored || typeof stored !== 'object') return false;
  return COMPILED_CONTEXT_IDENTITY_FIELDS.every((field) => stored[field] === active[field]);
}

/**
 * A verified L2 hit: the payload bytes plus the identity the stored row
 * declares, carried FLAT rather than nested.
 *
 * Flat is deliberate and load-bearing. It is exactly the shape
 * `readCompiledContextCacheEntry` already returns, so the production store
 * satisfies this contract with no adapter in between — and an adapter is
 * precisely where a renamed, defaulted, or recomputed field would silently
 * manufacture agreement between a row and a resolution that do not actually
 * match. The identity fields are REQUIRED, so an L2 that omits them is a
 * compile error rather than a cache that quietly never hits.
 */
export type CompiledContextL2Entry = CompiledContextCacheIdentity & {
  payload: string;
  outputDigest: string;
};

export type CompiledContextL2Read =
  | { ok: true; status: 'miss' }
  | { ok: true; status: 'hit'; entry: CompiledContextL2Entry }
  | { ok: true; status: 'corrupt'; reason: string }
  | { ok: false; error: string };

export type CompiledContextL2Write =
  | { ok: true; status: 'inserted' | 'deduped' }
  | { ok: false; error: string };

export type CompiledContextL2 = {
  read(key: string): Promise<CompiledContextL2Read>;
  write(
    key: string,
    payload: string,
    outputDigest: string,
    resolution: CompiledContextManifestResolution,
  ): Promise<CompiledContextL2Write>;
};

export type CompiledContextCacheStats = {
  l1Hits: number;
  l2Hits: number;
  compiles: number;
  corrupt: number;
  storeErrors: number;
  conflicts: number;
};

export type CompiledContextCacheResult =
  | {
      ok: true;
      source: 'l1' | 'l2' | 'compiled';
      cached: boolean;
      key: string;
      payload: string;
      outputDigest: string;
    }
  | { ok: false; error: string };

export type CompiledContextCacheOptions = {
  l2: CompiledContextL2;
  l1?: CompiledContextL1Options;
};

export type CompiledContextCache = {
  get(
    authority: CompiledContextAuthority,
    compile: CompiledContextCompile,
    validatePayload?: CompiledContextPayloadValidator,
  ): Promise<CompiledContextCacheResult>;
  clearL1(): void;
  stats(): CompiledContextCacheStats;
};

/** One cache per server lifetime; the shared event pool owns connections. */
export function createPostgresCompiledContextCache(options: {
  databaseUrl?: string;
  client?: QueryClient;
}): CompiledContextCache {
  return createCompiledContextCache({ l2: {
    async read(key) {
      const result = await withNousEventClient(
        (client) => readCompiledContextCacheEntry(key, { client }), options.databaseUrl ?? '', options.client);
      return result.ok ? result.value : { ok: false, error: 'compiled_context_cache_read_failed' };
    },
    async write(key, payload, outputDigest, resolution) {
      const result = await withNousEventClient((client) => writeCompiledContextCacheEntry({
        ...resolution, cacheKey: key, keySchemaVersion: COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION_CURRENT,
        payload, outputDigest,
      }, { client }), options.databaseUrl ?? '', options.client);
      return result.ok ? result.value : { ok: false, error: 'compiled_context_cache_write_failed' };
    },
  } });
}

export function createCompiledContextCache(
  options: CompiledContextCacheOptions,
): CompiledContextCache {
  const l1: CompiledContextL1Cache = createCompiledContextL1Cache(options.l1);
  const inFlight = new Map<string, Promise<CompiledContextCacheResult>>();
  let l1Hits = 0;
  let l2Hits = 0;
  let compiles = 0;
  let corrupt = 0;
  let storeErrors = 0;
  let conflicts = 0;

  async function load(
    key: string,
    resolution: CompiledContextManifestResolution,
    compile: CompiledContextCompile,
    validatePayload?: CompiledContextPayloadValidator,
  ): Promise<CompiledContextCacheResult> {
    // L2. A corrupt or unreadable row must never short-circuit into a hit.
    let durable: CompiledContextL2Read;
    try {
      durable = await options.l2.read(key);
    } catch {
      durable = { ok: false, error: 'compiled_context_cache_read_failed' };
    }

    if (durable.ok && durable.status === 'hit') {
      const entry = durable.entry;
      // Re-verify at the boundary rather than trusting the level below: the
      // bytes must hash to the digest they claim, AND the row must declare the
      // same compile identity the caller just resolved from authority. Digest
      // agreement alone only proves the row is internally consistent — it says
      // nothing about whether it describes THIS compile.
      const selected = selectCompiledContextCandidate(key, compiledContextCacheIdentity(resolution),
        [{ ...entry, cacheKey: key }]);
      if (selected.status === 'hit' && (!validatePayload || validatePayload(entry.payload))) {
        l2Hits += 1;
        l1.set({
          key,
          payload: entry.payload,
          outputDigest: entry.outputDigest,
          bytes: Buffer.byteLength(entry.payload, 'utf8'),
        });
        return {
          ok: true,
          source: 'l2',
          cached: true,
          key,
          payload: entry.payload,
          outputDigest: entry.outputDigest,
        };
      }
      corrupt += 1;
    } else if (durable.ok && durable.status === 'corrupt') {
      corrupt += 1;
    } else if (!durable.ok) {
      storeErrors += 1;
    }

    // Miss, corruption, or store failure: recompile from current authority.
    compiles += 1;
    const compiled = await compile();
    if (!compiled.ok) {
      // Overflow or incomplete context produces no executable cache row.
      return { ok: false, error: compiled.code };
    }

    const payload = compiled.payload;
    if (validatePayload && !validatePayload(payload)) return { ok: false, error: 'context_incomplete' };
    const outputDigest = compiledContextOutputDigest(payload);

    let write: CompiledContextL2Write;
    try {
      write = await options.l2.write(key, payload, outputDigest, resolution);
    } catch {
      write = { ok: false, error: 'compiled_context_cache_write_failed' };
    }

    if (!write.ok) {
      if (write.error === 'deterministic_compilation_conflict') {
        // Two different outputs for one key means determinism broke. Refuse
        // rather than pick a winner or overwrite a committed row.
        conflicts += 1;
        return { ok: false, error: 'deterministic_compilation_conflict' };
      }
      // A cache write failure is not an authority failure: serve the freshly
      // compiled bytes uncached and report that they were not stored.
      storeErrors += 1;
      return { ok: true, source: 'compiled', cached: false, key, payload, outputDigest };
    }

    l1.set({ key, payload, outputDigest, bytes: Buffer.byteLength(payload, 'utf8') });
    return { ok: true, source: 'compiled', cached: true, key, payload, outputDigest };
  }

  async function get(
    authority: CompiledContextAuthority,
    compile: CompiledContextCompile,
    validatePayload?: CompiledContextPayloadValidator,
  ): Promise<CompiledContextCacheResult> {
    // Authority BEFORE cache. Without a current resolved manifest there is no
    // key, so no cached payload is reachable during an outage.
    let resolved: Awaited<ReturnType<CompiledContextAuthority['resolve']>>;
    try {
      resolved = await authority.resolve();
    } catch {
      return { ok: false, error: 'context_incomplete' };
    }
    if (!resolved.ok) return { ok: false, error: 'context_incomplete' };

    const derived = deriveCompiledContextCacheKey(resolved.value);
    if (!derived.ok) return { ok: false, error: 'context_incomplete' };
    const key = derived.value.key;

    // Validation belongs to this request. Another caller may have populated
    // this exact key with no validator or a different validation policy.
    const memory = l1.get(key);
    if (memory && (!validatePayload || validatePayload(memory.payload))) {
      l1Hits += 1;
      return {
        ok: true,
        source: 'l1',
        cached: true,
        key,
        payload: memory.payload,
        outputDigest: memory.outputDigest,
      };
    }

    // Share compilation, never another caller's payload-validation decision.
    const pending = inFlight.get(key);
    if (pending) {
      const shared = await pending;
      if (shared.ok && validatePayload && !validatePayload(shared.payload)) {
        return { ok: false, error: 'context_incomplete' };
      }
      return shared;
    }

    const task = load(key, resolved.value, compile, validatePayload).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, task);
    return task;
  }

  return {
    get,
    clearL1: () => l1.clear(),
    stats: () => ({ l1Hits, l2Hits, compiles, corrupt, storeErrors, conflicts }),
  };
}
