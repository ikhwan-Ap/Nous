-- K1 durable job/cursor/lease persistence, plus the generic evidence
-- publication reservation the crash-safe publication core (c3467da) is gated on.
--
-- Forward-only. Alters no already-applied file. Three STRUCTURALLY INDEPENDENT
-- concerns live here; they share no foreign key, column, trigger, or lifecycle
-- with each other, and each references only the pre-existing project/evidence
-- authority tables:
--
--   1. knowledge_jobs        — K1 durable job identity + one-winner lease.
--   2. knowledge_job_cursor  — K1 per-project restart position.
--   3. evidence_publication_reservations — Task 415, generic reserve/finalize.
--
-- Section 3 is deliberately NOT coupled to section 1: an evidence body being
-- published is not a semantic job, and a K1 job never needs to know a body was
-- staged. Coupling them would make the K1 job schema depend on filesystem
-- publication, which is exactly the boundary c3467da keeps.
--
-- ZERO RAW DATA. No table here has a column for a prompt, transcript, stdout,
-- stderr, source body, model request/response, secret, or filesystem path.
-- Section 3 in particular stores the digest and byte size ONLY: the destination
-- is derived by the publication lane from nousRoot + slug + digest, so a stored
-- path would be both redundant and a durable leak of host layout.

-- ============================================================
-- 1. K1 durable job identity and lease.
--
-- The primary key is the FROZEN identity `deriveKnowledgeJobIdentity` returns:
-- sha256 over length-prefixed project + evidence + digest + size + class +
-- schema version, rendered `job__<32 hex>`. Consequences that the acceptance
-- suite proves against real PostgreSQL rather than merely asserting here:
--
--   * An EXACT retry derives the same job_id and collides on this primary key,
--     so `ON CONFLICT DO NOTHING` makes re-enqueue inert. Idempotency is a
--     property of the identity, not of a nullable dedupe column.
--   * CHANGED evidence (different digest, byte size, binding, class, or schema
--     version) derives a DIFFERENT job_id and therefore a NEW row. Old work is
--     never silently reused for new bytes.
--
-- Cross-project isolation is STRUCTURAL, not a caller convention: the composite
-- foreign key (evidence_id, project_id) -> evidence_bindings(id, project_id)
-- means a job can only ever name a binding that already belongs to its own
-- project. The uq_evidence_bindings_id_project key it targets already exists
-- (2026-09-01_evidence_binding_admission.sql), so no constraint surface of a
-- table this migration does not own is changed.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_jobs (
  -- job_<32 hex> from deriveKnowledgeJobIdentity. Not a surrogate key: it IS
  -- the identity, so a second row for the same source is impossible.
  job_id TEXT PRIMARY KEY CHECK (job_id ~ '^job_[0-9a-f]{32}$'),
  project_id UUID NOT NULL REFERENCES projects(id),
  evidence_id TEXT NOT NULL,
  -- Lowercase SHA-256 over raw bytes plus byte size: the same content identity
  -- law the artifact/content tables use. Both participate in job_id.
  content_digest CHAR(64) NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  -- Closed eligible K1 source classes (MASTER_PLAN §9.3). A discovery-provenance
  -- class is deliberately not admissible here.
  source_class TEXT NOT NULL CHECK (source_class IN (
    'accepted_discovery_checkpoint', 'prd_requirement', 'architecture',
    'schema_api_contract', 'ratified_decision'
  )),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'leased', 'completed', 'failed')),
  -- The job's incarnation. A new generation is a NEW lease scope, so a lease
  -- granted under an older generation can never fence work in a newer one.
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  lease_holder_id TEXT CHECK (lease_holder_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  -- Monotonic within a generation. Bumped on every acquisition of a free or
  -- EXPIRED lease, which is what makes a paused holder's epoch permanently
  -- stale and its late completion unlandable.
  lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A held lease is meaningless without an expiry: an expiry-less holder could
  -- never be evicted and the job would be permanently stuck. The pair is
  -- therefore all-or-nothing.
  CONSTRAINT chk_knowledge_jobs_lease_pairing
    CHECK ((lease_holder_id IS NULL) = (lease_expires_at IS NULL)),
  -- A lease implies a bumped epoch. Holding a lease at epoch 0 would mean the
  -- completion fence could be satisfied by a worker that never acquired.
  CONSTRAINT chk_knowledge_jobs_lease_epoch_advanced
    CHECK (lease_holder_id IS NULL OR lease_epoch >= 1),
  -- Cross-project isolation enforced by the database, not caller discipline: a
  -- job can only name an evidence binding already in its own project.
  CONSTRAINT fk_knowledge_jobs_evidence_in_project
    FOREIGN KEY (evidence_id, project_id) REFERENCES evidence_bindings(id, project_id)
);

-- The worker's claim scan: oldest claimable job in one project. Partial, so
-- terminal rows never enter the index and the queue does not degrade as
-- completed work accumulates.
CREATE INDEX IF NOT EXISTS idx_knowledge_jobs_claimable
  ON knowledge_jobs (project_id, created_at, job_id)
  WHERE state IN ('pending', 'leased');

-- Evidence-driven lookup: "is there already a job for this exact source".
CREATE INDEX IF NOT EXISTS idx_knowledge_jobs_evidence
  ON knowledge_jobs (project_id, evidence_id, content_digest);

-- ------------------------------------------------------------
-- 2. K1 restart position (per project).
--
-- This is a RESTART WATERMARK, not a ledger id-cursor, and the distinction is
-- load-bearing. 2026-08-28_ledger_worker_watermarks.sql documents at length why
-- an id-ordered read over nous_events silently drops events: BIGSERIAL ids are
-- allocated before commit, so id order is independent of commit order, and a
-- worker that advances past a not-yet-committed id excludes it forever.
--
-- That failure mode CANNOT occur here, because this cursor never selects work.
-- Job selection is STATE-based (`state IN ('pending','leased')` against the
-- partial index above), so a job committed late is simply picked up on the next
-- pass regardless of where the cursor stands. The cursor records progress for
-- restart visibility and bounded resumption only; it is never a filter that can
-- exclude a row. No watermark_snapshot_xmax column is added for exactly this
-- reason — copying one here would imply a commit-visibility barrier this lane
-- does not need and would invite a future reader to make selection depend on it.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_job_cursor (
  project_id UUID PRIMARY KEY REFERENCES projects(id),
  -- The last job this lane finished, for restart visibility. Never a filter.
  last_job_id TEXT CHECK (last_job_id ~ '^job_[0-9a-f]{32}$'),
  last_completed_at TIMESTAMPTZ,
  processed_count BIGINT NOT NULL DEFAULT 0 CHECK (processed_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- 3. Task 415 — generic evidence publication reservation.
--
-- Closes the SCHEMA CEILING named at the bottom of
-- architecture/src/lib/evidence/evidence-publication.ts. That module implements
-- prepare -> admit -> publish -> finalize against INJECTED reserve/read/
-- finalize/listUnfinalized callbacks and states it must not be wired live until
-- two gaps close. Both are closed here, in a table of its own rather than by
-- widening artifact_registry:
--
--   (a) "admitted but not yet available" was inexpressible. artifact_registry
--       .lifecycle_state has no `reserved`, and reusing `generated` would make a
--       reserved-but-unpublished row indistinguishable from a normal generated
--       artifact — letting a reader treat unfinalized bytes as evidence, which
--       is precisely what finalize exists to prevent. A separate table keeps
--       artifact_registry's meaning intact: a row here is NOT an artifact, and
--       nothing joins it into evidence until the publication lane promotes it.
--   (b) reserve had no database-level idempotency anchor, so crash-atomicity
--       depended on the module's read-then-reserve. uq_evidence_publication_op
--       below is that anchor.
--
-- This table is INDEPENDENT of sections 1-2: no foreign key, no shared column,
-- no trigger in common. It references only `projects`.
--
-- No path, no body, no filename. The publication lane derives its destination
-- from nousRoot + validated slug + digest and actively REJECTS a caller-supplied
-- destination, so a stored path would be redundant and a durable leak of host
-- filesystem layout.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS evidence_publication_reservations (
  id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  project_id UUID NOT NULL REFERENCES projects(id),
  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  -- The exact bytes this reservation admits. A retry declaring a DIFFERENT
  -- digest or size for the same operation is a conflict, not a dedupe: the
  -- adapter compares these two columns against the existing row and returns
  -- ok:false so the publication lane's `reservation_conflict` path fires.
  digest CHAR(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  -- The availability state artifact_registry cannot express. `reserved` means
  -- admitted but NOT available; only `finalized` means the bytes are evidence.
  state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'finalized')),
  finalized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The state and its timestamp cannot disagree. A `finalized` row without a
  -- finalized_at (or the reverse) would make "is this available" ambiguous,
  -- and availability is the one question this table exists to answer.
  CONSTRAINT chk_evidence_publication_finalized_at
    CHECK ((state = 'finalized') = (finalized_at IS NOT NULL)),
  -- (b) above: the crash-atomic idempotency anchor. Project-scoped, so the same
  -- operation id in two projects is two distinct reservations and one project
  -- can never dedupe onto another's row.
  CONSTRAINT uq_evidence_publication_op UNIQUE (project_id, operation_id)
);

-- Recovery scan input: reservations admitted but never finalized (the
-- crash-after-admit window). Partial — finalized rows are not recovery work.
CREATE INDEX IF NOT EXISTS idx_evidence_publication_unfinalized
  ON evidence_publication_reservations (project_id, created_at, id)
  WHERE state = 'reserved';

-- Forward-only state machine, enforced by the database rather than by adapter
-- discipline. reserved -> finalized is the ONLY legal transition:
--   * finalized -> reserved would make already-published evidence un-available
--     again, stranding bytes that readers may already have cited.
--   * A digest/size/project/operation rewrite would let a finalized reservation
--     silently come to describe DIFFERENT bytes than the ones that were
--     verified at finalize time — the exact substitution content-addressing
--     exists to prevent.
-- The error code is stable and greppable so tests assert on it, not on wording.
CREATE OR REPLACE FUNCTION evidence_publication_reservations_forward_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'finalized' AND NEW.state <> 'finalized' THEN
    RAISE EXCEPTION 'evidence_publication_forward_only: finalized reservation % cannot return to %', OLD.id, NEW.state
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.project_id <> OLD.project_id
     OR NEW.operation_id <> OLD.operation_id
     OR NEW.digest <> OLD.digest
     OR NEW.size_bytes <> OLD.size_bytes THEN
    RAISE EXCEPTION 'evidence_publication_forward_only: reservation % identity is immutable', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_evidence_publication_forward_only ON evidence_publication_reservations;
CREATE TRIGGER trg_evidence_publication_forward_only
  BEFORE UPDATE ON evidence_publication_reservations
  FOR EACH ROW EXECUTE FUNCTION evidence_publication_reservations_forward_only();
