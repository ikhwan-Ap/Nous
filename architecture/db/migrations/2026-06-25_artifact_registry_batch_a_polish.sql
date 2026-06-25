-- ============================================================
-- Batch A: artifact_registry polish — size_bytes + retention_until
-- + advisor_jobs polymorphic FK support via CHECK constraint
-- ============================================================

-- Step 1: Add size_bytes column (file size for retention budget tracking)
ALTER TABLE artifact_registry ADD COLUMN IF NOT EXISTS size_bytes BIGINT;
ALTER TABLE artifact_events ADD COLUMN IF NOT EXISTS size_bytes BIGINT;

-- Step 2: Add retention_until column (explicit TTL timestamp)
-- Overrides created_at + retentionDays heuristic
ALTER TABLE artifact_registry ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

-- Step 3: Backfill retention_until for existing 'generated' artifacts
-- Default: created_at + 14 days for executor, created_at + 7 days for patch_backup
UPDATE artifact_registry
SET retention_until = created_at + make_interval(days => 
  CASE 
    WHEN artifact_type = 'patch_backup' THEN 7
    WHEN artifact_type IN ('executor', 'advisor') THEN 14
    ELSE 14
  END
)
WHERE retention_until IS NULL
  AND lifecycle_state = 'generated';

-- Step 4: Add polymorphic CHECK constraint on job_type
-- Ensures job_type is one of the known job tables
DO $$ BEGIN
  ALTER TABLE artifact_registry ADD CONSTRAINT chk_artifact_registry_job_type
    CHECK (job_type IN ('executor_jobs', 'advisor_jobs'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE artifact_events ADD CONSTRAINT chk_artifact_events_job_type
    CHECK (job_type IN ('executor_jobs', 'advisor_jobs'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Step 5: Index for retention cleanup (find expired artifacts efficiently)
DO $$ BEGIN
  CREATE INDEX idx_artifact_registry_retention 
    ON artifact_registry(lifecycle_state, retention_until) 
    WHERE lifecycle_state = 'generated';
EXCEPTION WHEN duplicate_table THEN NULL;
END $$;

-- Step 6: Index for size_bytes aggregation (budget tracking)
DO $$ BEGIN
  CREATE INDEX idx_artifact_registry_type_size 
    ON artifact_registry(artifact_type, size_bytes)
    WHERE size_bytes IS NOT NULL;
EXCEPTION WHEN duplicate_table THEN NULL;
END $$;
