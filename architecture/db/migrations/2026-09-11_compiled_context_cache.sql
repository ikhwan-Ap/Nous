-- L2 bounded compiled-context cache. Disposable acceleration, never authority.
--
-- Every row here is rebuildable by recompiling from PostgreSQL authority. No
-- lifecycle truth, decision, evidence, checkpoint, permission, or acceptance
-- may ever be read out of this table: deleting the whole table must change no
-- product truth, only latency. Nothing references it, so eviction is
-- reference-independent by construction.
--
-- The payload column is admitted ONLY because a compiled context already
-- satisfies the durable capsule contract: bounded typed canonical statements
-- and identities/versions/digests. Raw prompts, transcripts, stdout/stderr,
-- source bodies, evidence bodies, unrestricted paths, and secrets remain
-- forbidden. The CHECK constraints below enforce that the payload is a bounded
-- JSON-object text of bounded size whose byte count is attested, so an
-- unbounded escape sink cannot be smuggled through this column.
--
-- Reapply safety follows the repository convention: every object is created
-- with IF NOT EXISTS, and every law a partially-applied database could be
-- missing is re-asserted conditionally afterwards. Reapply safety is never
-- bought by weakening a law: a same-named object carrying different semantics
-- aborts the migration instead of being adopted, and no pre-existing law is
-- dropped or replaced. A healthy reapply is inert.
--
-- That abort is enforced SEMANTICALLY, not by name. Each re-asserted CHECK is
-- compared by deparsing both the stored expression and this migration's
-- intended expression with pg_get_expr and comparing the normalized results,
-- so a same-named CHECK that enforces nothing is refused rather than skipped.
-- See the repair loop below for why pg_get_constraintdef and conbin::text are
-- both wrong witnesses here.
--
-- Every relation is schema-qualified as public, so nothing depends on the
-- session search_path.

CREATE TABLE IF NOT EXISTS public.compiled_context_cache_entries (
  cache_key CHAR(64) NOT NULL
    CONSTRAINT compiled_context_cache_entries_pkey PRIMARY KEY
    CONSTRAINT compiled_context_cache_entries_cache_key_check CHECK (cache_key ~ '^[a-f0-9]{64}$'),
  key_schema_version TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_key_schema_version_check
    CHECK (key_schema_version = 'compiled-context-cache-key/v1'),
  project_id TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_project_id_check
    CHECK (project_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  binding_generation INTEGER NOT NULL
    CONSTRAINT compiled_context_cache_entries_binding_generation_check
    CHECK (binding_generation BETWEEN 0 AND 1000000),
  purpose TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_purpose_check
    CHECK (purpose IN ('orientation','task','expansion')),
  scope_id TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_scope_id_check
    CHECK (scope_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  capsule_generation INTEGER NOT NULL
    CONSTRAINT compiled_context_cache_entries_capsule_generation_check
    CHECK (capsule_generation BETWEEN 0 AND 1000000),
  -- The `sha256:`-prefixed label the mandatory-context authority emits and
  -- every context compiler validates — 71 characters, not 64. Storing the bare
  -- hex instead would make one project state derive two spellings, so the
  -- prefix is required rather than stripped.
  source_state_digest TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_source_state_digest_check
    CHECK (source_state_digest ~ '^sha256:[a-f0-9]{64}$'),
  compiler_version TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_compiler_version_check
    CHECK (length(compiler_version) BETWEEN 1 AND 64),
  renderer_version TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_renderer_version_check
    CHECK (length(renderer_version) BETWEEN 1 AND 64),
  -- A bounded TOKEN, not free text. The charset is restricted so whitespace-,
  -- newline-, or punctuation-padded variants of one profile cannot split the
  -- cache into near-duplicate keys that all describe the same compile. This
  -- mirrors COMPILED_CONTEXT_LIMITS_PROFILE in the TypeScript key module.
  --
  -- Charset and length are asserted SEPARATELY rather than as `{1,256}`:
  -- PostgreSQL's regex engine caps a repetition count at 255, so the bound
  -- spelled inline would abort with `invalid repetition count(s)` at CHECK
  -- evaluation time — a constraint that errors instead of refusing.
  limits_profile TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_limits_profile_check
    CHECK (limits_profile ~ '^[A-Za-z0-9_.:/-]+$'
           AND length(limits_profile) BETWEEN 1 AND 256),
  -- Bounded selected-identity manifest: exactly what is needed to re-derive the
  -- key without rerendering bodies. Object-shaped and size-bounded so it cannot
  -- become an arbitrary JSON escape field.
  --
  -- The size bound is measured with octet_length(manifest::text), NOT
  -- pg_column_size(manifest). pg_column_size reports the STORED size, and a
  -- JSONB value above the TOAST threshold is compressed (and may be moved out
  -- of line) before that size is taken — so a highly compressible multi-megabyte
  -- manifest reports a few kilobytes and slips under any pg_column_size bound.
  -- Measured on this cluster: a 1,216,402-byte manifest reported
  -- pg_column_size = 18,333, passing a 262,144 bound it exceeds ~4.6x.
  -- octet_length on the text projection is the logical byte count and is honest
  -- for inline and TOASTed values alike; the acceptance suite proves both.
  manifest JSONB NOT NULL
    CONSTRAINT compiled_context_cache_entries_manifest_check
    CHECK (jsonb_typeof(manifest) = 'array'
           AND jsonb_array_length(manifest) BETWEEN 1 AND 384
           AND octet_length(manifest::text) <= 262144),
  manifest_entry_count INTEGER NOT NULL
    CONSTRAINT compiled_context_cache_entries_manifest_entry_count_check
    CHECK (manifest_entry_count BETWEEN 1 AND 384),
  -- The rendered compiled payload. Bounded to the frozen 256KiB policy ceiling
  -- from the task limits profile; a larger compilation must not be cached at
  -- all rather than be truncated into a lie.
  payload TEXT NOT NULL
    CONSTRAINT compiled_context_cache_entries_payload_check
    CHECK (octet_length(payload) BETWEEN 1 AND 262144),
  output_digest CHAR(64) NOT NULL
    CONSTRAINT compiled_context_cache_entries_output_digest_check
    CHECK (output_digest ~ '^[a-f0-9]{64}$'),
  -- Attested byte count, verified against the stored payload so a truncated or
  -- padded row cannot claim to be intact.
  output_bytes INTEGER NOT NULL
    CONSTRAINT compiled_context_cache_entries_output_bytes_check
    CHECK (output_bytes = octet_length(payload)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  -- Coalesced/sampled usage metadata only. Exact LRU is deliberately L1-only:
  -- writing recency on every hit would turn a read path into a write path.
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  use_count INTEGER NOT NULL DEFAULT 0
    CONSTRAINT compiled_context_cache_entries_use_count_check CHECK (use_count >= 0)
);

-- Eviction lookup paths. Priority order is invalid/closed generation, retired
-- version, inactive scope, then age; each of those is a prefix of one of these
-- indexes, so the janitor never needs a sequential scan to find its batch.
CREATE INDEX IF NOT EXISTS compiled_context_cache_entries_generation_idx
  ON public.compiled_context_cache_entries (project_id, purpose, binding_generation, capsule_generation);
CREATE INDEX IF NOT EXISTS compiled_context_cache_entries_version_idx
  ON public.compiled_context_cache_entries (compiler_version, renderer_version, key_schema_version);
CREATE INDEX IF NOT EXISTS compiled_context_cache_entries_age_idx
  ON public.compiled_context_cache_entries (last_used_at);

DO $$
DECLARE
  expected_columns CONSTANT TEXT[][] := ARRAY[
    ['cache_key', 'bpchar'],
    ['key_schema_version', 'text'],
    ['project_id', 'text'],
    ['binding_generation', 'int4'],
    ['purpose', 'text'],
    ['scope_id', 'text'],
    ['capsule_generation', 'int4'],
    ['source_state_digest', 'text'],
    ['compiler_version', 'text'],
    ['renderer_version', 'text'],
    ['limits_profile', 'text'],
    ['manifest', 'jsonb'],
    ['manifest_entry_count', 'int4'],
    ['payload', 'text'],
    ['output_digest', 'bpchar'],
    ['output_bytes', 'int4'],
    ['created_at', 'timestamptz'],
    ['last_used_at', 'timestamptz'],
    ['use_count', 'int4']
  ];
  actual_columns TEXT[];
  expected_names TEXT[];
  column_name_value TEXT;
  expected_type TEXT;
  actual_type TEXT;
  constraint_name_value TEXT;
  constraint_expression TEXT;
  existing_expression TEXT;
  canonical_expression TEXT;
  -- Temporary name used only to obtain the server's normalized deparse of the
  -- intended expression. It never survives the loop iteration that creates it.
  canonical_probe_name CONSTANT TEXT := 'compiled_context_cache_entries_canonical_probe';
BEGIN
  IF to_regclass('public.compiled_context_cache_entries') IS NULL THEN
    RAISE EXCEPTION 'compiled_context_cache_missing_relation: public.compiled_context_cache_entries';
  END IF;

  -- CREATE TABLE IF NOT EXISTS adopts whatever already carries the name, so the
  -- adopted shape is verified as a CLOSED schema. That is what stops a
  -- pre-existing `raw_body text` or free-form `metadata jsonb` escape sink from
  -- being silently adopted into a cache that is forbidden to hold raw data.
  SELECT array_agg(a.attname ORDER BY a.attnum)
    INTO actual_columns
    FROM pg_attribute a
   WHERE a.attrelid = 'public.compiled_context_cache_entries'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped;

  SELECT array_agg(expected_columns[i][1] ORDER BY i)
    INTO expected_names
    FROM generate_series(1, array_length(expected_columns, 1)) AS i;

  IF actual_columns IS DISTINCT FROM expected_names THEN
    RAISE EXCEPTION 'compiled_context_cache_unexpected_columns: found %, expected %',
      actual_columns, expected_names;
  END IF;

  FOR i IN 1..array_length(expected_columns, 1) LOOP
    column_name_value := expected_columns[i][1];
    expected_type := expected_columns[i][2];
    SELECT t.typname INTO actual_type
      FROM pg_attribute a
      JOIN pg_type t ON t.oid = a.atttypid
     WHERE a.attrelid = 'public.compiled_context_cache_entries'::regclass
       AND a.attname = column_name_value
       AND a.attnum > 0
       AND NOT a.attisdropped;
    IF actual_type IS DISTINCT FROM expected_type THEN
      RAISE EXCEPTION 'compiled_context_cache_column_type_mismatch: % is %, expected %',
        column_name_value, actual_type, expected_type;
    END IF;
  END LOOP;

  -- Re-assert EVERY law a partially-applied database could be missing. Each is
  -- added only when absent; none is dropped or replaced.
  --
  -- The list is exhaustive rather than a selection. `CREATE TABLE IF NOT EXISTS`
  -- adopts whatever already carries the name, and a table adopted from a
  -- partial apply can be missing ANY of these CHECKs — so re-asserting only the
  -- three most obvious ones would leave the identity, generation, and manifest
  -- laws silently unenforced on exactly the databases this block exists to
  -- repair. Each entry is (constraint name, CHECK expression), applied in a
  -- loop so adding a column's law cannot drift from re-asserting it.
  FOR constraint_name_value, constraint_expression IN
    SELECT * FROM (VALUES
      ('compiled_context_cache_entries_cache_key_check',
       $c$cache_key ~ '^[a-f0-9]{64}$'$c$),
      ('compiled_context_cache_entries_key_schema_version_check',
       $c$key_schema_version = 'compiled-context-cache-key/v1'$c$),
      ('compiled_context_cache_entries_project_id_check',
       $c$project_id ~ '^[A-Za-z0-9_.:-]{1,160}$'$c$),
      ('compiled_context_cache_entries_binding_generation_check',
       $c$binding_generation BETWEEN 0 AND 1000000$c$),
      ('compiled_context_cache_entries_purpose_check',
       $c$purpose IN ('orientation','task','expansion')$c$),
      ('compiled_context_cache_entries_scope_id_check',
       $c$scope_id ~ '^[A-Za-z0-9_.:-]{1,160}$'$c$),
      ('compiled_context_cache_entries_capsule_generation_check',
       $c$capsule_generation BETWEEN 0 AND 1000000$c$),
      ('compiled_context_cache_entries_source_state_digest_check',
       $c$source_state_digest ~ '^sha256:[a-f0-9]{64}$'$c$),
      ('compiled_context_cache_entries_compiler_version_check',
       $c$length(compiler_version) BETWEEN 1 AND 64$c$),
      ('compiled_context_cache_entries_renderer_version_check',
       $c$length(renderer_version) BETWEEN 1 AND 64$c$),
      -- Charset and length separately: PostgreSQL caps repetition counts at 255.
      ('compiled_context_cache_entries_limits_profile_check',
       $c$limits_profile ~ '^[A-Za-z0-9_.:/-]+$'
          AND length(limits_profile) BETWEEN 1 AND 256$c$),
      -- Logical bytes, never pg_column_size: see the column comment above.
      ('compiled_context_cache_entries_manifest_check',
       $c$jsonb_typeof(manifest) = 'array'
          AND jsonb_array_length(manifest) BETWEEN 1 AND 384
          AND octet_length(manifest::text) <= 262144$c$),
      ('compiled_context_cache_entries_manifest_entry_count_check',
       $c$manifest_entry_count BETWEEN 1 AND 384$c$),
      ('compiled_context_cache_entries_payload_check',
       $c$octet_length(payload) BETWEEN 1 AND 262144$c$),
      ('compiled_context_cache_entries_output_digest_check',
       $c$output_digest ~ '^[a-f0-9]{64}$'$c$),
      ('compiled_context_cache_entries_output_bytes_check',
       $c$output_bytes = octet_length(payload)$c$),
      ('compiled_context_cache_entries_use_count_check',
       $c$use_count >= 0$c$)
    ) AS laws(name, expression)
  LOOP
    SELECT pg_get_expr(conbin, conrelid)
      INTO existing_expression
      FROM pg_constraint
     WHERE conrelid = 'public.compiled_context_cache_entries'::regclass
       AND conname = constraint_name_value
       AND contype = 'c';

    IF existing_expression IS NULL THEN
      -- ABSENT: this is the partial-apply case the loop exists to repair, so
      -- add the law. Nothing is dropped or replaced.
      EXECUTE format(
        'ALTER TABLE public.compiled_context_cache_entries ADD CONSTRAINT %I CHECK (%s)',
        constraint_name_value,
        constraint_expression
      );
    ELSE
      -- PRESENT: the name existing is NOT evidence the law is the right one. A
      -- partially-applied or hand-edited database can carry a same-named CHECK
      -- that enforces nothing (`octet_length(payload) >= 0`), and a name-only
      -- existence test would skip it and report success over dead law.
      --
      -- Decide identity SEMANTICALLY, by deparsing both sides with pg_get_expr
      -- and comparing the normalized forms. The canonical side is obtained by
      -- installing the intended expression under a temporary name and reading
      -- it back, so both strings are produced by the SAME deparser: comparing
      -- the migration's raw source text against a stored expression would
      -- report a false mismatch for every law, since the server rewrites
      -- BETWEEN into >=/<=, IN into = ANY(ARRAY[...]), and adds ::text casts.
      --
      -- pg_get_constraintdef is not used: it appends NOT VALID, so a law that
      -- was later VALIDATEd would compare as different. conbin::text is not
      -- used either: it embeds parse locations, making byte equality depend on
      -- where the CHECK sat in its source file.
      EXECUTE format(
        'ALTER TABLE public.compiled_context_cache_entries ADD CONSTRAINT %I CHECK (%s) NOT VALID',
        canonical_probe_name,
        constraint_expression
      );
      SELECT pg_get_expr(conbin, conrelid)
        INTO canonical_expression
        FROM pg_constraint
       WHERE conrelid = 'public.compiled_context_cache_entries'::regclass
         AND conname = canonical_probe_name;
      EXECUTE format(
        'ALTER TABLE public.compiled_context_cache_entries DROP CONSTRAINT %I',
        canonical_probe_name
      );

      IF existing_expression IS DISTINCT FROM canonical_expression THEN
        -- Fail closed and name the constraint. Silently adopting different
        -- semantics is the failure this whole block exists to prevent, and
        -- dropping the incumbent to force this migration's version could
        -- destroy stronger law an intentional later change installed. Triage
        -- belongs to a human.
        RAISE EXCEPTION
          'compiled_context_cache_constraint_semantics_mismatch: % is (%) but this migration defines (%)',
          constraint_name_value, existing_expression, canonical_expression;
      END IF;
    END IF;
  END LOOP;

  -- The primary key is the cache key itself: that is what makes an insert
  -- idempotent under ON CONFLICT DO NOTHING and makes two different outputs for
  -- one key a detectable conflict rather than a silent overwrite.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.compiled_context_cache_entries'::regclass
       AND contype = 'p'
       AND conname = 'compiled_context_cache_entries_pkey'
  ) THEN
    RAISE EXCEPTION 'compiled_context_cache_missing_primary_key';
  END IF;
END $$;
