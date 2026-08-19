-- Add project_id FK to an existing browser_tasks table for project-scoped isolation.
-- Fresh installs create this code-owned table with project_id already present; in
-- that case this migration safely does nothing.

DO $$
BEGIN
  IF to_regclass('public.browser_tasks') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'browser_tasks'
         AND column_name = 'project_id'
     ) THEN
    ALTER TABLE browser_tasks
      ADD COLUMN project_id UUID REFERENCES projects(id);
    CREATE INDEX IF NOT EXISTS idx_browser_tasks_project_id ON browser_tasks (project_id);
  END IF;
END $$;
