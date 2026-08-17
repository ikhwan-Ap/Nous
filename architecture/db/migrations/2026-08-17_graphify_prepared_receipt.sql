-- ============================================================
-- Graphify G2 prepared-receipt columns (forward-only).
-- Adds durable prepare handoff authority only:
--   prepared_fingerprint CHAR(64)
--   prepared_digest      CHAR(64)
-- No extra receipt columns or timestamps. Never applied by app code.
-- ============================================================

ALTER TABLE graphify_build_state
  ADD COLUMN IF NOT EXISTS prepared_fingerprint CHAR(64),
  ADD COLUMN IF NOT EXISTS prepared_digest CHAR(64);
