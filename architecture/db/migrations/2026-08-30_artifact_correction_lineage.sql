-- E1 artifact correction lineage: a correction is a distinct classification of
-- an admission, not ordinary supersession. Both retire a prior canonical-pointer
-- version and record a forward edge, but only a correction asserts the prior
-- binding was WRONG and carries an auditable, bounded reason for the fix.
--
-- Spec basis:
--   NOUS_EVIDENCE_SPEC.md sec.4  "correction -> new evidence version and explicit
--                                 corrects/supersedes edge; preserve the old record"
--   NOUS_EVIDENCE_SPEC.md sec.6  closed edge vocabulary includes both `supersedes`
--                                 and `corrects` as SEPARATE edge types
--   NOUS_EVIDENCE_SPEC.md sec.7  "a wrong prior binding is corrected by a new
--                                 version with corrects/supersedes lineage"
--
-- 2026-08-24 already gives every changed-byte version a `supersedes_artifact_id`
-- forward edge. What is missing is the ability to tell an ORDINARY supersession
-- (newer version of a still-valid pointer) apart from a CORRECTION (the prior
-- version was defective and is being fixed), plus the bounded reason a
-- correction must carry. Adding a second nullable edge column keeps supersession
-- lineage untouched and makes the correction case independently queryable.
--
-- Bounded by construction: one nullable self-referencing id column and one
-- CHECK-bounded reason enum. No raw bodies, prompts, stdout/stderr, paths beyond
-- the canonical pointer already stored, secrets, or arbitrary JSON escape field.
-- Forward-only and idempotent: ADD COLUMN IF NOT EXISTS + guarded constraints.

-- The correction forward edge. Distinct from supersedes_artifact_id so that a
-- reader can query corrections without conflating them with ordinary version
-- churn. A correction row also sets supersedes_artifact_id (a correction IS a
-- supersession) but additionally names WHICH predecessor it corrects here.
ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS corrects_artifact_id TEXT;

ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS correction_reason TEXT;

-- Reference-safe forward edge. Default NO ACTION means a corrected predecessor
-- cannot be deleted while its correction still points at it, so correction
-- lineage cannot be silently orphaned (same discipline as fk_...supersedes).
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT fk_artifact_registry_corrects
    FOREIGN KEY (corrects_artifact_id) REFERENCES artifact_registry(id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A version may not correct itself.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_corrects_not_self
    CHECK (corrects_artifact_id IS NULL OR corrects_artifact_id <> id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Reason and edge are one fact: a correction edge REQUIRES a bounded reason, and
-- a reason without an edge is meaningless. Keeping the pair atomic means a
-- reader can test either column to decide "is this a correction?".
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_correction_paired
    CHECK ((corrects_artifact_id IS NULL) = (correction_reason IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The reason is a closed, bounded code set. No free-text, so no path, secret,
-- or transcript excerpt can land here. These are the wrong-binding causes named
-- by the evidence spec's revocation/correction triggers, scoped to what makes a
-- prior canonical-pointer binding defective rather than merely outdated.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_correction_reason
    CHECK (correction_reason IS NULL OR correction_reason IN (
      'wrong_binding',        -- the predecessor bound the wrong artifact/claim
      'defective_content',    -- the predecessor's bytes were discovered defective
      'wrong_project_scope',  -- the predecessor was bound under the wrong scope
      'superseded_defect'     -- a produced-under-defective-tool version, refixed
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A correction is always also a supersession; it must never appear without the
-- supersession edge it specialises. This keeps every retirement-order guarantee
-- from 2026-08-24 intact and prevents a correction edge that skips the base one.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_correction_implies_supersedes
    CHECK (corrects_artifact_id IS NULL OR corrects_artifact_id = supersedes_artifact_id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Project-scoped lookup of corrections (the audit query). Partial: only the few
-- rows that actually correct something are indexed.
CREATE INDEX IF NOT EXISTS idx_artifact_registry_corrects
  ON artifact_registry (project_id, corrects_artifact_id)
  WHERE corrects_artifact_id IS NOT NULL;
