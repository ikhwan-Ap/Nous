-- Coordinator authority remains on the active orchestration submission row.
-- Lease epochs increase only when a free or expired lease is acquired.

ALTER TABLE orchestration_submissions
  ADD COLUMN IF NOT EXISTS lease_holder_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
