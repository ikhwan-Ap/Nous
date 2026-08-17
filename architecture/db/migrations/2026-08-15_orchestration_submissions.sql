-- Durable, prompt-free authority for Claude-host orchestration dispatches.
-- Full prompts remain host-owned and never enter PostgreSQL.

CREATE TABLE IF NOT EXISTS orchestration_submissions (
  id BIGSERIAL PRIMARY KEY,
  project_id TEXT NOT NULL,
  plan_id VARCHAR(160) NOT NULL,
  plan_version VARCHAR(160) NOT NULL,
  run_id VARCHAR(160) NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 0),
  status VARCHAR(20) NOT NULL CHECK (status IN ('active', 'superseded', 'terminal')),
  schema_version VARCHAR(20) NOT NULL,
  plan_digest CHAR(64) NOT NULL,
  capability_requirements JSONB NOT NULL,
  isolation_mode VARCHAR(10) NOT NULL CHECK (isolation_mode IN ('none', 'worktree')),
  review_policy JSONB NOT NULL,
  stop_conditions JSONB NOT NULL,
  task_graph JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, plan_id, run_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orchestration_submissions_active
  ON orchestration_submissions (project_id, plan_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_orchestration_submissions_run
  ON orchestration_submissions (run_id);
