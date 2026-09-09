import { createHash } from 'node:crypto';
import {
  TASK_AUTHORITY_CLASSES, TASK_PRIORITIES, TASK_STATES,
  type TaskAuthorityClass, type TaskPriority, type TaskState,
} from './task-context-limits.js';

/**
 * Content-addressed cache identity for compiled context.
 *
 * The key is derived ONLY from trusted authority inputs the spec names:
 * project, binding generation, output purpose, task/checkpoint/capsule
 * identity, source-state/dependency digest, the sorted selected-identity
 * manifest, compiler/renderer/schema versions, and the limits profile.
 *
 * User prompt text, arbitrary query text, filenames, and model identity are
 * deliberately absent. They are not authority, so they must never be able to
 * split or merge a cache entry. Unknown extra properties on the input are
 * ignored rather than folded in, because reading only declared fields is the
 * one construction that cannot be widened by a caller.
 *
 * This module is pure: no clock, no database, no filesystem, no model. It
 * derives identity and refuses malformed identity; it stores nothing.
 */

/** Bumping this invalidates every previously derived key by construction. */
export const COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION = 'compiled-context-cache-key/v2' as const;

/**
 * Exact ordered pre-image fields. Order is part of the contract: the canonical
 * form is a positional array, so reordering this list is a schema change.
 */
export const COMPILED_CONTEXT_CACHE_KEY_FIELDS = Object.freeze([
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
] as const);
export type CompiledContextCacheKeyField = (typeof COMPILED_CONTEXT_CACHE_KEY_FIELDS)[number];

/** The three closed compiler purposes. A cache cannot invent a fourth. */
export const COMPILED_CONTEXT_CACHE_PURPOSES = Object.freeze([
  'orientation',
  'task',
  'expansion',
] as const);
export type CompiledContextCachePurpose = (typeof COMPILED_CONTEXT_CACHE_PURPOSES)[number];

/**
 * Matches the frozen task limits profile record ceiling (TASK_RECORD_MAX).
 * The manifest can never describe more records than a compile may select.
 */
export const COMPILED_CONTEXT_MANIFEST_ENTRY_MAX = 384;
/** Matches TASK_REASON_MAX: the closed 15-member vocabulary plus bounded slack. */
export const COMPILED_CONTEXT_MANIFEST_REASON_MAX = 16;

export const COMPILED_CONTEXT_LIMITS_PROFILE_MAX = 256;
const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;
/**
 * A source-state digest is the `sha256:`-prefixed label the mandatory-context
 * authority emits and every context compiler in this tree validates. Accepting
 * a bare hex digest as well would let ONE project state derive TWO different
 * cache keys, so exactly one spelling is admitted.
 */
const SOURCE_STATE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const REASON = /^[a-z][a-z0-9_]{0,63}$/;
const VERSION_LABEL = /^[A-Za-z0-9_.:/-]{1,64}$/;
/**
 * The limits profile is a bounded TOKEN, not free text. Restricting the charset
 * here (and in the migration's CHECK) is what stops whitespace-, newline-, or
 * punctuation-padded variants of one profile from splitting the cache into
 * near-duplicate keys that all describe the same compile.
 */
export const COMPILED_CONTEXT_LIMITS_PROFILE = /^[A-Za-z0-9_.:/-]{1,256}$/;

export type CompiledContextManifestEntry = {
  projectId: string;
  recordId: string;
  version: number;
  digest: string;
  priority: TaskPriority;
  authorityClass: TaskAuthorityClass;
  state: TaskState;
  maySupportPass?: false;
  inclusionReasons: readonly string[];
};

export type CompiledContextCacheKeyInput = {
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

export type CompiledContextCacheKeyError = { field?: string; message: string };

export type CompiledContextCacheKey = {
  key: string;
  canonical: string;
  schemaVersion: typeof COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION;
  manifest: readonly CompiledContextManifestEntry[];
  entryCount: number;
};

export type CompiledContextCacheKeyResult =
  | { ok: true; value: CompiledContextCacheKey }
  | { ok: false; errors: readonly CompiledContextCacheKeyError[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Normalize one manifest entry. Reasons are sorted so that a caller emitting
 * the same reasons in a different order cannot split one logical entry into
 * two cache keys; the count is preserved because repetition is bounded and
 * meaningful rather than deduplicated behind the caller's back.
 */
function normalizeEntry(
  raw: unknown,
  index: number,
  errors: CompiledContextCacheKeyError[],
): CompiledContextManifestEntry | null {
  const field = `manifest[${index}]`;
  if (!isRecord(raw)) {
    errors.push({ field, message: 'entry must be an object' });
    return null;
  }
  const { projectId, recordId, version, digest, priority, authorityClass, state, maySupportPass, inclusionReasons } = raw;
  let failed = false;
  if (typeof projectId !== 'string' || !IDENTIFIER.test(projectId)
    || !(TASK_PRIORITIES as readonly unknown[]).includes(priority)
    || !(TASK_AUTHORITY_CLASSES as readonly unknown[]).includes(authorityClass)
    || !(TASK_STATES as readonly unknown[]).includes(state)
    || (authorityClass === 'graphify_hint' ? priority !== 'P5' || maySupportPass !== false : maySupportPass !== undefined)) {
    errors.push({ field, message: 'record project, priority, authority, state or pass boundary is invalid' });
    failed = true;
  }

  if (typeof recordId !== 'string' || !IDENTIFIER.test(recordId)) {
    errors.push({ field: `${field}.recordId`, message: 'recordId must be a bounded identifier' });
    failed = true;
  }
  if (!isGeneration(version)) {
    errors.push({ field: `${field}.version`, message: 'version must be a non-negative integer' });
    failed = true;
  }
  if (typeof digest !== 'string' || !LOWERCASE_SHA256.test(digest)) {
    errors.push({ field: `${field}.digest`, message: 'digest must be lowercase sha256 hex' });
    failed = true;
  }
  if (!Array.isArray(inclusionReasons) || inclusionReasons.length === 0) {
    errors.push({ field: `${field}.inclusionReasons`, message: 'at least one inclusion reason is required' });
    failed = true;
  } else if (inclusionReasons.length > COMPILED_CONTEXT_MANIFEST_REASON_MAX) {
    errors.push({
      field: `${field}.inclusionReasons`,
      message: `at most ${COMPILED_CONTEXT_MANIFEST_REASON_MAX} inclusion reasons are allowed`,
    });
    failed = true;
  } else if (!inclusionReasons.every((reason) => typeof reason === 'string' && REASON.test(reason))) {
    errors.push({ field: `${field}.inclusionReasons`, message: 'inclusion reasons must be bounded tokens' });
    failed = true;
  }

  if (failed) return null;
  return {
    projectId: projectId as string,
    recordId: recordId as string,
    version: version as number,
    digest: digest as string,
    priority: priority as TaskPriority,
    authorityClass: authorityClass as TaskAuthorityClass,
    state: state as TaskState,
    ...(maySupportPass === false ? { maySupportPass: false as const } : {}),
    inclusionReasons: [...(inclusionReasons as string[])].sort(),
  };
}

function compareEntries(
  left: CompiledContextManifestEntry,
  right: CompiledContextManifestEntry,
): number {
  const a = JSON.stringify(manifestTuple(left));
  const b = JSON.stringify(manifestTuple(right));
  return a < b ? -1 : a > b ? 1 : 0;
}

function manifestTuple(entry: CompiledContextManifestEntry): unknown[] {
  return [entry.projectId, entry.recordId, entry.version, entry.digest,
    entry.priority, entry.authorityClass, entry.state, entry.maySupportPass ?? null,
    [...entry.inclusionReasons]];
}

export function deriveCompiledContextCacheKey(
  input: CompiledContextCacheKeyInput,
): CompiledContextCacheKeyResult {
  const errors: CompiledContextCacheKeyError[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: [{ message: 'input must be an object' }] };
  }

  const {
    projectId,
    bindingGeneration,
    purpose,
    scopeId,
    capsuleId,
    dependencyDigest,
    capsuleGeneration,
    sourceStateDigest,
    manifest,
    compilerVersion,
    rendererVersion,
    limitsProfile,
  } = input as Record<string, unknown> as CompiledContextCacheKeyInput;

  if (typeof projectId !== 'string' || !IDENTIFIER.test(projectId)) {
    errors.push({ field: 'projectId', message: 'projectId must be a bounded identifier' });
  }
  if (!isGeneration(bindingGeneration)) {
    errors.push({ field: 'bindingGeneration', message: 'bindingGeneration must be a non-negative integer' });
  }
  if (
    typeof purpose !== 'string' ||
    !(COMPILED_CONTEXT_CACHE_PURPOSES as readonly string[]).includes(purpose)
  ) {
    errors.push({ field: 'purpose', message: 'purpose must be orientation, task, or expansion' });
  }
  if (typeof scopeId !== 'string' || !IDENTIFIER.test(scopeId)) {
    errors.push({ field: 'scopeId', message: 'scopeId must be a bounded identifier' });
  }
  if (typeof capsuleId !== 'string' || !IDENTIFIER.test(capsuleId)) {
    errors.push({ field: 'capsuleId', message: 'capsuleId must be a bounded identifier' });
  }
  if (typeof dependencyDigest !== 'string' || !LOWERCASE_SHA256.test(dependencyDigest)) {
    errors.push({ field: 'dependencyDigest', message: 'dependencyDigest must be lowercase sha256 hex' });
  }
  if (!isGeneration(capsuleGeneration)) {
    errors.push({ field: 'capsuleGeneration', message: 'capsuleGeneration must be a non-negative integer' });
  }
  if (typeof sourceStateDigest !== 'string' || !SOURCE_STATE_DIGEST.test(sourceStateDigest)) {
    errors.push({
      field: 'sourceStateDigest',
      message: 'sourceStateDigest must be a sha256:-prefixed lowercase hex digest',
    });
  }
  if (typeof compilerVersion !== 'string' || !VERSION_LABEL.test(compilerVersion)) {
    errors.push({ field: 'compilerVersion', message: 'compilerVersion must be a bounded label' });
  }
  if (typeof rendererVersion !== 'string' || !VERSION_LABEL.test(rendererVersion)) {
    errors.push({ field: 'rendererVersion', message: 'rendererVersion must be a bounded label' });
  }
  if (typeof limitsProfile !== 'string' || !COMPILED_CONTEXT_LIMITS_PROFILE.test(limitsProfile)) {
    errors.push({ field: 'limitsProfile', message: 'limitsProfile must be a bounded token' });
  }

  let normalized: CompiledContextManifestEntry[] = [];
  if (!Array.isArray(manifest) || manifest.length === 0) {
    errors.push({ field: 'manifest', message: 'manifest must contain at least one selected identity' });
  } else if (manifest.length > COMPILED_CONTEXT_MANIFEST_ENTRY_MAX) {
    errors.push({
      field: 'manifest',
      message: `manifest exceeds the ${COMPILED_CONTEXT_MANIFEST_ENTRY_MAX} entry ceiling`,
    });
  } else {
    const entries: CompiledContextManifestEntry[] = [];
    manifest.forEach((raw, index) => {
      const entry = normalizeEntry(raw, index, errors);
      if (entry) entries.push(entry);
    });
    if (entries.length === manifest.length) {
      // Sort a COPY: the caller's array is an input, never a scratch buffer.
      normalized = [...entries].sort(compareEntries);
      // Preserve repeated candidates: their count affects compiler accounting.
      if (normalized.some((entry) => entry.projectId !== projectId)) {
        errors.push({ field: 'manifest', message: 'candidate project must match cache project' });
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const source: Record<CompiledContextCacheKeyField, unknown> = {
    schemaVersion: COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION,
    projectId,
    bindingGeneration,
    purpose,
    scopeId,
    capsuleId,
    dependencyDigest,
    capsuleGeneration,
    sourceStateDigest,
    compilerVersion,
    rendererVersion,
    limitsProfile,
    manifest: normalized.map(manifestTuple),
  };

  // Positional array of independently JSON-framed fields. Framing each field
  // separately is what stops adjacent scalars from concatenating into the same
  // pre-image, so a key cannot be forged by moving characters across a border.
  const canonical = `[${COMPILED_CONTEXT_CACHE_KEY_FIELDS.map((field) =>
    JSON.stringify(source[field]),
  ).join(',')}]`;

  return {
    ok: true,
    value: {
      key: createHash('sha256').update(canonical, 'utf8').digest('hex'),
      canonical,
      schemaVersion: COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION,
      manifest: normalized,
      entryCount: normalized.length,
    },
  };
}
