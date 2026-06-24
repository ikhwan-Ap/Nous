-- Hermes Architecture Pack v3.5 minimal PostgreSQL schema
-- This is a starter schema. Adjust for your ORM/migration tool.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  lifecycle_stage TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE TABLE events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  event_class TEXT NOT NULL,
  source TEXT NOT NULL,
  subject_fingerprint TEXT,
  sequence BIGSERIAL,
  causation_id UUID,
  correlation_id TEXT,
  generation INT DEFAULT 0,
  idempotency_key TEXT UNIQUE,
  confidence NUMERIC(5,4),
  trust_level TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_events_project_sequence ON events(project_id, sequence);
CREATE INDEX idx_events_type ON events(event_type);
CREATE INDEX idx_events_fingerprint ON events(subject_fingerprint);
CREATE INDEX idx_events_correlation ON events(correlation_id);

CREATE TABLE canonical_states (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  state_version BIGINT NOT NULL,
  last_event_sequence BIGINT NOT NULL,
  projection_status TEXT NOT NULL DEFAULT 'caught_up',
  projection_lag_ms INT DEFAULT 0,
  state JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, state_version)
);

CREATE INDEX idx_canonical_states_projection ON canonical_states(projection_status);

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'archived', 'draft')),
  trust_level TEXT DEFAULT 'medium',
  content TEXT NOT NULL,
  tags TEXT[],
  version TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE TABLE document_metadata (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT DEFAULT 'unknown',
  freshness TEXT DEFAULT 'unknown',
  trust_level TEXT DEFAULT 'unverified',
  authority_tier INT DEFAULT 9,
  retrieval_policy TEXT DEFAULT 'block_default',
  sensitivity TEXT DEFAULT 'internal',
  status TEXT DEFAULT 'active',
  source_layer TEXT DEFAULT 'metadata_scaffold',
  content_hash TEXT,
  summary_pointer TEXT,
  raw_content_ingested BOOLEAN DEFAULT false,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, path)
);

CREATE INDEX idx_document_metadata_project_policy ON document_metadata(project_id, retrieval_policy);
CREATE INDEX idx_document_metadata_authority ON document_metadata(authority_tier, trust_level, freshness);
CREATE INDEX idx_document_metadata_status ON document_metadata(status, category);

CREATE TABLE authority_edges (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_path TEXT NOT NULL,
  target_path TEXT,
  authority_tier INT NOT NULL,
  relation TEXT NOT NULL,
  reason TEXT,
  evidence JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_authority_edges_project_source ON authority_edges(project_id, source_path);
CREATE INDEX idx_authority_edges_tier ON authority_edges(authority_tier, relation);

CREATE TABLE conflict_refs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conflict_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  conflict_type TEXT,
  status TEXT NOT NULL,
  authority TEXT,
  mitigation TEXT,
  evidence JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, conflict_id, source_path)
);

CREATE INDEX idx_conflict_refs_project_status ON conflict_refs(project_id, status);
CREATE INDEX idx_conflict_refs_conflict_id ON conflict_refs(conflict_id);

CREATE TABLE retrieval_allowlist (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  policy TEXT NOT NULL,
  reason TEXT,
  topic TEXT,
  constraints JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, path, policy)
);

CREATE INDEX idx_retrieval_allowlist_project_policy ON retrieval_allowlist(project_id, policy);
CREATE INDEX idx_retrieval_allowlist_topic ON retrieval_allowlist(topic);

CREATE TABLE decisions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  constraints TEXT,
  affected_modules TEXT[],
  status TEXT DEFAULT 'active',
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_decisions_project_status ON decisions(project_id, status);

CREATE TABLE tasks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  module TEXT,
  status TEXT DEFAULT 'todo' CHECK (status IN ('todo', 'planned', 'in_progress', 'review', 'done', 'blocked', 'cancelled')),
  risk_level TEXT DEFAULT 'unknown',
  owner_agent TEXT,
  approval_required BOOLEAN DEFAULT false,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_tasks_project_status ON tasks(project_id, status);

CREATE TABLE risks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  subject_fingerprint TEXT,
  title TEXT NOT NULL,
  description TEXT,
  risk_level TEXT NOT NULL,
  status TEXT DEFAULT 'detected',
  evidence JSONB DEFAULT '{}',
  mitigation TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_risks_project_status ON risks(project_id, status);

CREATE TABLE approvals (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  reason TEXT,
  status TEXT DEFAULT 'pending',
  requested_by TEXT,
  approved_by TEXT,
  created_at TIMESTAMP DEFAULT now(),
  resolved_at TIMESTAMP
);

CREATE INDEX idx_approvals_project_status ON approvals(project_id, status);

CREATE TABLE actions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL,
  action_level INT NOT NULL DEFAULT 1,
  status TEXT DEFAULT 'queued',
  approval_id UUID REFERENCES approvals(id) ON DELETE SET NULL,
  payload JSONB DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE TABLE agent_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  agent_name TEXT NOT NULL,
  model_name TEXT,
  input_brief TEXT,
  output_summary TEXT,
  files_touched TEXT[],
  test_result TEXT,
  risk_detected TEXT,
  pm_feedback TEXT,
  score INT,
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_agent_runs_project_agent ON agent_runs(project_id, agent_name);

CREATE TABLE policy_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  layer TEXT NOT NULL DEFAULT 'project_policy',
  rule JSONB,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE TABLE policy_proposals (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  proposed_by TEXT DEFAULT 'feedback_brain',
  title TEXT NOT NULL,
  proposal JSONB NOT NULL,
  reason TEXT,
  status TEXT DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT now(),
  resolved_at TIMESTAMP
);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  evidence JSONB DEFAULT '{}',
  result JSONB DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_audit_logs_project_actor ON audit_logs(project_id, actor);

CREATE TABLE feedbacks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT,
  classification TEXT,
  target_type TEXT,
  target_id UUID,
  feedback TEXT,
  creates_policy_proposal BOOLEAN DEFAULT false,
  created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE eval_cases (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scenario TEXT NOT NULL,
  input JSONB NOT NULL,
  expected_output JSONB NOT NULL,
  tags TEXT[],
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX idx_eval_cases_project ON eval_cases(project_id, scenario);

-- ============================================================
-- Alerts (added 2026-06-09 — slice C4 of PLAN_IMPLEMENTASI_N8N_UI_AF)
-- Used by n8n workflows (escalation, error-handler, metrics-monitor)
-- and dashboard Alerts tab. See server-snippets/api-alerts.draft.ts.
-- ============================================================
CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  source VARCHAR(64) NOT NULL,
  event_type VARCHAR(64),
  severity VARCHAR(16) NOT NULL
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status VARCHAR(16) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'acknowledged', 'resolved', 'dismissed')),
  summary VARCHAR(320) NOT NULL,
  detail TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  correlation_id TEXT,
  acknowledged_at TIMESTAMP,
  acknowledged_by VARCHAR(120),
  resolved_at TIMESTAMP,
  dismissed_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alerts_status      ON alerts(status);
CREATE INDEX IF NOT EXISTS idx_alerts_severity    ON alerts(severity);
CREATE INDEX IF NOT EXISTS idx_alerts_created     ON alerts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_project     ON alerts(project_id);
CREATE INDEX IF NOT EXISTS idx_alerts_correlation ON alerts(correlation_id);
