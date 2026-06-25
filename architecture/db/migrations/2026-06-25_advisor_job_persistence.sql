-- ============================================================
-- Advisor job persistence (Phase 2+3)
-- Each advisor loop run = 1 advisor_job row
-- Each stage outcome within a run = 1 advisor_stage row
-- Links to existing projects table for multi-project scope.
-- ============================================================

CREATE TABLE IF NOT EXISTS advisor_jobs (
  id TEXT PRIMARY KEY,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  project_slug TEXT NOT NULL,
  question TEXT NOT NULL,
  pipeline JSONB NOT NULL DEFAULT '[]'::jsonb,
  verdict TEXT NOT NULL,
  reason TEXT,
  blocked_by_mission BOOLEAN NOT NULL DEFAULT false,
  pm_approved BOOLEAN NOT NULL DEFAULT false,
  run_mode TEXT NOT NULL DEFAULT 'sequential',
  total_duration_ms INT DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_advisor_jobs_project_slug ON advisor_jobs(project_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_advisor_jobs_verdict ON advisor_jobs(verdict);
CREATE INDEX IF NOT EXISTS idx_advisor_jobs_status ON advisor_jobs(finished_at) WHERE finished_at IS NULL;

CREATE TABLE IF NOT EXISTS advisor_stages (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES advisor_jobs(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INT NOT NULL DEFAULT 0,
  reason TEXT,
  parse_error TEXT,
  answer_summary TEXT,
  artifact_path TEXT,
  attempts JSONB NOT NULL DEFAULT '[]'::jsonb,
  executor_results JSONB DEFAULT NULL,
  patch_results JSONB DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_advisor_stages_job ON advisor_stages(job_id, created_at);
CREATE INDEX IF NOT EXISTS idx_advisor_stages_role_status ON advisor_stages(role, status);