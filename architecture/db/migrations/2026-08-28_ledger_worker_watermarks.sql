-- ============================================================
-- Task 367: extend the settled commit-visibility watermark to the remaining
-- nous_events ledger workers.
--
-- Forward-only. Does NOT alter 2026-08-16_milestone_projection.sql or
-- 2026-08-14_lifecycle_operational_projection.sql, which are already applied
-- and immutable. 2026-08-26_decision_invalidation_dead_letters.sql already
-- added the identical pair to decision_invalidation_cursor; this file brings
-- the milestone and lifecycle projection lanes to the same barrier so the
-- three ledger workers share one definition of "safe to consume".
--
-- Why every id-cursor lane needs it, not just supersession chains:
--
--   nous_events.id is BIGSERIAL, and nextval() is evaluated during INSERT —
--   before the inserting transaction is assigned an xid and long before it
--   commits. Id allocation order is therefore INDEPENDENT of commit order: a
--   writer can take id 10, stall, and commit after another writer takes id 11
--   and commits. A worker reading "everything above the cursor" sees 11 and
--   not 10, advances the cursor to 11, and when 10 finally commits it sits
--   below the cursor and is excluded from the projection FOREVER — silently,
--   with no error and no dead letter.
--
--   The milestone lane loses a continuity milestone that way; the lifecycle
--   projection lane loses a plan/task/session transition, which is authority.
--   Neither is reachable by a consistency check: an event that nothing else
--   references cannot be noticed as missing, so per-event reasoning cannot
--   close the gap. Only a watermark can.
--
-- The columns, identical in meaning to the decision lane:
--
--   watermark_event_id      the highest event id VISIBLE when the watermark
--                           was observed. The worker never consumes past it.
--   watermark_snapshot_xmax pg_snapshot_xmax(pg_current_snapshot()) at that
--                           same instant: the first xid not yet assigned.
--
-- The watermark is SETTLED once pg_snapshot_xmin(pg_current_snapshot()) has
-- reached watermark_snapshot_xmax, proving every transaction that was in
-- flight at observation time has ended. Any row still invisible then belonged
-- to one of those transactions, so no id at or below watermark_event_id can
-- subsequently appear. Absence below a settled watermark is therefore stable —
-- exactly the precondition that makes consuming the range safe.
--
-- An unsettled watermark is never re-observed: on a busy stream that would
-- reset the settle clock on every run and starve the lane. A fresh watermark
-- is observed only once consumption has drained the current one. All columns
-- are written in the same transaction as the lane's position.
--
-- NULL watermark_snapshot_xmax means "never observed" (first run, or a cursor
-- row that predates these columns). Not settled, so no range is consumable
-- until the first observation — the lane bootstraps, it does not skip.
--
-- xid8 (not xid): pg_snapshot_xmin/xmax return 64-bit values that do not wrap,
-- so a plain >= comparison stays correct for the lifetime of the cluster. TEXT
-- would compare lexicographically and BIGINT cannot hold the full unsigned
-- range; xid8 is the type these functions actually return.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Milestone continuity lane (per-project cursor).
-- ------------------------------------------------------------

ALTER TABLE milestone_projection_cursor
  ADD COLUMN IF NOT EXISTS watermark_event_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watermark_snapshot_xmax xid8;

-- ------------------------------------------------------------
-- 2. Lifecycle projection lane.
--
-- This lane differs in shape: its position is per-project inside
-- lifecycle_projection_state, but its ledger read is CROSS-project (one batch
-- spanning every project, split by project_id afterwards). A per-project
-- watermark cannot bound a cross-project select, so the watermark for this
-- lane is a single row in its own table rather than a column per project.
--
-- The lane key is a constant ('lifecycle_projection'), enforced by primary
-- key, so there is exactly one watermark and concurrent workers — already
-- serialized by the same advisory lock — cannot fork it.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS lifecycle_projection_watermark (
  lane TEXT PRIMARY KEY,
  watermark_event_id BIGINT NOT NULL DEFAULT 0,
  watermark_snapshot_xmax xid8,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
