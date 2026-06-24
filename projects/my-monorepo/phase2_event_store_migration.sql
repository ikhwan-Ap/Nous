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
