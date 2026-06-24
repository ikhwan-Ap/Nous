-- Migration: Workspace Sessions + LLM Metrics + Project Topic Sources
-- Date: 2026-06-08
-- Scope: A0 Workspace State, A4 Token Burn, n8n Import (schema only)

-- ========================================
-- 1. Workspace Sessions (A0)
-- ========================================
CREATE TABLE IF NOT EXISTS workspace_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  session_token TEXT NOT NULL UNIQUE,
  active_repo_root TEXT,
  active_branch TEXT,
  repo_map_version TEXT,
  last_repo_scan TIMESTAMP,
  recent_touched_files TEXT[],
  active_file TEXT,
  event_source TEXT NOT NULL CHECK (event_source IN ('telegram','openwebui','n8n','cli','unknown')) DEFAULT 'unknown',
  expires_at TIMESTAMP DEFAULT (now() + interval '24 hours'),
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_sessions_token ON workspace_sessions(session_token);
CREATE INDEX IF NOT EXISTS idx_workspace_sessions_project ON workspace_sessions(project_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_workspace_sessions_expires ON workspace_sessions(expires_at);

-- ========================================
-- 2. LLM Metrics (Token Burn Tracking)
-- ========================================
CREATE TABLE IF NOT EXISTS llm_metrics (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  mission_id TEXT,
  project_id UUID REFERENCES projects(id),
  session_id UUID REFERENCES workspace_sessions(id),
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT,
  input_tokens INT,
  output_tokens INT,
  input_tokens_est INT,
  latency_ms INT,
  status TEXT CHECK (status IN ('ok','timeout','error','no_provider','no_config')),
  escalation_hops INT DEFAULT 0,
  cost_estimate NUMERIC(10,4),
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_llm_metrics_project ON llm_metrics(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_llm_metrics_mission ON llm_metrics(mission_id);
CREATE INDEX IF NOT EXISTS idx_llm_metrics_session ON llm_metrics(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_llm_metrics_created ON llm_metrics(created_at);

-- ========================================
-- 3. Project Topic Sources (n8n Import Schema)
-- ========================================
CREATE TABLE IF NOT EXISTS project_topic_sources (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  label TEXT,
  authority TEXT[],
  conflicts TEXT[],
  next_action TEXT,
  boot_allowlist TEXT[],
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, topic)
);

CREATE INDEX IF NOT EXISTS idx_project_topic_sources_project ON project_topic_sources(project_id, topic);

-- ========================================
-- 4. Risk Heuristic Log (Audit Trail)
-- ========================================
CREATE TABLE IF NOT EXISTS risk_heuristic_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  session_id UUID REFERENCES workspace_sessions(id),
  path TEXT NOT NULL,
  matched_domain TEXT,
  risk_level TEXT,
  policy_gate TEXT,
  reason TEXT,
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_risk_logs_project ON risk_heuristic_logs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_risk_logs_path ON risk_heuristic_logs(path);
