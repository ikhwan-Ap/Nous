import {
  COMPILED_CONTEXT_CACHE_PURPOSES,
  COMPILED_CONTEXT_LIMITS_PROFILE,
} from './compiled-context-cache-key.js';
import { COMPILED_CONTEXT_PAYLOAD_MAX_BYTES } from './compiled-context-cache-store.js';

/**
 * Pure L2 retention planner for disposable compiled-context cache rows.
 *
 * The planner performs no query, deletion, clock read, or policy selection. A
 * future janitor resolves a trusted project snapshot plus frozen limits, then
 * executes only this bounded project-scoped plan. Deleting a cache row changes
 * latency only; it never emits lifecycle truth or mutates an entry in place.
 */

export const COMPILED_CONTEXT_RETENTION_ENTRY_MAX = 10_000;
export const COMPILED_CONTEXT_RETENTION_ACTIVE_SCOPE_MAX = 10_000;
export const COMPILED_CONTEXT_RETENTION_DELETE_MAX = 512;

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_LABEL = /^[A-Za-z0-9_.:/-]{1,64}$/;
const PURPOSES = new Set<string>(COMPILED_CONTEXT_CACHE_PURPOSES);

export type CompiledContextCacheRetentionPurpose =
  (typeof COMPILED_CONTEXT_CACHE_PURPOSES)[number];

export type CompiledContextCacheRetentionEntry = {
  cacheKey: string;
  projectId: string;
  bindingGeneration: number;
  purpose: CompiledContextCacheRetentionPurpose;
  scopeId: string;
  capsuleGeneration: number;
  keySchemaVersion: string;
  compilerVersion: string;
  rendererVersion: string;
  limitsProfile: string;
  lastUsedAtEpochMs: number;
  outputBytes: number;
};

export type CompiledContextCacheActiveScope = {
  purpose: CompiledContextCacheRetentionPurpose;
  scopeId: string;
  capsuleGeneration: number;
};

export type CompiledContextCacheRetentionInput = {
  projectId: string;
  currentBindingGeneration: number;
  currentKeySchemaVersion: string;
  currentCompilerVersion: string;
  currentRendererVersion: string;
  currentLimitsProfile: string;
  activeScopes: readonly CompiledContextCacheActiveScope[];
  staleBeforeEpochMs: number;
  maxEntries: number;
  maxBytes: number;
  maxDeletes: number;
  entries: readonly CompiledContextCacheRetentionEntry[];
};

export type CompiledContextCacheRetentionReason =
  | 'generation_mismatch'
  | 'retired_version'
  | 'inactive_scope'
  | 'expired'
  | 'pressure';

export type CompiledContextCacheRetentionPlan = Readonly<{
  deletions: readonly Readonly<{
    cacheKey: string;
    reason: CompiledContextCacheRetentionReason;
  }>[];
  retainedEntries: number;
  retainedBytes: number;
  truncated: boolean;
}>;

export type CompiledContextCacheRetentionResult =
  | { ok: true; value: CompiledContextCacheRetentionPlan }
  | {
      ok: false;
      code:
        | 'invalid_input'
        | 'invalid_limits'
        | 'too_many_entries'
        | 'too_many_active_scopes'
        | 'cross_project_entry'
        | 'duplicate_cache_key';
    };

type ClassifiedEntry = {
  entry: CompiledContextCacheRetentionEntry;
  reason: Exclude<CompiledContextCacheRetentionReason, 'pressure'> | null;
};

const RETENTION_PRIORITY = Object.freeze({
  generation_mismatch: 0,
  retired_version: 1,
  inactive_scope: 2,
  expired: 3,
} as const);

function isGeneration(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isValidPurpose(
  value: unknown,
): value is CompiledContextCacheRetentionPurpose {
  return typeof value === 'string' && PURPOSES.has(value);
}

function isValidVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION_LABEL.test(value);
}

function isValidLimitsProfile(value: unknown): value is string {
  return typeof value === 'string' && COMPILED_CONTEXT_LIMITS_PROFILE.test(value);
}

function isValidActiveScope(value: unknown): value is CompiledContextCacheActiveScope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CompiledContextCacheActiveScope>;
  return (
    isValidPurpose(candidate.purpose)
    && typeof candidate.scopeId === 'string'
    && IDENTIFIER.test(candidate.scopeId)
    && isGeneration(candidate.capsuleGeneration)
  );
}

function isValidEntry(value: unknown): value is CompiledContextCacheRetentionEntry {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CompiledContextCacheRetentionEntry>;
  return (
    typeof candidate.cacheKey === 'string'
    && LOWERCASE_SHA256.test(candidate.cacheKey)
    && typeof candidate.projectId === 'string'
    && IDENTIFIER.test(candidate.projectId)
    && isGeneration(candidate.bindingGeneration)
    && isValidPurpose(candidate.purpose)
    && typeof candidate.scopeId === 'string'
    && IDENTIFIER.test(candidate.scopeId)
    && isGeneration(candidate.capsuleGeneration)
    && isValidVersion(candidate.keySchemaVersion)
    && isValidVersion(candidate.compilerVersion)
    && isValidVersion(candidate.rendererVersion)
    && isValidLimitsProfile(candidate.limitsProfile)
    && isNonNegativeSafeInteger(candidate.lastUsedAtEpochMs)
    && isNonNegativeSafeInteger(candidate.outputBytes)
    && candidate.outputBytes <= COMPILED_CONTEXT_PAYLOAD_MAX_BYTES
  );
}

function activeScopeKey(scope: CompiledContextCacheActiveScope): string {
  return `${scope.purpose}\0${scope.scopeId}\0${scope.capsuleGeneration}`;
}

function compareOldest(
  left: CompiledContextCacheRetentionEntry,
  right: CompiledContextCacheRetentionEntry,
): number {
  if (left.lastUsedAtEpochMs !== right.lastUsedAtEpochMs) {
    return left.lastUsedAtEpochMs - right.lastUsedAtEpochMs;
  }
  return left.cacheKey < right.cacheKey ? -1 : left.cacheKey > right.cacheKey ? 1 : 0;
}

function classify(
  entry: CompiledContextCacheRetentionEntry,
  input: CompiledContextCacheRetentionInput,
  activeScopes: ReadonlySet<string>,
): ClassifiedEntry {
  if (entry.bindingGeneration !== input.currentBindingGeneration) {
    return { entry, reason: 'generation_mismatch' };
  }
  if (
    entry.keySchemaVersion !== input.currentKeySchemaVersion
    || entry.compilerVersion !== input.currentCompilerVersion
    || entry.rendererVersion !== input.currentRendererVersion
    || entry.limitsProfile !== input.currentLimitsProfile
  ) {
    return { entry, reason: 'retired_version' };
  }
  if (!activeScopes.has(activeScopeKey(entry))) {
    return { entry, reason: 'inactive_scope' };
  }
  if (entry.lastUsedAtEpochMs < input.staleBeforeEpochMs) {
    return { entry, reason: 'expired' };
  }
  return { entry, reason: null };
}

export function planCompiledContextCacheRetention(
  input: CompiledContextCacheRetentionInput,
): CompiledContextCacheRetentionResult {
  let captured: CompiledContextCacheRetentionInput;
  try {
    // Read each outer field once. This prevents an outer getter from swapping an
    // array or policy value between validation and planning.
    captured = {
      projectId: input.projectId,
      currentBindingGeneration: input.currentBindingGeneration,
      currentKeySchemaVersion: input.currentKeySchemaVersion,
      currentCompilerVersion: input.currentCompilerVersion,
      currentRendererVersion: input.currentRendererVersion,
      currentLimitsProfile: input.currentLimitsProfile,
      activeScopes: input.activeScopes,
      staleBeforeEpochMs: input.staleBeforeEpochMs,
      maxEntries: input.maxEntries,
      maxBytes: input.maxBytes,
      maxDeletes: input.maxDeletes,
      entries: input.entries,
    };
  } catch {
    return { ok: false, code: 'invalid_input' };
  }
  if (!Array.isArray(captured.entries) || !Array.isArray(captured.activeScopes)) {
    return { ok: false, code: 'invalid_input' };
  }
  if (captured.entries.length > COMPILED_CONTEXT_RETENTION_ENTRY_MAX) {
    return { ok: false, code: 'too_many_entries' };
  }
  if (captured.activeScopes.length > COMPILED_CONTEXT_RETENTION_ACTIVE_SCOPE_MAX) {
    return { ok: false, code: 'too_many_active_scopes' };
  }

  let snapshot: CompiledContextCacheRetentionInput;
  try {
    // Deep-snapshot nested entries/scopes before validating or classifying them.
    // Proxies and other uncloneable input fail closed instead of remaining live.
    snapshot = structuredClone(captured);
  } catch {
    return { ok: false, code: 'invalid_input' };
  }

  if (
    !snapshot
    || typeof snapshot !== 'object'
    || typeof snapshot.projectId !== 'string'
    || !IDENTIFIER.test(snapshot.projectId)
    || !isGeneration(snapshot.currentBindingGeneration)
    || !isValidVersion(snapshot.currentKeySchemaVersion)
    || !isValidVersion(snapshot.currentCompilerVersion)
    || !isValidVersion(snapshot.currentRendererVersion)
    || !isValidLimitsProfile(snapshot.currentLimitsProfile)
    || !Array.isArray(snapshot.activeScopes)
    || !Array.isArray(snapshot.entries)
    || !isNonNegativeSafeInteger(snapshot.staleBeforeEpochMs)
  ) {
    return { ok: false, code: 'invalid_input' };
  }
  if (
    !Number.isSafeInteger(snapshot.maxEntries)
    || snapshot.maxEntries < 1
    || !Number.isSafeInteger(snapshot.maxBytes)
    || snapshot.maxBytes < 1
    || !Number.isSafeInteger(snapshot.maxDeletes)
    || snapshot.maxDeletes < 1
    || snapshot.maxDeletes > COMPILED_CONTEXT_RETENTION_DELETE_MAX
  ) {
    return { ok: false, code: 'invalid_limits' };
  }
  if (
    !snapshot.activeScopes.every(isValidActiveScope)
    || !snapshot.entries.every(isValidEntry)
  ) {
    return { ok: false, code: 'invalid_input' };
  }

  const seen = new Set<string>();
  for (const entry of snapshot.entries) {
    if (entry.projectId !== snapshot.projectId) {
      return { ok: false, code: 'cross_project_entry' };
    }
    if (seen.has(entry.cacheKey)) {
      return { ok: false, code: 'duplicate_cache_key' };
    }
    seen.add(entry.cacheKey);
  }

  const activeScopes = new Set(snapshot.activeScopes.map(activeScopeKey));
  const classified = snapshot.entries.map((entry) => classify(entry, snapshot, activeScopes));
  const eligible = classified
    .filter((candidate): candidate is ClassifiedEntry & { reason: Exclude<CompiledContextCacheRetentionReason, 'pressure'> } => candidate.reason !== null)
    .sort((left, right) => {
      const difference = RETENTION_PRIORITY[left.reason] - RETENTION_PRIORITY[right.reason];
      return difference || compareOldest(left.entry, right.entry);
    });

  const deletedKeys = new Set<string>();
  const planned: Array<{
    cacheKey: string;
    reason: CompiledContextCacheRetentionReason;
  }> = [];

  for (const candidate of eligible) {
    if (planned.length >= snapshot.maxDeletes) break;
    deletedKeys.add(candidate.entry.cacheKey);
    planned.push({ cacheKey: candidate.entry.cacheKey, reason: candidate.reason });
  }

  let retained = snapshot.entries.filter((entry) => !deletedKeys.has(entry.cacheKey));
  let retainedBytes = retained.reduce((sum, entry) => sum + entry.outputBytes, 0);
  const pressureCandidates = retained.slice().sort(compareOldest);
  for (const candidate of pressureCandidates) {
    if (retained.length <= snapshot.maxEntries && retainedBytes <= snapshot.maxBytes) break;
    if (planned.length >= snapshot.maxDeletes) break;
    deletedKeys.add(candidate.cacheKey);
    planned.push({ cacheKey: candidate.cacheKey, reason: 'pressure' });
    retained = retained.filter((entry) => entry.cacheKey !== candidate.cacheKey);
    retainedBytes -= candidate.outputBytes;
  }

  const unplannedEligible = eligible.some(
    (candidate) => !deletedKeys.has(candidate.entry.cacheKey),
  );
  const truncated = unplannedEligible
    || retained.length > snapshot.maxEntries
    || retainedBytes > snapshot.maxBytes;
  const deletions = Object.freeze(
    planned.map((deletion) => Object.freeze({ ...deletion })),
  );
  const value = Object.freeze({
    deletions,
    retainedEntries: retained.length,
    retainedBytes,
    truncated,
  });
  return { ok: true, value };
}
