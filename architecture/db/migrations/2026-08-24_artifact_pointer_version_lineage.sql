-- Canonical-pointer version lineage: one current version per pointer, with an
-- auditable forward edge to the exact identity it replaced.
--
-- Registration already derives a distinct artifact id per digest, so changed
-- bytes already produced a distinct immutable row. What was missing is (a) any
-- record that two rows are versions of ONE pointer and (b) retirement of the
-- old one — so a stale version stayed indistinguishable from the current one
-- for every reader that selects promoted pointers by path.
--
-- Bounded by construction: one nullable self-referencing id column. No raw
-- bodies, no paths beyond the canonical pointer already stored, no JSON escape
-- field, no second artifact store.

ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS supersedes_artifact_id TEXT;

-- Forward-only, idempotent: the FK is what makes deletion reference-safe for
-- lineage. Default NO ACTION means a predecessor row cannot be deleted while a
-- successor still points at it, so lineage cannot be silently orphaned.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT fk_artifact_registry_supersedes
    FOREIGN KEY (supersedes_artifact_id) REFERENCES artifact_registry(id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A version may not supersede itself.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_supersedes_not_self
    CHECK (supersedes_artifact_id IS NULL OR supersedes_artifact_id <> id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_artifact_registry_supersedes
  ON artifact_registry (supersedes_artifact_id)
  WHERE supersedes_artifact_id IS NOT NULL;

-- Legacy rows predating this constraint may already hold several concurrently
-- promoted versions of one pointer — exactly the defect being closed. Retire
-- all but the newest so the invariant can be enforced. Lineage is NOT invented
-- for these rows: true predecessor order is unknowable retroactively, so the
-- forward edge stays NULL and only the projected state is corrected.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY project_id, path
           ORDER BY created_at DESC, id DESC
         ) AS rank
  FROM artifact_registry
  WHERE artifact_type = 'canonical_pointer'
    AND lifecycle_state = 'promoted'
)
UPDATE artifact_registry
SET lifecycle_state = 'superseded', updated_at = now()
WHERE id IN (SELECT id FROM ranked WHERE rank > 1);

-- The invariant readers depend on: at most ONE current version per canonical
-- pointer, enforced by the database rather than by application discipline.
CREATE UNIQUE INDEX IF NOT EXISTS uq_artifact_registry_current_pointer
  ON artifact_registry (project_id, path)
  WHERE artifact_type = 'canonical_pointer' AND lifecycle_state = 'promoted';
