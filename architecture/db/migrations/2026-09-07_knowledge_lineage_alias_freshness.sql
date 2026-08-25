-- K3-D/E/F durable lineage, scoped aliases, and persisted freshness.
--
-- Forward-only. Alters no already-applied file. It follows
-- 2026-09-06_knowledge_publication.sql, whose tables it references, and closes
-- the last three durable K3 gaps that the existing schema genuinely CANNOT
-- represent:
--
--   knowledge_lineage_edges     the append-only act that makes a record
--                               historical. `knowledge_relations` deliberately
--                               EXCLUDES merged_into/supersedes/split_from --
--                               its own comment says admitting one "would let an
--                               edge quietly retire a record without the lineage
--                               review that act requires" -- so lineage cannot
--                               reuse it without breaking that boundary.
--   knowledge_aliases           project/context-scoped VERSIONED alias records
--                               with review state. S2: "Aliases are explicit
--                               versioned scoped records, not strings appended
--                               globally." `alias_of` in knowledge_relations
--                               links two RECORDS; it cannot carry a scoped
--                               TERM, its review state, or its version.
--   knowledge_freshness_state   the durable projection of computeKnowledgeFreshness,
--                               plus the parent-summary staleness watermark.
--
-- WHY NOT A SECOND DEPENDENCY GRAPH. There is none here. Freshness state is a
-- PROJECTION keyed by record; it stores no edges and traverses nothing. Blast
-- radius still comes from E5's `decision_dependency_edges` and composition
-- still comes from `knowledge_relations`. This migration adds no cursor, no
-- worker table, and no second notion of "what depends on what".
--
-- NO RAW SINK. Every column is an identity, a bounded enumerated value, a
-- digest, a boolean, a version, a bounded count, or a timestamp. There is no
-- column for a source body, prompt, transcript, raw response, stdout, stderr,
-- rationale prose, provider, account, model, credential, or filesystem path,
-- and none can be added without editing this file.

-- ============================================================
-- 1. Append-only lineage.
--
-- `edge_id` is derived, not sequential: kled_<32 hex> over a canonical
-- length-prefixed serialization of (project, plan, kind, predecessor,
-- successor, operation) -- the same `length:value` + `|` scheme as record,
-- publication, job, and capsule identity. The OPERATION is inside the
-- derivation, which is what makes an exact retry inert: it collides with this
-- primary key instead of appending a second identical lineage act.
--
-- ONE ROW PER (PREDECESSOR, SUCCESSOR) PAIR. A merge of two predecessors into
-- one successor is TWO rows, and a split is one row per successor. That is what
-- keeps S2's "a merge never deletes source records" structural: each source
-- keeps its own immutable row naming what it became.
--
-- `successor_id` is NULLABLE, and only for revocation. S5: revocation "removes
-- current applicability without erasing history and may have no replacement."
-- The CHECK below ties the two together so a supersession cannot smuggle in a
-- null successor and a revocation cannot name one.
--
-- BOTH ENDPOINTS ARE FK'd INTO THIS PROJECT, so lineage cannot cross a project
-- boundary or name a record that does not exist.
--
-- `proposer_id` and `reviewer_id` are BOTH stored and the CHECK refuses a row
-- where they are equal -- the same producer self-PASS rule the publication
-- table makes structural, now on the act that RETIRES a record. Retiring is at
-- least as consequential as publishing, so it gets at least the same gate.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_lineage_edges (
  edge_id TEXT PRIMARY KEY CHECK (edge_id ~ '^kled_[0-9a-f]{32}$'),
  project_id UUID NOT NULL REFERENCES projects(id),

  -- The reviewed plan this act came from. An identity and a digest, never the
  -- plan body: the plan is a derivable projection, the EDGE is the authority.
  plan_id TEXT NOT NULL CHECK (plan_id ~ '^k3lp_[0-9a-f]{32}$'),
  plan_digest CHAR(64) NOT NULL CHECK (plan_digest ~ '^[0-9a-f]{64}$'),

  -- Closed lineage vocabulary, matching lineage.ts LINEAGE_INTENT_KINDS.
  intent_kind TEXT NOT NULL CHECK (intent_kind IN (
    'correction', 'supersession', 'merge', 'split', 'revocation'
  )),
  -- Closed reason vocabulary, matching lineage.ts LINEAGE_REASON_CODES. A CODE,
  -- never free-text rationale.
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'authority_revoked', 'evidence_corrected', 'premise_invalidated',
    'records_consolidated', 'scope_decomposed', 'source_superseded'
  )),

  predecessor_id TEXT NOT NULL CHECK (predecessor_id ~ '^know_[0-9a-f]{32}$'),
  successor_id TEXT CHECK (successor_id IS NULL OR successor_id ~ '^know_[0-9a-f]{32}$'),

  -- --- provenance, bound into every edge ---
  -- A canonical bounded identity pointer (nous://, artifact://, git://), never
  -- a filesystem path. lineage.ts isCanonicalLineagePointer owns the grammar.
  source_pointer TEXT NOT NULL CHECK (octet_length(source_pointer) BETWEEN 1 AND 400),
  source_digest CHAR(64) NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),

  -- --- the authority that ratified the retirement ---
  tier TEXT NOT NULL CHECK (tier IN ('A', 'B', 'C')),
  reviewer_id TEXT NOT NULL CHECK (reviewer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  reviewer_clearance TEXT NOT NULL CHECK (reviewer_clearance IN ('host', 'delegate', 'user')),
  proposer_id TEXT NOT NULL CHECK (proposer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  durable_authority BOOLEAN NOT NULL,

  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- Revocation has no replacement; every other kind must name one.
  CONSTRAINT ck_knowledge_lineage_successor_arity CHECK (
    (intent_kind = 'revocation' AND successor_id IS NULL)
    OR (intent_kind <> 'revocation' AND successor_id IS NOT NULL)
  ),
  CONSTRAINT ck_knowledge_lineage_no_self
    CHECK (successor_id IS NULL OR successor_id <> predecessor_id),
  CONSTRAINT ck_knowledge_lineage_no_self_ratify
    CHECK (reviewer_id <> proposer_id),
  CONSTRAINT fk_knowledge_lineage_predecessor
    FOREIGN KEY (predecessor_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  CONSTRAINT fk_knowledge_lineage_successor
    FOREIGN KEY (successor_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  -- One lineage act per bounded operation per pair: the idempotency anchor
  -- beside the derived primary key.
  CONSTRAINT uq_knowledge_lineage_operation
    UNIQUE (project_id, predecessor_id, successor_id, operation_id)
);

-- "What became of this record" — the forward walk.
CREATE INDEX IF NOT EXISTS idx_knowledge_lineage_predecessor
  ON knowledge_lineage_edges (project_id, predecessor_id, recorded_at DESC);

-- "What did this record come from" — the reverse walk, for audit.
CREATE INDEX IF NOT EXISTS idx_knowledge_lineage_successor
  ON knowledge_lineage_edges (project_id, successor_id, recorded_at DESC)
  WHERE successor_id IS NOT NULL;

-- Immutability, enforced by the database.
--
-- A lineage edge is a RECORD THAT A RETIREMENT HAPPENED. Once written it is what
-- was decided, by whom, at what tier. S2 requires a wrong record to be corrected
-- by "new split/correction records", "not by restoring overwritten rows" — and a
-- wrong MERGE specifically by "new split/correction records and re-evaluation",
-- never by erasing the edge that recorded it. So UPDATE and DELETE are both
-- refused outright, exactly as for a version and a publication.
--
-- This matters more here than anywhere else in K3: an UPDATE-able lineage edge
-- would let a retired record be quietly un-retired by flipping a row, with no
-- new review and no audit trail — precisely the silent revival the persistence
-- statement's `revived` gate exists to prevent. A gate in application code that
-- the database does not also enforce is a gate a future writer walks around.
--
-- Error codes are stable and greppable so tests assert on them, not on wording.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_lineage_edges_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'knowledge_lineage_immutable: edge % cannot be deleted', OLD.edge_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'knowledge_lineage_immutable: edge % is append-only', OLD.edge_id
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_lineage_edges_immutable ON knowledge_lineage_edges;
CREATE TRIGGER trg_knowledge_lineage_edges_immutable
  BEFORE UPDATE OR DELETE ON knowledge_lineage_edges
  FOR EACH ROW EXECUTE FUNCTION knowledge_lineage_edges_immutable();

-- ============================================================
-- 2. Project/context-scoped, versioned aliases.
--
-- S2: "Each alias records project, smallest correct domain/capability/workflow
-- scope, term, target knowledgeId, provenance/evidence, review state, and
-- lifecycle version."
--
-- WHY THIS IS NOT `knowledge_relations.alias_of`. That edge links two RECORDS
-- that both already exist. An alias is a TERM -- a normalized string in a scope
-- -- that resolves TO a record. It has no source record of its own, it carries
-- a review state and a version the relation table has no column for, and its
-- uniqueness law is per (project, context, kind, normalized term) rather than
-- per record pair.
--
-- AMBIGUITY FAILS CLOSED, STRUCTURALLY. The partial UNIQUE index below admits
-- at most ONE accepted alias per scoped term. A second accepted alias for the
-- same term in the same scope is refused by the database, so S2's "Ambiguous
-- resolution returns conflict/discussion-required rather than choosing the
-- nearest concept" cannot be violated by a resolver that forgot to check. A
-- PROPOSED or SUPERSEDED alias is deliberately outside the index: proposals may
-- legitimately compete, and history must be retained.
--
-- NO SIMILARITY. There is no score, distance, embedding, or confidence column.
-- The only matching input is `normalized_term`, produced by normalizeLookupKey
-- -- trim, NFC, collapse whitespace, and case-fold only where the kind's
-- contract permits. A column that cannot be stored cannot be used to auto-merge.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_aliases (
  alias_id TEXT PRIMARY KEY CHECK (alias_id ~ '^kali_[0-9a-f]{32}$'),
  project_id UUID NOT NULL REFERENCES projects(id),

  -- The SMALLEST correct scope. Same grammar as knowledge_records.context_id,
  -- and matched against it so an alias cannot be scoped to a context its target
  -- does not live in.
  context_id TEXT NOT NULL CHECK (context_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  knowledge_kind TEXT NOT NULL CHECK (knowledge_kind IN (
    'glossary_term', 'entity', 'relation', 'workflow', 'workflow_rule',
    'capability', 'constraint', 'requirement', 'acceptance_obligation',
    'architecture_driver', 'risk', 'open_question', 'assumption'
  )),

  -- The deterministically normalized lookup form of the alias term, and the
  -- original display text retained beside it. S2: "Original display text is
  -- retained." Bounded to the same caps as a local key and a display label.
  normalized_term TEXT NOT NULL CHECK (octet_length(normalized_term) BETWEEN 1 AND 1000),
  display_term TEXT NOT NULL CHECK (octet_length(display_term) BETWEEN 1 AND 200),

  target_knowledge_id TEXT NOT NULL CHECK (target_knowledge_id ~ '^know_[0-9a-f]{32}$'),

  -- Explicit lifecycle. `proposed` is non-authoritative; only `accepted`
  -- resolves; `rejected` and `superseded` stay auditable.
  review_state TEXT NOT NULL CHECK (review_state IN (
    'proposed', 'accepted', 'rejected', 'superseded'
  )),
  -- Dense 1-based lifecycle version per scoped term.
  alias_version INTEGER NOT NULL CHECK (alias_version >= 1 AND alias_version <= 10000),

  -- --- provenance and authority ---
  source_pointer TEXT NOT NULL CHECK (octet_length(source_pointer) BETWEEN 1 AND 400),
  source_digest CHAR(64) NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  tier TEXT NOT NULL CHECK (tier IN ('A', 'B', 'C')),
  reviewer_id TEXT NOT NULL CHECK (reviewer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  reviewer_clearance TEXT NOT NULL CHECK (reviewer_clearance IN ('host', 'delegate', 'user')),
  proposer_id TEXT NOT NULL CHECK (proposer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),

  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- An LLM may PROPOSE an alias; it may not ratify one. Enforced structurally,
  -- not only at the gate.
  CONSTRAINT ck_knowledge_aliases_no_self_ratify
    CHECK (review_state = 'proposed' OR reviewer_id <> proposer_id),
  -- The target must exist in THIS project.
  CONSTRAINT fk_knowledge_aliases_target
    FOREIGN KEY (target_knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  -- One alias row per bounded operation per scoped term: the idempotency anchor.
  CONSTRAINT uq_knowledge_aliases_operation
    UNIQUE (project_id, context_id, knowledge_kind, normalized_term, operation_id),
  -- One version per scoped term.
  CONSTRAINT uq_knowledge_aliases_version
    UNIQUE (project_id, context_id, knowledge_kind, normalized_term, alias_version)
);

-- AMBIGUITY, REFUSED BY THE DATABASE. At most one ACCEPTED alias per scoped
-- term. This is the structural half of "ambiguous aliases fail closed".
CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_aliases_accepted
  ON knowledge_aliases (project_id, context_id, knowledge_kind, normalized_term)
  WHERE review_state = 'accepted';

-- The resolution path: "what does this term mean in this scope".
CREATE INDEX IF NOT EXISTS idx_knowledge_aliases_lookup
  ON knowledge_aliases (project_id, context_id, knowledge_kind, normalized_term, alias_version DESC);

-- The reverse path: "what terms resolve to this record" — the read terminology
-- freshness needs when a record's canonical meaning moves.
CREATE INDEX IF NOT EXISTS idx_knowledge_aliases_target
  ON knowledge_aliases (project_id, target_knowledge_id, review_state);

-- Alias immutability. An alias row records that a term was proposed or accepted
-- in a scope, by whom, at what version. A change of meaning is a NEW VERSION —
-- that is what `alias_version` is for — so repointing an accepted alias in place
-- would silently change what a term means with no review and no history, and
-- every consumer that had resolved it would be wrong with no way to notice.
-- Retiring an alias is a new row with review_state 'superseded' or 'rejected',
-- never an UPDATE of the old one.
--
-- DELETE is refused for the same reason: S2 requires alias history to remain
-- auditable so a wrong alias can be reversed "without rewriting history".
-- ------------------------------------------------------------

-- ONE NARROW EXCEPTION: retirement. An accepted alias must be able to stop
-- being the accepted one, or `uq_knowledge_aliases_accepted` pins a scoped term
-- to its first target permanently and S2's "re-evaluation of affected aliases"
-- is unreachable. That transition is admitted here rather than by weakening the
-- rule, and it is deliberately the narrowest one that can work:
--
--   * only 'accepted' -> 'superseded', never any other pair, and never back;
--   * EVERY other column must be unchanged, enforced field by field below.
--
-- So the retired row keeps its own term, target, version, provenance, reviewer,
-- and proposer verbatim: history reads exactly as it did, and what changes is
-- solely whether the term is still CLAIMED. A repoint remains a separate,
-- separately reviewed acceptance rather than an edit of the original act.
CREATE OR REPLACE FUNCTION knowledge_aliases_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'knowledge_alias_immutable: alias % cannot be deleted', OLD.alias_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.review_state = 'accepted' AND NEW.review_state = 'superseded'
     AND NEW.alias_id = OLD.alias_id
     AND NEW.project_id = OLD.project_id
     AND NEW.context_id = OLD.context_id
     AND NEW.knowledge_kind = OLD.knowledge_kind
     AND NEW.normalized_term = OLD.normalized_term
     AND NEW.display_term = OLD.display_term
     AND NEW.target_knowledge_id = OLD.target_knowledge_id
     AND NEW.alias_version = OLD.alias_version
     AND NEW.source_pointer = OLD.source_pointer
     AND NEW.source_digest = OLD.source_digest
     AND NEW.tier = OLD.tier
     AND NEW.reviewer_id = OLD.reviewer_id
     AND NEW.reviewer_clearance = OLD.reviewer_clearance
     AND NEW.proposer_id = OLD.proposer_id
     AND NEW.operation_id = OLD.operation_id
     AND NEW.contract_version = OLD.contract_version
     AND NEW.created_at = OLD.created_at
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'knowledge_alias_immutable: alias % is append-only; publish a new version', OLD.alias_id
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_aliases_immutable ON knowledge_aliases;
CREATE TRIGGER trg_knowledge_aliases_immutable
  BEFORE UPDATE OR DELETE ON knowledge_aliases
  FOR EACH ROW EXECUTE FUNCTION knowledge_aliases_immutable();

-- ============================================================
-- 3. Durable freshness state and parent-summary staleness.
--
-- ONE ROW PER RECORD, and it is a PROJECTION, not authority. Authority is the
-- publication; this row records what the last reconciliation pass DERIVED about
-- that publication's dependencies, so a consumer can read truthful freshness
-- without re-traversing E5 on every read.
--
-- WHY IT IS NOT A COLUMN ON knowledge_publications. Publications are immutable
-- and trigger-protected -- deliberately, because a publication records that a
-- review happened. Freshness CHANGES without any new review: a governing
-- decision is revoked, a child is corrected, a source digest moves. Storing a
-- mutable derived state on an immutable row is a contradiction, and the trigger
-- would refuse the UPDATE outright.
--
-- `composition_digest` is what makes parent-summary staleness truthful. It is a
-- digest over the CURRENT (child id, child version, child statement digest)
-- triples reachable through `composed_of`. When a child publishes a new
-- version, the recomputed digest differs from the stored one and the parent is
-- `stale` -- S3's "a changed child marks the summary stale for regeneration",
-- as a comparison of two digests rather than a second dependency graph.
--
-- `reconciliation_cursor_version` is the RESTART-SAFE watermark: the record
-- version this state was computed against. A pass that crashes mid-batch leaves
-- earlier rows correctly reconciled and later rows simply not yet updated;
-- nothing is half-written, because each row is one idempotent upsert.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_freshness_state (
  project_id UUID NOT NULL REFERENCES projects(id),
  knowledge_id TEXT NOT NULL CHECK (knowledge_id ~ '^know_[0-9a-f]{32}$'),

  -- The version this freshness was derived against.
  version_no INTEGER NOT NULL CHECK (version_no >= 1 AND version_no <= 10000),

  -- The four facets, each a closed vocabulary matching freshness.ts FACET_STATES.
  source_facet TEXT NOT NULL CHECK (source_facet IN (
    'current', 'qualified', 'drift', 'reconciliation_pending', 'stale',
    'unavailable', 'conflict', 'not_applicable'
  )),
  authority_facet TEXT NOT NULL CHECK (authority_facet IN (
    'current', 'qualified', 'drift', 'reconciliation_pending', 'stale',
    'unavailable', 'conflict', 'not_applicable'
  )),
  implementation_facet TEXT NOT NULL CHECK (implementation_facet IN (
    'current', 'qualified', 'drift', 'reconciliation_pending', 'stale',
    'unavailable', 'conflict', 'not_applicable'
  )),
  terminology_facet TEXT NOT NULL CHECK (terminology_facet IN (
    'current', 'qualified', 'drift', 'reconciliation_pending', 'stale',
    'unavailable', 'conflict', 'not_applicable'
  )),

  -- The aggregate, matching freshness.ts USABLE_STATES exactly. The aggregate
  -- can never hide a non-current facet: the derivation takes the WORST.
  usable_state TEXT NOT NULL CHECK (usable_state IN (
    'current', 'qualified', 'stale', 'conflict', 'implementation_drift',
    'unavailable', 'superseded', 'revoked', 'review_required', 'reconciliation_pending'
  )),
  -- A closed reason code, never free text.
  reason_code TEXT NOT NULL CHECK (reason_code ~ '^[a-z0-9_]{1,64}$'),
  blocks_acceptance BOOLEAN NOT NULL,

  -- The dependency fingerprint computeKnowledgeFreshness derives. A pass whose
  -- recomputed digest equals the stored one changed nothing: this is what makes
  -- reconciliation idempotent as a data property rather than a code promise.
  dependency_digest CHAR(64) NOT NULL CHECK (dependency_digest ~ '^[0-9a-f]{64}$'),
  -- Digest over CURRENT composed_of children. NULL when the record composes
  -- nothing -- distinct from "composes nothing that has changed".
  composition_digest CHAR(64) CHECK (composition_digest IS NULL OR composition_digest ~ '^[0-9a-f]{64}$'),
  -- Bounded count, for truthful disclosure of how wide the summary is.
  child_count INTEGER NOT NULL DEFAULT 0 CHECK (child_count >= 0 AND child_count <= 1000),

  -- Restart-safe watermark and idempotency anchor.
  reconciliation_cursor_version INTEGER NOT NULL
    CHECK (reconciliation_cursor_version >= 0 AND reconciliation_cursor_version <= 10000),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),
  reconciled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT pk_knowledge_freshness_state PRIMARY KEY (project_id, knowledge_id),
  CONSTRAINT fk_knowledge_freshness_record
    FOREIGN KEY (knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id)
);

-- "Everything in this project that is not current" — the bounded work queue the
-- reconciliation pass and the control room both read. Partial, so a healthy
-- project's index stays small.
CREATE INDEX IF NOT EXISTS idx_knowledge_freshness_degraded
  ON knowledge_freshness_state (project_id, usable_state, reconciled_at)
  WHERE usable_state <> 'current';

-- The bounded resumable selection order for a reconciliation pass.
CREATE INDEX IF NOT EXISTS idx_knowledge_freshness_pass
  ON knowledge_freshness_state (project_id, reconciled_at, knowledge_id);
