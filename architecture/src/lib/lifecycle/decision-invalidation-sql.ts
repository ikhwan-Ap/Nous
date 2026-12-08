/**
 * PostgreSQL schema DDL, prepared SQL statements, and durable read/write
 * helpers for the decision invalidation worker.
 *
 * Extracted from architecture/src/lib/lifecycle/decision-invalidation-worker.ts (US-12a).
 */
import {
  normalizeDecisionAuthorityRow,
  normalizeDecisionEdgeRow,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type QueryClient,
} from './decision-rows.js';
import type { projectDecisionInvalidationEvents } from './decision-invalidation-plan.js';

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

export const DECISION_INVALIDATION_ADVISORY_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext('nous:decision-invalidation:v1'))";

export const SELECT_OPEN_PENDING_SQL = `
  SELECT project_id, event_id::text AS event_id, decision_id
    FROM decision_invalidation_pending
   WHERE project_id = $1::text
   FOR UPDATE`;

export const ADVANCE_CURSOR_GREATEST_SQL = `
  INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
  VALUES ($1, $2::bigint, NOW())
  ON CONFLICT (project_id) DO UPDATE SET
    last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
    updated_at = NOW()`;

export const SELECT_CURSOR_STATE_SQL = `
  SELECT last_event_id::text AS last_event_id,
         watermark_event_id::text AS watermark_event_id,
         watermark_snapshot_xmax,
         halted_event_id::text AS halted_event_id,
         halted_attempts,
         (halted_first_seen_at IS NOT NULL
           AND now() - halted_first_seen_at
               >= make_interval(secs => $2::double precision / 1000)) AS halt_age_expired,
         (watermark_snapshot_xmax IS NOT NULL
           AND pg_snapshot_xmin(pg_current_snapshot()) >= watermark_snapshot_xmax) AS settled
  FROM decision_invalidation_cursor WHERE project_id = $1 FOR UPDATE`;

export const PROBE_WATERMARK_SQL = `
  SELECT COALESCE(MAX(e.id), 0)::text AS max_id,
         pg_snapshot_xmax(pg_current_snapshot()) AS xmax
  FROM nous_events e
  WHERE e.project_id = $1 AND e.event_class = $2 AND e.event_type = $3`;

export const UPSERT_WATERMARK_SQL = `
  INSERT INTO decision_invalidation_cursor
    (project_id, last_event_id, watermark_event_id, watermark_snapshot_xmax, updated_at)
  VALUES ($1, $2::bigint, $3::bigint, $4, NOW())
  ON CONFLICT (project_id) DO UPDATE SET
    watermark_event_id = EXCLUDED.watermark_event_id,
    watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
    updated_at = NOW()`;

export const SELECT_PENDING_EVENTS_SQL = `
  SELECT e.* FROM nous_events e
  WHERE e.project_id = $1
    AND e.event_class = $2
    AND e.event_type = $3
    AND e.id > $4::bigint
    AND e.id <= $5::bigint
  ORDER BY e.id ASC
  LIMIT $6
  FOR UPDATE OF e`;

export const ADVANCE_CURSOR_CLEAR_HALT_SQL = `
  INSERT INTO decision_invalidation_cursor
    (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
  VALUES ($1, $2::bigint, NULL, NULL, 0, NOW())
  ON CONFLICT (project_id) DO UPDATE SET
    last_event_id = EXCLUDED.last_event_id,
    halted_event_id = NULL,
    halted_first_seen_at = NULL,
    halted_attempts = 0,
    updated_at = NOW()`;

export const INSERT_DEAD_LETTER_SQL = `
  INSERT INTO decision_invalidation_dead_letters (project_id, event_id, reason, created_at)
  VALUES ($1, $2::bigint, $3, NOW())
  ON CONFLICT (project_id, event_id) DO NOTHING`;

export const UPSERT_HALT_STATE_SQL = `
  INSERT INTO decision_invalidation_cursor
    (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
  VALUES ($1, $2::bigint, $3::bigint, now(), $4, NOW())
  ON CONFLICT (project_id) DO UPDATE SET
    last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
    halted_event_id = EXCLUDED.halted_event_id,
    halted_first_seen_at = CASE WHEN $5 THEN decision_invalidation_cursor.halted_first_seen_at ELSE now() END,
    halted_attempts = EXCLUDED.halted_attempts,
    updated_at = NOW()`;

export const CLEAR_HALT_STATE_SQL = `
  UPDATE decision_invalidation_cursor
  SET halted_event_id = NULL, halted_first_seen_at = NULL, halted_attempts = 0
  WHERE project_id = $1`;

const UPSERT_DEPENDENCY_EDGE_SQL = `
  INSERT INTO decision_dependency_edges (
    project_id, dependent_kind, dependent_id, decision_id, state, updated_at
  ) VALUES ($1,$2,$3,$4,$5,NOW())
  ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
    state = EXCLUDED.state,
    updated_at = NOW()`;

const UPSERT_AUTHORITY_SQL = `
  INSERT INTO decision_authority_store (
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
    updated_at = NOW()`;

const MARK_PREDECESSOR_SUPERSEDED_SQL = `
  UPDATE decision_authority_store
  SET state = 'superseded', superseded_by_decision_id = $3, updated_at = NOW()
  WHERE project_id = $1 AND decision_id = $2`;

const UPSERT_CURSOR_SQL = `
  INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
  VALUES ($1, $2::bigint, NOW())
  ON CONFLICT (project_id) DO UPDATE SET
    last_event_id = EXCLUDED.last_event_id,
    updated_at = NOW()`;

export async function loadStoredState(client: QueryClient, projectId: string): Promise<{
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
 * rows rather than duplicating them.
 */
export async function writeInvalidatedEdges(
  client: QueryClient,
  invalidated: readonly DecisionDependencyEdgeRow[],
): Promise<void> {
  for (const edge of invalidated) {
    await client.query(
      UPSERT_DEPENDENCY_EDGE_SQL,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }
}

/**
 * Project a batch's planned writes onto the durable lifecycle tables.
 */
export async function writeBatch(
  client: QueryClient,
  projectId: string,
  writes: ReturnType<typeof projectDecisionInvalidationEvents>,
): Promise<void> {
  for (const authority of writes.authorityWrites) {
    await client.query(
      UPSERT_AUTHORITY_SQL,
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
      MARK_PREDECESSOR_SUPERSEDED_SQL,
      [projectId, mark.decisionId, mark.supersededByDecisionId],
    );
  }

  // Activations first, then invalidation marks — ON CONFLICT state update means
  // a dependent that is both re-declared and reachable ends up stale.
  for (const edge of writes.edgeActivations) {
    await client.query(
      UPSERT_DEPENDENCY_EDGE_SQL,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }
  for (const edge of writes.edgeInvalidations) {
    await client.query(
      UPSERT_DEPENDENCY_EDGE_SQL,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }

  for (const item of writes.quarantined) {
    await client.query(
      INSERT_DEAD_LETTER_SQL,
      [projectId, item.eventId, item.reason],
    );
  }

  if (writes.lastEventId !== '0') {
    await client.query(
      UPSERT_CURSOR_SQL,
      [projectId, writes.lastEventId],
    );
  }
}
