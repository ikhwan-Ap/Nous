/**
 * Retention worker — reference-safe, LLM-free GC lane.
 *
 * Deterministic, replay-safe, bounded. Mirrors the milestone/invalidation
 * worker isolation discipline:
 *  - NOUS_WORKER_DATABASE_URL-only client (NO NOUS_DATABASE_URL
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
 *  2. Artifact payload expiry by class (TWO-SCAN + TWO-PHASE, honest):
 *
 *     TWO SCANS, separated by a class-derived grace boundary persisted ON THE
 *     ROW (2026-08-27_artifact_retention_closure.sql):
 *       first scan  — an unreferenced candidate is MARKED
 *                     (retention_marked_at / retention_class /
 *                     retention_grace_until). Nothing is expired and nothing
 *                     reaches the janitor.
 *       second scan — a marked row whose retention_grace_until has elapsed is
 *                     RE-CHECKED for references and only then expired. A
 *                     reference that appeared during the grace window clears
 *                     the mark instead, so the row must earn a FRESH boundary
 *                     before it is ever a candidate again.
 *     A single scan could only ever prove "unreferenced at one instant". The
 *     boundary is stored rather than recomputed so a later policy change
 *     cannot retroactively shorten an in-flight grace period.
 *
 *     Two candidate classes, both explicit:
 *       expired_intermediate — 'generated' past retention_until (or
 *                              created_at + class-days fallback).
 *       superseded_pointer   — a canonical pointer retired by 2026-08-24
 *                              lineage. These were previously UNREACHABLE:
 *                              the candidate predicate only looked at
 *                              'generated', so a retired pointer row never
 *                              reached a terminal retention state at all.
 *                              Candidacy is aged from superseded_at, never
 *                              updated_at: this lane's own mark/unmark writes
 *                              touch updated_at, so reading it would let the
 *                              lane reset the clock it is evaluating.
 *
 *                              SCOPE, precisely: this class bounds METADATA
 *                              lifecycle — it lets a retired row reach expiry
 *                              and carry an explicit disposition instead of
 *                              sitting in 'superseded' forever. It does NOT
 *                              reclaim payload bytes, because in the current
 *                              model there are none to reclaim: supersession
 *                              is the SAME pointer with a changed digest, so
 *                              v2's bytes overwrote v1's in place and both
 *                              rows name one file. The live-occupancy branch
 *                              in ARTIFACT_REFERENCED_SQL is what keeps that
 *                              shared file safe. Byte growth at a canonical
 *                              pointer is bounded by overwrite, not by GC.
 *
 *     TWO PHASES, unchanged: the second scan sets lifecycle_state → 'expired'
 *     + a deterministic-id artifact_events row recording
 *     payload_status='pending_deletion'. The registry row
 *     (identity/digest/state/history) is DURABLE — never DELETE. This lane
 *     does NOT delete filesystem payloads: DB state and unlink() cannot be
 *     atomic, and artifact paths are producer-trusted. A follow-up janitor
 *     consumes expired+pending_deletion rows; the result therefore reports
 *     `payloadsPendingDeletion`, never a deletion claim.
 *
 *     LIVE REFERENCES vs HISTORICAL TOMBSTONES. Reference authority for the
 *     artifact path includes artifact_run_receipts and the
 *     supersedes_artifact_id lineage edge — but both are PERMANENT records
 *     that nothing ever deletes, so treating their mere existence as a live
 *     reference makes every promoted pointer uncollectable forever. That is
 *     not hypothetical: it made the superseded_pointer class completely inert,
 *     because a retired v1 is blocked both by its own immortal receipt and by
 *     v2's forward edge.
 *
 *     The distinction this lane draws: a receipt is live only while the
 *     artifact it attests to is still in service, and a lineage edge protects
 *     the predecessor ROW (via the NO ACTION FK) rather than its BYTES. After
 *     collection the receipt and the edge both still resolve — now to a row
 *     carrying a payload_deleted_at tombstone. Metadata lineage survives; the
 *     bytes do not. Both branches remain fail-closed on availability:
 *     unreadable means unverified, never unreferenced.
 *
 * FAIL-CLOSED reference verification:
 *   Before any candidate is verified, a batch-level to_regclass() probe
 *   confirms every required reference-authority table exists. If ANY required
 *   table is missing, that path's candidates are counted `skippedUnverified`
 *   and NO mutation runs — a missing authority table is never interpreted as
 *   "unreferenced" (that would be unsafe GC).
 *
 * Idempotence + replay safety:
 *   Retention is a SCAN lane, not a cursor lane. Re-running on the same state
 *   produces ZERO new effects because every mutation is guarded by a state
 *   predicate in the WHERE clause and counters increment only on RETURNING:
 *     - memory: `WHERE id = $1 AND forgotten_at IS NULL RETURNING id`
 *     - artifact mark: `WHERE id = $1 AND retention_marked_at IS NULL`
 *     - artifact expiry: `WHERE id = $1 AND lifecycle_state IN
 *       ('generated','superseded') AND retention_grace_until <= now()`
 *   Each candidate additionally runs inside its own SAVEPOINT: PostgreSQL
 *   aborts the whole transaction on a failed statement, so a per-row try/catch
 *   without one would swallow 25P02 for every later row and let COMMIT
 *   silently degrade to ROLLBACK while the counters still reported success.
 *   A cursor would be wrong here: retention has no event stream to consume,
 *   and advancing a position would HIDE rows that became referenced between
 *   runs (a reference can appear after a candidate was scanned-and-skipped).
 *   The scan + WHERE-guard design re-evaluates references every run, which is
 *   the correct semantics for GC. History rows use a deterministic id derived
 *   from artifact identity (`artevt_retention:<artifactId>:expired`) with ON
 *   CONFLICT (id) DO NOTHING, so a rollback/replay can never duplicate them —
 *   no randomUUID() and no wall-clock timestamps appear in any persisted value.
 */

import { withNousEventClient } from '../events/store.js';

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
 * advisor_jobs, advisor_stages, lifecycle_projection_state). No new table or
 * cursor (scan lane — see module header). Exposed for tests to assert the
 * no-new-table invariant.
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
      /** First-scan cleanup candidates marked (grace boundary started). */
      marked: number;
      /** Marked rows that regained a reference and lost candidacy. */
      unmarked: number;
      /** Registry rows flipped generated|superseded → expired (rows kept). */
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
 * `artifact_run_receipts` and `artifact_registry` (for the supersedes edge)
 * are authorities in the same fail-closed sense as the rest: if either is
 * unreadable we cannot prove a payload is unreferenced, so candidates are
 * skippedUnverified rather than collected.
 */
export const ARTIFACT_REFERENCE_TABLES = [
  'orchestration_submissions',
  'decision_dependency_edges',
  'executor_jobs',
  'advisor_jobs',
  'advisor_stages',
  'memory_records',
  'artifact_run_receipts',
  'artifact_registry',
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

/**
 * FIRST SCAN. Unmarked candidates in one of two explicit retention classes:
 *
 *  - expired_intermediate: a 'generated' row past its retention window (the
 *    long-standing aged-out path).
 *  - superseded_pointer: a canonical pointer retired by 2026-08-24 lineage.
 *    These were previously unreachable — the candidate predicate only looked
 *    at 'generated', so a retired row never reached a terminal state. This
 *    class bounds METADATA lifecycle only; it does not free payload bytes
 *    (same-path supersession overwrites in place — see the module header).
 *    It is a distinct class rather than a widening of the generated predicate
 *    because "replaced" and "aged out" justify different grace periods and a
 *    reader of the marked row must be able to tell which rule applied.
 *
 * The class is computed here and persisted by the mark, so the boundary a row
 * is later judged against is the one that was in force when it was marked.
 */
const ARTIFACT_CANDIDATE_SQL = `
SELECT id, artifact_type, job_id, job_type, path,
       CASE
         WHEN lifecycle_state = 'superseded' THEN 'superseded_pointer'
         ELSE 'expired_intermediate'
       END AS retention_class
FROM artifact_registry
WHERE project_slug = $1
  AND retention_marked_at IS NULL
  AND payload_deleted_at IS NULL
  AND (
    (
      lifecycle_state = 'generated'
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
    )
    OR (
      lifecycle_state = 'superseded'
      AND artifact_type = 'canonical_pointer'
      -- superseded_at, never updated_at: the mark/unmark writes touch
      -- updated_at, so gating on it would let this lane reset the very clock
      -- it is reading and charge a re-referenced row a second full age window
      -- on top of a fresh grace window.
      AND superseded_at IS NOT NULL
      AND superseded_at < now() - ($4::int * INTERVAL '1 day')
    )
  )
ORDER BY created_at ASC
LIMIT $3
`;

/**
 * SECOND SCAN. Rows marked by a previous run whose class-derived grace
 * boundary has now passed. The boundary is compared in SQL against the stored
 * retention_grace_until, so the decision is a fact about persisted state — a
 * worker with a skewed clock or an unusual run cadence cannot shorten it.
 *
 * Reaching this select is necessary but not sufficient: every row still goes
 * through a full reference recheck before expiry. That is the entire point of
 * the second scan — a reference created DURING the grace window must still
 * save the payload.
 */
const ARTIFACT_SECOND_SCAN_SQL = `
SELECT id, artifact_type, job_id, job_type, path, retention_class
FROM artifact_registry
WHERE project_slug = $1
  AND retention_marked_at IS NOT NULL
  AND payload_deleted_at IS NULL
  AND lifecycle_state <> 'expired'
  AND retention_grace_until <= now()
ORDER BY retention_grace_until ASC
LIMIT $2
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
  (SELECT 1 FROM orchestration_submissions
    WHERE project_id = $1 AND status = 'active'
      AND task_graph::text ILIKE '%' || $2 || '%'
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM decision_dependency_edges
    WHERE project_id = $1 AND state = 'active'
      AND dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge')
      AND dependent_id = $2
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM executor_jobs
    WHERE project_slug = $1 AND status IN ('queued', 'running')
      AND (result::text ILIKE '%' || $2 || '%' OR task::text ILIKE '%' || $2 || '%')
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM advisor_jobs
    WHERE project_slug = $1 AND status IN ('queued', 'running')
      AND pipeline::text ILIKE '%' || $2 || '%'
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM lifecycle_projection_state
    WHERE project_id = $1 AND state::text ILIKE '%' || $2 || '%'
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM memory_records
    WHERE project_slug = $1 AND kind = 'checkpoint' AND forgotten_at IS NULL
      AND (metadata::text ILIKE '%' || $2 || '%' OR evidence_ref->>'artifactId' = $2)
    LIMIT 1)
) refs
LIMIT 1
`;

/**
 * Artifact reference recheck (params: $1 artifact id, $2 path, $3 project).
 * One UNION-ALL probe across every ACTIVE authority: active orchestration
 * plan/task graph by id or path, active decision edges
 * (plan|capsule|decision|evidence dependents) by id, active checkpoint
 * evidence pointers by artifactId, queued/running executor jobs by id or
 * path, and queued/running advisor capsule stages by exact artifact path.
 * Any hit blocks expiry.
 *
 * Two PostgreSQL-only requirements this shape must keep — neither is
 * observable against a mock client, so both regressed unnoticed:
 *  - Each UNION ALL branch carrying its own LIMIT must be parenthesized;
 *    bare `LIMIT` binds to the whole UNION and is a syntax error.
 *  - Every declared parameter must appear in the text. A branch set that
 *    never reads a parameter makes the server reject the statement with
 *    "could not determine data type", so the job id is not declared here.
 */
export const ARTIFACT_REFERENCED_SQL = `
SELECT 1 FROM (
  (SELECT 1 FROM orchestration_submissions
    WHERE project_id = $3 AND status = 'active'
      AND (task_graph::text ILIKE '%' || $1 || '%' OR task_graph::text ILIKE '%' || $2 || '%')
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM decision_dependency_edges
    WHERE project_id = $3 AND state = 'active'
      AND dependent_kind IN ('plan', 'capsule', 'decision', 'evidence')
      AND dependent_id = $1
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM memory_records
    WHERE project_slug = $3 AND kind = 'checkpoint' AND forgotten_at IS NULL
      AND evidence_ref->>'artifactId' = $1
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM executor_jobs
    WHERE project_slug = $3 AND status IN ('queued', 'running')
      AND (result::text ILIKE '%' || $1 || '%' OR result::text ILIKE '%' || $2 || '%')
    LIMIT 1)
  UNION ALL
  (SELECT 1 FROM advisor_stages s
    JOIN advisor_jobs j ON j.id = s.job_id
    WHERE j.project_slug = $3 AND j.status IN ('queued', 'running')
      AND s.artifact_path = $2
    LIMIT 1)
  UNION ALL
  -- A run receipt binds operation identity to THIS artifact id, and it is
  -- PERMANENT: nothing in production deletes from artifact_run_receipts, and
  -- 2026-08-25 states the receipt "is a tombstone — it survives retention
  -- deletion of the artifact body" with ON DELETE SET NULL precisely so it
  -- outlives the artifact.
  --
  -- So a receipt is only a LIVE reference while the artifact it attests to is
  -- itself live. Treating every receipt as a live reference would mean every
  -- pointer ever promoted is permanently uncollectable — which is exactly the
  -- defect that made the superseded_pointer class inert: a retired v1 was
  -- blocked forever by its own immortal receipt. The lifecycle_state join
  -- below separates "a receipt for an artifact still in service" (protect the
  -- bytes) from "a historical receipt for a retired artifact" (metadata
  -- survives, the bytes do not).
  --
  -- Deliberately NOT gated on project: artifact_run_receipts.project_id is
  -- TEXT with no FK and is written from a caller-supplied value that is a
  -- projects.id UUID on the live promotion path, whereas $3 here is a
  -- project_slug. Adding a project_id = $3 predicate would match nothing
  -- and silently degrade this branch to "never referenced" — a fail-OPEN bug
  -- in a fail-closed lane. artifact_registry.id is a PRIMARY KEY, so matching
  -- artifact_id alone is already exact; a cross-project id collision is
  -- impossible, and over-matching would only ever retain too much.
  (SELECT 1 FROM artifact_run_receipts r
    JOIN artifact_registry a ON a.id = r.artifact_id
    WHERE r.artifact_id = $1
      AND a.lifecycle_state NOT IN ('superseded', 'expired')
    LIMIT 1)
  UNION ALL
  -- Version lineage. fk_artifact_registry_supersedes is default NO ACTION, so
  -- a predecessor ROW cannot be deleted while a successor points at it — and
  -- that FK is the whole protection the lineage needs, because this lane never
  -- deletes rows. It collects BYTES.
  --
  -- The edge is metadata and it is permanent, so blocking on its mere
  -- existence kept every retired row out of a terminal state forever — the
  -- second of the two permanent blocks that made superseded_pointer inert.
  -- After expiry the edge still resolves, now to a row with an explicit
  -- disposition: lineage intact, state terminal. Whether the BYTES go is not
  -- this branch's business — the live-occupancy branch below decides that,
  -- and in the same-path model it always answers "they stay".
  --
  -- What this branch DOES still guard: a successor pointing at a predecessor
  -- that is somehow NOT retired. That is an inconsistent state (supersession
  -- always retires the predecessor), so fail closed and keep the bytes.
  (SELECT 1 FROM artifact_registry successor
    JOIN artifact_registry predecessor ON predecessor.id = successor.supersedes_artifact_id
    WHERE successor.project_slug = $3
      AND successor.supersedes_artifact_id = $1
      AND predecessor.lifecycle_state NOT IN ('superseded', 'expired')
    LIMIT 1)
  UNION ALL
  -- LIVE OCCUPANCY. This is the one that prevents data loss.
  --
  -- Supersession does NOT create a second file. registerArtifactPointer
  -- derives the artifact id from (slug, pointer, digest), so changed bytes at
  -- the SAME canonical pointer produce a new ROW whose path column is
  -- byte-identical to its predecessor's. Both versions name ONE file, and
  -- the current version's bytes are what live there — the old bytes were
  -- overwritten in place, not moved aside.
  --
  -- Collecting the superseded row's payload therefore unlinks the CURRENT
  -- verified evidence body. Confirmed against live PostgreSQL through the
  -- production registerArtifactPointer path: v1 superseded, v2 promoted, one
  -- shared path, janitor reported payloadsDeleted=1 and v2's bytes were gone.
  --
  -- So: if ANY row in this trusted project still points at this exact path and
  -- is not itself retired, the file is occupied and must never be unlinked.
  -- Scoped by project_slug (the trusted identity this lane is invoked with) so
  -- an identical path under another project can neither block nor authorize
  -- collection here. The a.id <> $1 predicate lets the candidate ignore itself.
  (SELECT 1 FROM artifact_registry a
    WHERE a.project_slug = $3
      AND a.path = $2
      AND a.id <> $1
      AND a.lifecycle_state NOT IN ('superseded', 'expired')
      AND a.payload_deleted_at IS NULL
    LIMIT 1)
) refs
LIMIT 1
`;

const MEMORY_FORGET_SQL = `
UPDATE memory_records
SET forgotten_at = now(), updated_at = now()
WHERE id = $1 AND forgotten_at IS NULL
RETURNING id
`;

/**
 * Grace days per retention class — the gap between the first scan finding a
 * row unreferenced and the second scan being allowed to act on it.
 *
 * This is a SAFETY window, not a storage-budget window (the class retention
 * windows in RETENTION_ARTIFACT_CLASS_DAYS already decided the row is old
 * enough). It exists so that a reference committed by a writer that does not
 * take this lane's advisory lock has a bounded, generous chance to be observed
 * before the bytes are collected.
 *
 * superseded_pointer gets longer: a replaced pointer is exactly the thing a
 * slow reader is most likely to still be holding, and unlike an aged-out
 * intermediate nothing about it says "the producer is finished with this".
 */
export const RETENTION_GRACE_CLASS_DAYS: Record<string, number> = {
  expired_intermediate: 1,
  superseded_pointer: 7,
};
const DEFAULT_GRACE_DAYS = 7;

/** Days a superseded pointer must sit before it is even a first-scan candidate. */
export const SUPERSEDED_POINTER_MIN_AGE_DAYS = 7;

/**
 * FIRST-SCAN mark. Persists the cleanup candidacy, the class that justified
 * it, and the class-derived grace boundary. The boundary is stored (not
 * recomputed at read time) so a later policy change cannot retroactively
 * shorten an in-flight grace period and collect something early.
 *
 * Guarded by `retention_marked_at IS NULL` so a concurrent runner's mark is
 * not overwritten with a fresh, longer boundary — re-marking would let a
 * hot-looping worker push the boundary out forever and starve collection.
 *
 * This touches updated_at, which is safe only because the superseded
 * candidacy gate reads `superseded_at` instead. The unmark deliberately does
 * NOT touch updated_at either, so nothing this lane writes can move a
 * candidacy clock it also reads.
 */
const ARTIFACT_MARK_SQL = `
UPDATE artifact_registry
SET retention_marked_at = now(),
    retention_class = $2,
    retention_grace_until = now() + ($3::int * INTERVAL '1 day'),
    updated_at = now()
WHERE id = $1 AND retention_marked_at IS NULL AND payload_deleted_at IS NULL
RETURNING id
`;

/**
 * SECOND-SCAN release. A row found REFERENCED after having been marked loses
 * its candidacy entirely rather than keeping a stale mark: the next first scan
 * must re-derive both the class and a FRESH grace boundary from scratch.
 * Keeping the elapsed mark would mean a row that was referenced for the whole
 * grace window gets collected the instant that reference disappears, with no
 * new safety window at all.
 */
const ARTIFACT_UNMARK_SQL = `
UPDATE artifact_registry
SET retention_marked_at = NULL,
    retention_grace_until = NULL
WHERE id = $1 AND retention_marked_at IS NOT NULL
RETURNING id
`;

/**
 * Expiry now runs only from the SECOND scan, and accepts either class. The
 * state guard keeps replay idempotent: a row already 'expired' matches
 * nothing and increments no counter.
 */
const ARTIFACT_EXPIRE_SQL = `
UPDATE artifact_registry
SET lifecycle_state = 'expired', updated_at = now()
WHERE id = $1
  AND lifecycle_state IN ('generated', 'superseded')
  AND retention_marked_at IS NOT NULL
  AND retention_grace_until <= now()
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

/** PostgreSQL SQLSTATE for undefined_table. */
const SQLSTATE_UNDEFINED_TABLE = '42P01';

/**
 * Map a thrown error to ONE stable, secret-free code (never the message).
 *
 * Gated on SQLSTATE, not on message substrings. PostgreSQL quotes the RELATION
 * name in constraint-violation messages too ("new row for relation
 * \"artifact_registry\" violates check constraint ..."), so a substring scan
 * reported every CHECK violation on a reference table as a missing table —
 * pointing an operator at "schema was never applied" when the truth was "the
 * code wrote something the schema forbids". Those demand opposite responses.
 */
function stableErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === SQLSTATE_UNDEFINED_TABLE) {
    const msg = err instanceof Error ? err.message : String(err);
    for (const table of ALL_REFERENCE_TABLES) {
      if (msg.includes(`"${table}"`)) return `reference_table_missing:${table}`;
    }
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
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    let scanned = 0;
    let forgotten = 0;
    let marked = 0;
    let unmarked = 0;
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
          await client.query('SAVEPOINT retention_row');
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
            await client.query('ROLLBACK TO SAVEPOINT retention_row').catch(() => undefined);
            errors.push(stableErrorCode(err));
          } finally {
            await client.query('RELEASE SAVEPOINT retention_row').catch(() => undefined);
          }
        }
      } else {
        // Candidates were selected (scanned) but could not be verified, so
        // they are skipped rather than assumed unreferenced.
        scanned += memRows.length;
        skippedUnverified += memRows.length;
      }

      // --- Artifact two-scan mark-then-delete ---
      // SECOND scan runs FIRST so a row marked by an earlier run can complete
      // in this run. Ordering the other way would let a freshly marked row be
      // picked up again by the same batch's second scan on a system where the
      // grace period is zero-length, collapsing the two scans into one.
      let artSecondRows: any[] = [];
      let artFirstRows: any[] = [];
      let artifactSelectable = true;
      try {
        const secondRes = await client.query(ARTIFACT_SECOND_SCAN_SQL, [projectId, limit]);
        artSecondRows = secondRes.rows ?? [];
        const artRes = await client.query(ARTIFACT_CANDIDATE_SQL, [
          projectId, DEFAULT_ARTIFACT_DAYS, limit, SUPERSEDED_POINTER_MIN_AGE_DAYS,
        ]);
        artFirstRows = artRes.rows ?? [];
      } catch (err) {
        artifactSelectable = false;
        errors.push(stableErrorCode(err));
      }
      const artMissing = artifactSelectable ? missing(ARTIFACT_REFERENCE_TABLES) : [];
      for (const table of artMissing) errors.push(missingTableCode(table));

      if (artMissing.length === 0) {
        // --- Second scan: grace elapsed, recheck references, then expire ---
        for (const row of artSecondRows) {
          const id = String(row.id);
          const jobId = row.job_id ? String(row.job_id) : '';
          const jobType = row.job_type ? String(row.job_type) : 'executor_jobs';
          const path = row.path ? String(row.path) : '';
          scanned++;
          // Per-row SAVEPOINT. Without it the catch below is an illusion: in
          // PostgreSQL a failed statement aborts the whole transaction, so
          // every later row raises 25P02 and COMMIT silently degrades to
          // ROLLBACK while the in-memory counters still report success.
          await client.query('SAVEPOINT retention_row');
          try {
            const ref = await client.query(ARTIFACT_REFERENCED_SQL, [id, path, projectId]);
            if (ref.rows && ref.rows.length > 0) {
              // Referenced during grace. Drop candidacy so the next first scan
              // re-derives a FRESH boundary rather than collecting on the
              // instant this reference goes away.
              skippedReferenced++;
              const cleared = await client.query(ARTIFACT_UNMARK_SQL, [id]);
              if (cleared.rows && cleared.rows.length > 0) unmarked++;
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
            // Undo only THIS row's partial work, then keep the batch alive.
            await client.query('ROLLBACK TO SAVEPOINT retention_row').catch(() => undefined);
            errors.push(stableErrorCode(err));
          } finally {
            // `continue` above skips the try's tail, so the release belongs in
            // finally or savepoints would accumulate for the whole batch.
            await client.query('RELEASE SAVEPOINT retention_row').catch(() => undefined);
          }
        }

        // --- First scan: unreferenced candidates become marked, nothing more ---
        for (const row of artFirstRows) {
          const id = String(row.id);
          const path = row.path ? String(row.path) : '';
          const retentionClass = String(row.retention_class ?? 'expired_intermediate');
          scanned++;
          await client.query('SAVEPOINT retention_row');
          try {
            const ref = await client.query(ARTIFACT_REFERENCED_SQL, [id, path, projectId]);
            if (ref.rows && ref.rows.length > 0) {
              skippedReferenced++;
              continue;
            }
            const graceDays = RETENTION_GRACE_CLASS_DAYS[retentionClass] ?? DEFAULT_GRACE_DAYS;
            const markedRow = await client.query(ARTIFACT_MARK_SQL, [id, retentionClass, graceDays]);
            if (markedRow.rows && markedRow.rows.length > 0) marked++;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT retention_row').catch(() => undefined);
            errors.push(stableErrorCode(err));
          } finally {
            await client.query('RELEASE SAVEPOINT retention_row').catch(() => undefined);
          }
        }
      } else {
        scanned += artSecondRows.length + artFirstRows.length;
        skippedUnverified += artSecondRows.length + artFirstRows.length;
      }

      await client.query('COMMIT');
      return {
        scanned,
        forgotten,
        marked,
        unmarked,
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
