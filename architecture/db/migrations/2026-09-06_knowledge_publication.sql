-- K3-B reviewed publication, typed composition, and E5 dependency wiring.
--
-- Forward-only. Alters no already-applied file. It follows
-- 2026-09-05_knowledge_canonical_identity.sql, whose tables it references, and
-- owns TWO structural concerns plus ONE additive extension of an existing one:
--
--   knowledge_publications  the reviewed act that turns an admitted version
--                           into accepted meaning. Append-only.
--   knowledge_relations     the typed composition edges published alongside it.
--   decision_dependency_edges
--                           EXTENDED, not replaced: `knowledge` joins the
--                           existing dependent-kind CHECK.
--
-- WHY PUBLICATION IS A SEPARATE TABLE FROM A VERSION.
-- 2026-09-05 made a statement DURABLE; it did not make it AUTHORITY.
-- DEFINITION_OF_DONE K3 opens with "Validated candidates remain
-- non-authoritative until deterministic publication rules or explicit lifecycle
-- review/ratification accept the applicable record class". A boolean column on
-- the version row would collapse the two: the K2 worker that wrote the
-- statement would be one UPDATE away from ratifying it, which is exactly the
-- producer self-PASS the same section forbids. A separate append-only table
-- makes "who accepted this, at what tier, under what authority" a row that
-- exists or does not, written by a different actor than the one who asserted it.
--
-- WHY THE E5 GRAPH IS EXTENDED RATHER THAN DUPLICATED.
-- 2026-08-14_decision_invalidation.sql already owns the project dependency
-- graph, its worker, its bounded resumable traversal, its dead-letter
-- quarantine, and its settled xid8 watermark. A parallel
-- `knowledge_dependency_edges` would mean a revoked decision invalidated its
-- plan dependents through one traversal and its knowledge dependents through
-- another — two cursors, two quarantine paths, two chances to disagree about
-- blast radius, and one of them silently missing rows. So this migration adds
-- exactly one member to an existing CHECK and writes into the existing table.
-- No new graph, no new worker, no new cursor.
--
-- NO RAW SINK. Twenty-one columns across both new tables, each an identity, a
-- bounded enumerated value, a boolean, a version, or a timestamp. There is no
-- column for a source body, prompt, transcript, raw response, stdout, stderr,
-- rationale prose, provider, account, model, credential, or filesystem path,
-- and none can be added without editing this file. Note in particular that
-- there is no `rationale` column: S5 keeps bounded rationale on the DECISION,
-- and knowledge "references active decision IDs/versions rather than
-- duplicating their full rationale".

-- ============================================================
-- 1. The reviewed publication.
--
-- `publication_id` is derived, not sequential: kpub_<32 hex> over a canonical
-- length-prefixed serialization of (project, knowledge, version, operation),
-- the same `length:value` + `|` scheme as job, capsule, and record identity.
-- The OPERATION is inside the derivation, which is what makes an exact retry
-- inert — it collides with this primary key instead of appending a second
-- publication of the same version.
--
-- (knowledge_id, version_no) is a composite FK to knowledge_record_versions,
-- so a publication CANNOT name a statement that was never admitted. Authority
-- resting on a version that does not exist is not authority.
--
-- `reviewer_id` and `producer_id` are BOTH stored, and the CHECK below refuses
-- a row where they are equal. That is the producer self-PASS rule made
-- structural: the adapter's `evaluateAuthority` gate already refuses it, but an
-- adapter is application code and a future writer may not be this one.
--
-- `tier` and `reviewer_clearance` are enumerated against the SAME closed
-- vocabularies as lib/lifecycle/decision-authority.ts. Enumerated here rather
-- than left open so an unknown tier or clearance cannot enter durable state and
-- be read back later as though it had been checked.
--
-- `durable_authority` is RECORDED rather than recomputed by readers. A later
-- tier-policy change must not retroactively restate what a past publication
-- claimed; the row says what was true when it was written.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_publications (
  publication_id TEXT PRIMARY KEY CHECK (publication_id ~ '^kpub_[0-9a-f]{32}$'),
  project_id UUID NOT NULL REFERENCES projects(id),
  knowledge_id TEXT NOT NULL CHECK (knowledge_id ~ '^know_[0-9a-f]{32}$'),
  version_no INTEGER NOT NULL CHECK (version_no >= 1 AND version_no <= 10000),

  -- --- the authority this act carried ---
  tier TEXT NOT NULL CHECK (tier IN ('A', 'B', 'C')),
  reviewer_id TEXT NOT NULL CHECK (reviewer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  reviewer_clearance TEXT NOT NULL CHECK (reviewer_clearance IN ('host', 'delegate', 'user')),
  producer_id TEXT NOT NULL CHECK (producer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  durable_authority BOOLEAN NOT NULL,
  -- The active decision this record rests on, when one governs it. An IDENTITY,
  -- never rationale text. NULL means no decision governs the record, which is
  -- different from "the decision is unknown" and is why there is no sentinel.
  governing_decision_id TEXT
    CHECK (governing_decision_id IS NULL OR governing_decision_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),

  -- --- bounded batch/operation identity ---
  batch_id TEXT NOT NULL CHECK (batch_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- The version must exist, AND belong to this project. Without the project in
  -- the composite, a publication could name project B's statement while sitting
  -- in project A, and every project-filtered read would quietly disagree.
  CONSTRAINT fk_knowledge_publications_version
    FOREIGN KEY (knowledge_id, version_no)
    REFERENCES knowledge_record_versions (knowledge_id, version_no),
  CONSTRAINT fk_knowledge_publications_record
    FOREIGN KEY (knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  -- Producer self-PASS, refused by the database rather than only by the gate.
  CONSTRAINT ck_knowledge_publications_no_self_ratify
    CHECK (reviewer_id <> producer_id),
  -- One publication per bounded operation per record version. The idempotency
  -- anchor beside the derived primary key: a caller that derives the id
  -- differently still cannot publish the same operation twice.
  CONSTRAINT uq_knowledge_publications_operation
    UNIQUE (project_id, knowledge_id, version_no, operation_id),
  -- Named so the relation table can reference the composite and inherit project
  -- containment structurally, the same idiom the version table uses.
  CONSTRAINT uq_knowledge_publications_id_project
    UNIQUE (publication_id, project_id)
);

-- "What is currently published for this record" — newest first. Also the probe
-- a resolver uses to find the current publication without scanning history.
CREATE INDEX IF NOT EXISTS idx_knowledge_publications_current
  ON knowledge_publications (project_id, knowledge_id, version_no DESC);

-- "Everything published in one reviewed batch" — the grouped review surface S3
-- requires, without a scan.
CREATE INDEX IF NOT EXISTS idx_knowledge_publications_batch
  ON knowledge_publications (project_id, batch_id, published_at);

-- "Which publications rest on this decision" — the read the reconciliation lane
-- needs when a governing decision moves. Partial: a record with no governing
-- decision is not a dependent and does not belong in the index.
CREATE INDEX IF NOT EXISTS idx_knowledge_publications_decision
  ON knowledge_publications (project_id, governing_decision_id)
  WHERE governing_decision_id IS NOT NULL;

-- ============================================================
-- 2. Typed composition relations.
--
-- REFERENCES, NEVER BODIES. S3: "Composition uses typed relations and stable
-- child IDs rather than copying child bodies." Every column below is an
-- identity, an enumerated type, a boolean, or a timestamp. There is no column a
-- child statement could be copied into, which is what keeps a parent summary a
-- projection over CURRENT child ids rather than a frozen snapshot of what they
-- once said — and therefore what lets "a changed child marks the summary stale
-- for regeneration" be true rather than aspirational.
--
-- The vocabulary is COMPOSITION only. `merged_into`, `supersedes`, and
-- `split_from` are deliberately absent: those are LINEAGE, they change which
-- record is current, and admitting one as an ordinary relation would let an
-- edge quietly retire a record without the lineage review that act requires.
--
-- BOTH ENDPOINTS ARE FK'd INTO THIS PROJECT. Source and target each reference
-- (knowledge_id, project_id), so an edge cannot point at a record that does not
-- exist, and cannot cross a project boundary. That is what makes "no dangling
-- edge may survive" a database property; the adapter's required-reference gate
-- decides WHETHER to publish, and these constraints guarantee the result.
--
-- `required` records which half of the atomicity rule the edge fell under, so a
-- later reader can tell a structural parent/child from a best-effort link
-- without re-deriving it from the publication that wrote it.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_relations (
  project_id UUID NOT NULL REFERENCES projects(id),
  publication_id TEXT NOT NULL CHECK (publication_id ~ '^kpub_[0-9a-f]{32}$'),
  source_knowledge_id TEXT NOT NULL CHECK (source_knowledge_id ~ '^know_[0-9a-f]{32}$'),
  relation_type TEXT NOT NULL CHECK (relation_type IN (
    'alias_of', 'composed_of', 'conflicts_with', 'related_distinct'
  )),
  target_knowledge_id TEXT NOT NULL CHECK (target_knowledge_id ~ '^know_[0-9a-f]{32}$'),
  required BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- One typed edge per ordered pair. The SAME target under a DIFFERENT type is
  -- a legitimate second row — "related to X" and "conflicts with X" are
  -- distinct assertions — while the same edge twice is not.
  CONSTRAINT pk_knowledge_relations
    PRIMARY KEY (project_id, source_knowledge_id, relation_type, target_knowledge_id),
  -- A degenerate one-node cycle, refused structurally.
  CONSTRAINT ck_knowledge_relations_no_self
    CHECK (source_knowledge_id <> target_knowledge_id),
  CONSTRAINT fk_knowledge_relations_publication
    FOREIGN KEY (publication_id, project_id)
    REFERENCES knowledge_publications (publication_id, project_id),
  CONSTRAINT fk_knowledge_relations_source
    FOREIGN KEY (source_knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id),
  CONSTRAINT fk_knowledge_relations_target
    FOREIGN KEY (target_knowledge_id, project_id)
    REFERENCES knowledge_records (knowledge_id, project_id)
);

-- The composition traversal direction: "what is this record composed of".
-- Project-scoped first so another project's edges are never scanned.
CREATE INDEX IF NOT EXISTS idx_knowledge_relations_source
  ON knowledge_relations (project_id, source_knowledge_id, relation_type);

-- The REVERSE direction: "what depends on this record". This is the read the
-- staleness rule needs — a changed child must find its parents — and without
-- it that lookup is a full scan of the project's edges.
CREATE INDEX IF NOT EXISTS idx_knowledge_relations_target
  ON knowledge_relations (project_id, target_knowledge_id, relation_type);

-- ============================================================
-- 3. Immutability, enforced by the database.
--
-- A publication is a RECORD THAT A REVIEW HAPPENED. Once written it is what was
-- accepted, by whom, at what tier. Correcting it is a new lineage act — S2
-- requires a wrong record to be corrected by "new split/correction records",
-- "not by restoring overwritten rows" — so UPDATE and DELETE are both refused
-- outright, exactly as for a version.
--
-- Relations are refused UPDATE for the same reason: an edge's type or target
-- changing in place would silently restate what a past publication composed.
-- DELETE is likewise refused, so a retired composition is expressed by a new
-- publication rather than by erasing the old edge.
--
-- Error codes are stable and greppable so tests assert on them, not on wording.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_publications_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'knowledge_publication_immutable: publication % cannot be deleted', OLD.publication_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'knowledge_publication_immutable: publication % is append-only', OLD.publication_id
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_publications_immutable ON knowledge_publications;
CREATE TRIGGER trg_knowledge_publications_immutable
  BEFORE UPDATE OR DELETE ON knowledge_publications
  FOR EACH ROW EXECUTE FUNCTION knowledge_publications_immutable();

CREATE OR REPLACE FUNCTION knowledge_relations_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'knowledge_relation_immutable: relation %->% cannot be deleted', OLD.source_knowledge_id, OLD.target_knowledge_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'knowledge_relation_immutable: relation %->% is append-only', OLD.source_knowledge_id, OLD.target_knowledge_id
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_relations_immutable ON knowledge_relations;
CREATE TRIGGER trg_knowledge_relations_immutable
  BEFORE UPDATE OR DELETE ON knowledge_relations
  FOR EACH ROW EXECUTE FUNCTION knowledge_relations_immutable();

-- ============================================================
-- 4. `knowledge` joins the EXISTING E5 dependent kinds.
--
-- This is the whole E5 integration: one additive member on one existing CHECK.
-- After it, a published record that names a governing decision is an ordinary
-- dependent in the graph 2026-08-14 created, and every E5 behaviour already
-- proven applies to it unchanged — bounded resumable traversal, atomic
-- dead-letter quarantine, the settled xid8 watermark, and
-- `stale_requires_revalidation` on supersession or revocation. No knowledge-
-- specific worker, cursor, or traversal exists, and none should be added.
--
-- The constraint is DROPped and re-ADDed because PostgreSQL cannot widen a
-- CHECK in place. That is not a durable drop: the constraint is immediately
-- recreated in the same transaction with a strictly LARGER accepted set, so no
-- existing row can fail it and no window exists in which the column is
-- unconstrained. Guarded by a catalog probe so the migration is re-runnable and
-- so it cannot fail on a database where the constraint was already widened.
-- ------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'decision_dependency_edges_dependent_kind_check'
       AND conrelid = 'decision_dependency_edges'::regclass
  ) THEN
    ALTER TABLE decision_dependency_edges
      DROP CONSTRAINT decision_dependency_edges_dependent_kind_check;
  END IF;

  ALTER TABLE decision_dependency_edges
    ADD CONSTRAINT decision_dependency_edges_dependent_kind_check
    CHECK (dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge'));
END;
$$;
