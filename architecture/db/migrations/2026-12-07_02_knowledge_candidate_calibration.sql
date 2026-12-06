-- Migration 49: forward-only calibration and credential-source attribution
-- columns on knowledge_candidate_receipts (WP-10).
--
-- Keeps raw sinks, prompt/body text, model identifiers, and provider names
-- absent from durable schema while recording bounded probability triage and
-- closed active_source provenance.

ALTER TABLE public.knowledge_candidate_receipts
  ADD COLUMN IF NOT EXISTS p_calibrated DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS uncertainty DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS calibration_profile_id TEXT,
  ADD COLUMN IF NOT EXISTS choice_reason_code TEXT,
  ADD COLUMN IF NOT EXISTS active_source TEXT;

DO $$
BEGIN
  IF to_regclass('public.knowledge_candidate_receipts') IS NULL THEN
    RAISE EXCEPTION 'knowledge_candidate_receipts_missing_relation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.knowledge_candidate_receipts'::regclass
       AND conname = 'chk_knowledge_candidate_receipts_p_calibrated'
  ) THEN
    ALTER TABLE public.knowledge_candidate_receipts
      ADD CONSTRAINT chk_knowledge_candidate_receipts_p_calibrated
      CHECK (
        p_calibrated IS NULL
        OR (
          p_calibrated <> 'NaN'::double precision
          AND p_calibrated >= 0.0
          AND p_calibrated <= 1.0
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.knowledge_candidate_receipts'::regclass
       AND conname = 'chk_knowledge_candidate_receipts_uncertainty'
  ) THEN
    ALTER TABLE public.knowledge_candidate_receipts
      ADD CONSTRAINT chk_knowledge_candidate_receipts_uncertainty
      CHECK (
        uncertainty IS NULL
        OR (
          uncertainty <> 'NaN'::double precision
          AND uncertainty >= 0.0
          AND uncertainty <= 1.0
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.knowledge_candidate_receipts'::regclass
       AND conname = 'chk_knowledge_candidate_receipts_cal_profile_id'
  ) THEN
    ALTER TABLE public.knowledge_candidate_receipts
      ADD CONSTRAINT chk_knowledge_candidate_receipts_cal_profile_id
      CHECK (
        calibration_profile_id IS NULL
        OR calibration_profile_id ~ '^[A-Za-z0-9_.:-]{1,160}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.knowledge_candidate_receipts'::regclass
       AND conname = 'chk_knowledge_candidate_receipts_choice_reason'
  ) THEN
    ALTER TABLE public.knowledge_candidate_receipts
      ADD CONSTRAINT chk_knowledge_candidate_receipts_choice_reason
      CHECK (
        choice_reason_code IS NULL
        OR choice_reason_code ~ '^[A-Za-z0-9_.:-]{1,160}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.knowledge_candidate_receipts'::regclass
       AND conname = 'chk_knowledge_candidate_receipts_active_source'
  ) THEN
    ALTER TABLE public.knowledge_candidate_receipts
      ADD CONSTRAINT chk_knowledge_candidate_receipts_active_source
      CHECK (
        active_source IS NULL
        OR active_source IN ('env', 'keychain', 'cli_login', 'none')
      );
  END IF;
END $$;
