-- Task 399 — durable evidence binding and bounded E3/E4 admission receipt.
--
-- Artifact/content identity, operation/run receipt, and the evidence binding are
-- deliberately separate identities. Canonical bytes may support more than one
-- claim/criterion/proof-role binding; a changed proof in one binding scope is a
-- new immutable binding version with forward lineage. All fields are typed and
-- bounded: no body, prompt, transcript, stdout/stderr, source text, browser
-- pixels, secret, or arbitrary JSON escape field is admitted here.
--
-- NOUS_EVIDENCE_SPEC §7 defines evidence-binding identity as:
--   projectId + claim/criterion + proof role/class + anchor/selected digest
--   + dependency fingerprint + inspector/runner/contract versions
-- Every one of those dimensions is a column here and participates in the
-- uniqueness key, so the same artifact re-bound under a changed selector,
-- dependency set, or contract version becomes a NEW version rather than
-- deduplicating onto the old one and silently claiming stale provenance.

CREATE TABLE IF NOT EXISTS evidence_bindings (
  id TEXT PRIMARY KEY,
  -- uuid, matching artifact_registry.project_id / artifact_content_identity
  -- .project_id / projects.id. A TEXT column here could not carry the
  -- project-scoped composite foreign keys below at all.
  project_id UUID NOT NULL REFERENCES projects(id),
  claim_id TEXT NOT NULL CHECK (claim_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  criterion_id TEXT NOT NULL CHECK (criterion_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  proof_role TEXT NOT NULL CHECK (proof_role ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  artifact_id TEXT NOT NULL REFERENCES artifact_registry(id),
  content_id TEXT NOT NULL REFERENCES artifact_content_identity(id),
  -- §7 immutable context. Digests are lowercase SHA-256 over caller-computed
  -- selections/dependency sets; versions are bounded stable identifiers. None of
  -- these can carry free text, a path, a body excerpt, or a secret.
  anchor_selected_digest CHAR(64) NOT NULL CHECK (anchor_selected_digest ~ '^[0-9a-f]{64}$'),
  dependency_fingerprint CHAR(64) NOT NULL CHECK (dependency_fingerprint ~ '^[0-9a-f]{64}$'),
  inspector_version TEXT NOT NULL CHECK (inspector_version ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  runner_version TEXT NOT NULL CHECK (runner_version ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('current', 'superseded')),
  supersedes_binding_id TEXT REFERENCES evidence_bindings(id),
  corrects_binding_id TEXT REFERENCES evidence_bindings(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_evidence_bindings_no_self_supersession
    CHECK (supersedes_binding_id IS NULL OR supersedes_binding_id <> id),
  CONSTRAINT chk_evidence_bindings_no_self_correction
    CHECK (corrects_binding_id IS NULL OR corrects_binding_id <> id),
  CONSTRAINT chk_evidence_bindings_correction_is_supersession
    CHECK (corrects_binding_id IS NULL OR corrects_binding_id = supersedes_binding_id),
  -- The full §7 identity. Reusing the same tuple is the definition of the same
  -- binding; changing any dimension yields a distinct row.
  CONSTRAINT uq_evidence_binding_identity
    UNIQUE (project_id, claim_id, criterion_id, proof_role, artifact_id,
            anchor_selected_digest, dependency_fingerprint,
            inspector_version, runner_version, contract_version)
);

-- Project isolation for the artifact/content references, enforced by the
-- database rather than by caller discipline.
--
-- A composite FK would be the natural expression, but it would require adding a
-- (id, project_id) UNIQUE key to artifact_registry and artifact_content_identity
-- — changing the constraint surface of two tables this migration does not own,
-- which existing acceptance assertions read back. A constraint trigger keeps the
-- ownership boundary intact while still failing closed in the database.
--
-- Raised with foreign_key_violation so callers and tests see the same class of
-- error a composite FK would have produced.
CREATE OR REPLACE FUNCTION evidence_bindings_project_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM artifact_registry
     WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  ) THEN
    RAISE EXCEPTION 'evidence_bindings_project_scope: artifact % is not in project %', NEW.artifact_id, NEW.project_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM artifact_content_identity
     WHERE id = NEW.content_id AND project_id = NEW.project_id
  ) THEN
    RAISE EXCEPTION 'evidence_bindings_project_scope: content % is not in project %', NEW.content_id, NEW.project_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_evidence_bindings_project_scope ON evidence_bindings;
CREATE TRIGGER trg_evidence_bindings_project_scope
  BEFORE INSERT OR UPDATE ON evidence_bindings
  FOR EACH ROW EXECUTE FUNCTION evidence_bindings_project_scope();

-- Reference target for the project-scoped child FKs below.
DO $$ BEGIN
  ALTER TABLE evidence_bindings
    ADD CONSTRAINT uq_evidence_bindings_id_project UNIQUE (id, project_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
END $$;

-- One current proof version in each claim/criterion/role scope. Different roles
-- remain complementary and coexist; unrelated claims/criteria never retire each
-- other merely because their bytes or artifact are identical.
CREATE UNIQUE INDEX IF NOT EXISTS uq_evidence_bindings_current_scope
  ON evidence_bindings (project_id, claim_id, criterion_id, proof_role)
  WHERE lifecycle_state = 'current';

CREATE INDEX IF NOT EXISTS idx_evidence_bindings_history
  ON evidence_bindings (project_id, claim_id, criterion_id, proof_role, created_at, id);

-- Immutable, append-only typed metadata events. These preserve enough identity
-- and state-transition metadata for a PostgreSQL projection to reconstruct
-- current/history grouping without rereading canonical bodies.
CREATE TABLE IF NOT EXISTS evidence_binding_events (
  id TEXT PRIMARY KEY,
  project_id UUID NOT NULL,
  binding_id TEXT NOT NULL,
  claim_id TEXT NOT NULL CHECK (claim_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  criterion_id TEXT NOT NULL CHECK (criterion_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  proof_role TEXT NOT NULL CHECK (proof_role ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  event_type TEXT NOT NULL CHECK (event_type IN ('admitted', 'superseded')),
  lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('current', 'superseded')),
  artifact_id TEXT NOT NULL,
  content_id TEXT NOT NULL,
  supersedes_binding_id TEXT,
  corrects_binding_id TEXT,
  operation_idempotency_key TEXT NOT NULL CHECK (operation_idempotency_key ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_evidence_binding_event_type UNIQUE (binding_id, event_type),
  -- An event cannot claim a project other than its binding's.
  CONSTRAINT fk_evidence_binding_events_binding_in_project
    FOREIGN KEY (binding_id, project_id) REFERENCES evidence_bindings(id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_evidence_binding_events_rebuild
  ON evidence_binding_events (project_id, claim_id, criterion_id, proof_role, occurred_at, id);

-- Append-only enforced by the database, not by application discipline. The
-- rebuild reads this log as the source of truth for current/history grouping, so
-- a rewritable log would let history be edited into agreement with a wrong
-- projection. INSERT is the only permitted verb; the error code is stable and
-- greppable so callers and tests can assert on it rather than on wording.
CREATE OR REPLACE FUNCTION evidence_binding_events_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evidence_binding_events_append_only: % rejected on evidence_binding_events', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_evidence_binding_events_append_only ON evidence_binding_events;
CREATE TRIGGER trg_evidence_binding_events_append_only
  BEFORE UPDATE OR DELETE ON evidence_binding_events
  FOR EACH ROW EXECUTE FUNCTION evidence_binding_events_append_only();

-- Bounded E3/E4 receipt linked to the binding and operation. It records the
-- admission/sanitizer verdict only, never the inspected body or arbitrary text.
CREATE TABLE IF NOT EXISTS evidence_admission_receipts (
  id TEXT PRIMARY KEY,
  project_id UUID NOT NULL,
  binding_id TEXT NOT NULL,
  operation_idempotency_key TEXT NOT NULL CHECK (operation_idempotency_key ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  ingestion_id TEXT NOT NULL CHECK (ingestion_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  ingestion_class TEXT NOT NULL CHECK (ingestion_class IN ('metadata_only', 'durable_bounded', 'ephemeral_input')),
  body_admitted BOOLEAN NOT NULL,
  sanitizer_derivation_digest CHAR(64) NOT NULL CHECK (sanitizer_derivation_digest ~ '^[0-9a-f]{64}$'),
  authority_tier CHAR(1) NOT NULL CHECK (authority_tier IN ('A', 'B', 'C')),
  anchor_outcome TEXT NOT NULL CHECK (anchor_outcome IN ('current', 'qualified')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_evidence_admission_operation UNIQUE (project_id, operation_idempotency_key),
  CONSTRAINT uq_evidence_admission_binding_operation UNIQUE (binding_id, operation_idempotency_key),
  -- A receipt cannot claim a project other than its binding's.
  CONSTRAINT fk_evidence_admission_receipts_binding_in_project
    FOREIGN KEY (binding_id, project_id) REFERENCES evidence_bindings(id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_evidence_admission_receipts_binding
  ON evidence_admission_receipts (project_id, binding_id, created_at DESC);
