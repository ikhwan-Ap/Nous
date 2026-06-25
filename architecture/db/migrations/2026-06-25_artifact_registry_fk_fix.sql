-- ============================================================
-- Artifact registry FK fix — allow both executor_jobs AND advisor_jobs
-- Gap 1 resolution: advisor artifacts can now be registered
-- ============================================================

-- Step 1: Drop existing FK from artifact_registry.job_id -> executor_jobs
-- (Keeps the column, just removes the exclusive FK constraint)
ALTER TABLE artifact_registry DROP CONSTRAINT IF EXISTS artifact_registry_job_id_fkey;

-- Step 2: Drop existing FK from artifact_events.job_id -> executor_jobs  
ALTER TABLE artifact_events DROP CONSTRAINT IF EXISTS artifact_events_job_id_fkey;

-- Step 3: Add job_type column to trace which table the job_id belongs to
ALTER TABLE artifact_registry ADD COLUMN IF NOT EXISTS job_type TEXT NOT NULL DEFAULT 'executor_jobs';
ALTER TABLE artifact_events ADD COLUMN IF NOT EXISTS job_type TEXT NOT NULL DEFAULT 'executor_jobs';

-- Step 4: Index for cross-table lookups
CREATE INDEX IF NOT EXISTS idx_artifact_registry_job_lookup ON artifact_registry(job_id, job_type);