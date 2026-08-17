-- ============================================================
-- Milestone projection worker (continuity memory).
--
-- Consumes durable lifecycle events from the immutable
-- hermes_events ledger and stores BOUNDED continuity memory
-- ONLY when projected lifecycle state changes meaningfully
-- (started | blocked | resumed | completed | decision ratified
--  | evidence verified | session ended with progress).
-- NEVER on reads, polls, grep, routine tool calls, or unchanged
-- status.
--
-- Reuse, not new infrastructure:
--   * Milestone rows are written to the EXISTING memory_records
--     table (same idempotency_key unique index that memory_retain
--     uses). No new memory table.
--   * The worker-owned per-project cursor below mirrors the
--     decision_invalidation_cursor pattern exactly. It is the
--     only position; hermes_events.consumed_at is NEVER touched.
--
-- Idempotency:
--   * milestone idempotency_key = milestone:<project_id>:<event_id>:<transition_kind>
--     — stable across replays (derived from event identity, NEVER timestamps).
--   * INSERT ... ON CONFLICT (idempotency_key) DO NOTHING → replays inert.
--
-- This FILE is not applied-state proof. Its existence only documents the
-- forward-only schema; the worker degrades safely if the cursor is absent
-- (treats last_event_id as 0).
-- ============================================================

CREATE TABLE IF NOT EXISTS milestone_projection_cursor (
  project_id TEXT PRIMARY KEY,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
