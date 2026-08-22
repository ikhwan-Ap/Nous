-- Lifecycle artifact pointers emit history events too.
--
-- 2026-08-18_artifact_pointer_registration.sql widened job_type to include
-- 'lifecycle' on artifact_registry but left artifact_events at the original
-- two values. Registering a lifecycle pointer therefore succeeded while its
-- retention/janitor history INSERT violated chk_artifact_events_job_type and
-- aborted the enclosing worker transaction. Bring the child table's domain
-- back in line with its parent.
ALTER TABLE artifact_events
  DROP CONSTRAINT IF EXISTS chk_artifact_events_job_type;

ALTER TABLE artifact_events
  ADD CONSTRAINT chk_artifact_events_job_type
  CHECK (job_type IN ('executor_jobs', 'advisor_jobs', 'lifecycle'));
