-- Forward-only, reapply-safe task-context identity fence.
--
-- Existing active submissions predate host-supplied capsule identity and cannot
-- be adopted without inventing it, so first application supersedes them.
--
-- Their orchestration_executions rows, however, must SURVIVE. A plain NOT NULL
-- column cannot express that: it would either fail the rollout on any database
-- that already admitted work, or force this migration to fabricate identity for
-- rows whose real capsule the host never reported. Neither is acceptable — a
-- fabricated digest would be indistinguishable from an attested one.
--
-- So the columns are nullable and the fence is a NOT VALID CHECK constraint.
-- PostgreSQL enforces a NOT VALID constraint on every subsequent INSERT and
-- UPDATE while skipping the back-scan over existing rows, which is exactly the
-- required semantics: no new execution row can be written without complete,
-- well-formed capsule identity, and no legacy row is touched or invented. The
-- constraint is deliberately never VALIDATEd — validating it would fail against
-- the very legacy rows it exists to leave alone.
--
-- Legacy rows are unreachable as current work regardless: their submission is
-- superseded above, and validateStoredExecutionIdentity rejects null identity,
-- so the control seam reports them unknown rather than admitted.
--
-- Stores bounded identity only: two identifiers, two sha256 digests, and a
-- generation counter. No capsule body, prompt, transcript, path, command,
-- model, provider, or output has a column here.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'orchestration_executions'
       AND column_name = 'capsule_id'
  ) THEN
    RETURN;
  END IF;

  UPDATE orchestration_submissions
     SET status = 'superseded', updated_at = NOW()
   WHERE status = 'active';

  ALTER TABLE orchestration_executions
    ADD COLUMN capsule_id VARCHAR(160),
    ADD COLUMN capsule_digest CHAR(64),
    ADD COLUMN capsule_generation INTEGER,
    ADD COLUMN dependency_digest CHAR(64);

  ALTER TABLE orchestration_executions
    ADD CONSTRAINT orchestration_executions_task_context_check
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
END $$;
