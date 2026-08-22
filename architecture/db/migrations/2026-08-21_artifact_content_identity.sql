-- Immutable artifact content identity: project + sha256 v1 + digest + exact byte size.
-- Uniqueness includes size_bytes so digest-only collisions cannot share one identity.
-- Pointer/job/run identities stay on artifact_registry / events and are not this table's PK.

CREATE TABLE IF NOT EXISTS artifact_content_identity (
  id TEXT PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  digest_algorithm TEXT NOT NULL,
  digest_algorithm_version TEXT NOT NULL,
  digest TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes)
);

CREATE INDEX IF NOT EXISTS idx_artifact_content_identity_project_digest
  ON artifact_content_identity (project_id, digest);

ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS content_id TEXT REFERENCES artifact_content_identity(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_artifact_registry_content_id
  ON artifact_registry (content_id);
