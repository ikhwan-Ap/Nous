-- Run receipt identity: separates operation identity (idempotency key +
-- validated input digest) and run receipt identity (run/capsule/generation +
-- binding) from artifact content identity and artifact registration identity.
--
-- Evidence spec §7:
--   operation identity = stable idempotency key + validated input digest
--   run receipt identity = trusted run/capsule/generation identity + binding identity
--
-- The receipt stores only bounded typed metadata: identity references, a
-- validated-input digest, run/generation, and timestamps. No raw bodies,
-- prompts, source, stdout/stderr, paths beyond existing canonical pointers,
-- secrets, or arbitrary JSON escape fields.
--
-- Forward-only, idempotent: CREATE TABLE IF NOT EXISTS + ADD COLUMN IF NOT
-- EXISTS. The id is deterministically derived from the operation identity
-- (idempotency key + validated input digest), so ON CONFLICT (id) DO NOTHING
-- gives exact-retry idempotency without a second store.
--
-- Lineage/retention preservation (E1-a/b): the receipt is a tombstone — it
-- survives retention deletion of the artifact body. artifact_id and content_id
-- use ON DELETE SET NULL (like artifact_registry.content_id), so deleting an
-- artifact row or content identity does not cascade-delete the receipt. The
-- receipt keeps its identity references even after the referenced rows are gone,
-- preserving the audit trail.

CREATE TABLE IF NOT EXISTS artifact_run_receipts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  operation_idempotency_key TEXT NOT NULL,
  validated_input_digest VARCHAR(80) NOT NULL CHECK (validated_input_digest ~ '^sha256:[0-9a-f]{64}$'),
  run_id TEXT,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  artifact_id TEXT,
  content_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lookup by operation identity (the dedup path).
CREATE INDEX IF NOT EXISTS idx_artifact_run_receipts_operation
  ON artifact_run_receipts (operation_idempotency_key, validated_input_digest);

-- Lookup by project for retention/audit queries.
CREATE INDEX IF NOT EXISTS idx_artifact_run_receipts_project
  ON artifact_run_receipts (project_id, created_at DESC);

-- Lookup by run identity.
CREATE INDEX IF NOT EXISTS idx_artifact_run_receipts_run
  ON artifact_run_receipts (run_id)
  WHERE run_id IS NOT NULL;

-- Reference-safe linkage: deleting the artifact or content identity does NOT
-- cascade-delete the receipt. The receipt survives as a tombstone.
DO $$ BEGIN
  ALTER TABLE artifact_run_receipts
    ADD CONSTRAINT fk_run_receipts_artifact
    FOREIGN KEY (artifact_id) REFERENCES artifact_registry(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE artifact_run_receipts
    ADD CONSTRAINT fk_run_receipts_content
    FOREIGN KEY (content_id) REFERENCES artifact_content_identity(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
