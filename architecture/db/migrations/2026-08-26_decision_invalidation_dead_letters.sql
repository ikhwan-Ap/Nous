-- ============================================================
-- E5: dead-letter quarantine for the decision invalidation worker.
--
-- Forward-only. Does NOT alter 2026-08-14_decision_invalidation.sql,
-- which is already applied and immutable.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Dead-letter quarantine.
--
-- A poison ratified-decision event (malformed payload, dependency cycle,
-- or other fail-closed reason) previously aborted the whole batch, so the
-- worker-owned cursor never advanced and every later valid decision in
-- that project stalled forever. The worker now quarantines the poison
-- event here and advances the cursor past it.
--
-- Bounded by construction:
--   * `reason` is a stable typed category code from quarantineReason() —
--     never raw payload, driver text, decision ids, or cycle paths.
--   * one row per (project_id, event_id); inserted ON CONFLICT DO NOTHING
--     so replay after a pre-commit crash is inert.
--   * the dead-letter insert and the cursor advance share one transaction.
--
-- event_id is BIGINT to match nous_events.id. No foreign key: a poison row
-- must stay auditable even if its source event is later aged out.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters (
  project_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, event_id)
);

-- Recall is project-scoped, ordered by event_id, and hard-capped by LIMIT.
-- This index keeps the bounded read from degrading into a project-wide scan.
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_dead_letters_project
  ON decision_invalidation_dead_letters (project_id, event_id);

-- ------------------------------------------------------------
-- 2. Commit-visibility watermark on the worker-owned cursor.
--
-- nous_events.id is BIGSERIAL, and nextval() is evaluated during INSERT —
-- before the inserting transaction is assigned an xid and long before it
-- commits. Id allocation order is therefore INDEPENDENT of commit order: a
-- writer can take id 10, stall, and commit after another writer takes id 11
-- and commits. A worker reading "everything above the cursor" sees 11 and
-- not 10, advances the cursor to 11, and when 10 finally commits it sits
-- below the cursor and is excluded from the authority graph FOREVER —
-- silently, with no error and no dead letter.
--
-- This is not limited to supersession chains. An event that nothing in the
-- batch references cannot be noticed as missing by any consistency check,
-- so per-event reasoning cannot close the gap; only a watermark can.
--
-- The worker maintains that watermark unilaterally, requiring no
-- cooperation from any event producer:
--
--   watermark_event_id      the highest event id VISIBLE when the watermark
--                           was observed. The worker never consumes past it.
--   watermark_snapshot_xmax pg_snapshot_xmax(pg_current_snapshot()) at that
--                           same instant: the first xid not yet assigned.
--
-- The watermark is SETTLED once pg_snapshot_xmin(pg_current_snapshot()) has
-- reached watermark_snapshot_xmax, which proves every transaction that was
-- in flight at observation time has ended. Any row still invisible then
-- belonged to one of those transactions, so no id at or below
-- watermark_event_id can subsequently appear. Absence below a settled
-- watermark is therefore stable — exactly the precondition that makes
-- consuming the range safe.
--
-- An unsettled watermark is never re-observed: on a busy stream that would
-- reset the settle clock on every run and starve the lane. A fresh
-- watermark is observed only once consumption has drained the current one.
-- All three columns are written in the same transaction as last_event_id.
--
-- NULL watermark_snapshot_xmax means "never observed" (first run).
--
-- xid8 (not xid): pg_snapshot_xmin/xmax return 64-bit values that do not
-- wrap, so a plain >= comparison stays correct for the lifetime of the
-- cluster. TEXT would compare lexicographically and BIGINT cannot hold the
-- full unsigned range; xid8 is the type these functions actually return.
-- ------------------------------------------------------------

ALTER TABLE decision_invalidation_cursor
  ADD COLUMN IF NOT EXISTS watermark_event_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watermark_snapshot_xmax xid8;
