-- Add case_id column to advisor_jobs for bidirectional lineage (GAP 6)
ALTER TABLE advisor_jobs ADD COLUMN IF NOT EXISTS case_id TEXT;
CREATE INDEX IF NOT EXISTS idx_advisor_jobs_case_id ON advisor_jobs(case_id) WHERE case_id IS NOT NULL;
