-- Task-scoped successor to the project-only mandatory ledger. Legacy tables
-- remain unscoped provenance; no old event is assigned a task by inference.
CREATE TABLE IF NOT EXISTS public.task_mandatory_context_events (
  event_sequence BIGSERIAL PRIMARY KEY,
  project_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  task_id TEXT NOT NULL,
  context_kind TEXT NOT NULL CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition')),
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 100000),
  digest CHAR(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  digest_schema_version TEXT NOT NULL CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
  availability TEXT NOT NULL CHECK (availability IN ('current','stale','unavailable')),
  source_provenance TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, idempotency_key),
  UNIQUE (event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id),
  FOREIGN KEY (project_id, plan_id, run_id, generation, task_id)
    REFERENCES public.orchestration_executions (project_id, plan_id, run_id, generation, task_id)
);

CREATE TABLE IF NOT EXISTS public.task_mandatory_context_heads (
  project_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  task_id TEXT NOT NULL,
  context_kind TEXT NOT NULL CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition')),
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 100000),
  digest CHAR(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  digest_schema_version TEXT NOT NULL CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
  availability TEXT NOT NULL CHECK (availability IN ('current','stale','unavailable')),
  source_provenance TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  event_sequence BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, plan_id, run_id, generation, task_id, context_kind, record_id),
  FOREIGN KEY (event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id)
    REFERENCES public.task_mandatory_context_events
      (event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_mandatory_current_active_task
  ON public.task_mandatory_context_heads(project_id, plan_id, run_id, generation, task_id)
  WHERE context_kind = 'active_task' AND availability = 'current';
CREATE INDEX IF NOT EXISTS idx_task_mandatory_event_scope
  ON public.task_mandatory_context_events(project_id, plan_id, run_id, generation, task_id, event_sequence);

-- Fail closed on incompatible adopted tables, including additional raw sinks.
DO $$
DECLARE
  actual TEXT[];
  base_columns CONSTANT TEXT[] := ARRAY['project_id','plan_id','run_id','generation','task_id',
    'context_kind','record_id','version','digest','digest_schema_version','availability',
    'source_provenance','source_event_id','idempotency_key','occurred_at','received_at'];
BEGIN
  SELECT array_agg(attname::TEXT ORDER BY attnum) INTO actual FROM pg_attribute
    WHERE attrelid = 'public.task_mandatory_context_events'::regclass AND attnum > 0 AND NOT attisdropped;
  IF actual IS DISTINCT FROM ARRAY['event_sequence'] || base_columns || ARRAY['created_at'] THEN
    RAISE EXCEPTION 'incompatible task mandatory events shape';
  END IF;
  SELECT array_agg(attname::TEXT ORDER BY attnum) INTO actual FROM pg_attribute
    WHERE attrelid = 'public.task_mandatory_context_heads'::regclass AND attnum > 0 AND NOT attisdropped;
  IF actual IS DISTINCT FROM base_columns || ARRAY['event_sequence','updated_at'] THEN
    RAISE EXCEPTION 'incompatible task mandatory heads shape';
  END IF;
END $$;

-- Compare PostgreSQL-normalized laws, not just names. A namesake missing a
-- CHECK, scoped key or lineage fence must not be adopted on reapplication.
DO $$
DECLARE
  target REGCLASS;
  expected RECORD;
  observed TEXT;
BEGIN
  CREATE TEMP TABLE task_floor_reference (
    generation INTEGER NOT NULL CHECK (generation > 0),
    version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 100000),
    digest CHAR(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
    digest_schema_version TEXT NOT NULL CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
    availability TEXT NOT NULL CHECK (availability IN ('current','stale','unavailable')),
    context_kind TEXT NOT NULL CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition'))
  );
  FOREACH target IN ARRAY ARRAY['public.task_mandatory_context_events'::REGCLASS, 'public.task_mandatory_context_heads'::REGCLASS] LOOP
    FOR expected IN SELECT pg_get_constraintdef(oid, false) AS definition
      FROM pg_constraint WHERE conrelid = 'pg_temp.task_floor_reference'::REGCLASS AND contype = 'c'
    LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = target AND contype = 'c'
        AND convalidated AND pg_get_constraintdef(oid, false) = expected.definition) THEN
        RAISE EXCEPTION 'incompatible task mandatory constraint: % %', target, expected.definition;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = target AND attnum > 0 AND NOT attisdropped
      AND (NOT attnotnull OR attidentity <> '' OR attgenerated <> '' OR
        format_type(atttypid, atttypmod) <> CASE
          WHEN attname IN ('version','generation') THEN 'integer'
          WHEN attname = 'digest' THEN 'character(64)'
          WHEN attname = 'event_sequence' THEN 'bigint'
          WHEN attname IN ('occurred_at','received_at','created_at','updated_at') THEN 'timestamp with time zone'
          ELSE 'text' END)) THEN
      RAISE EXCEPTION 'incompatible task mandatory column type or nullability: %', target;
    END IF;
  END LOOP;
  DROP TABLE pg_temp.task_floor_reference;

  FOR expected IN SELECT * FROM (VALUES
    ('public.task_mandatory_context_events'::REGCLASS, 'p', 'PRIMARY KEY (event_sequence)'),
    ('public.task_mandatory_context_events'::REGCLASS, 'u', 'UNIQUE (project_id, idempotency_key)'),
    ('public.task_mandatory_context_events'::REGCLASS, 'u', 'UNIQUE (event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id)'),
    ('public.task_mandatory_context_events'::REGCLASS, 'f', 'FOREIGN KEY (project_id, plan_id, run_id, generation, task_id) REFERENCES orchestration_executions(project_id, plan_id, run_id, generation, task_id)'),
    ('public.task_mandatory_context_heads'::REGCLASS, 'p', 'PRIMARY KEY (project_id, plan_id, run_id, generation, task_id, context_kind, record_id)'),
    ('public.task_mandatory_context_heads'::REGCLASS, 'f', 'FOREIGN KEY (event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id) REFERENCES task_mandatory_context_events(event_sequence, project_id, plan_id, run_id, generation, task_id, context_kind, record_id)')
  ) AS laws(rel, kind, definition) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = expected.rel AND contype::TEXT = expected.kind
      AND convalidated AND NOT condeferrable AND pg_get_constraintdef(oid, false) = expected.definition) THEN
      RAISE EXCEPTION 'incompatible task mandatory key or lineage: %', expected.rel;
    END IF;
  END LOOP;
  SELECT pg_get_indexdef(i.indexrelid) INTO observed FROM pg_index i
    WHERE i.indexrelid = 'public.uq_task_mandatory_current_active_task'::REGCLASS
      AND i.indrelid = 'public.task_mandatory_context_heads'::REGCLASS AND i.indisunique AND i.indisvalid;
  IF observed IS DISTINCT FROM 'CREATE UNIQUE INDEX uq_task_mandatory_current_active_task ON public.task_mandatory_context_heads USING btree (project_id, plan_id, run_id, generation, task_id) WHERE ((context_kind = ''active_task''::text) AND (availability = ''current''::text))' THEN
    RAISE EXCEPTION 'incompatible task mandatory active-task index';
  END IF;
END $$;
