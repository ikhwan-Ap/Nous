-- Rebuildable Nous lifecycle operational projection.
-- Source of truth remains the immutable hermes_events ledger.

CREATE TABLE IF NOT EXISTS lifecycle_projection_state (
  project_id TEXT PRIMARY KEY,
  schema_version VARCHAR(20) NOT NULL,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
