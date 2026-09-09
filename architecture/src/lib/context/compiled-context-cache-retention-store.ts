import {
  COMPILED_CONTEXT_RETENTION_DELETE_MAX, COMPILED_CONTEXT_RETENTION_ENTRY_MAX,
  planCompiledContextCacheRetention, type CompiledContextCacheRetentionEntry,
} from './compiled-context-cache-retention.js';
import { withNousEventClient } from '../events/store.js';
import { COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION } from './compiled-context-cache-key.js';
import { TASK_CONTEXT_COMPILER_VERSION, TASK_CONTEXT_RENDERER_VERSION } from './task-context-compiler.js';
import { TASK_DEFAULT_MAX_BYTES, TASK_DEFAULT_MAX_CHARS } from './task-context-limits.js';
import { canonicalTaskLimitsProfile } from './compiled-context-cache-inputs.js';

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
  version?: 'v1' | 'v2';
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

/** Resource policy, not authority lifetime. Frozen with the 10k metadata-row
 * planner measurement; 512 deletions/pass, 256 max-size payloads/project. Age
 * is a seven-day acceleration horizon, never evidence/knowledge retention. */
export const COMPILED_CONTEXT_JANITOR_POLICY = Object.freeze({
  maxEntries: 4096,
  maxBytes: 64 * 1024 * 1024,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxDeletes: COMPILED_CONTEXT_RETENTION_DELETE_MAX,
});

export async function runCompiledContextCacheJanitor(input: {
  projectId: string; databaseUrl?: string; limit?: number;
}, options: { client?: CompiledContextCacheRetentionExecutionClient } = {}) {
  if (typeof input.projectId !== 'string' || !PROJECT_ID.test(input.projectId)
    || (!input.databaseUrl && !options.client)
    || (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1))) {
    return { ok: false as const, error: 'invalid_input' };
  }
  const projectId = input.projectId;
  const limit = Math.min(input.limit ?? COMPILED_CONTEXT_JANITOR_POLICY.maxDeletes, COMPILED_CONTEXT_JANITOR_POLICY.maxDeletes);
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    try {
      await client.query("SET LOCAL statement_timeout = '5s'");
      await client.query("SET LOCAL lock_timeout = '1s'");
      // Read metadata only. Exact active identity is derived per cache candidate
      // so two active plans with different generations never evict one another.
      const read = await client.query(`SELECT c.cache_key, c.project_id, c.binding_generation,
        c.purpose, c.scope_id, c.capsule_id, c.capsule_generation, c.dependency_digest,
        c.key_schema_version, c.compiler_version, c.renderer_version, c.limits_profile,
        c.source_state_digest, c.output_bytes, floor(extract(epoch FROM c.last_used_at)*1000)::TEXT AS last_used_ms,
        floor(extract(epoch FROM transaction_timestamp())*1000)::TEXT AS now_ms,
        EXISTS (SELECT 1 FROM public.orchestration_executions e
          JOIN public.orchestration_submissions s ON s.project_id=e.project_id AND s.plan_id=e.plan_id
            AND s.run_id=e.run_id AND s.generation=e.generation AND s.status='active'
          WHERE e.project_id=c.project_id AND e.task_id=c.scope_id AND e.generation=c.binding_generation
            AND e.capsule_id=c.capsule_id AND e.capsule_generation=c.capsule_generation
            AND e.dependency_digest=c.dependency_digest AND e.state='dispatched'
            AND (SELECT count(*) FROM jsonb_array_elements(c.manifest) m
              WHERE m->>'priority'='P0' AND m->>'authorityClass'='lifecycle_state')=4
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.manifest) m
              WHERE m->>'priority'='P0' AND m->>'authorityClass'='lifecycle_state'
                AND NOT EXISTS (SELECT 1 FROM public.task_mandatory_context_heads h
                  WHERE h.project_id=e.project_id AND h.plan_id=e.plan_id AND h.run_id=e.run_id
                    AND h.generation=e.generation AND h.task_id=e.task_id AND h.availability='current'
                    AND h.record_id=m->>'recordId' AND h.digest=m->>'digest'
                    AND h.version::TEXT=m->>'version' AND m->'inclusionReasons' ? h.context_kind))
            -- Bijection, not just coverage: the four witnesses must land on four
            -- DISTINCT floor kinds, so one dual-reason record can never stand in
            -- for two heads even if a future writer bypasses the compiler law.
            AND (SELECT count(DISTINCT h.context_kind)
              FROM public.task_mandatory_context_heads h
              JOIN jsonb_array_elements(c.manifest) m
                ON m->>'priority'='P0' AND m->>'authorityClass'='lifecycle_state'
                AND h.record_id=m->>'recordId' AND h.digest=m->>'digest'
                AND h.version::TEXT=m->>'version' AND m->'inclusionReasons' ? h.context_kind
              WHERE h.project_id=e.project_id AND h.plan_id=e.plan_id AND h.run_id=e.run_id
                AND h.generation=e.generation AND h.task_id=e.task_id
                AND h.availability='current')=4) AS active
        FROM public.compiled_context_cache_v2_entries c WHERE c.project_id=$1
        ORDER BY c.last_used_at, c.cache_key LIMIT $2`, [projectId, COMPILED_CONTEXT_RETENTION_ENTRY_MAX + 1]);
      const truncatedRead = read.rows.length > COMPILED_CONTEXT_RETENTION_ENTRY_MAX;
      const rows = read.rows.slice(0, COMPILED_CONTEXT_RETENTION_ENTRY_MAX);
      const entries: CompiledContextCacheRetentionEntry[] = rows.map((r) => ({
        cacheKey: r.cache_key, projectId: r.project_id, bindingGeneration: r.binding_generation,
        purpose: r.purpose, scopeId: r.scope_id, capsuleId: r.capsule_id,
        capsuleGeneration: r.capsule_generation, dependencyDigest: r.dependency_digest,
        sourceStateDigest: r.source_state_digest,
        keySchemaVersion: r.key_schema_version, compilerVersion: r.compiler_version,
        rendererVersion: r.renderer_version, limitsProfile: r.limits_profile,
        lastUsedAtEpochMs: Number(r.last_used_ms), outputBytes: r.output_bytes,
      }));
      const plan = planCompiledContextCacheRetention({ projectId,
        currentKeySchemaVersion: COMPILED_CONTEXT_CACHE_KEY_SCHEMA_VERSION,
        currentCompilerVersion: TASK_CONTEXT_COMPILER_VERSION,
        currentRendererVersion: TASK_CONTEXT_RENDERER_VERSION,
        currentLimitsProfile: canonicalTaskLimitsProfile({ maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS }),
        activeScopes: entries.filter((_, i) => rows[i].active === true),
        entries, staleBeforeEpochMs: rows.length ? Math.max(0, Number(rows[0].now_ms) - COMPILED_CONTEXT_JANITOR_POLICY.maxAgeMs) : 0,
        maxEntries: COMPILED_CONTEXT_JANITOR_POLICY.maxEntries,
        maxBytes: COMPILED_CONTEXT_JANITOR_POLICY.maxBytes, maxDeletes: limit,
      });
      if (!plan.ok) throw new Error('invalid_retention_snapshot');
      const keys = plan.value.deletions.map((d) => d.cacheKey);
      const deletion = keys.length ? await executeCompiledContextCacheRetention({ projectId, cacheKeys: keys }, { client, version: 'v2' })
        : { ok: true as const, deleted: 0 };
      if (!deletion.ok) throw new Error('retention_delete_failed');
      // Legacy cache has no v2 readers/writers; retire bounded project rows with
      // the same executor, never touch mandatory events or authority tables.
      const remaining = limit - deletion.deleted;
      let legacyDeleted = 0;
      if (remaining > 0) {
        const legacy = await client.query('SELECT cache_key FROM public.compiled_context_cache_entries WHERE project_id=$1 ORDER BY last_used_at, cache_key LIMIT $2', [projectId, remaining]);
        if (legacy.rows.length) {
          const deleted = await executeCompiledContextCacheRetention({ projectId, cacheKeys: legacy.rows.map((r) => r.cache_key) }, { client });
          if (!deleted.ok) throw new Error('legacy_retention_failed');
          legacyDeleted = deleted.deleted;
        }
      }
      await client.query('COMMIT');
      return { ok: true as const, deleted: deletion.deleted + legacyDeleted, legacyDeleted,
        scanned: entries.length, retainedEntries: plan.value.retainedEntries,
        truncated: truncatedRead || plan.value.truncated };
    } catch {
      await client.query('ROLLBACK');
      return { ok: false as const, error: 'compiled_context_cache_janitor_failed' };
    }
  }, input.databaseUrl ?? '', options.client);
  return result.ok ? result.value : { ok: false as const, error: 'compiled_context_cache_janitor_failed' };
}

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
    const version = options.version ?? 'v1';
    if (version !== 'v1' && version !== 'v2') return { ok: false, error: 'invalid_input' };
    const table = version === 'v2' ? 'compiled_context_cache_v2_entries' : 'compiled_context_cache_entries';
    const result = await options.client.query(
      `DELETE FROM public.${table}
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
