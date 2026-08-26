-- Forward-only repair for partial application of 2026-09-08_task_context_identity.sql.
--
-- That migration guarded its whole rollout on capsule_id alone and RETURNed, so
-- a database that received the first ADD COLUMN and nothing else keeps
-- capsule_id only: the other three columns, the admission CHECK, and the
-- required legacy supersede are skipped permanently, because every reapply hits
-- the same satisfied guard. This migration repairs each of those independently.
--
-- Every relation is schema-qualified. An unqualified name resolves through
-- search_path, so a namesake table in another schema could otherwise absorb
-- this repair while the real public table stays broken.

DO $$
DECLARE
  canonical_oid OID;
  canonical_expression TEXT;
  canonical_validated BOOLEAN;
  repair_expression TEXT;
  law_matches BOOLEAN;
  expected_columns CONSTANT TEXT[][] := ARRAY[
    ['capsule_id', 'varchar(160)'],
    ['capsule_digest', 'char(64)'],
    ['capsule_generation', 'integer'],
    ['dependency_digest', 'char(64)']
  ];
  actual_col_name TEXT;
  expected_type TEXT;
  actual_type TEXT;
  match_count INTEGER;
BEGIN
  -- The intended relation must exist in public before any DDL runs. Creating it
  -- is not this migration's job, and altering a namesake elsewhere would be
  -- worse than doing nothing.
  IF to_regclass('public.orchestration_executions') IS NULL THEN
    RAISE EXCEPTION 'task_context_check_missing_relation: public.orchestration_executions';
  END IF;
  IF to_regclass('public.orchestration_submissions') IS NULL THEN
    RAISE EXCEPTION 'task_context_check_missing_relation: public.orchestration_submissions';
  END IF;

  ALTER TABLE public.orchestration_executions
    ADD COLUMN IF NOT EXISTS capsule_id VARCHAR(160),
    ADD COLUMN IF NOT EXISTS capsule_digest CHAR(64),
    ADD COLUMN IF NOT EXISTS capsule_generation INTEGER,
    ADD COLUMN IF NOT EXISTS dependency_digest CHAR(64);

  -- Verify the exact shape of every column now present. ADD COLUMN IF NOT EXISTS
  -- is a no-op on an existing column of ANY type, and APPLIED_SCHEMA_MANIFEST
  -- only checks that the NAME exists, so drift like capsule_id varchar(40) or
  -- capsule_generation bigint passes every other guard and surfaces only as a
  -- runtime write failure. The CHECK cannot repair it either: length(capsule_id)
  -- BETWEEN 1 AND 160 is trivially satisfied by a varchar(40) column that simply
  -- cannot hold a 160-character id.
  --
  -- An incompatible column may already be populated. Rewriting it or guessing a
  -- cast could destroy attested identity, so fail closed with a stable error and
  -- leave triage to a human.
  FOR i IN 1..array_length(expected_columns, 1) LOOP
    actual_col_name := expected_columns[i][1];
    expected_type := expected_columns[i][2];

    SELECT count(*) INTO match_count
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'orchestration_executions'
       AND column_name = actual_col_name;

    -- Exactly one row is the only correct answer after the ADD above: zero means
    -- the column silently failed to appear, more than one means the catalog
    -- query is not identifying the relation this migration intends to repair.
    IF match_count <> 1 THEN
      RAISE EXCEPTION 'task_context_check_column_lookup_ambiguous: % resolved % rows in public.orchestration_executions',
        actual_col_name, match_count;
    END IF;

    SELECT CASE
      WHEN data_type = 'character varying' THEN 'varchar(' || COALESCE(character_maximum_length::text, '') || ')'
      WHEN data_type = 'character' THEN 'char(' || COALESCE(character_maximum_length::text, '') || ')'
      ELSE data_type
    END INTO actual_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orchestration_executions'
      AND column_name = actual_col_name;

    IF actual_type IS DISTINCT FROM expected_type THEN
      RAISE EXCEPTION 'task_context_check_column_type_mismatch: % has type % but expected %',
        actual_col_name, actual_type, expected_type;
    END IF;
  END LOOP;

  -- Temporary exact law protects forward writes while this migration decides
  -- whether canonical law is already complete. NOT VALID is deliberate: it
  -- enforces every subsequent INSERT and UPDATE while skipping the back-scan,
  -- so pre-context execution rows survive without invented capsule identity.
  ALTER TABLE public.orchestration_executions
    DROP CONSTRAINT IF EXISTS orchestration_executions_task_context_repair_check;
  ALTER TABLE public.orchestration_executions
    ADD CONSTRAINT orchestration_executions_task_context_repair_check
      CHECK (
        capsule_id IS NOT NULL
        AND length(capsule_id) BETWEEN 1 AND 160
        AND capsule_digest IS NOT NULL
        AND capsule_digest ~ '^[a-f0-9]{64}$'
        AND capsule_generation IS NOT NULL
        AND capsule_generation >= 1
        AND dependency_digest IS NOT NULL
        AND dependency_digest ~ '^[a-f0-9]{64}$'
      ) NOT VALID;

  -- ONE semantic witness decides law identity: pg_get_expr deparses the stored
  -- expression alone. The alternatives are actively wrong here. conbin::text
  -- embeds parse locations on PG16, so byte equality depends on where the CHECK
  -- sat in its source file. pg_get_constraintdef appends the NOT VALID marker,
  -- so an exact law that has since been VALIDATEd would compare as different.
  -- Either would make this migration destroy and replace identical law, and the
  -- validated case would be a silent weakening.
  SELECT pg_get_expr(conbin, conrelid)
    INTO repair_expression
    FROM pg_constraint
   WHERE conrelid = 'public.orchestration_executions'::regclass
     AND conname = 'orchestration_executions_task_context_repair_check';

  SELECT oid, pg_get_expr(conbin, conrelid), convalidated
    INTO canonical_oid, canonical_expression, canonical_validated
    FROM pg_constraint
   WHERE conrelid = 'public.orchestration_executions'::regclass
     AND conname = 'orchestration_executions_task_context_check';

  law_matches := canonical_oid IS NOT NULL
    AND canonical_expression IS NOT DISTINCT FROM repair_expression;

  IF canonical_oid IS NOT NULL AND canonical_validated AND NOT law_matches THEN
    -- A VALIDATED constraint under this name is law some other change installed
    -- and every existing row already satisfies. Replacing it with a NOT VALID
    -- fence would weaken the schema, so stop instead of guessing.
    ALTER TABLE public.orchestration_executions
      DROP CONSTRAINT orchestration_executions_task_context_repair_check;
    RAISE EXCEPTION 'task_context_check_unexpected_validated_law';
  END IF;

  IF law_matches THEN
    -- Same law. Preserve whatever validation state it already carries — a
    -- VALIDATED constraint is strictly stronger and must survive untouched —
    -- and drop the temporary duplicate.
    ALTER TABLE public.orchestration_executions
      DROP CONSTRAINT orchestration_executions_task_context_repair_check;
    RETURN;
  END IF;

  -- Missing or different law means the rollout never completed here. Active work
  -- was admitted without a trustworthy task-context fence and cannot be adopted:
  -- its real capsule identity was never reported, and inventing one would be
  -- indistinguishable from an attested digest.
  UPDATE public.orchestration_submissions
     SET status = 'superseded', updated_at = NOW()
   WHERE status = 'active';

  ALTER TABLE public.orchestration_executions
    DROP CONSTRAINT IF EXISTS orchestration_executions_task_context_check;
  ALTER TABLE public.orchestration_executions
    RENAME CONSTRAINT orchestration_executions_task_context_repair_check
    TO orchestration_executions_task_context_check;
END $$;
