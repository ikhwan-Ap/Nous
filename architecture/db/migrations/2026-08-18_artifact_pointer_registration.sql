-- Generic lifecycle artifact pointers are not executor/advisor jobs.
ALTER TABLE artifact_registry
  DROP CONSTRAINT IF EXISTS chk_artifact_registry_job_type;

ALTER TABLE artifact_registry
  ADD CONSTRAINT chk_artifact_registry_job_type
  CHECK (job_type IN ('executor_jobs', 'advisor_jobs', 'lifecycle'));
