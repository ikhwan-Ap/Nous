import { COMPILED_CONTEXT_RETENTION_DELETE_MAX } from './compiled-context-cache-retention.js';

/**
 * PostgreSQL execution boundary for an already-derived cache-retention plan.
 *
 * This module does not select candidates or policy. It executes one bounded,
 * project-scoped set of digest keys against disposable cache rows and returns
 * counts only. Missing rows are an idempotent success; cache deletion never
 * emits lifecycle transitions or changes project truth.
 */

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;
const PROJECT_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

export type CompiledContextCacheRetentionExecutionInput = {
  projectId: string;
  cacheKeys: readonly string[];
};

export type CompiledContextCacheRetentionExecutionClient = {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: any[]; rowCount?: number }>;
};

export type CompiledContextCacheRetentionExecutionOptions = {
  client: CompiledContextCacheRetentionExecutionClient;
};

export type CompiledContextCacheRetentionExecutionResult =
  | {
      ok: true;
      requested: number;
      deleted: number;
      alreadyAbsent: number;
    }
  | {
      ok: false;
      error:
        | 'invalid_input'
        | 'invalid_project_id'
        | 'invalid_cache_keys'
        | 'duplicate_cache_key'
        | 'too_many_cache_keys'
        | 'compiled_context_cache_retention_failed';
    };

export async function executeCompiledContextCacheRetention(
  input: CompiledContextCacheRetentionExecutionInput,
  options: CompiledContextCacheRetentionExecutionOptions,
): Promise<CompiledContextCacheRetentionExecutionResult> {
  let projectId: unknown;
  let cacheKeys: unknown;
  try {
    projectId = input.projectId;
    cacheKeys = input.cacheKeys;
  } catch {
    return { ok: false, error: 'invalid_input' };
  }
  if (!Array.isArray(cacheKeys)) {
    return { ok: false, error: 'invalid_cache_keys' };
  }
  if (cacheKeys.length === 0) {
    return { ok: false, error: 'invalid_cache_keys' };
  }
  if (cacheKeys.length > COMPILED_CONTEXT_RETENTION_DELETE_MAX) {
    return { ok: false, error: 'too_many_cache_keys' };
  }

  let snapshot: { projectId: unknown; cacheKeys: unknown };
  try {
    snapshot = structuredClone({ projectId, cacheKeys });
  } catch {
    return { ok: false, error: 'invalid_input' };
  }
  if (typeof snapshot.projectId !== 'string' || !PROJECT_ID.test(snapshot.projectId)) {
    return { ok: false, error: 'invalid_project_id' };
  }
  if (!Array.isArray(snapshot.cacheKeys) || snapshot.cacheKeys.length === 0) {
    return { ok: false, error: 'invalid_cache_keys' };
  }
  // Indexed validation is deliberate: Array#every skips sparse holes, which pg
  // would serialize as NULL and then count as an already-absent requested key.
  for (let index = 0; index < snapshot.cacheKeys.length; index += 1) {
    if (
      !Object.prototype.hasOwnProperty.call(snapshot.cacheKeys, index)
      || typeof snapshot.cacheKeys[index] !== 'string'
      || !LOWERCASE_SHA256.test(snapshot.cacheKeys[index])
    ) {
      return { ok: false, error: 'invalid_cache_keys' };
    }
  }
  if (new Set(snapshot.cacheKeys).size !== snapshot.cacheKeys.length) {
    return { ok: false, error: 'duplicate_cache_key' };
  }

  try {
    const result = await options.client.query(
      `DELETE FROM public.compiled_context_cache_entries
        WHERE project_id = $1
          AND cache_key = ANY($2::char(64)[])
        RETURNING cache_key`,
      [snapshot.projectId, snapshot.cacheKeys],
    );
    if (!Array.isArray(result.rows)) {
      return { ok: false, error: 'compiled_context_cache_retention_failed' };
    }
    const requestedKeys = new Set(snapshot.cacheKeys);
    const returnedKeys = new Set<string>();
    for (const row of result.rows) {
      const returned = row && typeof row === 'object'
        ? String(row.cache_key ?? '').trim()
        : '';
      if (
        !LOWERCASE_SHA256.test(returned)
        || !requestedKeys.has(returned)
        || returnedKeys.has(returned)
      ) {
        return { ok: false, error: 'compiled_context_cache_retention_failed' };
      }
      returnedKeys.add(returned);
    }
    const deleted = result.rows.length;
    if (
      deleted > snapshot.cacheKeys.length
      || (result.rowCount !== undefined && result.rowCount !== deleted)
    ) {
      return { ok: false, error: 'compiled_context_cache_retention_failed' };
    }
    return {
      ok: true,
      requested: snapshot.cacheKeys.length,
      deleted,
      alreadyAbsent: snapshot.cacheKeys.length - deleted,
    };
  } catch {
    return { ok: false, error: 'compiled_context_cache_retention_failed' };
  }
}
