-- ============================================================
-- Task 410: restart-safe halt-age escalation for the decision
-- invalidation worker's transient unknown_predecessor halt.
--
-- Forward-only. Does NOT alter 2026-08-14_decision_invalidation.sql,
-- 2026-08-26_decision_invalidation_dead_letters.sql, or
-- 2026-08-28_ledger_worker_watermarks.sql, all already applied and immutable.
-- ============================================================
--
-- A supersession whose predecessor is genuinely absent (bad reference, or a
-- producer that crashed after allocating an id) is TRANSIENT the first time it
-- is seen: BIGSERIAL ids are allocated before commit, so a predecessor may
-- merely be in flight. The settled xid8 watermark already proves absence is
-- stable BELOW it, but a settled-yet-absent predecessor still halts the lane —
-- the cursor stops below the event and never advances. Before Task 410 that
-- stall was indefinite (the ponytail ceiling in the worker header).
--
-- This adds a bounded, restart-safe escalation. The halt is remembered on the
-- worker-owned cursor row (per-project, the one place the lane's position
-- lives), so it survives worker restarts:
--
--   halted_event_id      the first event id the lane is currently halted on.
--                        NULL when the lane is not halted.
--   halted_first_seen_at DB now() at the transaction that FIRST recorded this
--                        halt. Authoritative clock: never a caller wall clock,
--                        so age is measured against the database's own time.
--   halted_attempts      count of worker runs that halted on this same event.
--
-- Once EITHER a bounded age (now() - halted_first_seen_at) OR a bounded attempt
-- count is reached, the worker atomically dead-letters the halted event with
-- the bounded terminal reason `unknown_predecessor_halt_expired` and advances
-- the cursor past it, in the SAME transaction as the existing poison-event
-- quarantine path. The halt columns clear when the predecessor becomes visible
-- and the lane advances, or when the terminal quarantine advances past it.
--
-- Metadata only: an id, a timestamp, and a small counter. No raw payload,
-- driver text, or decision ids are stored here.
-- ------------------------------------------------------------

ALTER TABLE decision_invalidation_cursor
  ADD COLUMN IF NOT EXISTS halted_event_id BIGINT,
  ADD COLUMN IF NOT EXISTS halted_first_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS halted_attempts INTEGER NOT NULL DEFAULT 0;
