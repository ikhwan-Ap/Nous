import {
  COMPILED_CONTEXT_CACHE_KEY_FIELDS,
  type CompiledContextCacheKeyInput,
  type CompiledContextManifestEntry,
} from './compiled-context-cache-key.js';
import {
  TASK_CONTEXT_COMPILER_VERSION,
  TASK_CONTEXT_PURPOSE,
  TASK_CONTEXT_RENDERER_VERSION,
  type CompiledTaskContext,
  type TaskContextLimits,
} from './task-context-compiler.js';
import type { TaskRecordInput } from './task-context-limits.js';

/**
 * PROVENANCE for the compiled-context cache key.
 *
 * `compiled-context-cache-key.ts` knows how to hash ten fields. It does not —
 * and must not — know where those ten values come from. This module is that
 * missing half, and it exists because the answer turned out not to be uniform:
 *
 *   - seven fields are read directly off a compiler's own output or its own
 *     exported version constants;
 *   - one field (`limitsProfile`) is DERIVED here from limits the compiler
 *     actually emitted, rather than being a label somebody picks;
 *   - one field (`bindingGeneration`) is emitted by NO compiler this module can
 *     see, so it is required from the caller and never defaulted;
 *   - `schemaVersion` is the key module's own constant.
 *
 * Recording that unevenly is the point. A resolver that filled all ten from one
 * convenient source would be free to invent the two that have no source, and an
 * invented key input is precisely what lets one key stand for two different
 * compiles — a hit that returns context authority would not currently produce.
 *
 * This module is pure: no clock, no database, no filesystem, no model, no I/O.
 * It reads a compiled context and returns key inputs, or it reports the gap.
 */

/** How a key field obtains its value. `unsourced` means: no live producer. */
export const COMPILED_CONTEXT_CACHE_KEY_INPUT_ORIGINS = Object.freeze([
  /** The key module's own schema constant. */
  'key_schema',
  /** Read verbatim off a compiler's output object. */
  'compiler_output',
  /** A compiler's own exported version constant. */
  'compiler_constant',
  /** Computed here from values the compiler emitted. */
  'derived',
  /** No compiler or contract in this tree produces it. Caller must supply it. */
  'unsourced',
] as const);
export type CompiledContextCacheKeyInputOrigin =
  (typeof COMPILED_CONTEXT_CACHE_KEY_INPUT_ORIGINS)[number];

export type CompiledContextCacheKeyInputSource = {
  field: (typeof COMPILED_CONTEXT_CACHE_KEY_FIELDS)[number];
  origin: CompiledContextCacheKeyInputOrigin;
  /** `file:symbol` in live code, or null when genuinely unsourced. */
  symbol: string | null;
};

/**
 * The citation table, for the `task` purpose (`context_task/v1`) — the only
 * purpose this module can key today. Each entry names the live symbol the value
 * comes from, so a reviewer can check provenance without trusting prose.
 */
export const COMPILED_CONTEXT_CACHE_KEY_INPUT_SOURCES: readonly CompiledContextCacheKeyInputSource[] =
  Object.freeze([
    {
      field: 'schemaVersion',
      origin: 'key_schema',
      symbol: 'compiled-context-cache-key.ts:COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION',
    },
    {
      field: 'projectId',
      origin: 'compiler_output',
      symbol: 'task-context-compiler.ts:CompiledTaskContext.projectId',
    },
    // No compiler emits this. See COMPILED_CONTEXT_UNSOURCED_KEY_FIELDS.
    { field: 'bindingGeneration', origin: 'unsourced', symbol: null },
    {
      field: 'purpose',
      origin: 'compiler_constant',
      symbol: 'task-context-compiler.ts:TASK_CONTEXT_PURPOSE',
    },
    {
      field: 'scopeId',
      origin: 'compiler_output',
      symbol: 'task-context-compiler.ts:CompiledTaskContext.taskId',
    },
    { field: 'capsuleId', origin: 'compiler_output', symbol: 'task-context-compiler.ts:CompiledTaskContext.capsuleId' },
    { field: 'dependencyDigest', origin: 'compiler_output', symbol: 'task-context-compiler.ts:CompiledTaskContext.dependencyDigest' },
    {
      field: 'capsuleGeneration',
      origin: 'compiler_output',
      symbol: 'task-context-compiler.ts:CompiledTaskContext.capsuleGeneration',
    },
    {
      field: 'sourceStateDigest',
      origin: 'compiler_output',
      symbol: 'task-context-compiler.ts:CompiledTaskContext.sourceStateDigest',
    },
    {
      field: 'compilerVersion',
      origin: 'compiler_constant',
      symbol: 'task-context-compiler.ts:TASK_CONTEXT_COMPILER_VERSION',
    },
    {
      field: 'rendererVersion',
      origin: 'compiler_constant',
      symbol: 'task-context-compiler.ts:TASK_CONTEXT_RENDERER_VERSION',
    },
    {
      field: 'limitsProfile',
      origin: 'derived',
      symbol: 'compiled-context-cache-inputs.ts:canonicalTaskLimitsProfile',
    },
    {
      // Post-compile this is the SELECTED record set; pre-compile it is the
      // candidate set the compiler was offered. Both are compiler inputs or
      // outputs rather than anything this module invents — see
      // `deriveTaskCandidateCacheKeyInputs` for why the read path must use the
      // candidates.
      field: 'manifest',
      origin: 'compiler_output',
      symbol: 'task-context-compiler.ts:CompiledTaskContext.records',
    },
  ] as const);

/**
 * Key fields with NO producer anywhere in this tree.
 *
 * `bindingGeneration` is real in `context_expansion/v1`
 * (`expansion-context-compiler.ts:EXPANSION_CONTEXT_INPUT_KEYS`) and real as a
 * durable column (`2026-09-11_compiled_context_cache.sql:binding_generation`),
 * but the TASK compiler neither accepts nor emits it. So for a task compile
 * there is no honest way to compute it here, and this module refuses to guess:
 * the caller must pass the value it already holds from the binding it resolved.
 */
export const COMPILED_CONTEXT_UNSOURCED_KEY_FIELDS = Object.freeze([
  'bindingGeneration',
] as const);

/**
 * Which purposes can be keyed under the v1 key schema, and why not.
 *
 * The key schema requires `capsuleGeneration` and `scopeId` for EVERY entry.
 * `context_orientation/v1` is project-scoped and emits neither, so keying it
 * would mean inventing both. That is recorded as a gap rather than papered over
 * with zeros, because a fabricated generation is exactly the value that would
 * let a stale orientation survive a binding change.
 */
export const COMPILED_CONTEXT_CACHE_PURPOSE_COVERAGE = Object.freeze({
  task: Object.freeze({ supported: true, gaps: Object.freeze([] as readonly string[]) }),
  orientation: Object.freeze({
    supported: false,
    // orientation-compiler.ts:OrientationCompileInput has no capsule or scope
    // identity at all — it compiles for a project, not for a task.
    gaps: Object.freeze(['capsuleGeneration', 'scopeId'] as readonly string[]),
  }),
  expansion: Object.freeze({
    supported: false,
    // expansion-context-compiler.ts:CompiledExpansionContext DOES carry
    // bindingGeneration, capsuleGeneration and scope identity — but its output
    // is additionally a function of the anchor and continuation state
    // (EXPANSION_CONTEXT_ANCHOR_KEYS, ExpansionContinuation), neither of which
    // the v1 key hashes. Keying it today would let two different anchors share
    // one key, so it stays out until the key schema covers the anchor.
    gaps: Object.freeze(['anchor', 'continuation'] as readonly string[]),
  }),
} as const);

/**
 * A bounded token that ENCODES the effective budget rather than naming it.
 *
 * Deriving beats labelling: a label like `default` is a promise that two
 * compiles used the same numbers, and nothing enforces it. These digits are the
 * numbers, so two different budgets cannot collide onto one profile, and the
 * same budget cannot split into two spellings.
 *
 * Shape: `task/b<maxBytes>/c<maxChars>` — inside
 * `COMPILED_CONTEXT_LIMITS_PROFILE`'s charset, and far inside its 256-char
 * ceiling because the limit ceilings are six-digit numbers.
 */
export function canonicalTaskLimitsProfile(limits: TaskContextLimits): string {
  return `${TASK_CONTEXT_PURPOSE}/b${limits.maxBytes}/c${limits.maxChars}`;
}

export type CompiledContextCacheKeyBinding = { bindingGeneration: number };

/**
 * Everything needed to key a task compile BEFORE it runs.
 *
 * `candidates` are the records offered to the compiler, not the ones it will
 * select. V2 includes capsule/dependency identity, every record classification,
 * and candidate multiplicity because all of them affect compiled output.
 */
export type TaskCandidateCacheKeyInput = {
  projectId: string;
  taskId: string;
  capsuleId: string;
  dependencyDigest: string;
  capsuleGeneration: number;
  sourceStateDigest: string;
  candidates: readonly TaskRecordInput[];
  limits: TaskContextLimits;
  bindingGeneration: number;
};

export type CompiledContextCacheKeyInputsResult =
  | { ok: true; value: CompiledContextCacheKeyInput }
  | { ok: false; gaps: readonly string[] };

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Project a compiled task context onto cache key inputs.
 *
 * Every value except `bindingGeneration` comes from `compiled`; the binding is
 * required from the caller because nothing in `context_task/v1` produces it.
 * A missing or malformed binding returns a GAP, never a default — a defaulted
 * generation would silently merge pre- and post-rebinding compiles.
 *
 * The manifest is copied out of the compiler's SELECTED records, so a record
 * the budget dropped is absent from the key by construction: a compile that
 * selected different records is a different key.
 */
export function deriveTaskCacheKeyInputs(
  compiled: CompiledTaskContext,
  binding: CompiledContextCacheKeyBinding,
): CompiledContextCacheKeyInputsResult {
  if (!binding || typeof binding !== 'object' || !isGeneration(binding.bindingGeneration)) {
    return { ok: false, gaps: ['bindingGeneration'] };
  }

  const manifest: CompiledContextManifestEntry[] = compiled.records.map((record) => ({
    projectId: record.projectId,
    recordId: record.recordId,
    version: record.version,
    digest: record.digest,
    priority: record.priority,
    authorityClass: record.authorityClass,
    state: record.state,
    ...(record.maySupportPass === false ? { maySupportPass: false as const } : {}),
    // Copied, not aliased: the key module sorts reasons, and it must never sort
    // an array the compiler still owns.
    inclusionReasons: [...record.inclusionReasons],
  }));

  return {
    ok: true,
    value: {
      projectId: compiled.projectId,
      bindingGeneration: binding.bindingGeneration,
      purpose: TASK_CONTEXT_PURPOSE,
      scopeId: compiled.taskId,
      capsuleId: compiled.capsuleId,
      dependencyDigest: compiled.dependencyDigest,
      capsuleGeneration: compiled.capsuleGeneration,
      sourceStateDigest: compiled.sourceStateDigest,
      manifest,
      compilerVersion: TASK_CONTEXT_COMPILER_VERSION,
      rendererVersion: TASK_CONTEXT_RENDERER_VERSION,
      limitsProfile: canonicalTaskLimitsProfile(compiled.limits),
    },
  };
}

/**
 * Key a task compile from what is known BEFORE it runs.
 *
 * `deriveTaskCacheKeyInputs` above reads a finished compile, so it can only key
 * a WRITE. The cache's read path needs the key first — resolve authority,
 * derive key, try L1/L2, compile only on a miss — so it needs a derivation that
 * never looks at the compiler's output. This is that derivation.
 *
 * The manifest here is the CANDIDATE set, not the selected one, and that is the
 * substantive difference rather than a convenience:
 *
 *   - Keying on selected records would make the key depend on the compile it is
 *     supposed to precede. Under a budget that drops records the pre-compile
 *     key and the post-compile key genuinely differ, so the row written after a
 *     miss could never satisfy the read that caused it — a cache that stores
 *     faithfully and never hits.
 *   - Keying on selected records is also unsound. `CompiledTaskContext` carries
 *     `consideredCount` and the `dropped*` counts in its payload, and the key
 *     schema hashes none of them; two candidate sets that select identically
 *     would then share a key while compiling to different bytes, which the
 *     cache correctly reports as `deterministic_compilation_conflict` forever.
 *
 * Candidates plus limits are sound because `compileTaskContext` is pure: given
 * the same identity, the same candidate records, and the same budget, it emits
 * the same bytes. Both halves of that determinant are in the key.
 *
 * Still no default for `bindingGeneration` — the same refusal, for the same
 * reason, as the compiled-output derivation.
 */
export function deriveTaskCandidateCacheKeyInputs(
  input: TaskCandidateCacheKeyInput,
): CompiledContextCacheKeyInputsResult {
  if (!input || typeof input !== 'object' || !isGeneration(input.bindingGeneration)) {
    return { ok: false, gaps: ['bindingGeneration'] };
  }
  if (!Array.isArray(input.candidates)) return { ok: false, gaps: ['candidates'] };
  if (!input.limits || typeof input.limits !== 'object') return { ok: false, gaps: ['limits'] };

  const manifest: CompiledContextManifestEntry[] = input.candidates.map((record) => ({
    projectId: record.projectId,
    recordId: record.recordId,
    version: record.version,
    digest: record.digest,
    priority: record.priority,
    authorityClass: record.authorityClass,
    state: record.state,
    ...(record.maySupportPass === false ? { maySupportPass: false as const } : {}),
    // Copied, not aliased: the key module sorts reasons, and it must never sort
    // an array a caller still owns.
    inclusionReasons: [...record.inclusionReasons],
  }));

  return {
    ok: true,
    value: {
      projectId: input.projectId,
      bindingGeneration: input.bindingGeneration,
      purpose: TASK_CONTEXT_PURPOSE,
      scopeId: input.taskId,
      capsuleId: input.capsuleId,
      dependencyDigest: input.dependencyDigest,
      capsuleGeneration: input.capsuleGeneration,
      sourceStateDigest: input.sourceStateDigest,
      manifest,
      compilerVersion: TASK_CONTEXT_COMPILER_VERSION,
      rendererVersion: TASK_CONTEXT_RENDERER_VERSION,
      limitsProfile: canonicalTaskLimitsProfile(input.limits),
    },
  };
}
