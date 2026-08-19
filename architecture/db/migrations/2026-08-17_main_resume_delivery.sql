-- Durable once-per-project/session/digest SessionStart delivery claim.
-- The summary itself remains in lifecycle_projection_state; this table stores
-- identity metadata only so hook retries can emit no duplicate context.
CREATE TABLE IF NOT EXISTS main_resume_deliveries (
  project_id TEXT NOT NULL,
  session_id VARCHAR(160) NOT NULL,
  resume_digest CHAR(64) NOT NULL CHECK (resume_digest ~ '^[0-9a-f]{64}$'),
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, session_id, resume_digest)
);
