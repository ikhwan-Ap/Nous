-- ============================================================
-- Phase 4: Chronalyn-Hermes memory hybrid (Postgres only)
-- Continuity store — NOT live PASS / current-state proof.
-- verification_level is informational; trust = evidence pointer + promote path.
-- ============================================================

CREATE TABLE IF NOT EXISTS memory_records (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  project_slug TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'checkpoint')),
  content TEXT NOT NULL DEFAULT '',
  -- Pointer only: { "path"?, "caseId"?, "artifactId"? } — never embed evidence blob
  evidence_ref JSONB,
  verification_level TEXT NOT NULL DEFAULT 'informational'
    CHECK (verification_level IN ('informational')),
  trust_tier TEXT NOT NULL DEFAULT 'continuity'
    CHECK (trust_tier IN ('continuity', 'checkpoint_pointer')),
  session_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  forgotten_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Checkpoints MUST carry a resolvable evidence pointer
  CHECK (
    kind = 'turn'
    OR (
      kind = 'checkpoint'
      AND evidence_ref IS NOT NULL
      AND (
        COALESCE(evidence_ref->>'path', '') <> ''
        OR COALESCE(evidence_ref->>'caseId', '') <> ''
        OR COALESCE(evidence_ref->>'artifactId', '') <> ''
      )
    )
  )
);

ALTER TABLE memory_records
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_records_idempotency
  ON memory_records(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_memory_records_project_kind_created
  ON memory_records(project_slug, kind, created_at DESC)
  WHERE forgotten_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_memory_records_session
  ON memory_records(project_slug, session_id, created_at DESC)
  WHERE session_id IS NOT NULL AND forgotten_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_memory_records_evidence_gin
  ON memory_records USING gin (evidence_ref)
  WHERE evidence_ref IS NOT NULL AND forgotten_at IS NULL;

-- Outbox for future fan-out (Hindsight/Mnemosyne optional). V1 target=postgres only.
CREATE TABLE IF NOT EXISTS memory_outbox (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  target TEXT NOT NULL DEFAULT 'postgres',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'failed')),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_memory_outbox_status_created
  ON memory_outbox(status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_memory_outbox_record
  ON memory_outbox(record_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_outbox_record_target
  ON memory_outbox(record_id, target);
