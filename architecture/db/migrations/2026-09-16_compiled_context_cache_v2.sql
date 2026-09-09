-- Forward-only cache successor. The frozen v1 table and its reapply laws stay
-- intact; v1 rows are never promoted to v2 by inventing missing identity.
-- Owner: task-context cache. Disposable metadata-only compiled projections;
-- no lifecycle references or authority. Retention may delete these rows only.
DO $$
DECLARE
  expected JSONB;
  actual JSONB;
BEGIN
  CREATE TEMP TABLE cache_v2_reference (
    cache_key CHAR(64) NOT NULL PRIMARY KEY CHECK (cache_key ~ '^[a-f0-9]{64}$'),
    key_schema_version TEXT NOT NULL CHECK (key_schema_version = 'compiled-context-cache-key/v2'),
    project_id TEXT NOT NULL CHECK (project_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
    binding_generation INTEGER NOT NULL CHECK (binding_generation >= 0),
    purpose TEXT NOT NULL CHECK (purpose IN ('orientation','task','expansion')),
    scope_id TEXT NOT NULL CHECK (scope_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
    capsule_id TEXT NOT NULL CHECK (capsule_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
    dependency_digest CHAR(64) NOT NULL CONSTRAINT cache_v2_dependency_check CHECK (dependency_digest ~ '^[a-f0-9]{64}$'),
    capsule_generation INTEGER NOT NULL CHECK (capsule_generation >= 0),
    source_state_digest TEXT NOT NULL CHECK (source_state_digest ~ '^sha256:[a-f0-9]{64}$'),
    compiler_version TEXT NOT NULL CHECK (compiler_version ~ '^[A-Za-z0-9_.:/-]{1,64}$'),
    renderer_version TEXT NOT NULL CHECK (renderer_version ~ '^[A-Za-z0-9_.:/-]{1,64}$'),
    limits_profile TEXT NOT NULL CHECK (limits_profile ~ '^[A-Za-z0-9_.:/-]+$' AND length(limits_profile) BETWEEN 1 AND 256),
    manifest JSONB NOT NULL CHECK (jsonb_typeof(manifest) = 'array' AND jsonb_array_length(manifest) BETWEEN 1 AND 384 AND octet_length(manifest::TEXT) <= 262144),
    manifest_entry_count INTEGER NOT NULL CHECK (manifest_entry_count = jsonb_array_length(manifest)),
    payload TEXT NOT NULL CHECK (octet_length(payload) BETWEEN 1 AND 262144),
    output_digest CHAR(64) NOT NULL CHECK (output_digest ~ '^[a-f0-9]{64}$'),
    output_bytes INTEGER NOT NULL CHECK (output_bytes = octet_length(payload)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0)
  );
  CREATE TABLE IF NOT EXISTS public.compiled_context_cache_v2_entries
    (LIKE pg_temp.cache_v2_reference INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES);

  -- Same-server normalized reference: types, nullability, defaults, generated
  -- columns and every CHECK/PK law must agree, not merely their object names.
  SELECT jsonb_agg(jsonb_build_array(a.attname, a.atttypid, a.atttypmod, a.attnotnull,
    a.attidentity, a.attgenerated, pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
    INTO expected FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid='pg_temp.cache_v2_reference'::REGCLASS AND a.attnum>0 AND NOT a.attisdropped;
  SELECT jsonb_agg(jsonb_build_array(a.attname, a.atttypid, a.atttypmod, a.attnotnull,
    a.attidentity, a.attgenerated, pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
    INTO actual FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid='public.compiled_context_cache_v2_entries'::REGCLASS AND a.attnum>0 AND NOT a.attisdropped;
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'cache_v2_incompatible_columns'; END IF;
  SELECT jsonb_agg(jsonb_build_array(contype, convalidated, condeferrable, pg_get_constraintdef(oid, false))
    ORDER BY contype, pg_get_constraintdef(oid, false)) INTO expected
    FROM pg_constraint WHERE conrelid='pg_temp.cache_v2_reference'::REGCLASS;
  SELECT jsonb_agg(jsonb_build_array(contype, convalidated, condeferrable, pg_get_constraintdef(oid, false))
    ORDER BY contype, pg_get_constraintdef(oid, false)) INTO actual
    FROM pg_constraint WHERE conrelid='public.compiled_context_cache_v2_entries'::REGCLASS;
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'cache_v2_incompatible_constraints'; END IF;
  DROP TABLE pg_temp.cache_v2_reference;

  CREATE INDEX IF NOT EXISTS cache_v2_project_age_idx
    ON public.compiled_context_cache_v2_entries(project_id, last_used_at, cache_key);
  IF NOT EXISTS (SELECT 1 FROM pg_index
    WHERE indexrelid='public.cache_v2_project_age_idx'::REGCLASS
      AND indrelid='public.compiled_context_cache_v2_entries'::REGCLASS AND indisvalid AND indisready
      AND pg_get_indexdef(indexrelid)='CREATE INDEX cache_v2_project_age_idx ON public.compiled_context_cache_v2_entries USING btree (project_id, last_used_at, cache_key)') THEN
    RAISE EXCEPTION 'cache_v2_incompatible_retention_index';
  END IF;
END $$;
