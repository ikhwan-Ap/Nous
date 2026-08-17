-- Atomic achieved authority and post-commit workspace projection repair.
-- PostgreSQL remains authoritative; this migration is forward-only.

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT con.conname
  INTO constraint_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = current_schema()
    AND rel.relname = 'memory_records'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%evidence_ref%'
    AND pg_get_constraintdef(con.oid) LIKE '%kind%checkpoint%'
  LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE memory_records DROP CONSTRAINT %I',
      constraint_name
    );
  END IF;
END $$;

ALTER TABLE memory_records
  DROP CONSTRAINT IF EXISTS memory_records_evidence_check;

ALTER TABLE memory_records
  ADD CONSTRAINT memory_records_evidence_check CHECK (
    kind = 'turn'
    OR (
      kind = 'checkpoint'
      AND evidence_ref IS NOT NULL
      AND (
        COALESCE(evidence_ref->>'path', '') <> ''
        OR COALESCE(evidence_ref->>'caseId', '') <> ''
        OR COALESCE(evidence_ref->>'artifactId', '') <> ''
        OR evidence_ref->>'gitRevision' ~ '^[0-9A-Fa-f]{40}$'
      )
    )
  );

CREATE TABLE IF NOT EXISTS workspace_projection_pending (
  idempotency_key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_version TEXT NOT NULL,
  plan_path TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  moved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_workspace_projection_pending_open
  ON workspace_projection_pending (created_at)
  WHERE moved_at IS NULL;
