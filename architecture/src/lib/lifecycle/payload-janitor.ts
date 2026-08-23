/**
 * Payload janitor - reference-safe filesystem payload deletion lane.
 *
 * This is the follow-up lane the retention worker hands off to
 * (payload_status='pending_deletion'): it consumes artifact_registry rows
 * that are BOTH lifecycle_state='expired' AND flagged pending_deletion, and
 * deletes ONLY the filesystem payload bytes. The registry row, digest, and
 * every prior artifact_events history row are DURABLE - never deleted here.
 *
 * Safety rules:
 *  - Worker-scoped database URL only: NOUS_WORKER_DATABASE_URL, never
 *    NOUS_DATABASE_URL. Empty URL fails closed BEFORE any query.
 *  - Fail CLOSED on reference authority: every required reference table is
 *    probed with to_regclass() under the advisory lock. A missing table
 *    counts the candidates payloadsSkippedUnverified and performs NO
 *    unlink - a missing authority is never read as "unreferenced".
 *  - Reference recheck immediately before unlink: the exact
 *    ARTIFACT_REFERENCED_SQL probe used by the retention worker re-runs for
 *    every candidate in the same transaction as the decision to unlink.
 *  - Containment: the payload path must resolve inside the REGISTERED
 *    project's projects/<slug>/runtime/evidence root, using the project
 *    slug binding primitive from project-ensure.ts. Realpath containment
 *    rejects symlink/reparse-point escapes.
 *  - Absent payload is honest already_absent and still records a terminal
 *    deterministic event so the row does not rescan forever.
 *  - Bounded tombstone: after the bytes are gone, the registry row records
 *    payload_deleted_at + a CHECK-constrained payload_deleted_reason
 *    ('retention_payload_janitor' when this lane unlinked them,
 *    'already_absent' when they were gone first). Without it the row keeps a
 *    path and digest naming content that no longer exists, and only a join
 *    against artifact_events could tell a live payload from a collected one.
 *    path/digest/lineage are NOT erased — identity outliving the bytes is the
 *    point. A not-contained skip is never tombstoned: those bytes still exist.
 *  - Out-of-root payloads (notably patch_backup under .nous/worker-runs)
 *    are NEVER unlinked. A distinct payload_deletion_skipped terminal
 *    (id artevt_payload:<id>:skipped_not_contained, payload_status
 *    skipped_not_contained) is recorded so the row leaves the candidate
 *    set without any payload_deleted claim. Containment is not widened.
 *  - Stable errors only: no raw driver messages, paths, URLs, or tokens can
 *    surface in the result (including the top-level ok:false error).
 *  - Replay over a completed row produces zero new effects (the terminal
 *    event NOT EXISTS guards — deleted AND skipped_not_contained — make
 *    the row leave the candidate set).
 *
 * Live-occupancy ceiling (ponytail: separate locks, narrowed not closed):
 *   The occupancy branch in ARTIFACT_REFERENCED_SQL is what stops this lane
 *   unlinking a file the CURRENT version still occupies (same-path
 *   supersession — see that branch). It is re-evaluated in the same
 *   transaction as the unlink decision, but this lane holds
 *   nous:payload_janitor:v1 while the retention lane holds nous:retention:v1
 *   and registerArtifactPointer takes neither. A promotion committing in the
 *   window between our recheck and unlinkSync() is therefore not observed.
 *   That window is sub-second and the recheck closes the durable case (a
 *   promoted row is visible to every later run), but the residual race is
 *   REAL. Closing it needs the promotion path to take a shared lock, which is
 *   outside this task's declared scope; recorded here rather than widened.
 *
 * Unlink retry ceiling (ponytail: not in declared E1 criteria):
 *   A non-ENOENT unlink failure (EBUSY/EPERM/EACCES — on Windows an open
 *   handle is the common case) records the stable code payload_unlink_error
 *   and leaves the row a candidate for the next run. There is no bounded
 *   retry/backoff here because retry policy is not part of the declared E1
 *   retention criteria, and the natural rescan already provides eventual
 *   progress without new machinery. Add one only if a real workload shows
 *   rows stalling.
 *
 * Concurrency ceiling (ponytail: no cross-resource atomicity exists):
 *   DB state and filesystem unlink() cannot share one transaction. Writers of
 *   the reference tables (decision-invalidation-worker.ts,
 *   host-event-projector.ts, orchestration submissions, milestone worker)
 *   take their OWN advisory locks and commit independently; none of them
 *   takes this janitor's lock. We therefore cannot guarantee that a brand-new
 *   reference committed in the window after our in-transaction recheck but
 *   before unlinkSync() is seen. The protocol below is the narrowest
 *   defensible one - advisory-lock serialized janitors, in-transaction
 *   reference recheck, then immediate unlink + deterministic terminal event
 *   in the same transaction - but the residual TOCTOU ceiling is REAL and
 *   documented: a reference created by another writer in that sub-second
 *   window is not observed. Callers must not claim atomic safety across DB
 *   and filesystem. This is accepted for MVP payload deletion because the
 *   retention worker already keeps the registry row durable and a
 *   reference-after-delete degrades to a missing artifact pointer, never to
 *   loss of registry history.
 */

import { existsSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { canonicalArtifactPath } from '../persistence/artifact-lifecycle.js';
import { withNousEventClient } from '../events/store.js';
import {
  ARTIFACT_REFERENCE_TABLES,
  ARTIFACT_REFERENCED_SQL,
  missingTableCode,
} from './retention-worker.js';

/** Artifact-authority presence only — memory-path tables are not this lane's gate. */
const ARTIFACT_PRESENCE_SQL = `
SELECT
${ARTIFACT_REFERENCE_TABLES.map((t) => `  to_regclass('public.${t}') AS ${t}`).join(',\n')}
`;

export const PAYLOAD_DELETED_EVENT_TYPE = 'payload_deleted';
/**
 * Honest non-deleted terminal for payloads this evidence-root janitor must
 * never unlink (e.g. patch_backup bytes under .nous/worker-runs). The
 * row leaves the candidate set WITHOUT any payload_deleted claim, so it is
 * not rescanned forever and no false deletion is asserted.
 */
export const PAYLOAD_DELETION_SKIPPED_EVENT_TYPE = 'payload_deletion_skipped';
export const PAYLOAD_JANITOR_LOCK_NAME = 'nous:payload_janitor:v1';

export type PayloadJanitorResult =
  | {
      ok: true;
      scanned: number;
      payloadsDeleted: number;
      payloadsAlreadyAbsent: number;
      payloadsSkippedReferenced: number;
      payloadsSkippedUnverified: number;
      /** Candidates whose payload lives outside the evidence root; terminal
       *  skipped_not_contained recorded, bytes never touched. */
      payloadsSkippedNotContained: number;
      /** Stable codes only. */
      errors: string[];
    }
  | { ok: false; error: string };

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

type CandidateRow = {
  id: string;
  path: string;
  job_id: string | null;
  job_type: string | null;
  artifact_type: string | null;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Candidates: registry row expired + an artifact_events row marked
 * pending_deletion, and NOT already carrying ANY deterministic terminal
 * event (deleted OR skipped_not_contained). Scan lane (no cursor): a
 * reference can appear after a skipped candidate, so the WHERE guard
 * re-evaluates every run — but a terminal non-deleted disposition also
 * removes the row, so out-of-root payloads are not rescanned forever.
 */
const CANDIDATE_SQL = `
SELECT id, path, job_id, job_type, artifact_type FROM artifact_registry
WHERE project_slug = $1
  AND lifecycle_state = 'expired'
  AND payload_deleted_at IS NULL
  AND EXISTS (
    SELECT 1 FROM artifact_events pending
    WHERE pending.artifact_id = artifact_registry.id
      AND pending.metadata->>'payload_status' = 'pending_deletion'
  )
  AND NOT EXISTS (
    SELECT 1 FROM artifact_events done
    WHERE done.artifact_id = artifact_registry.id
      AND done.id = 'artevt_payload:' || artifact_registry.id || ':deleted'
  )
  AND NOT EXISTS (
    SELECT 1 FROM artifact_events skipped
    WHERE skipped.artifact_id = artifact_registry.id
      AND skipped.id = 'artevt_payload:' || artifact_registry.id || ':skipped_not_contained'
  )
ORDER BY created_at ASC
LIMIT $2
`;

function terminalEventId(artifactId: string): string {
  return `artevt_payload:${artifactId}:deleted`;
}

function skippedEventId(artifactId: string): string {
  return `artevt_payload:${artifactId}:skipped_not_contained`;
}

const TERMINAL_EVENT_SQL = `
INSERT INTO artifact_events (id, artifact_id, job_id, job_type, event_type, metadata)
VALUES ($1, $2, $3, $4, $5, $6::jsonb)
ON CONFLICT (id) DO NOTHING
`;

/**
 * Bounded payload tombstone, written in the SAME transaction as the terminal
 * event, only after the bytes are actually gone.
 *
 * Why the row needs this at all when a terminal artifact_events row already
 * exists: after collection the registry row still carries `path` and `digest`
 * pointing at content that no longer exists, and nothing ON THE ROW says so.
 * Every reader of artifact_registry would have to join artifact_events and
 * know which event ids mean "collected" to tell a live payload from a
 * collected one. The tombstone makes that a column test.
 *
 * Deliberately NOT erasing path/digest/lineage: identity and lineage are
 * exactly what must outlive the bytes (2026-08-25 calls the run receipt "a
 * tombstone — it survives retention deletion of the artifact body"). This adds
 * a disposition, it does not redact history.
 *
 * Bounded by construction: one timestamp and one CHECK-constrained reason
 * code. No driver message, path, or free text can land here.
 */
const PAYLOAD_TOMBSTONE_SQL = `
UPDATE artifact_registry
SET payload_deleted_at = now(),
    payload_deleted_reason = $2,
    updated_at = now()
WHERE id = $1 AND payload_deleted_at IS NULL
RETURNING id
`;

/**
 * Stable, secret-free error code for the janitor lane.
 *
 * SQLSTATE-gated for the same reason as the retention lane: a CHECK violation
 * (23514) also quotes the relation name, so a bare substring scan misreports
 * "your write violated a constraint" as "your authority table is missing".
 */
const SQLSTATE_UNDEFINED_TABLE = '42P01';

function janitorErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === SQLSTATE_UNDEFINED_TABLE) {
    const msg = err instanceof Error ? err.message : String(err);
    for (const table of ARTIFACT_REFERENCE_TABLES) {
      if (msg.includes('"' + table + '"')) return missingTableCode(table);
    }
  }
  return 'payload_janitor_error';
}

/** Deepest existing ancestor of path and its realpath; null when none. */
function existingAncestorReal(path: string): { real: string } | null {
  let current = path;
  for (;;) {
    try {
      return { real: realpathSync(current) };
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function insideRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

/**
 * Containment: the payload path must resolve under the REGISTERED project's
 * projects/<slug>/runtime/evidence root (project-ensure binding primitive).
 * Lexical check first, then realpath check for symlink/reparse-point escape.
 * A missing file is checked via its deepest existing ancestor so a symlink
 * escape in the parent chain is still rejected.
 */
function containedPayloadPath(
  nousRoot: string,
  projectId: string,
  rawPath: string,
  artifactType?: string | null,
): { ok: true; absolute: string } | { ok: false; error: string } {
  if (!rawPath) return { ok: false, error: 'payload_path_not_contained' };
  let slug: string;
  try {
    slug = normalizeProjectSlug(projectId);
  } catch {
    return { ok: false, error: 'invalid_project_slug' };
  }
  const evidenceRootAbs = resolve(nousRoot, 'projects', slug, 'runtime', 'evidence');

  // canonical_pointer rows store a nous:// URI in `path`, not a filesystem
  // path (registerArtifactPointer binds the column to input.pointer). Feeding
  // that string to resolve() produces a nonsense path that always fails
  // containment, so pointer payloads were never collected — expired forever,
  // bytes never reclaimed. Decode through the SAME canonicalArtifactPath the
  // promotion path uses: one decoder, one containment policy, no drift.
  //
  // canonicalArtifactPath fails closed on a malformed URI, on traversal or
  // re-encoding tricks, and — because the slug is baked into the required
  // prefix — on a pointer belonging to any other project. A caller-supplied
  // URI therefore cannot select a path outside this project's root.
  let targetAbs: string;
  if (artifactType === 'canonical_pointer') {
    const decoded = canonicalArtifactPath(nousRoot, slug, rawPath);
    if (!decoded) return { ok: false, error: 'payload_path_not_contained' };
    targetAbs = decoded;
  } else {
    targetAbs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(nousRoot, rawPath);
  }
  const lexicalRel = relative(evidenceRootAbs, targetAbs);
  if (lexicalRel === '' || isAbsolute(lexicalRel) || lexicalRel === '..' || lexicalRel.startsWith('..' + sep)) {
    return { ok: false, error: 'payload_path_not_contained' };
  }
  const evidenceAnchor = existingAncestorReal(evidenceRootAbs);
  const targetAnchor = existingAncestorReal(targetAbs);
  if (!evidenceAnchor || !targetAnchor) {
    return { ok: false, error: 'payload_path_not_contained' };
  }
  if (!insideRoot(evidenceAnchor.real, targetAnchor.real)) {
    return { ok: false, error: 'payload_path_not_contained' };
  }
  if (existsSync(targetAbs)) {
    try {
      const targetReal = realpathSync(targetAbs);
      if (!insideRoot(evidenceAnchor.real, targetReal)) {
        return { ok: false, error: 'payload_path_not_contained' };
      }
    } catch {
      return { ok: false, error: 'payload_path_not_contained' };
    }
  }
  return { ok: true, absolute: targetAbs };
}

/**
 * Delete payload bytes for one project. Bounded by limit (default 100,
 * max 500). Worker-scoped database URL only.
 */
export async function projectPendingPayloadDeletion(opts: {
  projectId: string;
  nousRoot: string;
  databaseUrl?: string;
  limit?: number;
  client?: QueryClient;
}): Promise<PayloadJanitorResult> {
  const projectId = opts.projectId;
  if (!projectId || !ID_RE.test(projectId)) return { ok: false, error: 'missing_project_id' };
  const nousRoot = opts.nousRoot;
  if (!nousRoot) return { ok: false, error: 'invalid_worker_input' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    let scanned = 0;
    let payloadsDeleted = 0;
    let payloadsAlreadyAbsent = 0;
    let payloadsSkippedReferenced = 0;
    let payloadsSkippedUnverified = 0;
    let payloadsSkippedNotContained = 0;
    const errors: string[] = [];

    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('" + PAYLOAD_JANITOR_LOCK_NAME + "'))");

      let presence: Record<string, unknown> = {};
      let presenceOk = true;
      try {
        const probe = await client.query(ARTIFACT_PRESENCE_SQL);
        presence = (probe.rows[0] ?? {}) as Record<string, unknown>;
      } catch (err) {
        presenceOk = false;
        errors.push(janitorErrorCode(err));
      }
      const missing = presenceOk
        ? ARTIFACT_REFERENCE_TABLES.filter((table) => presence[table] == null)
        : [...ARTIFACT_REFERENCE_TABLES];
      for (const table of missing) errors.push(missingTableCode(table));

      let rows: any[] = [];
      let selectable = true;
      try {
        const selected = await client.query(CANDIDATE_SQL, [projectId, limit]);
        rows = selected.rows ?? [];
      } catch (err) {
        selectable = false;
        errors.push(janitorErrorCode(err));
      }
      const unverified = !selectable || missing.length > 0;

      if (unverified) {
        scanned += rows.length;
        payloadsSkippedUnverified += rows.length;
      } else {
        for (const raw of rows) {
          const row = raw as CandidateRow;
          const id = String(row.id);
          const jobId = row.job_id ? String(row.job_id) : '';
          const jobType = row.job_type ? String(row.job_type) : 'executor_jobs';
          const path = row.path ? String(row.path) : '';
          scanned++;
          // Per-row SAVEPOINT: a failed statement aborts the whole PostgreSQL
          // transaction, so without this the per-row catch would swallow 25P02
          // for every remaining row and COMMIT would silently ROLLBACK.
          // Filesystem unlinks are NOT undone by the rollback — see the module
          // header's TOCTOU note; the savepoint protects DB consistency only.
          await client.query('SAVEPOINT janitor_row');
          try {
            const ref = await client.query(ARTIFACT_REFERENCED_SQL, [id, path, projectId]);
            if (ref.rows && ref.rows.length > 0) {
              payloadsSkippedReferenced++;
              continue;
            }
            const contained = containedPayloadPath(nousRoot, projectId, path, row.artifact_type);
            if (!contained.ok) {
              errors.push(contained.error);
              // Honest non-deleted terminal: this janitor must never unlink
              // outside the evidence root (patch_backup lives under
              // .nous/worker-runs). Record the disposition so the row
              // leaves the candidate set without any payload_deleted claim;
              // registry row and prior history stay durable.
              payloadsSkippedNotContained++;
              await client.query(TERMINAL_EVENT_SQL, [
                skippedEventId(id),
                id,
                jobId,
                jobType,
                PAYLOAD_DELETION_SKIPPED_EVENT_TYPE,
                JSON.stringify({ reason: 'retention_payload_janitor', payload_status: 'skipped_not_contained' }),
              ]);
              continue;
            }
            // Immediate unlink after the in-transaction recheck. See module
            // header ponytail: note for the exact residual TOCTOU ceiling.
            let payloadStatus: 'deleted' | 'already_absent';
            try {
              unlinkSync(contained.absolute);
              payloadStatus = 'deleted';
              payloadsDeleted++;
            } catch (unlinkErr) {
              const code = (unlinkErr as NodeJS.ErrnoException).code;
              if (code === 'ENOENT') {
                payloadStatus = 'already_absent';
                payloadsAlreadyAbsent++;
              } else {
                errors.push('payload_unlink_error');
                continue;
              }
            }
            await client.query(TERMINAL_EVENT_SQL, [
              terminalEventId(id),
              id,
              jobId,
              jobType,
              PAYLOAD_DELETED_EVENT_TYPE,
              JSON.stringify({ reason: 'retention_payload_janitor', payload_status: payloadStatus }),
            ]);
            // Tombstone the row itself, in this same transaction. 'deleted'
            // means this janitor removed the bytes; 'already_absent' means they
            // were gone before we looked, and must not be reported as our
            // deletion. Both are terminal dispositions of the payload.
            await client.query(PAYLOAD_TOMBSTONE_SQL, [
              id,
              payloadStatus === 'deleted' ? 'retention_payload_janitor' : 'already_absent',
            ]);
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT janitor_row').catch(() => undefined);
            errors.push(janitorErrorCode(err));
          } finally {
            // `continue` in the referenced / not-contained paths skips the
            // try's tail, so release in finally or savepoints accumulate.
            await client.query('RELEASE SAVEPOINT janitor_row').catch(() => undefined);
          }
        }
      }

      await client.query('COMMIT');
      return {
        scanned,
        payloadsDeleted,
        payloadsAlreadyAbsent,
        payloadsSkippedReferenced,
        payloadsSkippedUnverified,
        payloadsSkippedNotContained,
        errors: [...new Set(errors)],
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);

  return result.ok
    ? { ok: true, ...result.value }
    : { ok: false, error: sanitizeTopLevelError(result.error) };
}

/** Keep known closed codes; never surface a raw driver/host/url message. */
function sanitizeTopLevelError(code: string): string {
  if (code === 'no_database_url' || code === 'missing_project_id' || code === 'invalid_worker_input') {
    return code;
  }
  return janitorErrorCode(new Error(code));
}
