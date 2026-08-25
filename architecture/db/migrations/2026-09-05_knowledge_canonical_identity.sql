-- K3-A canonical knowledge identity and immutable versions.
--
-- Forward-only. Alters no already-applied file. It follows
-- 2026-09-03_knowledge_capsule_identity.sql, whose table it references, and
-- owns ONE structural concern: the durable identity of a project knowledge
-- record, plus the append-only version history that carries its statement.
--
-- Two tables, because they are two different lifetimes:
--
--   knowledge_records          the IDENTITY. Created once, never rewritten by a
--                              new statement. This is what evidence, decisions,
--                              checkpoints, and Graphify mappings reference, and
--                              the reason KNOWLEDGE_AND_DECISIONS_SPEC S2 can say
--                              a rename "does not change knowledgeId or rewrite
--                              evidence, decisions, checkpoints, Graphify
--                              mappings, or historical references".
--   knowledge_record_versions  the immutable STATEMENTS made under that identity,
--                              appended in order. A meaning change is a new row,
--                              never an edit — S4: "No in-place statement rewrite
--                              turns an old value into a new rule."
--
-- Collapsing these into one table would force exactly the rewrite the spec
-- forbids: a changed statement would UPDATE the row every reference points at,
-- and the previous assertion would cease to exist as history.
--
-- WHAT IS DELIBERATELY ABSENT. This migration adds no alias table, no typed
-- relation table, no merge/split lineage, no freshness facet, and no resolver
-- projection. Those are later K3 slices with their own review; an empty table
-- shipped early is a surface with no caller and no acceptance.
--
-- NO RAW SINK. Twenty-one columns across both tables, each an identity, a
-- digest, a bounded normalized text field, a version, a bounded integer, or a
-- timestamp. There is no column for a source body, prompt, transcript, raw
-- response, stdout, stderr, provider, account, model, credential, or filesystem
-- path, and none can be added without editing this file.
--
-- `normalized_statement` and `display_label` ARE bounded text, and that is
-- deliberate rather than an exception: MASTER_PLAN S9.2 freezes "bounded
-- statement" as a knowledge field and caps it at 1,000 UTF-8 bytes. The CHECK
-- constraints below are that cap made structural. What S9.2 forbids is the
-- generic raw sink -- `content`, `body`, `prompt`, `path` -- and S9.2's closing
-- rule that "K3 must use a separate bounded projection/history without generic
-- raw `content` columns" is why the column is named for what it holds.

-- ============================================================
-- 1. Canonical knowledge identity.
--
-- `knowledge_id` is derived, not sequential: know_<32 hex> over a canonical
-- length-prefixed serialization of (project, context, kind, normalized local
-- key), using the same `length:value` + `|` scheme as knowledge job identity
-- and artifact content identity. Two callers deriving from the same scoped
-- facts arrive at the same id without coordinating.
--
-- The natural key is UNIQUE alongside it. Both exist because they answer
-- different questions: the derived id is what references point at, and the
-- natural key is what makes "the same term in this exact scope" a database
-- fact rather than a caller convention. Without the UNIQUE, two rows could
-- carry the same scope under different ids if a future writer derived the id
-- differently -- and the exact-duplicate rule would silently stop holding.
--
-- `context_id` is NOT NULL with no sentinel default. A record that has not
-- accepted a bounded context has not established scope, and S2 requires
-- identity to be "always project-scoped and context-scoped". Making it
-- nullable would create a global namespace by the back door: every unscoped
-- record would collide with every other, which is precisely the "same word in
-- different domains" conflation the spec forbids.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_records (
  knowledge_id TEXT PRIMARY KEY CHECK (knowledge_id ~ '^know_[0-9a-f]{32}$'),
  project_id UUID NOT NULL REFERENCES projects(id),
  -- Accepted bounded-context/domain identity. Bounded charset, never free text.
  context_id TEXT NOT NULL CHECK (context_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  -- Closed universal knowledge kind (contracts.ts KNOWLEDGE_KINDS). Enumerated
  -- here rather than left open so an unknown kind cannot enter durable state.
  knowledge_kind TEXT NOT NULL CHECK (knowledge_kind IN (
    'glossary_term', 'entity', 'relation', 'workflow', 'workflow_rule',
    'capability', 'constraint', 'requirement', 'acceptance_obligation',
    'architecture_driver', 'risk', 'open_question', 'assumption'
  )),
  -- The deterministically normalized lookup form. S2: "normalized labels are
  -- lookup aids, never authority" -- so this participates in the natural key
  -- and in nothing else. Capped at the S9.2 statement bound.
  normalized_local_key TEXT NOT NULL
    CHECK (octet_length(normalized_local_key) BETWEEN 1 AND 1000),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  identity_contract_version TEXT NOT NULL
    CHECK (identity_contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  -- Advances when a new VERSION is appended. Never a statement, never a label:
  -- it is a bounded watermark so a reader can tell a stale projection without
  -- reading version history.
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- Exact scoped identity. This IS the deduplication anchor of S2's
  -- `exact_duplicate` class: the same trusted project/context/kind and
  -- normalized lookup form cannot become a second canonical record.
  CONSTRAINT uq_knowledge_records_scope
    UNIQUE (project_id, context_id, knowledge_kind, normalized_local_key),
  -- Named so a child table can reference the composite and inherit project
  -- containment structurally, the same idiom the capsule table uses.
  CONSTRAINT uq_knowledge_records_id_project UNIQUE (knowledge_id, project_id)
);

-- "What is in this project's context, by kind" — the bounded browse path the
-- control room needs. Project-scoped first so another project's records are
-- not merely filtered out but never scanned.
CREATE INDEX IF NOT EXISTS idx_knowledge_records_scope
  ON knowledge_records (project_id, context_id, knowledge_kind);

-- ============================================================
-- 2. Immutable append-only versions.
--
-- One row per statement ever asserted under an identity. `version_no` is dense
-- and 1-based per record, assigned by the admission statement under the
-- identity row's lock, so a reader can order history without a timestamp
-- comparison — clock_timestamp() is not monotonic across sessions and two
-- versions committed in the same millisecond would otherwise be unordered.
--
-- K2 PROVENANCE IS A FOREIGN KEY, NOT A CLAIM. (project_id, job_id,
-- operation_id) references knowledge_capsule_identity's primary key, so a
-- version can only exist for a bounded operation whose capsule was ACTUALLY
-- dispatched in this project. A caller cannot assert provenance for work that
-- never happened, and the reference is project-composite, so it cannot borrow
-- another project's dispatch. This is the K3 end of the chain the capsule
-- migration started: artifact -> evidence binding -> job -> capsule -> version.
--
-- `display_label` lives on the VERSION rather than the identity on purpose.
-- S4 requires a "label-only rename with stable concept identity" to produce
-- "versioned terminology metadata" — so the label is part of what a version
-- says, and the identity above carries no label at all. That is what makes
-- rename-preserves-identity structural instead of a convention.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_record_versions (
  knowledge_id TEXT NOT NULL CHECK (knowledge_id ~ '^know_[0-9a-f]{32}$'),
  version_no INTEGER NOT NULL CHECK (version_no >= 1 AND version_no <= 10000),
  project_id UUID NOT NULL REFERENCES projects(id),

  -- --- what this version asserts ---
  -- Bounded normalized statement. The S9.2 cap is the CHECK, so an oversize
  -- statement is refused by the database rather than trusted from validation.
  normalized_statement TEXT NOT NULL
    CHECK (octet_length(normalized_statement) BETWEEN 1 AND 1000),
  -- Bounded human-facing label. Presentation only; it is never an identity
  -- input and never participates in any unique constraint.
  display_label TEXT NOT NULL
    CHECK (octet_length(display_label) BETWEEN 1 AND 200),
  -- Closed assertion class (contracts.ts ASSERTION_CLASSES). S3 keeps these
  -- closed so "uncertain discussion cannot be flattened into a current fact".
  assertion_class TEXT NOT NULL
    CHECK (assertion_class IN ('explicit_fact', 'inference', 'unknown')),
  -- sha256 over (assertion class, normalized statement). Two versions asserting
  -- the same sentence in the same class are the same claim; the SAME sentence
  -- asserted as fact and as inference are NOT, which is why the class is inside
  -- the digest rather than compared beside it.
  statement_digest CHAR(64) NOT NULL CHECK (statement_digest ~ '^[0-9a-f]{64}$'),

  -- --- K2 provenance (composite FK below) ---
  job_id TEXT NOT NULL CHECK (job_id ~ '^job_[0-9a-f]{32}$'),
  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  -- The capsule this statement came back from, and the S7 source digest it was
  -- derived over. Both are COPIED from the capsule row by the admission
  -- statement, never accepted from the caller.
  capsule_id TEXT NOT NULL CHECK (capsule_id ~ '^kcap_[0-9a-f]{32}$'),
  source_digest CHAR(64) NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),

  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT pk_knowledge_record_versions PRIMARY KEY (knowledge_id, version_no),
  -- The version belongs to its identity AND to the same project. Without the
  -- composite, a version could name project B while its record sat in project
  -- A, and every project-filtered read would quietly miss it.
  CONSTRAINT fk_knowledge_record_versions_record
    FOREIGN KEY (knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  -- Provenance containment: the capsule must be a real dispatch in THIS project.
  CONSTRAINT fk_knowledge_record_versions_capsule
    FOREIGN KEY (project_id, job_id, operation_id)
    REFERENCES knowledge_capsule_identity (project_id, job_id, operation_id),
  -- One version per bounded operation per record. This is the idempotency
  -- anchor: an exact retry of the same operation collides here instead of
  -- appending a second identical version.
  CONSTRAINT uq_knowledge_record_versions_operation
    UNIQUE (knowledge_id, operation_id)
);

-- "The current version of this record" — ordered scan, newest first. Also the
-- exact-duplicate probe: the latest statement digest is read through this index.
CREATE INDEX IF NOT EXISTS idx_knowledge_record_versions_current
  ON knowledge_record_versions (knowledge_id, version_no DESC);

-- Project-scoped provenance lookup: every version produced by one job.
CREATE INDEX IF NOT EXISTS idx_knowledge_record_versions_job
  ON knowledge_record_versions (project_id, job_id, recorded_at);

-- ============================================================
-- 3. Immutability, enforced by the database.
--
-- The adapter never issues an UPDATE or DELETE against a version, but an
-- adapter is application code and a future writer may not be this one. A
-- version is HISTORY: once written it is what was asserted, and S2 requires
-- that a wrong record be corrected by "new split/correction records", "not by
-- restoring overwritten rows".
--
-- So both UPDATE and DELETE are refused outright. There is no partial
-- mutability here — not even the fence columns the capsule table allows to
-- move — because a capsule row describes a dispatch that can be superseded by a
-- newer attempt, whereas a version records a statement that was already made.
--
-- The identity row is separately constrained: its derived id, scope, and kind
-- are immutable, and only `updated_at` may move. Letting scope drift would mean
-- a record silently changing which concept it names while every existing
-- reference kept pointing at it.
--
-- Error codes are stable and greppable so tests assert on them, not on wording.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_record_versions_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'knowledge_version_immutable: version % of % cannot be deleted', OLD.version_no, OLD.knowledge_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'knowledge_version_immutable: version % of % is append-only', OLD.version_no, OLD.knowledge_id
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_record_versions_immutable ON knowledge_record_versions;
CREATE TRIGGER trg_knowledge_record_versions_immutable
  BEFORE UPDATE OR DELETE ON knowledge_record_versions
  FOR EACH ROW EXECUTE FUNCTION knowledge_record_versions_immutable();

CREATE OR REPLACE FUNCTION knowledge_records_identity_stable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.knowledge_id <> OLD.knowledge_id
     OR NEW.project_id <> OLD.project_id
     OR NEW.context_id <> OLD.context_id
     OR NEW.knowledge_kind <> OLD.knowledge_kind
     OR NEW.normalized_local_key <> OLD.normalized_local_key
     OR NEW.schema_version <> OLD.schema_version
     OR NEW.identity_contract_version <> OLD.identity_contract_version
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'knowledge_identity_stable: identity of % is immutable', OLD.knowledge_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_records_identity_stable ON knowledge_records;
CREATE TRIGGER trg_knowledge_records_identity_stable
  BEFORE UPDATE ON knowledge_records
  FOR EACH ROW EXECUTE FUNCTION knowledge_records_identity_stable();
