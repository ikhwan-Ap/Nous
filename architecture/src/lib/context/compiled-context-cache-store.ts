import { createHash } from 'node:crypto';
import {
  COMPILED_CONTEXT_LIMITS_PROFILE, COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION,
  type CompiledContextManifestEntry,
} from './compiled-context-cache-key.js';
import { TASK_AUTHORITY_CLASSES, TASK_PRIORITIES, TASK_STATES } from './task-context-limits.js';

/**
 * L2: bounded PostgreSQL compiled-context cache.
 *
 * This module is a thin, verified read/write boundary over
 * `public.compiled_context_cache_v2_entries`. It never computes cache identity
 * (that is `compiled-context-cache-key.ts`) and never invokes a compiler. It
 * only stores/serves an already-derived key plus an already-rendered payload,
 * and it verifies every byte it serves back.
 *
 * Failure stays fail-closed for authority: any store error, corrupt row, or
 * digest/byte mismatch is reported so the caller recompiles from PostgreSQL
 * authority. This module never invents or repairs a row's content — corrupt
 * rows are rejected, not healed.
 */

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;
const SOURCE_STATE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_LABEL = /^[A-Za-z0-9_.:/-]{1,64}$/;
const REASON = /^[a-z][a-z0-9_]{0,63}$/;
/** The three closed compiler purposes, shared by the write and read paths. */
const PURPOSES: readonly string[] = ['orientation', 'task', 'expansion'];
export const COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION_CURRENT = COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION;
export const COMPILED_CONTEXT_PAYLOAD_MAX_BYTES = 262_144;
export const COMPILED_CONTEXT_MANIFEST_ENTRY_MAX = 384;
export const COMPILED_CONTEXT_MANIFEST_REASON_MAX = 16;
/**
 * Logical-byte ceiling for the stored manifest, matching the migration's CHECK.
 *
 * The migration measures `octet_length(manifest::text)` rather than
 * `pg_column_size(manifest)`: pg_column_size reports the STORED size, so TOAST
 * compression makes a multi-megabyte compressible manifest report a few
 * kilobytes and slip under any pg_column_size bound. Logical bytes are the
 * only honest measure for both inline and TOASTed values.
 */
export const COMPILED_CONTEXT_MANIFEST_BYTES_MAX = 262_144;

export const COMPILED_CONTEXT_CACHE_COLUMNS = Object.freeze([
  'cache_key',
  'key_schema_version',
  'project_id',
  'binding_generation',
  'purpose',
  'scope_id',
  'capsule_id',
  'dependency_digest',
  'capsule_generation',
  'source_state_digest',
  'compiler_version',
  'renderer_version',
  'limits_profile',
  'manifest',
  'manifest_entry_count',
  'payload',
  'output_digest',
  'output_bytes',
] as const);

export type CompiledContextManifestRow = CompiledContextManifestEntry;

export type CompiledContextCacheRowInput = {
  cacheKey: string;
  keySchemaVersion: string;
  projectId: string;
  bindingGeneration: number;
  purpose: 'orientation' | 'task' | 'expansion';
  scopeId: string;
  capsuleId: string;
  dependencyDigest: string;
  capsuleGeneration: number;
  sourceStateDigest: string;
  compilerVersion: string;
  rendererVersion: string;
  limitsProfile: string;
  manifest: readonly CompiledContextManifestRow[];
  payload: string;
  outputDigest: string;
};

export type CompiledContextCacheEntryRecord = {
  cacheKey: string;
  keySchemaVersion: string;
  projectId: string;
  bindingGeneration: number;
  purpose: 'orientation' | 'task' | 'expansion';
  scopeId: string;
  capsuleId: string;
  dependencyDigest: string;
  capsuleGeneration: number;
  sourceStateDigest: string;
  compilerVersion: string;
  rendererVersion: string;
  limitsProfile: string;
  manifest: readonly CompiledContextManifestRow[];
  payload: string;
  outputDigest: string;
  outputBytes: number;
};

export type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type CompiledContextCacheStoreOptions = { client: QueryClient };

export type CompiledContextCacheWriteResult =
  | { ok: true; status: 'inserted' | 'deduped' }
  | { ok: false; error: string };

export type CompiledContextCacheReadResult =
  | { ok: true; status: 'miss' }
  | { ok: true; status: 'hit'; entry: Readonly<CompiledContextCacheEntryRecord> }
  | { ok: true; status: 'corrupt'; reason: string }
  | { ok: false; error: string };

export function compiledContextOutputDigest(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function isValidCacheKey(value: unknown): value is string {
  return typeof value === 'string' && LOWERCASE_SHA256.test(value);
}

function validClassification(entry: CompiledContextManifestRow): boolean {
  return typeof entry.projectId === 'string' && IDENTIFIER.test(entry.projectId)
    && (TASK_PRIORITIES as readonly unknown[]).includes(entry.priority)
    && (TASK_AUTHORITY_CLASSES as readonly unknown[]).includes(entry.authorityClass)
    && (TASK_STATES as readonly unknown[]).includes(entry.state)
    && (entry.authorityClass === 'graphify_hint'
      ? entry.priority === 'P5' && entry.maySupportPass === false
      : entry.maySupportPass === undefined);
}

function copyManifestEntry(entry: CompiledContextManifestRow): CompiledContextManifestRow {
  return { projectId: entry.projectId, recordId: entry.recordId, version: entry.version,
    digest: entry.digest, priority: entry.priority, authorityClass: entry.authorityClass,
    state: entry.state, ...(entry.maySupportPass === false ? { maySupportPass: false as const } : {}),
    inclusionReasons: [...entry.inclusionReasons] };
}

function validateRowInput(input: CompiledContextCacheRowInput): string | null {
  if (!isValidCacheKey(input.cacheKey)) return 'invalid_cache_key';
  // Only the CURRENT key schema version may ever be written. Accepting any
  // well-formed label would let a process write rows that every reader then
  // rejects as retired — a cache that silently never hits.
  if (input.keySchemaVersion !== COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION_CURRENT) {
    return 'invalid_key_schema_version';
  }
  if (typeof input.projectId !== 'string' || !IDENTIFIER.test(input.projectId)) return 'invalid_project_id';
  if (!Number.isSafeInteger(input.bindingGeneration) || input.bindingGeneration < 0) {
    return 'invalid_binding_generation';
  }
  if (!PURPOSES.includes(input.purpose)) return 'invalid_purpose';
  if (typeof input.scopeId !== 'string' || !IDENTIFIER.test(input.scopeId)) return 'invalid_scope_id';
  if (typeof input.capsuleId !== 'string' || !IDENTIFIER.test(input.capsuleId)) return 'invalid_capsule_id';
  if (typeof input.dependencyDigest !== 'string' || !LOWERCASE_SHA256.test(input.dependencyDigest)) return 'invalid_dependency_digest';
  if (!Number.isSafeInteger(input.capsuleGeneration) || input.capsuleGeneration < 0) {
    return 'invalid_capsule_generation';
  }
  if (typeof input.sourceStateDigest !== 'string' || !SOURCE_STATE_DIGEST.test(input.sourceStateDigest)) {
    return 'invalid_source_state_digest';
  }
  if (typeof input.compilerVersion !== 'string' || !VERSION_LABEL.test(input.compilerVersion)) {
    return 'invalid_compiler_version';
  }
  if (typeof input.rendererVersion !== 'string' || !VERSION_LABEL.test(input.rendererVersion)) {
    return 'invalid_renderer_version';
  }
  if (typeof input.limitsProfile !== 'string' || !COMPILED_CONTEXT_LIMITS_PROFILE.test(input.limitsProfile)) {
    return 'invalid_limits_profile';
  }
  if (!Array.isArray(input.manifest) || input.manifest.length === 0) return 'invalid_manifest';
  if (input.manifest.length > COMPILED_CONTEXT_MANIFEST_ENTRY_MAX) return 'manifest_too_large';
  for (const entry of input.manifest) {
    if (
      !entry ||
      !validClassification(entry) || entry.projectId !== input.projectId ||
      typeof entry.recordId !== 'string' ||
      !IDENTIFIER.test(entry.recordId) ||
      !Number.isSafeInteger(entry.version) ||
      entry.version < 0 ||
      typeof entry.digest !== 'string' ||
      !LOWERCASE_SHA256.test(entry.digest) ||
      !Array.isArray(entry.inclusionReasons) ||
      entry.inclusionReasons.length === 0 ||
      // Every reason of every entry is checked, not just the first entry's
      // count: a malformed second entry must not ride in behind a valid first.
      entry.inclusionReasons.length > COMPILED_CONTEXT_MANIFEST_REASON_MAX ||
      !entry.inclusionReasons.every(
        (reason: unknown) => typeof reason === 'string' && REASON.test(reason),
      )
    ) {
      return 'invalid_manifest';
    }
  }
  if (typeof input.payload !== 'string' || input.payload.length === 0) return 'invalid_payload';
  const bytes = Buffer.byteLength(input.payload, 'utf8');
  if (bytes > COMPILED_CONTEXT_PAYLOAD_MAX_BYTES) return 'payload_too_large';
  if (!isValidCacheKey(input.outputDigest)) return 'invalid_output_digest';
  if (compiledContextOutputDigest(input.payload) !== input.outputDigest) return 'output_digest_mismatch';
  return null;
}

/**
 * Insert idempotently and never overwrite. `ON CONFLICT (cache_key) DO
 * NOTHING` is the whole conflict policy: the loser reads the row that won and
 * compares output digest. Equal digest is a benign duplicate; unequal digest
 * for the SAME key is `deterministic_compilation_conflict`, never an
 * overwrite, because two different outputs for one key means the compiler
 * broke determinism, not that the newer write is correct.
 */
export async function writeCompiledContextCacheEntry(
  input: CompiledContextCacheRowInput,
  options: CompiledContextCacheStoreOptions,
): Promise<CompiledContextCacheWriteResult> {
  const invalid = validateRowInput(input);
  if (invalid) return { ok: false, error: invalid };

  const manifestJson = JSON.stringify(
    input.manifest.map(copyManifestEntry),
  );
  // Refuse an oversize manifest here as well as in the database. The entry
  // ceiling alone does not bound bytes — 384 entries with long identifiers can
  // still exceed the logical-byte ceiling the migration enforces.
  if (Buffer.byteLength(manifestJson, 'utf8') > COMPILED_CONTEXT_MANIFEST_BYTES_MAX) {
    return { ok: false, error: 'manifest_too_large' };
  }

  try {
    const inserted = await options.client.query(
      `INSERT INTO public.compiled_context_cache_v2_entries (${COMPILED_CONTEXT_CACHE_COLUMNS.join(', ')})
       VALUES (${COMPILED_CONTEXT_CACHE_COLUMNS.map((_, i) => `$${i + 1}`).join(',')})
       ON CONFLICT (cache_key) DO NOTHING
       RETURNING cache_key`,
      [
        input.cacheKey,
        input.keySchemaVersion,
        input.projectId,
        input.bindingGeneration,
        input.purpose,
        input.scopeId,
        input.capsuleId,
        input.dependencyDigest,
        input.capsuleGeneration,
        input.sourceStateDigest,
        input.compilerVersion,
        input.rendererVersion,
        input.limitsProfile,
        manifestJson,
        input.manifest.length,
        input.payload,
        input.outputDigest,
        Buffer.byteLength(input.payload, 'utf8'),
      ],
    );
    if ((inserted.rowCount ?? inserted.rows.length) > 0) {
      return { ok: true, status: 'inserted' };
    }

    // Lost the race (or the row already existed): read the committed row and
    // compare. Never assume the loser's payload is the truth.
    const committed = await options.client.query(
      'SELECT output_digest, payload FROM public.compiled_context_cache_v2_entries WHERE cache_key = $1',
      [input.cacheKey],
    );
    const row = committed.rows[0];
    if (!row) {
      // Vanished between insert and read: treat as a store failure, not a hit.
      return { ok: false, error: 'compiled_context_cache_write_failed' };
    }
    if (row.output_digest === input.outputDigest) {
      return { ok: true, status: 'deduped' };
    }
    return { ok: false, error: 'deterministic_compilation_conflict' };
  } catch {
    return { ok: false, error: 'compiled_context_cache_write_failed' };
  }
}

/**
 * Validate a stored manifest against EXACTLY the ceilings the write path
 * enforces: 1..384 entries, bounded identifiers, lowercase sha256 digests,
 * non-negative integer versions, and 1..16 bounded reason tokens per entry.
 *
 * Symmetry is the point. A read looser than the write serves back whatever an
 * earlier/looser rule or an in-place edit happened to leave in the column, and
 * it arrives wearing the shape of verified authority. A read STRICTER than the
 * write would be just as wrong in the other direction — it would silently void
 * rows the system legitimately wrote — so the two must be one rule.
 */
function toManifest(raw: unknown): readonly CompiledContextManifestRow[] | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    // Production reads jsonb as a parsed object; a string only appears if the
    // column is ever read as text. A malformed one must still be reported as
    // corruption rather than thrown at a caller that expects a result.
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;
  if (parsed.length === 0 || parsed.length > COMPILED_CONTEXT_MANIFEST_ENTRY_MAX) return null;

  const entries: CompiledContextManifestRow[] = [];
  for (const item of parsed) {
    if (
      !item ||
      typeof item !== 'object' ||
      !validClassification(item) ||
      typeof item.recordId !== 'string' ||
      !IDENTIFIER.test(item.recordId) ||
      !Number.isSafeInteger(item.version) ||
      item.version < 0 ||
      typeof item.digest !== 'string' ||
      !LOWERCASE_SHA256.test(item.digest) ||
      !Array.isArray(item.inclusionReasons) ||
      item.inclusionReasons.length === 0 ||
      item.inclusionReasons.length > COMPILED_CONTEXT_MANIFEST_REASON_MAX ||
      !item.inclusionReasons.every(
        (reason: unknown) => typeof reason === 'string' && REASON.test(reason),
      )
    ) {
      return null;
    }
    entries.push(copyManifestEntry(item));
  }
  return entries;
}

/**
 * Read and VERIFY. A row that fails digest/byte-count/schema-version
 * verification is reported `corrupt`, never returned as a usable hit — the
 * caller recompiles from current authority exactly as on a plain miss.
 */
export async function readCompiledContextCacheEntry(
  cacheKey: string,
  options: CompiledContextCacheStoreOptions,
): Promise<CompiledContextCacheReadResult> {
  if (!isValidCacheKey(cacheKey)) return { ok: false, error: 'invalid_cache_key' };

  let row: any;
  try {
    const result = await options.client.query(
      `SELECT ${COMPILED_CONTEXT_CACHE_COLUMNS.join(', ')}, output_bytes FROM public.compiled_context_cache_v2_entries WHERE cache_key = $1`,
      [cacheKey],
    );
    row = result.rows[0];
  } catch {
    return { ok: false, error: 'compiled_context_cache_read_failed' };
  }

  if (!row) return { ok: true, status: 'miss' };

  if (row.key_schema_version !== COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION_CURRENT) {
    return { ok: true, status: 'corrupt', reason: 'key_schema_version_retired' };
  }
  const payload = String(row.payload);
  const expectedBytes = Buffer.byteLength(payload, 'utf8');
  if (Number(row.output_bytes) !== expectedBytes) {
    return { ok: true, status: 'corrupt', reason: 'output_bytes_mismatch' };
  }
  if (compiledContextOutputDigest(payload) !== row.output_digest) {
    return { ok: true, status: 'corrupt', reason: 'output_digest_mismatch' };
  }
  const manifest = toManifest(row.manifest);
  if (!manifest) return { ok: true, status: 'corrupt', reason: 'manifest_malformed' };

  // Validate the identity columns before returning them. These are the values
  // the read path compares against the active resolution, so a row carrying a
  // malformed identity must be reported corrupt rather than handed over: an
  // unvalidated identity could only ever fail the comparison, and reporting it
  // as a hit-shaped value would hide a real durable defect behind a silent
  // recompile.
  const identity = {
    projectId: row.project_id,
    bindingGeneration: Number(row.binding_generation),
    purpose: row.purpose,
    scopeId: row.scope_id,
    capsuleId: row.capsule_id,
    dependencyDigest: row.dependency_digest,
    capsuleGeneration: Number(row.capsule_generation),
    sourceStateDigest: row.source_state_digest,
    compilerVersion: row.compiler_version,
    rendererVersion: row.renderer_version,
    limitsProfile: row.limits_profile,
  };
  if (
    typeof identity.projectId !== 'string' || !IDENTIFIER.test(identity.projectId) ||
    !Number.isSafeInteger(identity.bindingGeneration) || identity.bindingGeneration < 0 ||
    !PURPOSES.includes(identity.purpose) ||
    typeof identity.scopeId !== 'string' || !IDENTIFIER.test(identity.scopeId) ||
    typeof identity.capsuleId !== 'string' || !IDENTIFIER.test(identity.capsuleId) ||
    typeof identity.dependencyDigest !== 'string' || !LOWERCASE_SHA256.test(identity.dependencyDigest) ||
    manifest.some((entry) => entry.projectId !== identity.projectId) ||
    !Number.isSafeInteger(identity.capsuleGeneration) || identity.capsuleGeneration < 0 ||
    typeof identity.sourceStateDigest !== 'string' || !SOURCE_STATE_DIGEST.test(identity.sourceStateDigest) ||
    typeof identity.compilerVersion !== 'string' || !VERSION_LABEL.test(identity.compilerVersion) ||
    typeof identity.rendererVersion !== 'string' || !VERSION_LABEL.test(identity.rendererVersion) ||
    typeof identity.limitsProfile !== 'string' || !COMPILED_CONTEXT_LIMITS_PROFILE.test(identity.limitsProfile)
  ) {
    return { ok: true, status: 'corrupt', reason: 'identity_malformed' };
  }

  return {
    ok: true,
    status: 'hit',
    // The identity fields are spread as the EXACT validated values read from
    // the row — never recomputed, defaulted, or renamed — so the caller's
    // field-by-field comparison is against what the database actually holds.
    entry: Object.freeze({
      cacheKey: row.cache_key,
      keySchemaVersion: row.key_schema_version,
      ...identity,
      manifest,
      payload,
      outputDigest: row.output_digest,
      outputBytes: expectedBytes,
    }),
  };
}
