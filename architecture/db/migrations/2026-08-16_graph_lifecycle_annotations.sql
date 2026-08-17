-- ============================================================
-- Graphify lifecycle-annotation contract (slice G0).
--
-- Annotations are written ONLY by the graph worker during build
-- reconciliation; they are never an MCP write mode. This DDL is
-- forward-only and is NEVER applied by application code.
--
-- Ratified changed-reference detection: node-id absence only.
-- graph_digest = sha256 hex of whole graph.json bytes (never an
-- in-file topology_signature). Retention-deleted graph leaves
-- annotations active until the next build reconciliation; matching
-- active refs are copied to the new digest on reconcile.
--
-- No FK to replaceable graph files. No CHECK enums for tag/kind:
-- those vocabularies are app-layer validated (this module).
-- ============================================================

CREATE TABLE IF NOT EXISTS graph_lifecycle_annotations (
  id BIGSERIAL PRIMARY KEY,
  project_id TEXT NOT NULL,
  graph_digest CHAR(64) NOT NULL,
  node_id VARCHAR(240) NOT NULL,
  tag_type VARCHAR(64) NOT NULL,
  authority_ref VARCHAR(240) NOT NULL,
  authority_kind VARCHAR(32) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, graph_digest, node_id, tag_type, authority_ref)
);

CREATE INDEX IF NOT EXISTS idx_graph_lifecycle_annotations_digest
  ON graph_lifecycle_annotations (project_id, graph_digest);

CREATE INDEX IF NOT EXISTS idx_graph_lifecycle_annotations_status
  ON graph_lifecycle_annotations (project_id, status, updated_at DESC);

-- Ratified second table: worker-owned per-project build state. Mirrors the
-- decision_invalidation_cursor shape (one row per project, worker advances it
-- only after a reconciled batch commits).
CREATE TABLE IF NOT EXISTS graphify_build_state (
  project_id TEXT PRIMARY KEY,
  pending_build_at TIMESTAMPTZ,
  source_fingerprint TEXT,
  last_published_digest CHAR(64),
  last_published_at TIMESTAMPTZ,
  in_flight BOOLEAN NOT NULL DEFAULT FALSE,
  cursor_last_event_id BIGINT NOT NULL DEFAULT 0,
  stale_queued INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
