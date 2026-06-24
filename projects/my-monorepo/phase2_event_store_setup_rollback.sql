SET client_encoding = 'UTF8';
BEGIN;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  lifecycle_stage TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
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
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_events_project_sequence ON events(project_id, sequence);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type);
CREATE INDEX IF NOT EXISTS idx_events_fingerprint ON events(subject_fingerprint);
CREATE INDEX IF NOT EXISTS idx_events_correlation ON events(correlation_id);

CREATE TABLE IF NOT EXISTS canonical_states (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  state_version BIGINT NOT NULL,
  last_event_sequence BIGINT NOT NULL,
  projection_status TEXT NOT NULL DEFAULT 'caught_up',
  projection_lag_ms INT DEFAULT 0,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, state_version)
);

CREATE INDEX IF NOT EXISTS idx_canonical_states_project_latest ON canonical_states(project_id, state_version DESC);
CREATE INDEX IF NOT EXISTS idx_canonical_states_projection_status ON canonical_states(projection_status);
INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ('my-monorepo', 'my-monorepo', 'phase2_event_store', 'development_trial') ON CONFLICT (slug) DO UPDATE SET updated_at = now();
INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 'TASK_CREATED', 'RAW_EVENT', 'telegram_assistant', 'task:phase1-operational-closure', 1, NULL, 'phase2-dry-run-1', 0, 'telegram_assistant:my-monorepo:TASK_CREATED:task:phase1-operational-closure:1', 1.0000, 'high', '{"fingerprint":"task:phase1-operational-closure","id":"T-059","title":"Phase 1 operational closure complete","status":"verified","riskLevel":"high"}'::jsonb ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;
INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 'PM_DECISION_RECORDED', 'DECISION_EVENT', 'pm_control_layer', 'decision:phase2-scaffold-only', 2, NULL, 'phase2-dry-run-2', 0, 'pm_control_layer:my-monorepo:PM_DECISION_RECORDED:decision:phase2-scaffold-only:2', 1.0000, 'high', '{"fingerprint":"decision:phase2-scaffold-only","id":"DEC-PHASE2-SCAFFOLD","status":"active","decision":"Phase 2 starts as event store and canonical state scaffold only"}'::jsonb ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;
INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 'RISK_REGISTERED', 'INSIGHT_EVENT', 'risk_register', 'risk:raw-rag-blocked', 3, NULL, 'phase2-dry-run-3', 0, 'risk_register:my-monorepo:RISK_REGISTERED:risk:raw-rag-blocked:3', 1.0000, 'high', '{"fingerprint":"risk:raw-rag-blocked","id":"R-RAW-RAG-BLOCKED","title":"Raw RAG and Postgre raw import remain blocked","riskLevel":"critical","status":"active"}'::jsonb ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;
INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 'APPROVAL_REQUESTED', 'DECISION_EVENT', 'approval_gate', 'approval:raw-rag-expansion', 4, NULL, 'phase2-dry-run-4', 0, 'approval_gate:my-monorepo:APPROVAL_REQUESTED:approval:raw-rag-expansion:4', 1.0000, 'high', '{"fingerprint":"approval:raw-rag-expansion","id":"APR-004","status":"pending","reason":"Raw 1k markdown/RAG expansion remains blocked until PM review"}'::jsonb ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;
INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 'AGENT_RUN_FINISHED', 'FEEDBACK_EVENT', 'opencode', 'agent-run:phase1-smoke-test', 5, NULL, 'phase2-dry-run-5', 0, 'opencode:my-monorepo:AGENT_RUN_FINISHED:agent-run:phase1-smoke-test:5', 1.0000, 'high', '{"fingerprint":"agent-run:phase1-smoke-test","status":"pass","tests":["/validate all","/validate rag","/rag stock","/rag payment","typecheck"]}'::jsonb ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;
INSERT INTO canonical_states (project_id, state_version, last_event_sequence, projection_status, projection_lag_ms, state) SELECT (SELECT id FROM projects WHERE slug = 'my-monorepo'), 5, 5, 'caught_up', 1, '{"projectId":"my-monorepo","stateVersion":5,"lastEventSequence":5,"projectionStatus":"caught_up","projectionLagMs":1,"activeTasks":[{"fingerprint":"task:phase1-operational-closure","id":"T-059","title":"Phase 1 operational closure complete","status":"verified","riskLevel":"high"}],"activeDecisions":[{"fingerprint":"decision:phase2-scaffold-only","id":"DEC-PHASE2-SCAFFOLD","status":"active","decision":"Phase 2 starts as event store and canonical state scaffold only"}],"activeRisks":[{"fingerprint":"risk:raw-rag-blocked","id":"R-RAW-RAG-BLOCKED","title":"Raw RAG and Postgre raw import remain blocked","riskLevel":"critical","status":"active"}],"pendingApprovals":[{"fingerprint":"approval:raw-rag-expansion","id":"APR-004","status":"pending","reason":"Raw 1k markdown/RAG expansion remains blocked until PM review"}],"agentRuns":[{"fingerprint":"agent-run:phase1-smoke-test","status":"pass","tests":["/validate all","/validate rag","/rag stock","/rag payment","typecheck"]}],"updatedAt":"2026-06-05T14:42:42.497Z"}'::jsonb ON CONFLICT (project_id, state_version) DO UPDATE SET last_event_sequence = EXCLUDED.last_event_sequence, projection_status = EXCLUDED.projection_status, projection_lag_ms = EXCLUDED.projection_lag_ms, state = EXCLUDED.state, updated_at = now();
DO $$ BEGIN IF (SELECT count(*) FROM events WHERE project_id = (SELECT id FROM projects WHERE slug = 'my-monorepo') AND (idempotency_key LIKE 'telegram_assistant:my-monorepo:%' OR idempotency_key LIKE 'pm_control_layer:my-monorepo:%' OR idempotency_key LIKE 'risk_register:my-monorepo:%' OR idempotency_key LIKE 'approval_gate:my-monorepo:%' OR idempotency_key LIKE 'opencode:my-monorepo:%')) < 5 THEN RAISE EXCEPTION 'phase2 event seed count below 5'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM canonical_states WHERE project_id = (SELECT id FROM projects WHERE slug = 'my-monorepo') AND state_version = 5 AND projection_status = 'caught_up') THEN RAISE EXCEPTION 'canonical state caught_up row missing'; END IF; END $$;
ROLLBACK;
