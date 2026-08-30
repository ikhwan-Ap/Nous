/**
 * Task 3 — Decision invalidation worker (persistence seam).
 *
 * This module is the ONLY place that turns ratified decision events
 * (`lifecycle:decision:ratified`, event_class DECISION_EVENT) into
 * authoritative decision state and dependency-invalidation writes.
 *
 * Contracts enforced here:
 *  - LLM extraction stays candidate-only. Nothing in this module reads
 *    decision_candidates; only events already persisted in the immutable
 *    nous_events ledger may activate/supersede authority.
 *  - Stable, domain-derived idempotency: the authority row key is
 *    `decision-ratified:<projectId>:<decisionId>` — never timestamps or
 *    randomness. Replays are inert.
 *  - A worker-owned per-project cursor (`decision_invalidation_cursor`)
 *    is the only position. The shared `nous_events.consumed_at` column
 *    is NEVER consumed or written here.
 *  - Deterministic failures (malformed payload, dependency/supersession
 *    cycle, id conflict) fail closed per event: the event is quarantined
 *    with a bounded stable code and the cursor advances past it, so one
 *    poison event cannot stall the project's whole stream.
 *  - An unknown predecessor is NOT deterministic — see the commit-visibility
 *    note below — so it halts the batch instead, leaving the cursor below
 *    the event. Infrastructure errors still roll the batch back.
 *  - A SUPERSEDES transition marks exactly the graph-reachable dependents
 *    `stale_requires_revalidation` and never deletes history.
 *
 * Commit visibility (the settled watermark):
 *   `nous_events.id` is BIGSERIAL, and nextval() is evaluated during INSERT —
 *   before the inserting transaction is assigned an xid and long before it
 *   commits. Id allocation order is therefore INDEPENDENT of commit order: a
 *   writer can take id 10, stall, and commit after another writer takes id 11
 *   and commits. A reader selecting `id > cursor` then sees 11 without ever
 *   seeing 10, advances the cursor to 11, and when 10 commits it lands below
 *   the cursor and is excluded from the graph forever — silently.
 *
 *   This is not confined to supersession chains. An event nothing in the
 *   batch references cannot be noticed as missing by any consistency check,
 *   so per-event reasoning cannot close the gap. The worker therefore never
 *   consumes the live tail. It records a watermark — the highest visible id
 *   plus pg_snapshot_xmax at that instant — and consumes only up to it once
 *   pg_snapshot_xmin has reached that xmax, proving every transaction then in
 *   flight has ended. No id at or below a settled watermark can still appear,
 *   so absence below it is stable. An unsettled watermark is never
 *   re-observed, or a steady write stream would reset the settle clock and
 *   starve the lane.
 *
 *   `unknown_predecessor` remains classified TRANSIENT on top of that. The
 *   watermark makes a missing predecessor genuinely absent rather than merely
 *   invisible, but batches are bounded by `limit`, so a predecessor can still
 *   sit in the next batch. Halting (cursor left below the event) is the
 *   cheap, always-correct response; the run's earlier writes still commit.
 *
 * ponytail: a supersession whose predecessor never arrives at all (bad
 *   reference, or a producer that crashed after allocating an id) halts that
 *   project's lane indefinitely rather than failing loudly. The lane stalls
 *   visibly — `halted` is reported and the cursor stops advancing — instead
 *   of losing data, which is the right direction, but it is not a
 *   stall-detection contract. Add a bounded halt-age or attempt count that
 *   escalates to quarantine when E5's parent acceptance ratifies one.
 */

import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';
import {
  normalizeDecisionAuthorityRow,
  normalizeDecisionEdgeRow,
  UNKNOWN_PREDECESSOR_HALT_EXPIRED,
  UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS,
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type QueryClient,
} from './decision-rows.js';

export {
  authorityFromRow,
  AGGREGATE_ID_RE,
  decisionIdempotencyKey,
  edgeKey,
  EVENT_ID_RE,
  isTransientInvalidationFailure,
  normalizeDecisionAuthorityRow,
  normalizeDecisionEdgeRow,
  quarantineReason,
  UNKNOWN_PREDECESSOR_HALT_EXPIRED,
  UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS,
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  validDependentKind,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type DecisionDependencyEdgeState,
} from './decision-rows.js';

export {
  recallActiveDecisionAuthorities,
  recallDecisionAuthority,
  recallDecisionInvalidationDeadLetters,
  DEAD_LETTER_RECALL_DEFAULT_LIMIT,
  DEAD_LETTER_RECALL_MAX_LIMIT,
  type DecisionAuthorityRecallResult,
  type DecisionInvalidationDeadLetterRow,
} from './decision-authority-recall.js';

export const DECISION_RATIFIED_EVENT_TYPE = 'lifecycle:decision:ratified' as const;
export const DECISION_EVENT_CLASS = 'DECISION_EVENT' as const;

export const DECISION_INVALIDATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS decision_authority_store (
  project_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'superseded')),
  supersedes_decision_id TEXT,
  superseded_by_decision_id TEXT,
  rationale TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, decision_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_authority_idempotency
  ON decision_authority_store (project_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_decision_authority_state
  ON decision_authority_store (project_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_decision_authority_supersedes
  ON decision_authority_store (project_id, supersedes_decision_id)
  WHERE supersedes_decision_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decision_authority_superseded_by
  ON decision_authority_store (project_id, superseded_by_decision_id)
  WHERE superseded_by_decision_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS decision_dependency_edges (
  project_id TEXT NOT NULL,
  dependent_kind TEXT NOT NULL CHECK (dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge')),
  dependent_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'stale_requires_revalidation')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, dependent_kind, dependent_id, decision_id)
);
CREATE INDEX IF NOT EXISTS idx_decision_dependency_edges_decision
  ON decision_dependency_edges (project_id, decision_id, state);
CREATE INDEX IF NOT EXISTS idx_decision_dependency_edges_dependent
  ON decision_dependency_edges (project_id, dependent_kind, dependent_id, state);
-- Legacy/out-of-band rows outside the now-explicit 160-code-point contract are
-- preserved as historical non-current edges. They must never re-enter an active
-- blast radius: the worker's bounded keyset can then traverse every ACTIVE row.
UPDATE decision_dependency_edges
   SET state = 'stale_requires_revalidation', updated_at = NOW()
 WHERE state = 'active' AND length(dependent_id) NOT BETWEEN 1 AND 160;
DO $decision_dependency_edge_contract$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_decision_dependency_edges_active_dependent_id'
       AND conrelid = 'decision_dependency_edges'::regclass
  ) THEN
    ALTER TABLE decision_dependency_edges
      ADD CONSTRAINT chk_decision_dependency_edges_active_dependent_id
      CHECK (state <> 'active' OR length(dependent_id) BETWEEN 1 AND 160);
  END IF;
END;
$decision_dependency_edge_contract$;
CREATE TABLE IF NOT EXISTS decision_invalidation_cursor (
  project_id TEXT PRIMARY KEY,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE decision_invalidation_cursor
  ADD COLUMN IF NOT EXISTS watermark_event_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watermark_snapshot_xmax xid8,
  ADD COLUMN IF NOT EXISTS halted_event_id BIGINT,
  ADD COLUMN IF NOT EXISTS halted_first_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS halted_attempts INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters (
  project_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_dead_letters_project
  ON decision_invalidation_dead_letters (project_id, event_id);
CREATE TABLE IF NOT EXISTS decision_invalidation_pending (
  project_id TEXT PRIMARY KEY,
  event_id BIGINT NOT NULL,
  decision_id TEXT NOT NULL CHECK (decision_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS decision_invalidation_pending_nodes (
  project_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  decision_id TEXT NOT NULL CHECK (decision_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'visited')),
  cursor_dependent_kind TEXT
    CHECK (cursor_dependent_kind IS NULL
       OR cursor_dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge')),
  -- Bounded length only. A dependent id names something outside Nous, ingest
  -- has always bounded it by length alone, and active-edge storage now enforces
  -- the same 1..160 Unicode-code-point bound without imposing a charset. Older
  -- out-of-bound rows remain as non-current history; any current value including
  -- control characters must be recordable here. NUL needs no clause:
  -- PostgreSQL refuses it inside TEXT (SQLSTATE 22021) before CHECKs run, which
  -- is what keeps the worker's NUL-joined composite keys collision-free.
  cursor_dependent_id TEXT
    CHECK (cursor_dependent_id IS NULL
       OR length(cursor_dependent_id) BETWEEN 1 AND 160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, event_id, decision_id),
  CONSTRAINT chk_decision_invalidation_pending_nodes_cursor
    CHECK ((cursor_dependent_kind IS NULL) = (cursor_dependent_id IS NULL)),
  CONSTRAINT fk_decision_invalidation_pending_nodes_root
    FOREIGN KEY (project_id) REFERENCES decision_invalidation_pending (project_id)
    ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_pending_nodes_frontier
  ON decision_invalidation_pending_nodes (project_id, event_id, state, decision_id);
`;

/**
 * WHY THIS LANE PERSISTS NO DEPENDENCY-AGGREGATE DIGEST.
 *
 * §6 offers the aggregate as a SHORTCUT — "aggregate unchanged → skip
 * unnecessary deep reconciliation; aggregate changed → bounded edge-level
 * reconciliation". The shortcut pays for itself only where deep reconciliation
 * is a separate, expensive step that a cheap comparison can avoid.
 *
 * It is not one here. This lane's reconciliation IS the bounded edge-level walk
 * the "changed" branch prescribes: it reads the project's edge rows and marks
 * the reachable ones. Deriving an aggregate first would mean canonicalizing and
 * hashing every edge in the project — strictly more work than the walk it would
 * be deciding whether to perform, and the derivation is also capped at 200
 * dependencies, so on exactly the large graphs where a shortcut would matter it
 * refuses outright.
 *
 * The trigger the shortcut would provide is already supplied more precisely by
 * committed lifecycle facts: a ratified supersession event names its predecessor
 * and traversal proceeds from there. There is no caller that must decide
 * "did anything change?" without such an event.
 *
 * A digest computed and then never read is worse than absent — it implies a
 * comparison the code does not perform. The pure derivation stays accepted at
 * `f129da9f` for lanes whose reconciliation really is expensive (artifact and
 * source-scope dependencies, which carry versions and digests this lane's edges
 * do not); this lane honestly reports the shortcut as redundant rather than
 * claiming a wiring it never had.
 */

// Re-exported so existing consumers keep importing these from the worker
// module after the frontier moved out. The re-export alone does not bind the
// names in THIS module's scope, so the same symbols are imported below for the
// worker body's own use.
export {
  advanceResumableInvalidation,
  MAX_INVALIDATIONS_PER_PASS,
  normalizeInvalidationPendingNodeRow,
  normalizeInvalidationPendingRow,
  openInvalidationRadius,
  type InvalidationPendingNodeRow,
  type InvalidationPendingRow,
  type ResumableInvalidationPass,
} from './decision-invalidation-frontier.js';

import {
  advanceResumableInvalidation,
  MAX_INVALIDATIONS_PER_PASS,
  normalizeInvalidationPendingRow,
  openInvalidationRadius,
} from './decision-invalidation-frontier.js';

// Re-exported so existing consumers (and this module's own transactional body,
// imported separately below) keep importing the pure plan/projection surface
// from the worker module after it moved out into decision-invalidation-plan.ts.
export {
  planDecisionInvalidation,
  projectDecisionInvalidationEvents,
  type InvalidationPlan,
  type InvalidationWrites,
  type QuarantinedEvent,
  type RatifiedDecisionEventInput,
} from './decision-invalidation-plan.js';

import {
  projectDecisionInvalidationEvents,
} from './decision-invalidation-plan.js';

export type DecisionInvalidationBatchResult =
  | {
      ok: true;
      eventsProcessed: number;
      decisionsApplied: number;
      deduped: number;
      quarantined: number;
      /** A transient failure stopped the batch early; the cursor stayed below that event. */
      halted: boolean;
      /**
       * §6 `invalidation_pending`: a blast radius exceeded this pass's bound and
       * is durably resumable. The cursor stays below its event until it closes.
       */
      invalidationPending: boolean;
      /** Dependents marked non-current by the resumable radius pass. */
      invalidated: number;
      lastEventId: string;
    }
  | { ok: false; error: string };

async function loadStoredState(client: QueryClient, projectId: string): Promise<{
  authorities: DecisionAuthorityRow[];
  edges: DecisionDependencyEdgeRow[];
}> {
  const [authorityRows, edgeRows] = await Promise.all([
    client.query('SELECT * FROM decision_authority_store WHERE project_id = $1', [projectId]),
    client.query('SELECT * FROM decision_dependency_edges WHERE project_id = $1', [projectId]),
  ]);
  return {
    authorities: authorityRows.rows.map((row) => normalizeDecisionAuthorityRow(row)),
    edges: edgeRows.rows.map((row) => normalizeDecisionEdgeRow(row)),
  };
}

/**
 * Mark dependents non-current. Idempotent by construction: the upsert is keyed
 * on the edge primary key, so a pass replayed after a crash re-marks the same
 * rows rather than duplicating them. An edge reached by a resumable pass is
 * stale IMMEDIATELY, before the radius is known to be complete.
 */
async function writeInvalidatedEdges(
  client: QueryClient,
  invalidated: readonly DecisionDependencyEdgeRow[],
): Promise<void> {
  for (const edge of invalidated) {
    await client.query(
      `INSERT INTO decision_dependency_edges (
         project_id, dependent_kind, dependent_id, decision_id, state, updated_at
       ) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
         state = EXCLUDED.state,
         updated_at = NOW()`,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }
}

/**
 * Project a batch's planned writes onto the durable lifecycle tables.
 */
async function writeBatch(
  client: QueryClient,
  projectId: string,
  writes: ReturnType<typeof projectDecisionInvalidationEvents>,
): Promise<void> {
  for (const authority of writes.authorityWrites) {
    await client.query(
      `INSERT INTO decision_authority_store (
         project_id, decision_id, event_id, idempotency_key, state,
         supersedes_decision_id, superseded_by_decision_id, rationale, updated_at
       ) VALUES ($1,$2,$3::bigint,$4,$5,$6,$7,$8,NOW())
       ON CONFLICT (project_id, decision_id) DO UPDATE SET
         event_id = EXCLUDED.event_id,
         idempotency_key = EXCLUDED.idempotency_key,
         state = EXCLUDED.state,
         supersedes_decision_id = EXCLUDED.supersedes_decision_id,
         superseded_by_decision_id = EXCLUDED.superseded_by_decision_id,
         rationale = EXCLUDED.rationale,
         updated_at = NOW()`,
      [
        authority.projectId,
        authority.decisionId,
        authority.eventId,
        authority.idempotencyKey,
        authority.state,
        authority.supersedesDecisionId,
        authority.supersededByDecisionId,
        authority.rationale,
      ],
    );
  }

  for (const mark of writes.predecessorMarks) {
    await client.query(
      `UPDATE decision_authority_store
       SET state = 'superseded', superseded_by_decision_id = $3, updated_at = NOW()
       WHERE project_id = $1 AND decision_id = $2`,
      [projectId, mark.decisionId, mark.supersededByDecisionId],
    );
  }

  // Activations first, then invalidation marks — ON CONFLICT state update means
  // a dependent that is both re-declared and reachable ends up stale (correct:
  // it must revalidate against the new authority).
  for (const edge of writes.edgeActivations) {
    await client.query(
      `INSERT INTO decision_dependency_edges (
         project_id, dependent_kind, dependent_id, decision_id, state, updated_at
       ) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
         state = EXCLUDED.state,
         updated_at = NOW()`,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }
  for (const edge of writes.edgeInvalidations) {
    await client.query(
      `INSERT INTO decision_dependency_edges (
         project_id, dependent_kind, dependent_id, decision_id, state, updated_at
       ) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
         state = EXCLUDED.state,
         updated_at = NOW()`,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }

  // Quarantine poison events with a bounded stable code (no IDs/paths).
  // Exact replay is inert: ON CONFLICT DO NOTHING means a re-run that reselects
  // the same poison event (e.g. after a crash before cursor advance) does not
  // duplicate the row. Dead-letter insert and cursor advance share the same
  // transaction so a crash between them cannot leave an un-cursored quarantine.
  for (const item of writes.quarantined) {
    await client.query(
      `INSERT INTO decision_invalidation_dead_letters (project_id, event_id, reason, created_at)
       VALUES ($1, $2::bigint, $3, NOW())
       ON CONFLICT (project_id, event_id) DO NOTHING`,
      [projectId, item.eventId, item.reason],
    );
  }

  if (writes.lastEventId !== '0') {
    await client.query(
      `INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
       VALUES ($1, $2::bigint, NOW())
       ON CONFLICT (project_id) DO UPDATE SET
         last_event_id = EXCLUDED.last_event_id,
         updated_at = NOW()`,
      [projectId, writes.lastEventId],
    );
  }
}

/**
 * Consume the next batch of ratified decision events for a project using the
 * worker-owned cursor. Serializes workers with an advisory lock, advances the
 * cursor only after authority/edge writes commit, and never touches
 * `nous_events.consumed_at`.
 */
export async function projectPendingDecisionInvalidations(opts: {
  projectId: string;
  databaseUrl?: string;
  limit?: number;
  /** Blast-radius ceiling for ONE pass. Distinct from `limit`, which caps events. */
  maxInvalidationsPerPass?: number;
  client?: QueryClient;
}): Promise<DecisionInvalidationBatchResult> {
  const projectId = opts.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const maxInvalidationsPerPass = Math.max(
    1,
    Math.min(opts.maxInvalidationsPerPass ?? MAX_INVALIDATIONS_PER_PASS, MAX_INVALIDATIONS_PER_PASS),
  );
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nous:decision-invalidation:v1'))");

      // --- §6 invalidation_pending: finish an OPEN radius before consuming any
      // new event. The cursor was deliberately left below that event, so
      // consuming forward first would advance past a radius still missing
      // dependents and leave them readable as current forever.
      const openRows = await client.query(
        `SELECT project_id, event_id::text AS event_id, decision_id
           FROM decision_invalidation_pending
          WHERE project_id = $1::text
          FOR UPDATE`,
        [projectId],
      );
      if (openRows.rows.length > 0) {
        const open = normalizeInvalidationPendingRow(openRows.rows[0]);
        // Fail closed. A corrupt frontier must never read as a closed radius.
        if (!open.ok) throw new Error(open.error);

        const continued = await advanceResumableInvalidation(client, {
          projectId,
          eventId: open.value.eventId,
          decisionId: open.value.decisionId,
          maxNodes: maxInvalidationsPerPass,
        });
        if (!continued.ok) throw new Error(continued.error);

        await writeInvalidatedEdges(client, continued.invalidated);
        if (!continued.invalidationPending) {
          // The radius is closed: the event may finally be consumed, so release
          // the cursor to it in this SAME transaction as the edge marks.
          await client.query(
            `INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
             VALUES ($1, $2::bigint, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
               updated_at = NOW()`,
            [projectId, open.value.eventId],
          );
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: continued.invalidationPending ? 0 : 1,
          decisionsApplied: 0,
          deduped: 0,
          quarantined: 0,
          halted: false,
          invalidationPending: continued.invalidationPending,
          invalidated: continued.invalidated.length,
          lastEventId: continued.invalidationPending ? '0' : open.value.eventId,
        };
      }

      const cursorRows = await client.query(
        `SELECT last_event_id::text AS last_event_id,
                watermark_event_id::text AS watermark_event_id,
                watermark_snapshot_xmax,
                halted_event_id::text AS halted_event_id,
                halted_attempts,
                (halted_first_seen_at IS NOT NULL
                  AND now() - halted_first_seen_at
                      >= make_interval(secs => $2::double precision / 1000)) AS halt_age_expired,
                (watermark_snapshot_xmax IS NOT NULL
                  AND pg_snapshot_xmin(pg_current_snapshot()) >= watermark_snapshot_xmax) AS settled
         FROM decision_invalidation_cursor WHERE project_id = $1 FOR UPDATE`,
        [projectId, UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS],
      );
      const cursor = cursorRows.rows[0]?.last_event_id ?? '0';
      const storedWatermark = cursorRows.rows[0]?.watermark_event_id ?? '0';
      const observed = cursorRows.rows[0]?.watermark_snapshot_xmax ?? null;
      const haltedEventId = cursorRows.rows[0]?.halted_event_id ?? null;
      const haltedAttempts = Number(cursorRows.rows[0]?.halted_attempts ?? 0);
      const haltAgeExpired = cursorRows.rows[0]?.halt_age_expired === true;

      // Consume only up to a SETTLED watermark. Below it, absence is stable:
      // every transaction in flight when the watermark was observed has since
      // ended, so no lower id can still materialise. Consuming the live tail
      // instead would advance the cursor past ids that are allocated but not
      // yet committed, losing them permanently (see the module header).
      const watermark = cursorRows.rows[0]?.settled === true ? storedWatermark : '0';

      // Re-observe only when the current watermark is fully drained. Refreshing
      // an unsettled watermark on every run would reset the settle clock and
      // starve the lane under a steady write stream.
      let pendingAbove = false;
      if (observed === null || BigInt(cursor) >= BigInt(storedWatermark)) {
        const probe = await client.query(
          `SELECT COALESCE(MAX(e.id), 0)::text AS max_id,
                  pg_snapshot_xmax(pg_current_snapshot()) AS xmax
           FROM nous_events e
           WHERE e.project_id = $1 AND e.event_class = $2 AND e.event_type = $3`,
          [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE],
        );
        const nextWatermark = String(probe.rows[0]?.max_id ?? '0');
        pendingAbove = BigInt(nextWatermark) > BigInt(cursor);
        // A watermark never moves backwards: the settled range already proven
        // safe must stay consumable even if the probe races a cleanup.
        if (BigInt(nextWatermark) > BigInt(storedWatermark)) {
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, watermark_event_id, watermark_snapshot_xmax, updated_at)
             VALUES ($1, $2::bigint, $3::bigint, $4, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               watermark_event_id = EXCLUDED.watermark_event_id,
               watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
               updated_at = NOW()`,
            [projectId, cursor, nextWatermark, probe.rows[0]?.xmax ?? null],
          );
        }
      } else {
        // An undrained watermark is itself proof that events await consumption.
        pendingAbove = true;
      }

      if (BigInt(watermark) <= BigInt(cursor)) {
        // Nothing is provably safe to consume yet. Commit so the watermark
        // observation above is durable, and let the next run proceed.
        //
        // `halted` distinguishes "waiting for the watermark to settle" from
        // "genuinely idle": both do zero work, but only the first means events
        // are sitting unconsumed. Without it an operator cannot tell a lane
        // that is briefly waiting from one that is permanently stuck.
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: pendingAbove, invalidationPending: false,
          invalidated: 0, lastEventId: cursor,
        };
      }

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         WHERE e.project_id = $1
           AND e.event_class = $2
           AND e.event_type = $3
           AND e.id > $4::bigint
           AND e.id <= $5::bigint
         ORDER BY e.id ASC
         LIMIT $6
         FOR UPDATE OF e`,
        [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE, cursor, watermark, limit],
      );
      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        // The settled range holds no matching events; the cursor may still
        // advance to it, since nothing below it can appear any more.
        if (BigInt(watermark) > BigInt(cursor)) {
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
             VALUES ($1, $2::bigint, NULL, NULL, 0, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = EXCLUDED.last_event_id,
               halted_event_id = NULL,
               halted_first_seen_at = NULL,
               halted_attempts = 0,
               updated_at = NOW()`,
            [projectId, watermark],
          );
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: false, invalidationPending: false,
          invalidated: 0, lastEventId: watermark,
        };
      }

      for (const event of events) {
        if (event.projectId !== projectId) throw new Error('mixed_project_ids');
      }
      const stored = await loadStoredState(client, projectId);
      const writes = projectDecisionInvalidationEvents(events, stored, {
        maxInvalidationsPerEvent: maxInvalidationsPerPass,
      });
      await writeBatch(client, projectId, writes);

      // §6: a blast radius that exceeded this pass's bound. The event's own
      // authority/edge writes are already committed above; what remains is the
      // rest of the radius. Open the frontier and immediately spend this pass's
      // budget on it, then STOP — the cursor stays below this event so later
      // passes finish it before anything advances.
      if (writes.openRadius) {
        const opened = await openInvalidationRadius(client, {
          projectId,
          eventId: writes.openRadius.eventId,
          decisionId: writes.openRadius.decisionId,
        });
        if (!opened.ok) throw new Error(opened.error);
        const first = await advanceResumableInvalidation(client, {
          projectId,
          eventId: writes.openRadius.eventId,
          decisionId: writes.openRadius.decisionId,
          maxNodes: maxInvalidationsPerPass,
        });
        if (!first.ok) throw new Error(first.error);
        await writeInvalidatedEdges(client, first.invalidated);

        // A radius that turned out to fit after all closes here, and its event
        // is consumable in this same transaction.
        if (!first.invalidationPending) {
          await client.query(
            `INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
             VALUES ($1, $2::bigint, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
               updated_at = NOW()`,
            [projectId, writes.openRadius.eventId],
          );
        }
        await client.query('COMMIT');
        return {
          // The event is consumed only once its radius closes. Reporting it
          // processed while still open would claim progress the cursor never made.
          eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length
            - (first.invalidationPending ? 1 : 0),
          decisionsApplied: writes.applied,
          deduped: writes.deduped,
          quarantined: writes.quarantined.length,
          halted: false,
          invalidationPending: first.invalidationPending,
          invalidated: writes.edgeInvalidations.length + first.invalidated.length,
          lastEventId: first.invalidationPending ? writes.lastEventId : writes.openRadius.eventId,
        };
      }

      if (writes.halted) {
        // The pure planner stopped at the first transient (unknown_predecessor)
        // event, leaving lastEventId at the last event it consumed below the
        // halt. The halted event is the next selected id above it — the batch
        // is already sorted ascending and bounded by the settled watermark.
        const stuckEventId = events
          .map((event) => event.id)
          .filter((id) => BigInt(id) > BigInt(writes.lastEventId))
          .sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1))[0];

        // Restart-safe attempt accounting on the DB-authoritative cursor row.
        // A halt on the same event increments; a halt on a new event (or none
        // recorded) resets first_seen to now() and the counter to 1.
        const sameEvent = haltedEventId !== null && stuckEventId === haltedEventId;
        const nextAttempts = sameEvent ? haltedAttempts + 1 : 1;
        const attemptsExpired = nextAttempts >= UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS;
        // Age only counts once a halt is already persisted for this event.
        const ageExpired = sameEvent && haltAgeExpired;

        if (attemptsExpired || ageExpired) {
          // Terminal: dead-letter the stuck event with a bounded reason and
          // advance the cursor past it, in this same transaction as the batch
          // writes. Clearing the halt columns lets the lane proceed.
          await client.query(
            `INSERT INTO decision_invalidation_dead_letters (project_id, event_id, reason, created_at)
             VALUES ($1, $2::bigint, $3, NOW())
             ON CONFLICT (project_id, event_id) DO NOTHING`,
            [projectId, stuckEventId, UNKNOWN_PREDECESSOR_HALT_EXPIRED],
          );
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
             VALUES ($1, $2::bigint, NULL, NULL, 0, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = EXCLUDED.last_event_id,
               halted_event_id = NULL,
               halted_first_seen_at = NULL,
               halted_attempts = 0,
               updated_at = NOW()`,
            [projectId, stuckEventId],
          );
          await client.query('COMMIT');
          return {
            eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length + 1,
            decisionsApplied: writes.applied,
            deduped: writes.deduped,
            quarantined: writes.quarantined.length + 1,
            halted: false,
            invalidationPending: false,
            invalidated: writes.edgeInvalidations.length,
            lastEventId: stuckEventId,
          };
        }

        // Not yet expired: persist/refresh the halt clock and counter so the
        // next run (even after a restart) resumes the same bounded escalation.
        // last_event_id must never regress. When the stuck event is the FIRST
        // of its batch the planner consumed nothing and reports '0'; writing
        // that verbatim would rewind the cursor to the start of the stream,
        // re-select already-applied events on the next run, and — because that
        // run would not halt — clear the halt metadata, resetting the
        // escalation clock forever. That is reachable whenever the backlog
        // below the stuck event exceeds one batch. GREATEST pins the cursor to
        // the furthest position already proven consumed.
        await client.query(
          `INSERT INTO decision_invalidation_cursor
             (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
           VALUES ($1, $2::bigint, $3::bigint, now(), $4, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
             halted_event_id = EXCLUDED.halted_event_id,
             halted_first_seen_at = CASE WHEN $5 THEN decision_invalidation_cursor.halted_first_seen_at ELSE now() END,
             halted_attempts = EXCLUDED.halted_attempts,
             updated_at = NOW()`,
          [projectId, writes.lastEventId, stuckEventId, nextAttempts, sameEvent],
        );
        await client.query('COMMIT');
        return {
          // When a transient failure halts the batch, the events at and after
          // that point were NOT consumed — the cursor stayed below them and a
          // later run reselects them. Counting them as processed would report
          // progress the cursor never made.
          eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length,
          decisionsApplied: writes.applied,
          deduped: writes.deduped,
          quarantined: writes.quarantined.length,
          halted: true,
          invalidationPending: false,
          invalidated: writes.edgeInvalidations.length,
          lastEventId: writes.lastEventId,
        };
      }

      // Not halted. If the lane had a recorded halt (e.g. the predecessor
      // finally arrived and the batch advanced), clear the halt metadata so a
      // future halt starts a fresh bounded escalation.
      if (haltedEventId !== null) {
        await client.query(
          `UPDATE decision_invalidation_cursor
           SET halted_event_id = NULL, halted_first_seen_at = NULL, halted_attempts = 0
           WHERE project_id = $1`,
          [projectId],
        );
      }
      await client.query('COMMIT');
      return {
        eventsProcessed: events.length,
        decisionsApplied: writes.applied,
        deduped: writes.deduped,
        quarantined: writes.quarantined.length,
        halted: writes.halted,
        invalidationPending: false,
        invalidated: writes.edgeInvalidations.length,
        lastEventId: writes.lastEventId,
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
