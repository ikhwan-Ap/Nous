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
-- 2. No schema change is needed for commit-visibility safety.
--
-- nous_events.id is BIGSERIAL, and nextval() is evaluated during INSERT —
-- before the inserting transaction is assigned an xid and long before it
-- commits. Id allocation order is therefore INDEPENDENT of commit order: a
-- writer can take id 10, stall, and commit after another writer takes id 11
-- and commits. A worker reading "everything above the cursor" sees 11 and
-- not 10.
--
-- The permanent-loss case is a predecessor that is merely uncommitted being
-- mistaken for one that is absent. The worker handles this WITHOUT new
-- state: `unknown_predecessor` is treated as transient, so the batch stops
-- before that event and the cursor is left BELOW it. A later run reselects
-- it together with the now-committed lower id, in ledger order, and
-- converges. Deterministic verdicts (cycles, conflicts, malformed payloads)
-- stay poison and are dead-lettered above.
--
-- See decision-invalidation-worker.ts for the residual ceiling this
-- deliberately does not cover.
-- ------------------------------------------------------------
