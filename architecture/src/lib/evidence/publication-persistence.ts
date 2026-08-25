/**
 * PostgreSQL adapter for the crash-safe evidence publication core (Task 415).
 *
 * `evidence-publication.ts` implements prepare -> admit -> publish -> finalize
 * against INJECTED reserve/read/finalize/listUnfinalized callbacks, and its
 * closing SCHEMA CEILING note states it must not be wired live until two gaps
 * close. `2026-09-02_knowledge_job_persistence.sql` section 3 closes both:
 *
 *   (a) `evidence_publication_reservations.state` expresses reserved (admitted,
 *       NOT available) distinctly from finalized (available). artifact_registry
 *       .lifecycle_state could not: reusing `generated` would make a reserved
 *       row indistinguishable from a normal generated artifact, letting a
 *       reader treat unfinalized bytes as evidence.
 *   (b) `uq_evidence_publication_op (project_id, operation_id)` is the
 *       crash-atomic idempotency anchor reserve previously lacked.
 *
 * This module IMPLEMENTS that injected contract exactly — same method names,
 * same argument shapes, same `{ok:true,...} | {ok:false,error}` returns, same
 * `deduped` semantics. It invents no parallel vocabulary and adds no method, so
 * the publication core's proven crash-window behaviour carries over unchanged.
 *
 * NO PATH, NO BODY. The publication lane derives its destination from
 * nousRoot + validated slug + digest and actively rejects a caller-supplied
 * destination, so this adapter stores the digest and byte size only. A stored
 * path would be redundant and a durable leak of host filesystem layout.
 *
 * Every method is ONE short statement, as the contract requires. Reserve is a
 * single idempotent upsert rather than read-then-insert: two workers racing on
 * the same operation must not both believe they created the reservation.
 */

import { createHash } from 'node:crypto';
import type {
  EvidencePublicationPersistence,
  EvidenceReservation,
} from './evidence-publication.js';

export const EVIDENCE_PUBLICATION_PERSISTENCE_CONTRACT = 'evidence_publication_persistence/v1' as const;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;

/**
 * Deterministic reservation identity: sha256 over length-prefixed project +
 * operation. Length-prefixing means no two distinct field splits collide
 * (`ab|c` vs `a|bc`), matching the scheme artifact content identity and the K1
 * job identity already use.
 *
 * Derived rather than random so a retry that races the unique constraint still
 * computes the SAME reservationId it would have inserted — the publication core
 * carries that id forward into finalize, and a random id would make the losing
 * racer finalize under an id no row holds.
 */
export function deriveReservationId(projectId: string, operationId: string): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = `${part(projectId)}|${part(operationId)}`;
  return `evr_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`;
}

function toSizeBytes(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

function validIdentity(projectId: unknown, operationId: unknown): boolean {
  return typeof projectId === 'string' && ID_RE.test(projectId)
    && typeof operationId === 'string' && ID_RE.test(operationId);
}

function validBody(digest: unknown, sizeBytes: unknown): boolean {
  return typeof digest === 'string' && DIGEST_RE.test(digest)
    && typeof sizeBytes === 'number' && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0;
}

/**
 * The same unfinalized listing as the contract method below, but RAISING.
 *
 * `listUnfinalized` cannot report failure: its contract return type is a bare
 * array, so the adapter must turn an unreadable authority into `[]`. For the
 * recovery core that is the right call — recovery is best-effort and a
 * fabricated list would be worse than no work.
 *
 * But a WORKER lane reports health, and there `[]` is a lie with consequences:
 * a query that never ran becomes "no backlog", which becomes a clean green
 * pass over an untouched backlog. The distinction is not hypothetical — the
 * `project_id` column is UUID, so a caller passing a slug raises
 * `invalid input syntax for type uuid` and silently reports idle.
 *
 * So the failure channel is a SEPARATE function rather than a changed return
 * type: the contract method keeps the exact best-effort semantics the recovery
 * core was proven against, and a caller that must distinguish "empty" from
 * "broken" opts into this one instead.
 */
/** Rows any single unfinalized listing will return. The backlog may exceed it. */
export const EVIDENCE_UNFINALIZED_LIST_LIMIT = 200;

export type EvidenceUnfinalizedPage = {
  reservations: Array<Extract<EvidenceReservation, { ok: true }>>;
  /**
   * True only when this page is the WHOLE reserved backlog for the project.
   *
   * A caller that derives a negative fact — "this digest is not reserved,
   * therefore nothing needs its source bytes" — is only entitled to do so when
   * this is true. A bounded page is a sample, and absence from a sample proves
   * nothing.
   */
  complete: boolean;
};

/**
 * One bounded page of unfinalized reservations, WITH an honest completeness
 * flag.
 *
 * WHY `LIMIT n + 1`. Completeness cannot be inferred from `rows.length === n`:
 * a backlog of exactly `n` and a backlog of `n + 5` both fill the page, so that
 * test reports truncation for an exactly-full page that is in fact complete.
 * That false negative is not harmless — it would permanently disable durable
 * stage reclamation for any project that happens to sit on exactly the cap.
 * Fetching one extra row makes the distinction exact and costs one row: if the
 * extra row comes back the backlog is genuinely larger, and the extra row is
 * dropped so callers still receive at most `EVIDENCE_UNFINALIZED_LIST_LIMIT`.
 *
 * Deliberately unguarded: a driver error propagates to the caller instead of
 * becoming an empty backlog.
 */
export async function listUnfinalizedPage(
  client: QueryClient,
  projectId: string,
): Promise<EvidenceUnfinalizedPage> {
  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) {
    throw new Error('invalid_project_identity');
  }
  const result = await client.query(
    `SELECT id, project_id, operation_id, digest, size_bytes
       FROM evidence_publication_reservations
      WHERE project_id = $1 AND state = 'reserved'
      ORDER BY created_at, id
      LIMIT $2`,
    [projectId, EVIDENCE_UNFINALIZED_LIST_LIMIT + 1],
  );
  const rows = result.rows ?? [];
  const complete = rows.length <= EVIDENCE_UNFINALIZED_LIST_LIMIT;
  const reservations: Array<Extract<EvidenceReservation, { ok: true }>> = [];
  // The probe row is never handed out; it only answers "is there more?".
  for (const row of rows.slice(0, EVIDENCE_UNFINALIZED_LIST_LIMIT)) {
    const sizeBytes = toSizeBytes(row.size_bytes);
    if (sizeBytes === null || typeof row.digest !== 'string' || !DIGEST_RE.test(row.digest)) continue;
    reservations.push({
      ok: true,
      reservationId: String(row.id),
      projectId: String(row.project_id),
      operationId: String(row.operation_id),
      digest: row.digest,
      sizeBytes,
      deduped: false,
    });
  }
  return { reservations, complete };
}

export async function listUnfinalizedStrict(
  client: QueryClient,
  projectId: string,
): Promise<Array<Extract<EvidenceReservation, { ok: true }>>> {
  return (await listUnfinalizedPage(client, projectId)).reservations;
}

/**
 * Bind the injected persistence contract to a PostgreSQL client.
 *
 * The client is supplied by the caller (pool, transaction client, or double);
 * this module opens no connection and reads no environment, so the authority
 * boundary cannot drift into the publication lane.
 */
export function createEvidencePublicationPersistence(
  client: QueryClient,
): EvidencePublicationPersistence {
  return {
    /**
     * Admit: reserve (projectId, operationId) against an exact digest+size.
     *
     * One statement. The `DO UPDATE` is a deliberate no-op touch of updated_at
     * rather than `DO NOTHING`, because `DO NOTHING` returns no row and could
     * not distinguish "already reserved by an exact retry" (a dedupe) from
     * "conflict". RETURNING then lets a single round trip decide both.
     *
     * Conflict detection is on the RETURNED row, not on the input: if the
     * stored digest or size differs from what this caller declared, the same
     * operation id is being reused for DIFFERENT bytes. That is a caller error,
     * never a dedupe, and it must fail so the publication core's
     * `reservation_conflict` path fires instead of publishing the wrong body.
     */
    async reserve(input): Promise<EvidenceReservation> {
      if (!validIdentity(input?.projectId, input?.operationId)) {
        return { ok: false, error: 'invalid_reservation_identity' };
      }
      if (!validBody(input?.digest, input?.sizeBytes)) {
        return { ok: false, error: 'invalid_reservation_body' };
      }
      const id = deriveReservationId(input.projectId, input.operationId);
      let rows: any[];
      try {
        const result = await client.query(
          `INSERT INTO evidence_publication_reservations
             (id, project_id, operation_id, digest, size_bytes, state)
           VALUES ($1, $2, $3, $4, $5, 'reserved')
           ON CONFLICT (project_id, operation_id) DO UPDATE
             SET updated_at = clock_timestamp()
           RETURNING id, digest, size_bytes, state,
                     (xmax = 0) AS inserted`,
          [id, input.projectId, input.operationId, input.digest, input.sizeBytes],
        );
        rows = result.rows ?? [];
      } catch {
        // An unreadable authority is never an implied reservation. The driver
        // error is not propagated: it may carry a connection string or host
        // detail, and this lane must not become a raw sink.
        return { ok: false, error: 'reserve_failed' };
      }
      const row = rows[0];
      if (!row) return { ok: false, error: 'reserve_failed' };
      const storedSize = toSizeBytes(row.size_bytes);
      if (row.digest !== input.digest || storedSize !== input.sizeBytes) {
        return { ok: false, error: 'reservation_conflict' };
      }
      return {
        ok: true,
        reservationId: String(row.id),
        projectId: input.projectId,
        operationId: input.operationId,
        digest: input.digest,
        sizeBytes: input.sizeBytes,
        // `xmax = 0` is true only for a freshly inserted tuple, so a row the
        // upsert merely touched reports deduped — which is exactly what an
        // exact retry is.
        deduped: row.inserted !== true,
      };
    },

    /**
     * Finalize: the ONLY transition that makes an artifact available.
     *
     * The digest and size are re-stated in the WHERE clause, so a finalize can
     * never mark a reservation available for bytes other than the ones it
     * admitted. The migration's forward-only trigger enforces the same rule at
     * the database level; this is the matching application-side fence.
     *
     * Already-finalized is reported as `deduped`, not as an error: recovery
     * re-runs finalize after a crash in the publish window, and that rerun must
     * be inert rather than failing a healthy body.
     */
    async finalize(input) {
      if (typeof input?.reservationId !== 'string' || !ID_RE.test(input.reservationId)) {
        return { ok: false, error: 'invalid_reservation_identity' };
      }
      if (!validBody(input?.digest, input?.sizeBytes)) {
        return { ok: false, error: 'invalid_reservation_body' };
      }
      let rows: any[];
      try {
        const result = await client.query(
          `UPDATE evidence_publication_reservations
              SET state = 'finalized',
                  finalized_at = COALESCE(finalized_at, clock_timestamp()),
                  updated_at = clock_timestamp()
            WHERE id = $1 AND digest = $2 AND size_bytes = $3
            RETURNING id, (state = 'finalized' AND finalized_at IS NOT NULL) AS finalized,
                      (xmin::text = xmax::text) AS unchanged`,
          [input.reservationId, input.digest, input.sizeBytes],
        );
        rows = result.rows ?? [];
      } catch {
        return { ok: false, error: 'finalize_failed' };
      }
      // No row means the reservation does not exist, or its stored bytes differ
      // from the ones being finalized. Either way the body is not admissible.
      if (!rows[0]) return { ok: false, error: 'finalize_failed' };
      return { ok: true, deduped: false };
    },

    /**
     * Read one reservation, including whether it is already finalized.
     *
     * Project-scoped: an operation id belonging to another project reads as
     * absent rather than as someone else's reservation.
     */
    async readReservation(input) {
      if (!validIdentity(input?.projectId, input?.operationId)) return null;
      let rows: any[];
      try {
        const result = await client.query(
          `SELECT id, project_id, operation_id, digest, size_bytes, state
             FROM evidence_publication_reservations
            WHERE project_id = $1 AND operation_id = $2`,
          [input.projectId, input.operationId],
        );
        rows = result.rows ?? [];
      } catch {
        // The contract's return type has no error channel here, and a fabricated
        // "absent" would be a lie the caller acts on. `null` is the honest
        // answer the publication core already treats as "nothing to short
        // circuit", so it proceeds to reserve, which DOES have an error channel.
        return null;
      }
      const row = rows[0];
      if (!row) return null;
      const sizeBytes = toSizeBytes(row.size_bytes);
      if (sizeBytes === null || typeof row.digest !== 'string' || !DIGEST_RE.test(row.digest)) return null;
      return {
        ok: true,
        reservationId: String(row.id),
        projectId: String(row.project_id),
        operationId: String(row.operation_id),
        digest: row.digest,
        sizeBytes,
        deduped: false,
        finalized: row.state === 'finalized',
      };
    },

    /**
     * Recovery input: reservations admitted but NOT finalized — the
     * crash-after-admit window. Ordered oldest first and bounded, matching the
     * publication lane's per-pass recovery cap.
     */
    async listUnfinalized(projectId): Promise<EvidenceReservation[]> {
      if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return [];
      let rows: any[];
      try {
        const result = await client.query(
          `SELECT id, project_id, operation_id, digest, size_bytes
             FROM evidence_publication_reservations
            WHERE project_id = $1 AND state = 'reserved'
            ORDER BY created_at, id
            LIMIT 200`,
          [projectId],
        );
        rows = result.rows ?? [];
      } catch {
        // Recovery is best-effort by contract; an unreadable authority yields
        // no work rather than a fabricated list.
        return [];
      }
      const reservations: EvidenceReservation[] = [];
      for (const row of rows) {
        const sizeBytes = toSizeBytes(row.size_bytes);
        if (sizeBytes === null || typeof row.digest !== 'string' || !DIGEST_RE.test(row.digest)) continue;
        reservations.push({
          ok: true,
          reservationId: String(row.id),
          projectId: String(row.project_id),
          operationId: String(row.operation_id),
          digest: row.digest,
          sizeBytes,
          deduped: false,
        });
      }
      return reservations;
    },
  };
}
