-- Forward-only and idempotent, like every other migration here: there is no
-- applied-migrations table, so this file must be safe to reapply.
--
-- Creation and the legacy supersede are guarded TOGETHER by first install.
-- The supersede is a one-time rollout step, not a recurring rule: this
-- migration creates no identity rows, so a submission left active from BEFORE
-- it would dedupe against zero identity rows and conflict forever. Superseding
-- is the fail-closed choice -- adopting those runs would mean inventing
-- execution IDs, which is never allowed. Running the supersede on a REAPPLY
-- would instead kill healthy post-migration runs, so it must never execute
-- outside first install.
DO $$
BEGIN
  IF to_regclass('public.orchestration_executions') IS NOT NULL THEN
    RETURN;
  END IF;

  CREATE TABLE orchestration_executions (
    project_id TEXT NOT NULL,
    plan_id VARCHAR(160) NOT NULL,
    run_id VARCHAR(160) NOT NULL,
    generation INTEGER NOT NULL CHECK (generation >= 1),
    task_id VARCHAR(160) NOT NULL,
    execution_id VARCHAR(160) NOT NULL,
    parent_execution_id VARCHAR(160),
    state VARCHAR(20) NOT NULL CHECK (state = 'dispatched'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (project_id, plan_id, run_id, generation, execution_id),
    UNIQUE (project_id, plan_id, run_id, generation, task_id),
    FOREIGN KEY (project_id, plan_id, run_id)
      REFERENCES orchestration_submissions (project_id, plan_id, run_id),
    FOREIGN KEY (project_id, plan_id, run_id, generation, parent_execution_id)
      REFERENCES orchestration_executions (
        project_id, plan_id, run_id, generation, execution_id
      ),
    CHECK (parent_execution_id IS NULL OR parent_execution_id <> execution_id)
  );

  UPDATE orchestration_submissions
     SET status = 'superseded', updated_at = NOW()
   WHERE status = 'active';
END $$;
