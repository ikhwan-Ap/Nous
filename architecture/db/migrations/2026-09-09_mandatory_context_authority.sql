-- Metadata-only mandatory context authority. Trusted source bytes remain host-owned;
-- provenance attests source identity only and cannot prove body semantics.
--
-- Reapply safety follows the repository convention: every object is created with
-- IF NOT EXISTS, and every law a partially-applied database could be missing is
-- (re)asserted conditionally afterwards. Reapply safety is never bought by
-- weakening a law: a same-named object carrying different semantics aborts the
-- migration instead of being adopted, and no pre-existing law is ever dropped or
-- replaced. A healthy reapply is inert.
--
-- Every authority object and every dynamic target is schema-qualified as public,
-- so nothing here depends on the session search_path. Reference objects used for
-- normalization live in pg_temp under collision-safe generated names.
--
-- CREATE TABLE IF NOT EXISTS adopts whatever already carries the name, so the
-- adopted shape is verified as a CLOSED schema: exact ordered columns, types,
-- typmod, nullability, identity and generated status. That is what stops a
-- pre-existing `payload jsonb` or `raw_body text` escape sink from being
-- silently adopted into a metadata-only authority.

CREATE TABLE IF NOT EXISTS public.mandatory_context_events (
  event_sequence BIGSERIAL CONSTRAINT mandatory_context_events_pkey PRIMARY KEY,
  project_id TEXT NOT NULL,
  context_kind TEXT NOT NULL CONSTRAINT mandatory_context_events_context_kind_check CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition')),
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL CONSTRAINT mandatory_context_events_version_check CHECK (version BETWEEN 1 AND 100000),
  digest CHAR(64) NOT NULL CONSTRAINT mandatory_context_events_digest_check CHECK (digest ~ '^[a-f0-9]{64}$'),
  digest_schema_version TEXT NOT NULL CONSTRAINT mandatory_context_events_digest_schema_version_check CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
  availability TEXT NOT NULL CONSTRAINT mandatory_context_events_availability_check CHECK (availability IN ('current','stale','unavailable')),
  source_provenance TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT mandatory_context_events_project_id_idempotency_key_key UNIQUE (project_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.mandatory_context_heads (
  project_id TEXT NOT NULL,
  context_kind TEXT NOT NULL CONSTRAINT mandatory_context_heads_context_kind_check CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition')),
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL CONSTRAINT mandatory_context_heads_version_check CHECK (version BETWEEN 1 AND 100000),
  digest CHAR(64) NOT NULL CONSTRAINT mandatory_context_heads_digest_check CHECK (digest ~ '^[a-f0-9]{64}$'),
  digest_schema_version TEXT NOT NULL CONSTRAINT mandatory_context_heads_digest_schema_version_check CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
  availability TEXT NOT NULL CONSTRAINT mandatory_context_heads_availability_check CHECK (availability IN ('current','stale','unavailable')),
  source_provenance TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  event_sequence BIGINT NOT NULL CONSTRAINT mandatory_context_heads_event_sequence_fkey REFERENCES public.mandatory_context_events(event_sequence),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT mandatory_context_heads_pkey PRIMARY KEY (project_id, context_kind, record_id)
);

-- The fencing anchor: one row per project, keyed by the FULL project id, so the
-- fence is exact. pg_advisory_xact_lock(hashtext(...)) folds every project id
-- into 32 bits, where two distinct projects can share a lock and serialize
-- against each other; project isolation is a stated law of this slice, so lock
-- identity must be project identity. Metadata only -- the row carries no context
-- payload and exists solely to be locked.
CREATE TABLE IF NOT EXISTS public.mandatory_context_project_locks (
  project_id TEXT NOT NULL CONSTRAINT mandatory_context_project_locks_pkey PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- CLOSED SHAPE. Exact ordered column signature per table: name, base type,
-- typmod, nullability, identity, generated. Any extra column is a refusal.
DO $$
DECLARE
  targets CONSTANT TEXT[] := ARRAY[
    'public.mandatory_context_events',
    'public.mandatory_context_heads',
    'public.mandatory_context_project_locks'
  ];
  signatures CONSTANT TEXT[] := ARRAY[
    'event_sequence|bigint|-1|t||,project_id|text|-1|t||,context_kind|text|-1|t||,record_id|text|-1|t||,version|integer|-1|t||,digest|character|68|t||,digest_schema_version|text|-1|t||,availability|text|-1|t||,source_provenance|text|-1|t||,source_event_id|text|-1|t||,idempotency_key|text|-1|t||,occurred_at|timestamp with time zone|-1|t||,received_at|timestamp with time zone|-1|t||,created_at|timestamp with time zone|-1|t||',
    'project_id|text|-1|t||,context_kind|text|-1|t||,record_id|text|-1|t||,version|integer|-1|t||,digest|character|68|t||,digest_schema_version|text|-1|t||,availability|text|-1|t||,source_provenance|text|-1|t||,source_event_id|text|-1|t||,idempotency_key|text|-1|t||,occurred_at|timestamp with time zone|-1|t||,received_at|timestamp with time zone|-1|t||,event_sequence|bigint|-1|t||,updated_at|timestamp with time zone|-1|t||',
    'project_id|text|-1|t||,created_at|timestamp with time zone|-1|t||'
  ];
  actual TEXT;
  i INTEGER;
BEGIN
  FOR i IN 1 .. array_length(targets, 1) LOOP
    SELECT string_agg(
             a.attname || '|' || format_type(a.atttypid, NULL) || '|' || a.atttypmod || '|' ||
             CASE WHEN a.attnotnull THEN 't' ELSE 'f' END || '|' || a.attidentity::TEXT || '|' || a.attgenerated::TEXT,
             ',' ORDER BY a.attnum)
      INTO actual
      FROM pg_attribute a
     WHERE a.attrelid = targets[i]::regclass AND a.attnum > 0 AND NOT a.attisdropped;

    IF actual IS DISTINCT FROM signatures[i] THEN
      RAISE EXCEPTION 'incompatible pre-existing table shape for %: closed schema violated (extra, missing, or altered columns are never adopted; a raw-body sink such as a payload/json/text column would be one). actual=[%] expected=[%]',
        targets[i], COALESCE(actual, 'none'), signatures[i];
    END IF;
  END LOOP;
END
$$;

-- DEFAULTS and sequence ownership. A same-shaped table with a missing default
-- fails at runtime insert; one with a wrong default makes the timestamps lie.
DO $$
DECLARE
  reference_name TEXT := 'mcref_' || replace(gen_random_uuid()::TEXT, '-', '');
  reference_default TEXT;
  actual_default TEXT;
  defaulted TEXT;
  serial_sequence TEXT;
  sequence_type TEXT;
BEGIN
  EXECUTE format('CREATE TABLE pg_temp.%I (created_at TIMESTAMPTZ DEFAULT clock_timestamp())', reference_name);
  SELECT pg_get_expr(d.adbin, d.adrelid) INTO reference_default
    FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE d.adrelid = ('pg_temp.' || reference_name)::regclass AND a.attname = 'created_at';

  FOREACH defaulted IN ARRAY ARRAY[
    'public.mandatory_context_events|created_at',
    'public.mandatory_context_heads|updated_at',
    'public.mandatory_context_project_locks|created_at'
  ] LOOP
    SELECT pg_get_expr(d.adbin, d.adrelid) INTO actual_default
      FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     WHERE d.adrelid = split_part(defaulted, '|', 1)::regclass
       AND a.attname = split_part(defaulted, '|', 2);

    IF actual_default IS DISTINCT FROM reference_default THEN
      RAISE EXCEPTION 'incompatible default on %: is %, expected %',
        replace(defaulted, '|', '.'), COALESCE(actual_default, 'none'), reference_default;
    END IF;
  END LOOP;

  EXECUTE format('DROP TABLE pg_temp.%I', reference_name);

  -- event_sequence must be backed by its own owned bigint sequence with a
  -- nextval default, so appends allocate monotonically instead of failing.
  serial_sequence := pg_get_serial_sequence('public.mandatory_context_events', 'event_sequence');
  IF serial_sequence IS DISTINCT FROM 'public.mandatory_context_events_event_sequence_seq' THEN
    RAISE EXCEPTION 'mandatory_context_events.event_sequence must own sequence public.mandatory_context_events_event_sequence_seq, found %',
      COALESCE(serial_sequence, 'none');
  END IF;

  SELECT s.seqtypid::regtype::TEXT INTO sequence_type
    FROM pg_sequence s WHERE s.seqrelid = serial_sequence::regclass;
  IF sequence_type IS DISTINCT FROM 'bigint' THEN
    RAISE EXCEPTION 'event_sequence sequence must be bigint, found %', COALESCE(sequence_type, 'none');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     WHERE d.adrelid = 'public.mandatory_context_events'::regclass
       AND a.attname = 'event_sequence'
       AND pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%'
  ) THEN
    RAISE EXCEPTION 'mandatory_context_events.event_sequence is missing its nextval default';
  END IF;

  -- No other column may carry a default.
  SELECT string_agg(a.attrelid::regclass::TEXT || '.' || a.attname, ',' ORDER BY a.attrelid::regclass::TEXT, a.attname)
    INTO defaulted
    FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE d.adrelid IN ('public.mandatory_context_events'::regclass,
                       'public.mandatory_context_heads'::regclass,
                       'public.mandatory_context_project_locks'::regclass)
     AND a.attname NOT IN ('created_at', 'updated_at', 'event_sequence');
  IF defaulted IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected column defaults on authority tables: %', defaulted;
  END IF;
END
$$;

-- Bounded identifier law: project_id, record_id, idempotency_key,
-- source_provenance and source_event_id are the exact TS ID_RE
-- /^[A-Za-z0-9_.:-]{1,160}$/. PostgreSQL is the authority, so the bound is
-- enforced here, not only in the application. A missing law is added; a PRESENT
-- law of the same name is verified against a server-deparsed reference rather
-- than trusted, so a widened or wrong-column expression cannot survive reapply
-- under the right name.
DO $$
DECLARE
  reference_name TEXT := 'mcref_' || replace(gen_random_uuid()::TEXT, '-', '');
  bounded CONSTANT TEXT[][] := ARRAY[
    ['public.mandatory_context_events','project_id'],
    ['public.mandatory_context_events','record_id'],
    ['public.mandatory_context_events','idempotency_key'],
    ['public.mandatory_context_events','source_provenance'],
    ['public.mandatory_context_events','source_event_id'],
    ['public.mandatory_context_heads','project_id'],
    ['public.mandatory_context_heads','record_id'],
    ['public.mandatory_context_heads','idempotency_key'],
    ['public.mandatory_context_heads','source_provenance'],
    ['public.mandatory_context_heads','source_event_id'],
    ['public.mandatory_context_project_locks','project_id']
  ];
  reference_def TEXT;
  actual_def TEXT;
  i INTEGER;
BEGIN
  EXECUTE format(
    'CREATE TABLE pg_temp.%I (project_id TEXT, record_id TEXT, idempotency_key TEXT, source_provenance TEXT, source_event_id TEXT)',
    reference_name);

  FOR i IN 1 .. array_length(bounded, 1) LOOP
    EXECUTE format('ALTER TABLE pg_temp.%I ADD CONSTRAINT %I CHECK (%I ~ %L)',
      reference_name, bounded[i][2] || '_reference', bounded[i][2], '^[A-Za-z0-9_.:-]{1,160}$');
    SELECT pg_get_constraintdef(oid) INTO reference_def
      FROM pg_constraint
     WHERE conname = bounded[i][2] || '_reference'
       AND conrelid = ('pg_temp.' || reference_name)::regclass;
    EXECUTE format('ALTER TABLE pg_temp.%I DROP CONSTRAINT %I', reference_name, bounded[i][2] || '_reference');

    SELECT pg_get_constraintdef(oid) INTO actual_def
      FROM pg_constraint
     WHERE conname = bounded[i][2] || '_bounded' AND conrelid = bounded[i][1]::regclass;

    IF actual_def IS NULL THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I ~ %L)',
        bounded[i][1], bounded[i][2] || '_bounded', bounded[i][2], '^[A-Za-z0-9_.:-]{1,160}$');
    ELSIF actual_def <> reference_def THEN
      RAISE EXCEPTION 'incompatible pre-existing law %.%: is %, expected %',
        bounded[i][1], bounded[i][2] || '_bounded', actual_def, reference_def;
    END IF;
  END LOOP;

  EXECUTE format('DROP TABLE pg_temp.%I', reference_name);
END
$$;

-- Exact value laws for the enumerated and formatted columns. Presence is not
-- enough: an absent or widened context_kind law admits kinds the resolver cannot
-- interpret, and a widened version or digest law admits identities the digest
-- contract forbids.
DO $$
DECLARE
  reference_name TEXT := 'mcref_' || replace(gen_random_uuid()::TEXT, '-', '');
  target TEXT;
  column_name TEXT;
  reference_def TEXT;
  actual_def TEXT;
  constraint_name TEXT;
BEGIN
  EXECUTE format($ref$CREATE TABLE pg_temp.%I (
      context_kind TEXT CONSTRAINT ck_context_kind CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition')),
      version INTEGER CONSTRAINT ck_version CHECK (version BETWEEN 1 AND 100000),
      digest CHAR(64) CONSTRAINT ck_digest CHECK (digest ~ '^[a-f0-9]{64}$'),
      digest_schema_version TEXT CONSTRAINT ck_digest_schema_version CHECK (digest_schema_version = 'mandatory-context-digest/v1'),
      availability TEXT CONSTRAINT ck_availability CHECK (availability IN ('current','stale','unavailable'))
    )$ref$, reference_name);

  FOREACH target IN ARRAY ARRAY['mandatory_context_events','mandatory_context_heads'] LOOP
    FOREACH column_name IN ARRAY ARRAY['context_kind','version','digest','digest_schema_version','availability'] LOOP
      SELECT pg_get_constraintdef(oid) INTO reference_def
        FROM pg_constraint
       WHERE conrelid = ('pg_temp.' || reference_name)::regclass
         AND conname = 'ck_' || column_name;

      constraint_name := target || '_' || column_name || '_check';
      SELECT pg_get_constraintdef(oid) INTO actual_def
        FROM pg_constraint
       WHERE conrelid = ('public.' || target)::regclass AND conname = constraint_name;

      IF actual_def IS NULL THEN
        RAISE EXCEPTION 'public.% is missing the % value law for column %', target, constraint_name, column_name;
      ELSIF actual_def <> reference_def THEN
        RAISE EXCEPTION 'incompatible pre-existing law public.%.%: is %, expected % (column %)',
          target, constraint_name, actual_def, reference_def, column_name;
      END IF;
    END LOOP;
  END LOOP;

  EXECUTE format('DROP TABLE pg_temp.%I', reference_name);
END
$$;

-- Structural laws, each selected by its EXACT constraint name and then verified
-- by contype plus ordered column list. Selecting by contype alone and
-- concatenating every matching key is ambiguous once a second UNIQUE exists;
-- naming the constraint keeps the check exact while leaving unrelated indexes
-- free.
DO $$
DECLARE
  laws CONSTANT TEXT[][] := ARRAY[
    ['public.mandatory_context_events','mandatory_context_events_pkey','p','event_sequence'],
    ['public.mandatory_context_events','mandatory_context_events_project_id_idempotency_key_key','u','project_id,idempotency_key'],
    ['public.mandatory_context_heads','mandatory_context_heads_pkey','p','project_id,context_kind,record_id'],
    ['public.mandatory_context_project_locks','mandatory_context_project_locks_pkey','p','project_id']
  ];
  found_type TEXT;
  found_cols TEXT;
  i INTEGER;
BEGIN
  FOR i IN 1 .. array_length(laws, 1) LOOP
    SELECT c.contype,
           (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
      INTO found_type, found_cols
      FROM pg_constraint c
     WHERE c.conrelid = laws[i][1]::regclass AND c.conname = laws[i][2];

    IF found_type IS NULL THEN
      RAISE EXCEPTION 'missing structural law % on %', laws[i][2], laws[i][1];
    END IF;
    IF found_type <> laws[i][3] THEN
      RAISE EXCEPTION 'structural law % on % must be contype %, found %', laws[i][2], laws[i][1], laws[i][3], found_type;
    END IF;
    IF found_cols IS DISTINCT FROM laws[i][4] THEN
      RAISE EXCEPTION 'structural law % on % must cover (%), found (%)', laws[i][2], laws[i][1], laws[i][4], COALESCE(found_cols, 'none');
    END IF;
  END LOOP;
END
$$;

-- The lineage edge, verified on BOTH sides plus its referential actions. Local
-- conkey and referenced confkey are resolved to names, so an FK pointing at a
-- different target column -- or one that would cascade a delete and silently
-- erase head lineage -- is refused.
DO $$
DECLARE
  local_cols TEXT;
  referenced_cols TEXT;
  target_relation TEXT;
  update_action "char";
  delete_action "char";
  match_type "char";
  is_validated BOOLEAN;
BEGIN
  SELECT (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
            FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum),
         (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
            FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum),
         c.confrelid::regclass::TEXT, c.confupdtype, c.confdeltype, c.confmatchtype, c.convalidated
    INTO local_cols, referenced_cols, target_relation, update_action, delete_action, match_type, is_validated
    FROM pg_constraint c
   WHERE c.conrelid = 'public.mandatory_context_heads'::regclass
     AND c.conname = 'mandatory_context_heads_event_sequence_fkey';

  IF local_cols IS NULL THEN
    RAISE EXCEPTION 'mandatory_context_heads is missing the event_sequence lineage FOREIGN KEY';
  END IF;
  IF local_cols <> 'event_sequence' OR referenced_cols <> 'event_sequence' THEN
    RAISE EXCEPTION 'lineage FOREIGN KEY must be event_sequence -> event_sequence, found % -> %', local_cols, referenced_cols;
  END IF;
  IF target_relation <> 'mandatory_context_events' THEN
    RAISE EXCEPTION 'lineage FOREIGN KEY must reference mandatory_context_events, found %', target_relation;
  END IF;
  -- 'a' is NO ACTION: an event may never be deleted or renumbered out from under
  -- a head that cites it.
  IF update_action <> 'a' OR delete_action <> 'a' THEN
    RAISE EXCEPTION 'lineage FOREIGN KEY must be NO ACTION on update and delete, found update=% delete=%', update_action, delete_action;
  END IF;
  IF match_type <> 's' THEN
    RAISE EXCEPTION 'lineage FOREIGN KEY must use MATCH SIMPLE, found %', match_type;
  END IF;
  IF NOT is_validated THEN
    RAISE EXCEPTION 'lineage FOREIGN KEY must be validated, not NOT VALID';
  END IF;
END
$$;

-- At most one CURRENT active_task per project is a database refusal, not an
-- application convention.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mandatory_context_current_active_task
  ON public.mandatory_context_heads(project_id)
  WHERE context_kind = 'active_task' AND availability = 'current';

-- The active-task index verified as an exact public object: namespace, owning
-- relation, access method, uniqueness, validity, key arity and column, absence
-- of expressions, and exact predicate. indisunique plus indpred IS NOT NULL is
-- not enough, and a same-named index in another schema must not satisfy it.
DO $$
DECLARE
  reference_name TEXT := 'mcref_' || replace(gen_random_uuid()::TEXT, '-', '');
  reference_predicate TEXT;
  actual_predicate TEXT;
  index_oid OID;
  owner TEXT;
  method TEXT;
  is_unique BOOLEAN;
  is_valid BOOLEAN;
  key_atts SMALLINT;
  key_column TEXT;
  has_expressions BOOLEAN;
BEGIN
  SELECT c.oid INTO index_oid
    FROM pg_class c
   WHERE c.relname = 'uq_mandatory_context_current_active_task'
     AND c.relnamespace = 'public'::regnamespace
     AND c.relkind = 'i';
  IF index_oid IS NULL THEN
    RAISE EXCEPTION 'public.uq_mandatory_context_current_active_task is missing';
  END IF;

  SELECT i.indrelid::regclass::TEXT, am.amname, i.indisunique, i.indisvalid, i.indnkeyatts,
         i.indexprs IS NOT NULL, pg_get_expr(i.indpred, i.indrelid)
    INTO owner, method, is_unique, is_valid, key_atts, has_expressions, actual_predicate
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
   WHERE i.indexrelid = index_oid;

  IF owner <> 'mandatory_context_heads' THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must belong to public.mandatory_context_heads, found %', owner;
  END IF;
  IF method <> 'btree' THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must be btree, found %', method;
  END IF;
  IF NOT is_unique THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must be a partial UNIQUE index';
  END IF;
  IF NOT is_valid THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must be a valid index';
  END IF;
  IF has_expressions OR key_atts <> 1 THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must key exactly one plain column, found % key attributes', key_atts;
  END IF;

  SELECT a.attname INTO key_column
    FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
   WHERE i.indexrelid = index_oid;
  IF key_column IS DISTINCT FROM 'project_id' THEN
    RAISE EXCEPTION 'uq_mandatory_context_current_active_task must key project_id, found %', COALESCE(key_column, 'none');
  END IF;

  EXECUTE format('CREATE TABLE pg_temp.%I (project_id TEXT, context_kind TEXT, availability TEXT)', reference_name);
  EXECUTE format($ref$CREATE UNIQUE INDEX %I ON pg_temp.%I(project_id)
      WHERE context_kind = 'active_task' AND availability = 'current'$ref$,
    reference_name || '_idx', reference_name);
  SELECT pg_get_expr(i.indpred, i.indrelid) INTO reference_predicate
    FROM pg_index i WHERE i.indexrelid = ('pg_temp.' || reference_name || '_idx')::regclass;

  IF actual_predicate IS DISTINCT FROM reference_predicate THEN
    RAISE EXCEPTION 'incompatible pre-existing law uq_mandatory_context_current_active_task: predicate is %, expected %',
      COALESCE(actual_predicate, 'none'), reference_predicate;
  END IF;

  EXECUTE format('DROP TABLE pg_temp.%I', reference_name);
END
$$;
