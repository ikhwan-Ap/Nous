-- K3 candidate classification and attention receipts.
--
-- Forward-only. A K2 result is first admitted as an unpublished immutable K3
-- version. This companion row preserves the bounded classification, dependency
-- identities, and producer-raised attention that led to that version. It is not
-- publication, review, approval, or authority.
--
-- No raw sink: every value is an identity, closed enum, bounded identity array,
-- boolean fixed false, or timestamp. Statement text remains solely in the
-- bounded knowledge_record_versions surface.

CREATE OR REPLACE FUNCTION knowledge_bounded_identity_array_valid(input_values TEXT[])
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  value TEXT;
  seen TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF cardinality(input_values) > 32 THEN RETURN false; END IF;
  FOREACH value IN ARRAY input_values LOOP
    IF value IS NULL
       OR value !~ '^[A-Za-z0-9_.:-]{1,160}$'
       OR value = ANY(seen) THEN
      RETURN false;
    END IF;
    seen := array_append(seen, value);
  END LOOP;
  RETURN true;
END;
$$;

CREATE TABLE IF NOT EXISTS knowledge_candidate_receipts (
  project_id UUID NOT NULL REFERENCES projects(id),
  job_id TEXT NOT NULL CHECK (job_id ~ '^job_[0-9a-f]{32}$'),
  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  proposal_id TEXT NOT NULL CHECK (proposal_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  knowledge_id TEXT NOT NULL CHECK (knowledge_id ~ '^know_[0-9a-f]{32}$'),
  version_no INTEGER NOT NULL CHECK (version_no BETWEEN 1 AND 10000),
  capsule_id TEXT NOT NULL CHECK (capsule_id ~ '^kcap_[0-9a-f]{32}$'),
  classification TEXT NOT NULL CHECK (classification IN (
    'exact_duplicate', 'new_concept', 'alias_candidate',
    'related_distinct', 'conflict_or_ambiguous'
  )),
  requires_review BOOLEAN NOT NULL,
  review_kind TEXT CHECK (review_kind IS NULL OR review_kind IN (
    'discussion_required', 'review_required', 'approval_requested'
  )),
  review_reason TEXT CHECK (review_reason IS NULL OR review_reason IN (
    'ambiguous_meaning', 'conflicting_evidence', 'insufficient_context',
    'normative_choice', 'high_impact'
  )),
  dependencies TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  governing_decision_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  authority_granted BOOLEAN NOT NULL DEFAULT false CHECK (authority_granted = false),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  PRIMARY KEY (project_id, job_id, operation_id, proposal_id),
  CONSTRAINT fk_knowledge_candidate_receipts_version
    FOREIGN KEY (knowledge_id, version_no)
    REFERENCES knowledge_record_versions (knowledge_id, version_no),
  CONSTRAINT fk_knowledge_candidate_receipts_capsule
    FOREIGN KEY (project_id, job_id, operation_id)
    REFERENCES knowledge_capsule_identity (project_id, job_id, operation_id),
  CONSTRAINT chk_knowledge_candidate_receipts_attention_pair
    CHECK ((review_kind IS NULL) = (review_reason IS NULL)),
  CONSTRAINT chk_knowledge_candidate_receipts_dependencies
    CHECK (knowledge_bounded_identity_array_valid(dependencies)),
  CONSTRAINT chk_knowledge_candidate_receipts_decisions
    CHECK (knowledge_bounded_identity_array_valid(governing_decision_ids))
);

CREATE INDEX IF NOT EXISTS idx_knowledge_candidate_receipts_attention
  ON knowledge_candidate_receipts (project_id, requires_review, recorded_at)
  WHERE requires_review = true;

CREATE OR REPLACE FUNCTION knowledge_candidate_receipts_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'knowledge_candidate_receipt_immutable'
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_candidate_receipts_immutable
  ON knowledge_candidate_receipts;
CREATE TRIGGER trg_knowledge_candidate_receipts_immutable
  BEFORE UPDATE OR DELETE ON knowledge_candidate_receipts
  FOR EACH ROW EXECUTE FUNCTION knowledge_candidate_receipts_immutable();
