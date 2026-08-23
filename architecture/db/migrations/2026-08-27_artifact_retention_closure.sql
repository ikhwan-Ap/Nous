-- E1 retention closure: grace boundary, two-scan mark-then-delete, and a
-- bounded tombstone that outlives the payload bytes.
--
-- Forward-only and idempotent. Does NOT alter any already-applied migration.
--
-- Three gaps this closes, all of which currently let retention either delete
-- something still referenced or never collect something it should:
--
--  1. NO GRACE BOUNDARY / SINGLE SCAN. The evidence spec requires
--     "class-specific grace period -> first reference scan -> mark cleanup
--     candidate -> second reference scan after the grace boundary -> delete".
--     Retention today flips generated->expired in ONE scan and hands straight
--     to the janitor. A reference created between the expiry decision and the
--     unlink is therefore never re-checked against a settled boundary. The
--     mark columns below make the two scans distinguishable IN THE DATABASE,
--     so the second scan is a fact about persisted state rather than about
--     how recently a worker happened to run.
--
--  2. SUPERSEDED CANONICAL POINTERS ARE ORPHANED. 2026-08-24 retires a prior
--     pointer version to lifecycle_state='superseded', but the retention
--     candidate SELECT only looks at 'generated', so a retired row never
--     reaches a terminal retention state — it sits in 'superseded' forever
--     with no explicit disposition. It becomes a candidate here under an
--     EXPLICIT class policy (see retention_class below) rather than by
--     widening the generated-only predicate, because a superseded pointer
--     qualifies for a different reason than an expired intermediate: it was
--     replaced, not aged out.
--
--     SCOPE: this bounds METADATA lifecycle, not payload bytes. Supersession
--     is the same canonical pointer with a changed digest, so the new version
--     overwrote the old bytes IN PLACE and both rows name one file. There are
--     no distinct predecessor bytes to reclaim, and the live-occupancy check
--     in the retention worker's reference probe is what keeps that shared
--     file from being unlinked out from under the current version.
--
--  3. NO TOMBSTONE. After the janitor unlinks the bytes, the registry row
--     keeps `path` and `digest` pointing at content that no longer exists,
--     with nothing on the row saying so. Readers cannot distinguish "payload
--     present" from "payload collected". The bounded tombstone columns record
--     the disposition WITHOUT retaining the payload or growing an unbounded
--     JSON field.
--
-- Raw-data safety: every column added here is bounded typed metadata --
-- timestamps, a short enum-checked class, and a bounded reason code. No raw
-- bodies, prompts, stdout/stderr, paths beyond the canonical pointer already
-- stored, or arbitrary JSON escape fields.

-- ------------------------------------------------------------
-- Mark-then-delete: the two-scan boundary
-- ------------------------------------------------------------
-- retention_marked_at   when the FIRST reference scan found the row
--                       unreferenced and marked it a cleanup candidate.
-- retention_grace_until the class-derived boundary. The SECOND reference scan
--                       may only proceed once now() >= this value. Storing the
--                       boundary (not just the mark) means the grace is a
--                       property of the ROW, so a policy change cannot
--                       retroactively shorten an in-flight grace period and
--                       collect something early.
ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS retention_marked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retention_grace_until TIMESTAMPTZ;

-- The boundary only means anything relative to a mark. Rejecting a grace
-- without a mark keeps "unmarked" a single unambiguous state rather than two
-- that readers must both handle.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_grace_requires_mark
    CHECK (retention_grace_until IS NULL OR retention_marked_at IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ------------------------------------------------------------
-- Supersession clock
-- ------------------------------------------------------------
-- When a pointer version was retired. The superseded candidacy gate needs an
-- age, and `updated_at` cannot supply it: retention's own mark/unmark writes
-- touch `updated_at`, so a row that briefly regained a reference would have
-- its candidacy clock reset by the very lane evaluating it — waiting a second
-- full age window on top of a fresh grace window. A dedicated column is
-- written once, at supersession, and never by the retention lane.
--
-- Backfilled from updated_at for rows already superseded (their retirement is
-- the last thing that touched them, and 2026-08-24's own retirement UPDATE set
-- it). NULL for everything else: only a superseded row has a retirement time.
ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

UPDATE artifact_registry
SET superseded_at = updated_at
WHERE lifecycle_state = 'superseded' AND superseded_at IS NULL;

-- ------------------------------------------------------------
-- Explicit retention class
-- ------------------------------------------------------------
-- Class policy was implicit in THREE unsynchronized TS copies (the
-- RETENTION_ARTIFACT_CLASS_DAYS map, an inline CASE in the candidate SELECT,
-- and computeRetentionUntil, which does not know about
-- redacted_failure_excerpt at all). Superseded pointers need a class that says
-- WHY they are collectable, and inferring it from artifact_type would conflate
-- "aged out" with "replaced". A CHECK-constrained column makes the policy
-- explicit and fails closed on an unknown class instead of silently taking a
-- default retention window.
ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS retention_class TEXT;

DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_retention_class
    CHECK (retention_class IS NULL OR retention_class IN (
      -- Aged past its retention window (the existing generated->expired path).
      'expired_intermediate',
      -- Replaced by a newer version of the same canonical pointer.
      'superseded_pointer'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ------------------------------------------------------------
-- Bounded payload tombstone
-- ------------------------------------------------------------
-- Recorded by the janitor AFTER the bytes are gone. The registry row, its
-- digest, and its lineage stay durable; these columns only state that the
-- payload was collected and why. payload_deleted_reason is CHECK-bounded to
-- stable codes so no driver message, path, or secret can land here.
ALTER TABLE artifact_registry
  ADD COLUMN IF NOT EXISTS payload_deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payload_deleted_reason TEXT;

DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_payload_deleted_reason
    CHECK (payload_deleted_reason IS NULL OR payload_deleted_reason IN (
      'retention_payload_janitor',
      'already_absent'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A reason without a timestamp (or vice versa) would be a half-written
-- tombstone; keep the pair atomic so readers can test either one.
DO $$ BEGIN
  ALTER TABLE artifact_registry
    ADD CONSTRAINT chk_artifact_registry_tombstone_paired
    CHECK ((payload_deleted_at IS NULL) = (payload_deleted_reason IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ------------------------------------------------------------
-- Indexes
-- ------------------------------------------------------------
-- Second-scan candidate lookup: marked, past grace, not yet tombstoned.
CREATE INDEX IF NOT EXISTS idx_artifact_registry_retention_grace
  ON artifact_registry (retention_grace_until)
  WHERE retention_marked_at IS NOT NULL AND payload_deleted_at IS NULL;

-- First-scan candidate lookup for the superseded-pointer class, which the
-- existing (lifecycle_state, retention_until) index does not cover because it
-- is partial on lifecycle_state = 'generated'.
CREATE INDEX IF NOT EXISTS idx_artifact_registry_superseded_unmarked
  ON artifact_registry (project_slug, updated_at)
  WHERE lifecycle_state = 'superseded' AND retention_marked_at IS NULL;
