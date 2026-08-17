/**
 * Retention worker — reference-safe, LLM-free GC lane.
 *
 * Deterministic, replay-safe, bounded. Mirrors the milestone/invalidation
 * worker isolation discipline:
 *  - HERMES_WORKER_DATABASE_URL-only client (NO HERMES_DATABASE_URL
 *    fallthrough). Empty url → fail-closed `no_database_url` BEFORE any query
 *    or pool/client creation.
 *  - Advisory lock `nous:retention:v1` (after `SET LOCAL lock_timeout = '5s'`)
 *    serializes retention runs per database. The reference-authority probe and
 *    every per-candidate recheck run UNDER that lock, INSIDE the same
 *    transaction as the writes they gate.
 *  - Bounded JSON result with STABLE ERROR CODES ONLY ('retention_error',
 *    'reference_table_missing:<table>') — raw driver messages (which can carry
 *    tokens, connection strings, paths) are never surfaced.
 *
 * Two reference-safe GC paths:
 *
 *  1. Soft-forget continuity memory:
 *     memory_records of kind='turn', metadata.recordClass='continuity',
 *     forgotten_at IS NULL, created_at older than 30 days, UNREFERENCED by
 *     active plan/task/acceptance/latest-checkpoint/active-decision/running-
 *     job/capsule state. Action: SET forgotten_at (soft). NEVER hard delete.
 *     NEVER touch kind='checkpoint' (achieved checkpoints) or
 *     recordClass='decision' (decision history) — excluded by the candidate
 *     SELECT shape itself.
 *
 *  2. Artifact payload expiry by class (TWO-PHASE, honest):
 *     artifact_registry lifecycle_state='generated' rows past their
 *     retention_until (or created_at + class-days fallback). Action phase 1:
 *     lifecycle_state → 'expired' + a deterministic-id artifact_events row
 *     recording payload_status='pending_deletion'. The registry row
 *     (identity/digest/state/history) is DURABLE — never DELETE. This lane
 *     does NOT delete filesystem payloads: DB state and unlink() cannot be
 *     atomic, and artifact paths are producer-trusted. A follow-up janitor
 *     consumes expired+pending_deletion rows; the result therefore reports
 *     `payloadsPendingDeletion`, never a deletion claim.
 *
 * FAIL-CLOSED reference verification:
 *   Before any candidate is verified, a batch-level to_regclass() probe
 *   confirms every required reference-authority table exists. If ANY required
 *   table is missing, that path's candidates are counted `skippedUnverified`
 *   and NO mutation runs — a missing authority table is never interpreted as
 *   "unreferenced" (that would be unsafe GC). assistant_knowledge is NOT a
 *   required authority (see ARTIFACT_REFERENCE_TABLES) — its absence does not
 *   block artifact expiry.
 *
 * Idempotence + replay safety:
 *   Retention is a SCAN lane, not a cursor lane. Re-running on the same state
 *   produces ZERO new effects because every mutation is guarded by a state
 *   predicate in the WHERE clause and counters increment only on RETURNING:
 *     - memory: `WHERE id = $1 AND forgotten_at IS NULL RETURNING id`
 *     - artifact: `WHERE id = $1 AND lifecycle_state = 'generated' RETURNING id`
 *   A cursor would be wrong here: retention has no event stream to consume,
 *   and advancing a position would HIDE rows that became referenced between
 *   runs (a reference can appear after a candidate was scanned-and-skipped).
 *   The scan + WHERE-guard design re-evaluates references every run, which is
 *   the correct semantics for GC. History rows use a deterministic id derived
 *   from artifact identity (`artevt_retention:<artifactId>:expired`) with ON
 *   CONFLICT (id) DO NOTHING, so a rollback/replay can never duplicate them —
 *   no randomUUID() and no wall-clock timestamps appear in any persisted value.
 */

import { withHermesEventClient } from '../events/store.js';

export const RETENTION_CONTINUITY_AGE_DAYS = 30;

/**
 * Retention-by-class fallback when artifact_registry.retention_until is NULL.
 * Matches the house retention policy (computeRetentionUntil): patch_backup=7,
 * generated intermediates (executor/advisor/composer/manual)=14, redacted
 * failed-run excerpts=30. These are UPPER bounds; retention_until wins when
 * present.
 */
export const RETENTION_ARTIFACT_CLASS_DAYS: Record<string, number> = {
  patch_backup: 7,
  executor: 14,
  advisor: 14,
  composer: 14,
  manual: 14,
  redacted_failure_excerpt: 30,
};
const DEFAULT_ARTIFACT_DAYS = 14;

/** Advisory lock name — mirrors `nous:<lane>:v1` convention. */
export const RETENTION_LOCK_NAME = 'nous:retention:v1';

/**
 * Schema SQL is intentionally minimal: retention REUSES existing tables
 * (memory_records, artifact_registry, artifact_events,
 * decision_dependency_edges, orchestration_submissions, executor_jobs,
 * advisor_jobs, advisor_stages, lifecycle_projection_state). No new table, no
 * cursor (scan lane — see module header). assistant_knowledge is NOT used as
 * a retention authority (see ARTIFACT_REFERENCE_TABLES). Exposed for tests to
 * assert the no-new-table invariant.
 */
export const RETENTION_SCHEMA_SQL = `
-- Retention is a scan lane over existing durable tables. No new schema.
-- Idempotence is provided by WHERE-state guards, not a cursor position.
`;

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

export type RetentionBatchResult =
  | {
      ok: true;
      scanned: number;
      forgotten: number;
      /** Registry rows flipped generated → expired (durable rows kept). */
      expiredRegistry: number;
      /** Expired rows whose PAYLOAD still awaits the follow-up janitor. */
      payloadsPendingDeletion: number;
      /** Candidates blocked by an ACTIVE reference — honest per-candidate count. */
      skippedReferenced: number;
      /** Candidates skipped because reference authority was unverifiable. */
      skippedUnverified: number;
      /** Stable codes only: 'retention_error' | 'reference_table_missing:<t>'. */
      errors: string[];
    }
  | { ok: false; error: string };

/** Reference-authority tables the memory path MUST be able to consult. */
const MEMORY_REFERENCE_TABLES = [
  'orchestration_submissions',
  'decision_dependency_edges',
  'executor_jobs',
  'advisor_jobs',
  'lifecycle_projection_state',
  'memory_records',
] as const;

/**
 * Reference-authority tables the artifact path MUST be able to consult.
 *
 * assistant_knowledge is INTENTIONALLY ABSENT. The real schema
 * (architecture/db/hermes_v2_assistant.sql) defines that table with
 * status/topic/question — it has NO source_artifact_id and NO
 * lifecycle_state, so it cannot express a durable artifact reference, and a
 * probe against it would crash whenever the table exists. Promotion safety is
 * STRUCTURAL, not probe-based: retention candidates are
 * artifact_registry.lifecycle_state='generated' ONLY. The promotion bridge
 * flips that state to 'promoted' in the SAME transaction that creates any
 * knowledge link, so a correctly promoted artifact can never re-enter
 * retention candidates; a broken-bridge transaction rolls back, so it
 * creates no valid durable reference either. The legacy HTTP
 * promoteToKnowledge bridge has been removed (Release-B cleanup); canonical
 * promotion is the neutral promote_to_evidence path via
 * storePromotedEvidenceKnowledge.
 */
export const ARTIFACT_REFERENCE_TABLES = [
  'orchestration_submissions',
  'decision_dependency_edges',
  'executor_jobs',
  'advisor_jobs',
  'advisor_stages',
  'memory_records',
] as const;

const ALL_REFERENCE_TABLES = [...new Set<string>([...MEMORY_REFERENCE_TABLES, ...ARTIFACT_REFERENCE_TABLES])];

const PRESENCE_SQL = `
SELECT
${ALL_REFERENCE_TABLES.map((t) => `  to_regclass('public.${t}') AS ${t}`).join(',\n')}
`;

/** SELECT memory_records continuity candidates older than the age bound. */
const MEMORY_CANDIDATE_SQL = `
SELECT id FROM memory_records
WHERE project_slug = $1
  AND kind = 'turn'
  AND metadata->>'recordClass' = 'continuity'
  AND forgotten_at IS NULL
  AND created_at < now() - ($2::int * INTERVAL '1 day')
ORDER BY created_at ASC
LIMIT $3
`;

/** SELECT artifact_registry generated candidates past their retention window. */
const ARTIFACT_CANDIDATE_SQL = `
SELECT id, artifact_type, job_id, job_type, path FROM artifact_registry
WHERE project_slug = $1
  AND lifecycle_state = 'generated'
  AND (
    (retention_until IS NOT NULL AND retention_until < now())
    OR (
      retention_until IS NULL
      AND created_at < now() - (CASE artifact_type
        WHEN 'patch_backup' THEN 7
        WHEN 'redacted_failure_excerpt' THEN 30
        ELSE $2::int
      END * INTERVAL '1 day')
    )
  )
ORDER BY created_at ASC
LIMIT $3
`;

/**
 * Memory reference recheck (params: $1 project, $2 memory record id).
 * One UNION-ALL probe across every ACTIVE authority that may hold a
 * reference: active orchestration plan/task_graph, active decision edges
 * (plan|checkpoint|capsule|decision|evidence dependents), queued/running
 * executor and advisor jobs, the lifecycle acceptance/task projection, and
 * active checkpoints. Any hit blocks the candidate.
 */
const MEMORY_REFERENCED_SQL = `
SELECT 1 FROM (
  SELECT 1 FROM orchestration_submissions
   WHERE project_id = $1 AND status = 'active'
     AND task_graph::text ILIKE '%' || $2 || '%'
   LIMIT 1
  UNION ALL
  SELECT 1 FROM decision_dependency_edges
   WHERE project_id = $1 AND state = 'active'
     AND dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence')
     AND dependent_id = $2
   LIMIT 1
  UNION ALL
  SELECT 1 FROM executor_jobs
   WHERE project_slug = $1 AND status IN ('queued', 'running')
     AND (result::text ILIKE '%' || $2 || '%' OR task::text ILIKE '%' || $2 || '%')
   LIMIT 1
  UNION ALL
  SELECT 1 FROM advisor_jobs
   WHERE project_slug = $1 AND status IN ('queued', 'running')
     AND pipeline::text ILIKE '%' || $2 || '%'
   LIMIT 1
  UNION ALL
  SELECT 1 FROM lifecycle_projection_state
   WHERE project_id = $1 AND state::text ILIKE '%' || $2 || '%'
   LIMIT 1
  UNION ALL
  SELECT 1 FROM memory_records
   WHERE project_slug = $1 AND kind = 'checkpoint' AND forgotten_at IS NULL
     AND (metadata::text ILIKE '%' || $2 || '%' OR evidence_ref->>'artifactId' = $2)
   LIMIT 1
) refs
LIMIT 1
`;

/**
 * Artifact reference recheck (params: $1 artifact id, $2 job id, $3 path,
 * $4 project). One UNION-ALL probe across every ACTIVE authority: active
 * orchestration plan/task graph by id or path, active decision edges
 * (plan|capsule|decision|evidence dependents) by id, active checkpoint
 * evidence pointers by artifactId, queued/running executor jobs by id or
 * path, and queued/running advisor capsule stages by exact artifact path.
 * Any hit blocks expiry.
 *
 * assistant_knowledge is deliberately NOT probed — see ARTIFACT_REFERENCE_TABLES.
 */
export const ARTIFACT_REFERENCED_SQL = `
SELECT 1 FROM (
  SELECT 1 FROM orchestration_submissions
   WHERE project_id = $4 AND status = 'active'
     AND (task_graph::text ILIKE '%' || $1 || '%' OR task_graph::text ILIKE '%' || $3 || '%')
   LIMIT 1
  UNION ALL
  SELECT 1 FROM decision_dependency_edges
   WHERE project_id = $4 AND state = 'active'
     AND dependent_kind IN ('plan', 'capsule', 'decision', 'evidence')
     AND dependent_id = $1
   LIMIT 1
  UNION ALL
  SELECT 1 FROM memory_records
   WHERE project_slug = $4 AND kind = 'checkpoint' AND forgotten_at IS NULL
     AND evidence_ref->>'artifactId' = $1
   LIMIT 1
  UNION ALL
  SELECT 1 FROM executor_jobs
   WHERE project_slug = $4 AND status IN ('queued', 'running')
     AND (result::text ILIKE '%' || $1 || '%' OR result::text ILIKE '%' || $3 || '%')
   LIMIT 1
  UNION ALL
  SELECT 1 FROM advisor_stages s
   JOIN advisor_jobs j ON j.id = s.job_id
   WHERE j.project_slug = $4 AND j.status IN ('queued', 'running')
     AND s.artifact_path = $3
   LIMIT 1
) refs
LIMIT 1
`;

const MEMORY_FORGET_SQL = `
UPDATE memory_records
SET forgotten_at = now(), updated_at = now()
WHERE id = $1 AND forgotten_at IS NULL
RETURNING id
`;

const ARTIFACT_EXPIRE_SQL = `
UPDATE artifact_registry
SET lifecycle_state = 'expired', updated_at = now()
WHERE id = $1 AND lifecycle_state = 'generated'
RETURNING id
`;

/**
 * Deterministic history row for expiry. Id derives from artifact identity
 * only (no randomUUID, no clock) + ON CONFLICT (id) DO NOTHING on the
 * artifact_events TEXT PRIMARY KEY, so replays and post-rollback retries
 * converge to one row. Metadata is likewise clock-free: payload_status marks
 * the honest two-phase contract (payload deletion belongs to the janitor).
 */
const ARTIFACT_EVENT_SQL = `
INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata)
VALUES ($1, $2, $3, $4, 'expired', $5::jsonb)
ON CONFLICT (id) DO NOTHING
`;

function artifactEventId(artifactId: string): string {
  return `artevt_retention:${artifactId}:expired`;
}

/** Map a thrown error to ONE stable, secret-free code (never the message). */
function stableErrorCode(err: unknown): string {
  // Table-missing is a known, codeable condition; everything else is opaque.
  const msg = err instanceof Error ? err.message : String(err);
  for (const table of ALL_REFERENCE_TABLES) {
    if (msg.includes(`"${table}"`)) return `reference_table_missing:${table}`;
  }
  return 'retention_error';
}

/** Stable code for a table the to_regclass probe reported absent. */
export function missingTableCode(table: string): string {
  return `reference_table_missing:${table}`;
}

/**
 * Project one retention batch for a project. Serializes with an advisory
 * lock, verifies reference-authority table presence, re-checks references for
 * each candidate IN THE SAME transaction, and never hard-deletes. Bounded by
 * `limit` (default 100, max 500).
 */
export async function projectPendingRetention(opts: {
  projectId: string;
  databaseUrl?: string;
  limit?: number;
  client?: QueryClient;
}): Promise<RetentionBatchResult> {
  const projectId = opts.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.HERMES_WORKER_DATABASE_URL ?? '';

  const result = await withHermesEventClient(async (client) => {
    let scanned = 0;
    let forgotten = 0;
    let expiredRegistry = 0;
    let payloadsPendingDeletion = 0;
    let skippedReferenced = 0;
    let skippedUnverified = 0;
    const errors: string[] = [];

    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('${RETENTION_LOCK_NAME}'))`);

      // --- Reference-authority presence (under the lock, before any GC) ---
      // Fail CLOSED: a missing authority table skips that path's candidates
      // entirely. Missing authority is NEVER read as "unreferenced".
      let presence: Record<string, unknown> = {};
      let presenceOk = true;
      try {
        const probe = await client.query(PRESENCE_SQL);
        presence = (probe.rows[0] ?? {}) as Record<string, unknown>;
      } catch (err) {
        presenceOk = false;
        errors.push(stableErrorCode(err));
      }
      const missing = (tables: readonly string[]): string[] =>
        presenceOk ? tables.filter((t) => presence[t] == null) : [...tables];

      // --- Memory continuity soft-forget ---
      let memRows: any[] = [];
      let memorySelectable = true;
      try {
        const memRes = await client.query(MEMORY_CANDIDATE_SQL, [projectId, RETENTION_CONTINUITY_AGE_DAYS, limit]);
        memRows = memRes.rows ?? [];
      } catch (err) {
        memorySelectable = false;
        errors.push(stableErrorCode(err));
      }
      const memMissing = memorySelectable ? missing(MEMORY_REFERENCE_TABLES) : [];
      for (const table of memMissing) errors.push(missingTableCode(table));

      if (memMissing.length === 0) {
        for (const row of memRows) {
          const id = String(row.id);
          scanned++;
          try {
            const ref = await client.query(MEMORY_REFERENCED_SQL, [projectId, id]);
            if (ref.rows && ref.rows.length > 0) {
              skippedReferenced++;
              continue;
            }
            // Counter increments only when the guarded UPDATE actually
            // matched (RETURNING id) — a noop from a concurrent runner is
            // not a new effect and is not an error.
            const updated = await client.query(MEMORY_FORGET_SQL, [id]);
            if (updated.rows && updated.rows.length > 0) forgotten++;
          } catch (err) {
            errors.push(stableErrorCode(err));
          }
        }
      } else {
        // Candidates were selected (scanned) but could not be verified, so
        // they are skipped rather than assumed unreferenced.
        scanned += memRows.length;
        skippedUnverified += memRows.length;
      }

      // --- Artifact payload expiry (phase 1: registry state only) ---
      let artRows: any[] = [];
      let artifactSelectable = true;
      try {
        const artRes = await client.query(ARTIFACT_CANDIDATE_SQL, [projectId, DEFAULT_ARTIFACT_DAYS, limit]);
        artRows = artRes.rows ?? [];
      } catch (err) {
        artifactSelectable = false;
        errors.push(stableErrorCode(err));
      }
      const artMissing = artifactSelectable ? missing(ARTIFACT_REFERENCE_TABLES) : [];
      for (const table of artMissing) errors.push(missingTableCode(table));

      if (artMissing.length === 0) {
        for (const row of artRows) {
          const id = String(row.id);
          const jobId = row.job_id ? String(row.job_id) : '';
          const jobType = row.job_type ? String(row.job_type) : 'executor_jobs';
          const path = row.path ? String(row.path) : '';
          scanned++;
          try {
            const ref = await client.query(ARTIFACT_REFERENCED_SQL, [id, jobId, path, projectId]);
            if (ref.rows && ref.rows.length > 0) {
              skippedReferenced++;
              continue;
            }
            const updated = await client.query(ARTIFACT_EXPIRE_SQL, [id]);
            if (updated.rows && updated.rows.length > 0) {
              // History + honest payload disposition; deterministic values
              // only, so a replay after rollback converges to the same row.
              await client.query(ARTIFACT_EVENT_SQL, [
                artifactEventId(id),
                id,
                jobId,
                jobType,
                JSON.stringify({ reason: 'retention_expired', payload_status: 'pending_deletion' }),
              ]);
              expiredRegistry++;
              payloadsPendingDeletion++;
            }
          } catch (err) {
            errors.push(stableErrorCode(err));
          }
        }
      } else {
        scanned += artRows.length;
        skippedUnverified += artRows.length;
      }

      await client.query('COMMIT');
      return {
        scanned,
        forgotten,
        expiredRegistry,
        payloadsPendingDeletion,
        skippedReferenced,
        skippedUnverified,
        errors: [...new Set(errors)],
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);

  return result.ok
    ? { ok: true, ...result.value }
    : { ok: false, error: result.error };
}
