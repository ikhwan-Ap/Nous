-- ============================================================
-- Phase 6A: decision candidate lifecycle storage
-- Generic, multi-project aware, direct DB persistence.
-- ============================================================

CREATE TABLE IF NOT EXISTS decision_candidates (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('rule', 'decision_note', 'workflow_preference', 'evidence_note', 'supersession')),
  scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace', 'project')),
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  project_slug TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  proposed_action TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_pm', 'approved', 'rejected', 'deferred', 'superseded')),
  health TEXT NOT NULL DEFAULT 'active' CHECK (health IN ('active', 'stale', 'contradicted', 'superseded', 'retired')),
  resolution_kind TEXT NOT NULL DEFAULT 'new' CHECK (resolution_kind IN ('new', 'duplicate', 'update', 'conflict', 'supersede', 'obsolete')),
  resolution_target_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  resolution_previous_summary TEXT,
  resolution_why TEXT NOT NULL DEFAULT '',
  newest_approved_wins BOOLEAN NOT NULL DEFAULT true,
  surface_prior_context BOOLEAN NOT NULL DEFAULT true,
  source_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_rule_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_decision_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  supersedes_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  superseded_by_id TEXT REFERENCES decision_candidates(id) ON DELETE SET NULL,
  confidence NUMERIC(5,4) NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
  created_by TEXT NOT NULL DEFAULT 'hermes',
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_at TIMESTAMPTZ,
  deferred_until TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'project' AND project_slug IS NOT NULL) OR (scope IN ('global', 'workspace') AND project_slug IS NULL)),
  CHECK ((status = 'approved' AND approved_at IS NOT NULL) OR status <> 'approved')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_candidates_idempotency
  ON decision_candidates(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_decision_candidates_scope_status
  ON decision_candidates(scope, project_slug, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_decision_candidates_type_health
  ON decision_candidates(type, health, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_decision_candidates_resolution
  ON decision_candidates(resolution_kind, status);

CREATE INDEX IF NOT EXISTS idx_decision_candidates_approved
  ON decision_candidates(scope, project_slug, approved_at DESC)
  WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS decision_candidate_artifacts (
  candidate_id TEXT NOT NULL REFERENCES decision_candidates(id) ON DELETE CASCADE,
  artifact_id TEXT NOT NULL REFERENCES artifact_registry(id) ON DELETE CASCADE,
  relation TEXT NOT NULL DEFAULT 'source' CHECK (relation IN ('source', 'related', 'supersedes', 'contradicts', 'evidence')),
  eligibility_state TEXT NOT NULL DEFAULT 'unchecked' CHECK (eligibility_state IN ('unchecked', 'eligible', 'stale', 'expired', 'missing', 'scope_mismatch', 'contradicted')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_id, artifact_id, relation)
);

CREATE INDEX IF NOT EXISTS idx_decision_candidate_artifacts_artifact
  ON decision_candidate_artifacts(artifact_id, relation);

CREATE INDEX IF NOT EXISTS idx_decision_candidate_artifacts_eligibility
  ON decision_candidate_artifacts(eligibility_state);
