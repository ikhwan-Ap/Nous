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

import {
  applySupersession,
  DECISION_DEPENDENT_KINDS,
  parseRatifiedDecisionPayload,
  planFrontierStep,
  validDependentId,
  resolveAuthorityChain,
  STALE_REQUIRES_REVALIDATION,
  type DecisionDependencyEdge,
  type DecisionDependentKind,
  type FrontierEdgeCursor,
  type StaleDependent,
  type StoredDecisionAuthority,
} from './invalidation.js';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';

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

export type DecisionAuthorityRow = StoredDecisionAuthority & {
  projectId: string;
  idempotencyKey: string;
};

export type DecisionDependencyEdgeState = 'active' | typeof STALE_REQUIRES_REVALIDATION;

export type DecisionDependencyEdgeRow = DecisionDependencyEdge & {
  projectId: string;
  state: DecisionDependencyEdgeState;
};

export type RatifiedDecisionEventInput = {
  eventId: string;
  projectId: string;
  payload: unknown;
};

export type InvalidationWrites = {
  /** Newly active replacement authority to upsert. */
  authority: DecisionAuthorityRow;
  /** Immediate predecessor(s) to mark superseded (by the replacement). */
  predecessorsSuperseded: Array<{ decisionId: string; supersededByDecisionId: string }>;
  /** New dependency edges declared by the replacement (active). */
  edges: DecisionDependencyEdgeRow[];
  /** Graph-reachable dependents to mark stale_requires_revalidation. */
  invalidated: DecisionDependencyEdgeRow[];
};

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

/**
 * Durable §6 `invalidation_pending` frontier for ONE open blast radius.
 *
 * One row per project because the lane consumes one project's events serially
 * under an advisory lock and refuses to advance its cursor past an event whose
 * radius is still open — so two open radii cannot coexist.
 *
 * Bounded metadata only: an event id and a decision id. No payload, prose, or
 * driver text.
 */
export type InvalidationPendingRow = {
  projectId: string;
  eventId: string;
  decisionId: string;
};

/**
 * One decision inside an open radius, with its per-node adjacency keyset.
 *
 * `state` is §6's visited identity set: `pending` rows are the frontier and
 * `visited` rows are already expanded and never expanded again. `cursor` is
 * non-null only for a node whose adjacency is wider than one pass budget.
 */
export type InvalidationPendingNodeRow = {
  projectId: string;
  eventId: string;
  decisionId: string;
  state: 'pending' | 'visited';
  cursor: FrontierEdgeCursor | null;
};

/**
 * Ceiling on ONE PASS's write set. Deliberately NOT a ceiling on the radius.
 *
 * §6 bounds "maximum nodes per batch"; the radius itself may be any finite
 * size, and capping it would mean a project with a legitimately wide dependency
 * graph could never finish invalidating — the exact failure this lane's
 * normalized frontier exists to prevent.
 */
export const MAX_INVALIDATIONS_PER_PASS = 200;

/**
 * Read one durable frontier row, failing closed on malformed durable state.
 *
 * A corrupt frontier must never read as "nothing left to traverse": that would
 * silently drop the unreached half of a blast radius and leave those dependents
 * readable as current forever. Returning an error instead keeps the cursor
 * parked below the event until an operator resolves it.
 */
export function normalizeInvalidationPendingRow(
  row: Record<string, unknown>,
): { ok: true; value: InvalidationPendingRow } | { ok: false; error: string } {
  const projectId = typeof row.project_id === 'string' ? row.project_id : '';
  const eventId = row.event_id === null || row.event_id === undefined ? '' : String(row.event_id);
  const decisionId = typeof row.decision_id === 'string' ? row.decision_id : '';
  if (!projectId || !EVENT_ID_RE.test(eventId) || !AGGREGATE_ID_RE.test(decisionId)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  return { ok: true, value: { projectId, eventId, decisionId } };
}

/**
 * Read one frontier node row, failing closed for the same reason.
 *
 * A half-written keyset is refused rather than repaired: resuming from a forged
 * boundary would skip every edge between the real position and the forged one,
 * and those dependents would stay readable as current with no trace.
 */
export function normalizeInvalidationPendingNodeRow(
  row: Record<string, unknown>,
): { ok: true; value: InvalidationPendingNodeRow } | { ok: false; error: string } {
  const projectId = typeof row.project_id === 'string' ? row.project_id : '';
  const eventId = row.event_id === null || row.event_id === undefined ? '' : String(row.event_id);
  const decisionId = typeof row.decision_id === 'string' ? row.decision_id : '';
  const state = row.state;
  const kind = row.cursor_dependent_kind ?? null;
  const dependentId = row.cursor_dependent_id ?? null;

  // A frontier node names something to EXPAND, and expansion queries the edge
  // table by `decision_id` — a column every writer fills with an id Nous minted
  // under the strict charset. planFrontierStep therefore only ever discovers
  // conforming ids, so demanding the strict rule here cannot refuse a row this
  // worker wrote. It stays strict because a non-conforming node row would be
  // genuinely corrupt rather than merely unusual.
  if (!projectId || !EVENT_ID_RE.test(eventId) || !AGGREGATE_ID_RE.test(decisionId)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  if (state !== 'pending' && state !== 'visited') {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  // Either both keyset columns name an edge or neither does; a half-set
  // position is corrupt state, not a resumable one.
  if ((kind === null) !== (dependentId === null)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  let cursor: FrontierEdgeCursor | null = null;
  if (kind !== null && dependentId !== null) {
    if (!validDependentKind(kind)) return { ok: false, error: 'corrupt_invalidation_pending' };
    // The keyset names a DEPENDENT, so it is bound by the ingest id rule rather
    // than the decision-id charset — a stricter check here would refuse to
    // resume a radius stopped on a legitimately-stored id and pin the cursor.
    if (!validDependentId(dependentId)) {
      return { ok: false, error: 'corrupt_invalidation_pending' };
    }
    cursor = { dependentKind: kind, dependentId };
  }
  return { ok: true, value: { projectId, eventId, decisionId, state, cursor } };
}

export type ResumableInvalidationPass =
  | {
      ok: true;
      /** Dependents this pass marked. Never longer than the declared budget. */
      invalidated: DecisionDependencyEdgeRow[];
      /** True while the radius is INCOMPLETE and the cursor must not advance. */
      invalidationPending: boolean;
    }
  | { ok: false; error: string };

/**
 * Advance ONE open blast radius by at most `maxNodes` edge marks.
 *
 * This is the §6 `invalidation_pending` path, and it is deliberately separate
 * from `planDecisionInvalidation`: that function computes an EXHAUSTIVE radius
 * and fails closed when a caller-supplied bound is exceeded, which is correct
 * for a supersession that must know its whole blast radius before it commits.
 * A worker pass instead marks what fits, records where it stopped, and reports
 * the radius still open — "affected dependents cannot remain current merely
 * because traversal is incomplete".
 *
 * WHY THIS READS THE DATABASE INSTEAD OF TAKING AN EDGE ARRAY.
 *
 * An in-memory variant would have to load every edge in the project first,
 * which is precisely the unbounded work the pass budget exists to prevent — the
 * bound would apply only to what was WRITTEN, never to what was read. Paging
 * one node's adjacency through an indexed keyset query is what makes both sides
 * bounded, so this function owns its own reads.
 *
 * TERMINATION. Each iteration either marks at least one edge, or exhausts a
 * node's adjacency and moves it from `pending` to `visited`. A node reaches
 * `visited` exactly once (the frontier table's primary key enforces it), and
 * cycles are broken by that same set rather than by a separate check. So the
 * traversal terminates for every finite graph, across any number of passes, and
 * the union of all passes equals the exhaustive walk.
 *
 * Fails closed on corrupt frontier state and on a malformed adjacency row.
 * Re-marking an edge already stale is idempotent (the writes upsert), so a pass
 * replayed after a crash converges rather than duplicating work.
 */
export async function advanceResumableInvalidation(
  client: QueryClient,
  input: {
    projectId: string;
    eventId: string;
    decisionId: string;
    maxNodes: number;
  },
): Promise<ResumableInvalidationPass> {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };
  if (!AGGREGATE_ID_RE.test(input.decisionId)) return { ok: false, error: 'invalid_decision_id' };
  if (!Number.isSafeInteger(input.maxNodes) || input.maxNodes < 1
    || input.maxNodes > MAX_INVALIDATIONS_PER_PASS) {
    return { ok: false, error: 'invalid_traversal_bounds' };
  }

  const { projectId, eventId, decisionId, maxNodes } = input;
  const invalidated: DecisionDependencyEdgeRow[] = [];
  let budget = maxNodes;

  while (budget > 0) {
    // Claim the next frontier node. Deterministic by decision_id so two passes
    // over identical state do identical work, and FOR UPDATE because a second
    // worker must not expand the same node concurrently.
    const nodeRows = await client.query(
      `SELECT project_id, event_id::text AS event_id, decision_id, state,
              cursor_dependent_kind, cursor_dependent_id
         FROM decision_invalidation_pending_nodes
        WHERE project_id = $1::text AND event_id = $2::bigint AND state = 'pending'
        ORDER BY decision_id ASC
        LIMIT 1
        FOR UPDATE`,
      [projectId, eventId],
    );
    if (nodeRows.rows.length === 0) {
      // Frontier drained: the radius is closed. Dropping the root cascades the
      // node rows away, so no orphan frontier can outlive its radius.
      await client.query(
        'DELETE FROM decision_invalidation_pending WHERE project_id = $1::text',
        [projectId],
      );
      return { ok: true, invalidated, invalidationPending: false };
    }

    const node = normalizeInvalidationPendingNodeRow(nodeRows.rows[0]);
    if (!node.ok) return { ok: false, error: node.error };
    // A frontier row belonging to another radius must never be walked as if it
    // were this one; it would mark the wrong dependents.
    if (node.value.eventId !== eventId) {
      return { ok: false, error: 'invalidation_pending_mismatch' };
    }

    // One adjacency page, resumed from this node's keyset. `budget + 1` rows are
    // fetched so "there is more" is known without a second query; the extra row
    // is never marked. Ordering matches the edge primary key's (dependent_kind,
    // dependent_id) prefix, so the keyset predicate walks the index in order.
    const cursor = node.value.cursor;
    const pageRows = cursor === null
      ? await client.query(
          `SELECT project_id, dependent_kind, dependent_id, decision_id, state
             FROM decision_dependency_edges
            WHERE project_id = $1::text AND decision_id = $2::text
              AND length(dependent_id) BETWEEN 1 AND 160
            ORDER BY dependent_kind ASC, dependent_id ASC
            LIMIT $3`,
          [projectId, node.value.decisionId, budget + 1],
        )
      : await client.query(
          `SELECT project_id, dependent_kind, dependent_id, decision_id, state
             FROM decision_dependency_edges
            WHERE project_id = $1::text AND decision_id = $2::text
              AND length(dependent_id) BETWEEN 1 AND 160
              AND (dependent_kind, dependent_id) > ($3::text, $4::text)
            ORDER BY dependent_kind ASC, dependent_id ASC
            LIMIT $5`,
          [projectId, node.value.decisionId, cursor.dependentKind, cursor.dependentId, budget + 1],
        );

    const step = planFrontierStep({
      page: pageRows.rows.map((row) => normalizeDecisionEdgeRow(row)),
      budget,
    });
    if (!step.ok) return { ok: false, error: step.error };

    for (const mark of step.marks) {
      invalidated.push({
        dependentKind: mark.dependentKind,
        dependentId: mark.dependentId,
        decisionId: mark.decisionId,
        projectId,
        state: STALE_REQUIRES_REVALIDATION,
      });
    }
    budget -= step.marks.length;

    // Every decision-kind dependent found becomes a frontier node. ON CONFLICT
    // DO NOTHING is the cycle guard AND the visited guard in one: a decision
    // already recorded — pending or visited — is never re-admitted, so a cycle
    // cannot reopen a node a previous pass finished.
    for (const discovered of step.discovered) {
      await client.query(
        `INSERT INTO decision_invalidation_pending_nodes
           (project_id, event_id, decision_id, state)
         VALUES ($1::text, $2::bigint, $3::text, 'pending')
         ON CONFLICT (project_id, event_id, decision_id) DO NOTHING`,
        [projectId, eventId, discovered],
      );
    }

    if (step.cursor === null) {
      // Adjacency exhausted: the node joins the visited identity set and its
      // keyset is cleared, so it is never expanded again.
      await client.query(
        `UPDATE decision_invalidation_pending_nodes
            SET state = 'visited', cursor_dependent_kind = NULL,
                cursor_dependent_id = NULL, updated_at = NOW()
          WHERE project_id = $1::text AND event_id = $2::bigint AND decision_id = $3::text`,
        [projectId, eventId, node.value.decisionId],
      );
    } else {
      // Stopped MID-ADJACENCY. The node stays pending with a keyset position so
      // the next pass resumes strictly after the last edge actually marked.
      await client.query(
        `UPDATE decision_invalidation_pending_nodes
            SET cursor_dependent_kind = $4::text, cursor_dependent_id = $5::text,
                updated_at = NOW()
          WHERE project_id = $1::text AND event_id = $2::bigint AND decision_id = $3::text`,
        [projectId, eventId, node.value.decisionId, step.cursor.dependentKind, step.cursor.dependentId],
      );
    }
  }

  // Budget spent with frontier work still outstanding. Report the radius open so
  // the caller holds the cursor below its event.
  const remaining = await client.query(
    `SELECT 1 FROM decision_invalidation_pending_nodes
      WHERE project_id = $1::text AND event_id = $2::bigint AND state = 'pending'
      LIMIT 1`,
    [projectId, eventId],
  );
  if (remaining.rows.length === 0) {
    await client.query(
      'DELETE FROM decision_invalidation_pending WHERE project_id = $1::text',
      [projectId],
    );
    return { ok: true, invalidated, invalidationPending: false };
  }
  await client.query(
    `UPDATE decision_invalidation_pending SET updated_at = NOW() WHERE project_id = $1::text`,
    [projectId],
  );
  return { ok: true, invalidated, invalidationPending: true };
}

/**
 * Open a radius: record its root and seed the frontier with the superseded
 * decision. Idempotent, so a replayed pass re-opens the same radius rather than
 * a second one.
 */
export async function openInvalidationRadius(
  client: QueryClient,
  input: { projectId: string; eventId: string; decisionId: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };
  if (!AGGREGATE_ID_RE.test(input.decisionId)) return { ok: false, error: 'invalid_decision_id' };

  await client.query(
    `INSERT INTO decision_invalidation_pending (project_id, event_id, decision_id, updated_at)
     VALUES ($1::text, $2::bigint, $3::text, NOW())
     ON CONFLICT (project_id) DO UPDATE SET
       event_id = EXCLUDED.event_id,
       decision_id = EXCLUDED.decision_id,
       updated_at = NOW()`,
    [input.projectId, input.eventId, input.decisionId],
  );
  // The root decision itself is never a dependent of the radius, only its
  // expansion origin, so it is seeded pending rather than marked.
  await client.query(
    `INSERT INTO decision_invalidation_pending_nodes
       (project_id, event_id, decision_id, state)
     VALUES ($1::text, $2::bigint, $3::text, 'pending')
     ON CONFLICT (project_id, event_id, decision_id) DO NOTHING`,
    [input.projectId, input.eventId, input.decisionId],
  );
  return { ok: true };
}

/** A poison event quarantined by the batch projection: bounded stable code only. */
export type QuarantinedEvent = {
  eventId: string;
  reason: string;
};

export type InvalidationPlan =
  | { ok: true; deduped: boolean; writes: InvalidationWrites | null }
  | { ok: false; error: string };

const DEPENDENT_KINDS: readonly DecisionDependentKind[] = DECISION_DEPENDENT_KINDS;
const EVENT_ID_RE = /^\d+$/;
/** Matches the ingest-path identifier contract in invalidation.ts. */
const AGGREGATE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Map a raw planDecisionInvalidation error to a bounded stable quarantine reason.
 * Raw errors may contain decision IDs or cycle paths (e.g.
 * `dependency_cycle:DEC-001->DEC-002->DEC-001`); the dead-letter table stores
 * only the typed category so no IDs or path details persist. The category is
 * sufficient for audit and operator triage without leaking identifiers.
 */
export function quarantineReason(rawError: string): string {
  // Prefix-matched categories — the colon suffix (IDs/paths/counts) is dropped.
  if (rawError.startsWith('dependency_cycle:')) return 'dependency_cycle';
  if (rawError.startsWith('dependency_depth_exceeded:')) return 'dependency_depth_exceeded';
  if (rawError.startsWith('dependency_nodes_exceeded:')) return 'dependency_nodes_exceeded';
  if (rawError.startsWith('decision_cycle:')) return 'decision_cycle';
  if (rawError.startsWith('predecessor_already_superseded:')) return 'predecessor_already_superseded';
  if (rawError.startsWith('decision_id_conflict:')) return 'decision_id_conflict';
  // Bounded codes with no suffix (no IDs) pass through directly.
  if (rawError === 'invalid_decision_payload' || rawError === 'invalid_decision_id'
    || rawError === 'invalid_supersedes_id' || rawError === 'invalid_dependent_kind'
    || rawError === 'invalid_dependent_id' || rawError === 'too_many_dependents'
    || rawError === 'unknown_predecessor' || rawError === 'self_supersession'
    || rawError === 'supersedes_id_required' || rawError === 'invalid_traversal_bounds') {
    return rawError;
  }
  // Unknown prefix: fail closed to a generic bounded category, never raw text.
  return 'unknown_invalidation_failure';
}

/**
 * Bounded codes that are NOT a durable verdict about the event.
 *
 * `unknown_predecessor` means only "no such decision is visible to this
 * transaction". Because BIGSERIAL ids are allocated before commit, the
 * predecessor may hold a lower id and still be in flight, so the absence is
 * not stable. Quarantining it — and advancing the cursor past it — would
 * permanently exclude that in-flight event once it commits below the cursor.
 * Every other bounded code is a property of the event's own payload or of
 * already-committed state, and so cannot change on a retry.
 */
const TRANSIENT_INVALIDATION_REASONS: ReadonlySet<string> = new Set(['unknown_predecessor']);

export function isTransientInvalidationFailure(reason: string): boolean {
  return TRANSIENT_INVALIDATION_REASONS.has(reason);
}

/**
 * Terminal reason recorded when a transient `unknown_predecessor` halt is
 * escalated to a dead letter. Bounded stable code, never raw text/IDs — it
 * marks the point at which the lane stops waiting for a predecessor that never
 * committed and advances past the stuck event so later events can proceed.
 */
export const UNKNOWN_PREDECESSOR_HALT_EXPIRED = 'unknown_predecessor_halt_expired' as const;

/**
 * Bounded escalation thresholds. Either fires:
 *   * after this many worker runs have halted on the SAME event, or
 *   * once the DB-authoritative age of the first halt reaches this bound.
 * Both are measured server-side (attempt count persisted on the cursor row,
 * age from now() - halted_first_seen_at) so a worker restart cannot reset them.
 */
export const UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS = 3;
export const UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function decisionIdempotencyKey(projectId: string, decisionId: string): string {
  return `decision-ratified:${projectId}:${decisionId}`;
}

export function edgeKey(edge: Pick<DecisionDependencyEdge, 'dependentKind' | 'dependentId' | 'decisionId'>): string {
  return `${edge.dependentKind}\0${edge.dependentId}\0${edge.decisionId}`;
}

export function validDependentKind(value: unknown): value is DecisionDependentKind {
  return typeof value === 'string' && (DEPENDENT_KINDS as readonly string[]).includes(value);
}

export function normalizeDecisionAuthorityRow(row: Record<string, unknown>): DecisionAuthorityRow {
  return {
    projectId: String(row.project_id),
    decisionId: String(row.decision_id),
    eventId: String(row.event_id),
    idempotencyKey: String(row.idempotency_key),
    state: row.state === 'superseded' ? 'superseded' : 'active',
    supersedesDecisionId: row.supersedes_decision_id ? String(row.supersedes_decision_id) : null,
    supersededByDecisionId: row.superseded_by_decision_id ? String(row.superseded_by_decision_id) : null,
    rationale: String(row.rationale ?? ''),
  };
}

export function normalizeDecisionEdgeRow(row: Record<string, unknown>): DecisionDependencyEdgeRow {
  return {
    projectId: String(row.project_id),
    dependentKind: String(row.dependent_kind) as DecisionDependentKind,
    dependentId: String(row.dependent_id),
    decisionId: String(row.decision_id),
    state: row.state === STALE_REQUIRES_REVALIDATION ? STALE_REQUIRES_REVALIDATION : 'active',
  };
}

function authorityFromRow(row: DecisionAuthorityRow): StoredDecisionAuthority {
  return {
    decisionId: row.decisionId,
    eventId: row.eventId,
    supersedesDecisionId: row.supersedesDecisionId,
    supersededByDecisionId: row.supersededByDecisionId,
    state: row.state,
    rationale: row.rationale,
  };
}

/**
 * Pure, replay-idempotent plan for one ratified decision event against the
 * current authority + edge state. Unknown predecessor, self-supersession,
 * and chain cycles fail closed. Replaying an already-applied event returns
 * `deduped: true` with no writes.
 */
export function planDecisionInvalidation(
  input: RatifiedDecisionEventInput,
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
): InvalidationPlan {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };

  const parsed = parseRatifiedDecisionPayload(input.payload);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const decision = parsed.decision;

  const existing = state.authorities.find((item) => item.decisionId === decision.decisionId);
  if (existing) {
    if (existing.eventId === input.eventId) return { ok: true, deduped: true, writes: null };
    return { ok: false, error: `decision_id_conflict:${decision.decisionId}` };
  }

  const idempotencyKey = decisionIdempotencyKey(input.projectId, decision.decisionId);
  const projectId = input.projectId;
  const activeEdges = (deps: DecisionDependencyEdge[]): DecisionDependencyEdgeRow[] =>
    deps.map((edge) => ({ ...edge, projectId, state: 'active' as const }));

  if (!decision.supersedesId) {
    const edges = activeEdges(decision.dependents);
    return {
      ok: true,
      deduped: false,
      writes: {
        authority: {
          projectId,
          decisionId: decision.decisionId,
          eventId: input.eventId,
          idempotencyKey,
          supersedesDecisionId: null,
          supersededByDecisionId: null,
          state: 'active',
          rationale: decision.rationale,
        },
        predecessorsSuperseded: [],
        edges,
        invalidated: [],
      },
    };
  }

  const applied = applySupersession({
    decisions: state.authorities.map(authorityFromRow),
    edges: state.edges,
    replacement: decision,
    eventId: input.eventId,
  });
  if (!applied.ok) return { ok: false, error: applied.error };

  const edges = activeEdges(decision.dependents);
  const invalidated = applied.invalidated.map((edge) => ({
    ...edge,
    projectId,
    state: 'stale_requires_revalidation' as const,
  }));

  return {
    ok: true,
    deduped: false,
    writes: {
      authority: {
        projectId,
        decisionId: applied.replacement.decisionId,
        eventId: applied.replacement.eventId,
        idempotencyKey,
        supersedesDecisionId: applied.replacement.supersedesDecisionId,
        supersededByDecisionId: null,
        state: 'active',
        rationale: applied.replacement.rationale,
      },
      predecessorsSuperseded: [{
        decisionId: applied.predecessor.decisionId,
        supersededByDecisionId: applied.replacement.decisionId,
      }],
      edges,
      invalidated,
    },
  };
}

function applyWritesToState(
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
  writes: InvalidationWrites,
): void {
  const authorityIndex = state.authorities.findIndex((item) => item.decisionId === writes.authority.decisionId);
  if (authorityIndex >= 0) state.authorities[authorityIndex] = writes.authority;
  else state.authorities.push(writes.authority);

  for (const mark of writes.predecessorsSuperseded) {
    const predecessor = state.authorities.find((item) => item.decisionId === mark.decisionId);
    if (predecessor) {
      predecessor.state = 'superseded';
      predecessor.supersededByDecisionId = mark.supersededByDecisionId;
    }
  }

  for (const edge of [...writes.edges, ...writes.invalidated]) {
    const key = edgeKey(edge);
    const index = state.edges.findIndex((item) => edgeKey(item) === key);
    if (index >= 0) state.edges[index] = edge;
    else state.edges.push(edge);
  }
}

/**
 * Project a batch of stored decision events (already ordered by ledger id)
 * into planned authority/edge writes. Pure and replay-safe: applies each
 * event to the running in-memory state so that a batch containing both a
 * predecessor and its replacement converges.
 *
 * A deterministically poison event (malformed payload, dependency cycle, id
 * conflict) is quarantined with a bounded stable code — never raw
 * payload/driver text or IDs. The cursor still advances past it so later valid
 * events are not permanently stalled, and their blast radius is never silently
 * truncated: quarantine isolates the poison event only.
 *
 * A TRANSIENT failure (`unknown_predecessor`) instead sets `halted` and stops
 * the batch at that event, leaving `lastEventId` below it. Writes already
 * accumulated stay valid and must still be committed; the halted event is
 * retried by a later run once the missing lower id becomes visible.
 */
export function projectDecisionInvalidationEvents(
  events: StoredNousEvent[],
  initial: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
  bounds: {
    /**
     * §6 blast-radius ceiling for ONE event. An exceeded radius is NOT a
     * failure: the batch stops at that event with a resumable frontier, exactly
     * as a transient halt stops it with the cursor below.
     */
    maxInvalidationsPerEvent?: number;
  } = {},
): {
  authorityWrites: DecisionAuthorityRow[];
  predecessorMarks: Array<{ decisionId: string; supersededByDecisionId: string }>;
  edgeActivations: DecisionDependencyEdgeRow[];
  edgeInvalidations: DecisionDependencyEdgeRow[];
  quarantined: QuarantinedEvent[];
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] };
  applied: number;
  deduped: number;
  /** True when a transient failure stopped the batch early, leaving the cursor below that event. */
  halted: boolean;
  /**
   * A radius that exceeded the per-event bound. The batch stopped at its event
   * with `lastEventId` BELOW it, and this frontier must be persisted so a later
   * pass finishes the remaining dependents.
   */
  openRadius: InvalidationPendingRow | null;
  lastEventId: string;
} {
  const state = {
    authorities: initial.authorities.map((item) => ({ ...item })),
    edges: initial.edges.map((item) => ({ ...item })),
  };
  const authorityWrites: DecisionAuthorityRow[] = [];
  const predecessorMarks: Array<{ decisionId: string; supersededByDecisionId: string }> = [];
  const edgeActivations: DecisionDependencyEdgeRow[] = [];
  const edgeInvalidations: DecisionDependencyEdgeRow[] = [];
  const quarantined: QuarantinedEvent[] = [];
  let applied = 0;
  let deduped = 0;
  let halted = false;
  let openRadius: InvalidationPendingRow | null = null;
  let lastEventId = '0';
  /** The cursor position BEFORE the event being processed, for an open radius. */
  let previousEventId = '0';

  for (const event of [...events].sort((left, right) =>
    BigInt(left.id) < BigInt(right.id) ? -1 : BigInt(left.id) > BigInt(right.id) ? 1 : 0)) {
    const plan = planDecisionInvalidation(
      { eventId: event.id, projectId: event.projectId ?? '', payload: event.payload },
      state,
    );
    if (!plan.ok) {
      const reason = quarantineReason(plan.error);
      if (isTransientInvalidationFailure(reason)) {
        // Not a verdict — the predecessor may simply not be committed yet
        // (BIGSERIAL ids are allocated before commit; see the module header).
        // Halt HERE, leaving the cursor below this event, so a later run
        // reselects it once the lower id becomes visible. Everything applied
        // earlier in this batch still commits.
        halted = true;
        break;
      }
      // Deterministic failure: quarantine with a bounded stable code (no
      // IDs/paths) and advance past it. Later valid events in the same batch
      // still process — the blast radius of a later valid supersession is
      // never silently truncated by an earlier poison event.
      quarantined.push({ eventId: event.id, reason });
      lastEventId = event.id;
      continue;
    }
    if (plan.deduped) {
      deduped++;
      lastEventId = event.id;
      continue;
    }
    const writes = plan.writes as InvalidationWrites;
    applyWritesToState(state, writes);
    authorityWrites.push(writes.authority);
    predecessorMarks.push(...writes.predecessorsSuperseded);
    edgeActivations.push(...writes.edges);
    edgeInvalidations.push(...writes.invalidated);
    applied++;
    lastEventId = event.id;

    // §6: the radius this event produced exceeded the per-event bound. The
    // event's own authority/edge writes stay — they are what the resumable
    // passes traverse FROM — but the batch stops here with `lastEventId` below
    // this event, so its cursor cannot advance until the radius closes.
    //
    // Deliberately checked AFTER the exhaustive plan rather than replacing it:
    // the pure planner is unbounded, so a radius that fits is applied whole in
    // one pass and only an oversize one pays for continuation.
    //
    // The exhaustive marks are DROPPED rather than truncated. Writing them would
    // be exactly the unbounded write set the budget exists to prevent; the
    // durable frontier's own bounded passes mark every one of them instead, so
    // nothing is lost — only deferred.
    const maxNodes = bounds.maxInvalidationsPerEvent;
    if (maxNodes !== undefined && writes.invalidated.length > maxNodes
      && writes.authority.supersedesDecisionId !== null) {
      edgeInvalidations.length -= writes.invalidated.length;
      openRadius = {
        projectId: writes.authority.projectId,
        eventId: event.id,
        decisionId: writes.authority.supersedesDecisionId,
      };
      lastEventId = previousEventId;
      break;
    }
    previousEventId = event.id;
  }

  return {
    authorityWrites,
    predecessorMarks,
    edgeActivations,
    edgeInvalidations,
    quarantined,
    state,
    applied,
    deduped,
    halted,
    openRadius,
    lastEventId,
  };
}

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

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

export type DecisionAuthorityRecallResult =
  | {
      ok: true;
      requested: StoredDecisionAuthority;
      isActive: boolean;
      activeAuthority: StoredDecisionAuthority;
      predecessorChain: StoredDecisionAuthority[];
      supersedingDecision: StoredDecisionAuthority | null;
    }
  | { ok: false; error: string };

/** Read every currently active, ratified authority for one project. */
export async function recallActiveDecisionAuthorities(opts: {
  projectId: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<{ ok: true; authorities: DecisionAuthorityRow[] } | { ok: false; error: string }> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  const result = await withNousEventClient(async (client) => {
    const rows = await client.query(
      `SELECT * FROM decision_authority_store
       WHERE project_id = $1
         AND state = 'active'
         AND superseded_by_decision_id IS NULL
       ORDER BY decision_id ASC`,
      [opts.projectId],
    );
    return rows.rows.map((row) => normalizeDecisionAuthorityRow(row));
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);
  return result.ok ? { ok: true, authorities: result.value } : result;
}

export async function recallDecisionAuthority(opts: {
  projectId: string;
  decisionId: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<DecisionAuthorityRecallResult> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  if (!opts.decisionId) return { ok: false, error: 'missing_decision_id' };

  const result = await withNousEventClient(async (client) => {
    const rows = await client.query(
      'SELECT * FROM decision_authority_store WHERE project_id = $1',
      [opts.projectId],
    );
    return resolveAuthorityChain(
      rows.rows.map((row) => authorityFromRow(normalizeDecisionAuthorityRow(row))),
      opts.decisionId,
    );
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);

  if (!result.ok) return { ok: false, error: result.error };
  if (!result.value.ok) return result.value;
  return {
    ok: true,
    requested: result.value.decision,
    isActive: result.value.isActive,
    activeAuthority: result.value.activeAuthority,
    predecessorChain: result.value.predecessorChain,
    supersedingDecision: result.value.supersedingDecision,
  };
}

export type DecisionInvalidationDeadLetterRow = {
  projectId: string;
  eventId: string;
  reason: string;
};

/** Default page size for a dead-letter read when the caller names none. */
export const DEAD_LETTER_RECALL_DEFAULT_LIMIT = 100;
/** Hard ceiling: no caller may request an unbounded dead-letter read. */
export const DEAD_LETTER_RECALL_MAX_LIMIT = 500;

/**
 * Recall quarantined poison events for a project. A failed event remains
 * auditable with a bounded stable code — never raw payload/driver text or IDs.
 *
 * Bounded by default: a poison storm can quarantine an unbounded number of
 * events, so this read is always capped and never streams a project's whole
 * quarantine history into memory. `truncated` reports when rows were withheld,
 * so a caller can never mistake a capped page for the complete set. Ordering is
 * event_id ascending, making the capped page deterministic across calls.
 *
 * An out-of-range limit is rejected rather than clamped: silently returning
 * fewer rows than asked for is how a caller ends up trusting a partial audit.
 *
 * Keyset continuation: pass the previous page's `nextCursor` as `afterId` to
 * resume. The predicate is `dl.event_id > $after` on the numeric BIGINT column,
 * so paging is gap-free and duplicate-free even as new rows quarantine below the
 * cursor. `nextCursor` is the last returned row's event id, and ONLY when the
 * page is truncated — a complete page returns `null` so a caller never re-reads
 * an empty tail. The cursor is validated as a bare digit string (no sign, radix,
 * decimal, or whitespace) so it maps cleanly onto ::bigint and cannot smuggle
 * expression text into the predicate.
 *
 * ponytail: no retention/eviction policy — rows accumulate until an operator
 * removes them. Add a retention lane when E5's parent acceptance ratifies a
 * dead-letter retention contract.
 */
export async function recallDecisionInvalidationDeadLetters(opts: {
  projectId: string;
  limit?: number;
  afterId?: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<
  | { ok: true; deadLetters: DecisionInvalidationDeadLetterRow[]; truncated: boolean; nextCursor: string | null }
  | { ok: false; error: string }
> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  const limit = opts.limit ?? DEAD_LETTER_RECALL_DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DEAD_LETTER_RECALL_MAX_LIMIT) {
    return { ok: false, error: 'invalid_limit' };
  }
  if (opts.afterId !== undefined && !EVENT_ID_RE.test(opts.afterId)) {
    return { ok: false, error: 'invalid_cursor' };
  }
  const afterId = opts.afterId;
  const result = await withNousEventClient(async (client) => {
    // The table is aliased and ORDER BY is qualified as `dl.event_id` on
    // purpose. PostgreSQL resolves a bare ORDER BY name against the OUTPUT
    // column list first, so `event_id::text AS event_id` + `ORDER BY event_id`
    // sorts the TEXT projection: '10' < '2' < '3'. With a cap applied, that
    // does not merely reorder the page — it returns the wrong rows entirely.
    // Qualifying with the alias forces the numeric BIGINT column.
    //
    // One row over the cap distinguishes "exactly full" from "more remain".
    const sql = afterId === undefined
      ? `SELECT dl.project_id, dl.event_id::text AS event_id, dl.reason
         FROM decision_invalidation_dead_letters dl
         WHERE dl.project_id = $1
         ORDER BY dl.event_id ASC
         LIMIT $2`
      : `SELECT dl.project_id, dl.event_id::text AS event_id, dl.reason
         FROM decision_invalidation_dead_letters dl
         WHERE dl.project_id = $1
           AND dl.event_id > $2::bigint
         ORDER BY dl.event_id ASC
         LIMIT $3`;
    const params = afterId === undefined
      ? [opts.projectId, limit + 1]
      : [opts.projectId, afterId, limit + 1];
    const rows = await client.query(sql, params);
    const truncated = rows.rows.length > limit;
    const deadLetters = rows.rows.slice(0, limit).map((row): DecisionInvalidationDeadLetterRow => ({
      projectId: String(row.project_id),
      eventId: String(row.event_id),
      reason: String(row.reason),
    }));
    return {
      truncated,
      deadLetters,
      // A cursor only when rows were withheld — the last returned id resumes the walk.
      nextCursor: truncated ? deadLetters[deadLetters.length - 1].eventId : null,
    };
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);
  if (!result.ok) return result;
  return {
    ok: true,
    deadLetters: result.value.deadLetters,
    truncated: result.value.truncated,
    nextCursor: result.value.nextCursor,
  };
}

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
