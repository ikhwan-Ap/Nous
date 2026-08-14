-- Nous Task 1: reconcile durable lifecycle metadata into the existing event ledger.
-- Nullable columns preserve legacy event producers and historical rows.

ALTER TABLE hermes_events
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(200),
  ADD COLUMN IF NOT EXISTS host_event_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS project_id TEXT,
  ADD COLUMN IF NOT EXISTS event_class VARCHAR(40),
  ADD COLUMN IF NOT EXISTS run_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS causation_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS correlation_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS generation INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS trust_level VARCHAR(20),
  ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE hermes_events ALTER COLUMN task_id TYPE TEXT USING task_id::text;
ALTER TABLE hermes_events ALTER COLUMN subject_id TYPE VARCHAR(160);
ALTER TABLE hermes_events ALTER COLUMN session_id TYPE VARCHAR(160);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hermes_events_idempotency
  ON hermes_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_events_correlation
  ON hermes_events (correlation_id)
  WHERE correlation_id IS NOT NULL;
