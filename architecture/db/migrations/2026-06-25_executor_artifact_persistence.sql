-- ============================================================
-- Executor pool + artifact registry persistence (Phase 4+6)
-- executor_jobs: each executor_pool run = 1 row
-- artifact_registry: every generated artifact gets DB metadata
-- artifact_events: lifecycle events (generated → promoted → expired)
-- Links to projects table for multi-project scope.
-- ============================================================

CREATE TABLE IF NOT EXISTS executor_jobs (
  id TEXT PRIMARY KEY,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  project_slug TEXT NOT NULL,
  task TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',  -- queued | running | finished | failed
  pm_approved BOOLEAN NOT NULL DEFAULT false,
  approval_scope TEXT,
  allowed_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  worker_judge JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_executor_jobs_project_updated ON executor_jobs(project_slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_executor_jobs_status ON executor_jobs(status) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS artifact_registry (
  id TEXT PRIMARY KEY,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  project_slug TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES executor_jobs(id) ON DELETE CASCADE,
  artifact_type TEXT NOT NULL,  -- executor | advisor | composer | manual
  lifecycle_state TEXT NOT NULL DEFAULT 'generated',  -- generated → promoted → expired → archived
  path TEXT NOT NULL,
  digest TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_artifact_registry_job ON artifact_registry(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifact_registry_type_state ON artifact_registry(artifact_type, lifecycle_state);
CREATE INDEX IF NOT EXISTS idx_artifact_registry_project ON artifact_registry(project_slug, created_at DESC);

CREATE TABLE IF NOT EXISTS artifact_events (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifact_registry(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES executor_jobs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,  -- generated | promoted | expired | archived | reviewed
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_artifact_events_artifact ON artifact_events(artifact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifact_events_type ON artifact_events(event_type);