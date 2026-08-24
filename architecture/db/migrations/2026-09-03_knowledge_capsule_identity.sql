-- K2 crash-safe capsule dispatch identity.
--
-- Forward-only. Alters no already-applied file. ONE structural concern only:
-- the durable identity of a bounded capsule that was dispatched for a leased
-- K1 job, so a result arriving later — through `submit_result`, after a crash,
-- or from a straggler holder — can be matched back to the EXACT capsule Nous
-- asked for, and to nothing else.
--
-- Why this table and not columns on knowledge_jobs:
--
--   A job is leased ONCE per attempt but may drive MORE THAN ONE bounded
--   operation, each with its own idempotency key. Capsule identity is therefore
--   keyed by (project, job, operation), which is strictly finer than the job
--   row. Widening knowledge_jobs would force one capsule per job and make the
--   second operation silently overwrite the first — which is precisely the
--   substitution `capsule_digest` exists to prevent.
--
--   It also keeps the K1 lease row's meaning intact: knowledge_jobs answers
--   "who may work on this", this table answers "what was actually sent". A row
--   here is NOT a lease and grants no authority; it is a durable receipt.
--
-- ZERO RAW DATA. Every one of the thirteen columns is an identity, a digest, a
-- version, a bounded integer, or a timestamp. There is no column for a capsule
-- body, source body, prompt, transcript, result, proposal, statement, provider,
-- account, model, credential, stdout, stderr, or filesystem path, and none can
-- be added without editing this file. `architecture/src/lib/knowledge/
-- k2-transport.ts` says of the record it hands over: "there is no statement, no
-- body, no prompt, no provider, and no path, so persisting it can never violate
-- §9.2 whatever table it eventually lands in". This is that table, and the
-- claim is structural here rather than a caller convention.
--
-- The capsule BODY is deliberately absent even though it is bounded and
-- harness-neutral: `capsule_digest` already identifies it exactly, the capsule
-- is re-derivable from the job identity plus the §7 binding, and storing it
-- would duplicate the source-identity surface for no additional proof.

-- ============================================================
-- 1. Reference target for the project-scoped capsule FK.
--
-- knowledge_jobs.job_id is already the PRIMARY KEY, so this UNIQUE constraint
-- adds NO new restriction to that table — every row that satisfies the primary
-- key satisfies it. It exists solely so a child table can name the composite
-- (job_id, project_id) in a FOREIGN KEY, which is what makes cross-project
-- isolation STRUCTURAL rather than a caller convention: a capsule row can only
-- ever name a job that already belongs to its own project.
--
-- Referencing knowledge_jobs(job_id) alone would NOT achieve this. A capsule
-- row could then carry project B's project_id while pointing at project A's
-- job, and every read that filters on project_id would quietly return nothing
-- while the row sat there linking two projects. The composite is the fence.
--
-- Same guarded ADD CONSTRAINT idiom as uq_evidence_bindings_id_project in
-- 2026-09-01_evidence_binding_admission.sql: additive, re-runnable, and it
-- changes no existing column, check, trigger, or index.
-- ------------------------------------------------------------

DO $$ BEGIN
  ALTER TABLE knowledge_jobs
    ADD CONSTRAINT uq_knowledge_jobs_job_project UNIQUE (job_id, project_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
END $$;

-- ============================================================
-- 2. The capsule dispatch identity itself.
--
-- Exactly thirteen columns, and the count is the contract:
--
--   identity of the operation   project_id, job_id, operation_id
--   identity of the capsule     capsule_id, capsule_digest
--   §7 source / derivation law  source_digest, schema_version,
--                               capsule_contract_version
--   the fence it was written    lease_id, attempt, lease_epoch, generation
--     under
--   when it became durable      recorded_at
--
-- `operation_id` is part of the key, not a payload: `readExpectedCapsule` in
-- k2-transport.ts is called with exactly {projectId, jobId,
-- operationIdempotencyKey}, so the primary key below IS that read.
--
-- `lease_id` is the K1 `lease_holder_id`. K2 names it `leaseId` and K1 names it
-- `lease_holder_id`; they are the same identity, and the fenced write in
-- section 3 joins on that equality rather than trusting either name.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_capsule_identity (
  -- --- identity of the operation (the primary key) ---
  project_id UUID NOT NULL REFERENCES projects(id),
  job_id TEXT NOT NULL CHECK (job_id ~ '^job_[0-9a-f]{32}$'),
  -- The caller's bounded idempotency key for ONE semantic operation. Two
  -- operations over the same job are two capsules, never a dedupe.
  operation_id TEXT NOT NULL CHECK (operation_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),

  -- --- identity of the capsule ---
  -- kcap_<32 hex> from buildSemanticCapsule. Derived from a canonical
  -- key-sorted serialization, so the same facts always derive the same id.
  capsule_id TEXT NOT NULL CHECK (capsule_id ~ '^kcap_[0-9a-f]{32}$'),
  -- The full sha256 over that same canonical serialization. Stored ALONGSIDE
  -- capsule_id rather than instead of it: capsule_id is a 128-bit prefix, and a
  -- result is graded against both, so a prefix collision cannot admit a result
  -- addressed to a different capsule.
  capsule_digest CHAR(64) NOT NULL CHECK (capsule_digest ~ '^[0-9a-f]{64}$'),

  -- --- §7 source identity and the derivation law ---
  -- The §7 content digest of the source the capsule was derived over — the same
  -- digest knowledge_jobs.content_digest carries and the same content-identity
  -- law the artifact tables use. Without it capsule_digest is opaque: a reader
  -- could not tell which authenticated bytes a recorded capsule spoke about
  -- without re-deriving the whole capsule.
  source_digest CHAR(64) NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  -- The capsule derivation law in force when this identity was frozen. If the
  -- capsule contract moves, the same facts derive a DIFFERENT capsule_id; the
  -- version recorded here is what makes that a legible version change rather
  -- than an unexplained identity conflict.
  capsule_contract_version TEXT NOT NULL
    CHECK (capsule_contract_version ~ '^[A-Za-z0-9_./:-]{1,64}$'),

  -- --- the lease fence this identity was written under ---
  -- K1's lease_holder_id. Recorded so a straggler's late write is visibly a
  -- DIFFERENT holder rather than an anonymous retry.
  lease_id TEXT NOT NULL CHECK (lease_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  -- Bounded, and strictly increasing under the section 3 trigger. An unbounded
  -- attempt counter is a retry loop, not a lease.
  attempt INTEGER NOT NULL CHECK (attempt >= 1 AND attempt <= 1000),
  -- Copied from the live job row by the fenced write, never from the caller: a
  -- caller-supplied epoch or generation would let a stale holder claim to be
  -- current simply by asserting it.
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 1),
  generation INTEGER NOT NULL CHECK (generation >= 1),

  -- --- when the CURRENT attempt's identity became durable ---
  -- Not the first-ever record: a superseding attempt is a new dispatch, and
  -- this is the instant that dispatch became crash-safe. Always the DATABASE
  -- clock, never a worker's.
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  -- One capsule identity per (project, operation) on one job. This IS the
  -- idempotency anchor: an exact retry collides here and cannot write a second
  -- identity for work already dispatched.
  CONSTRAINT pk_knowledge_capsule_identity
    PRIMARY KEY (project_id, job_id, operation_id),
  -- Cross-project isolation enforced by the database. A capsule row can only
  -- name a job already in its own project; a borrowed job_id from another
  -- project fails the constraint rather than creating a cross-project link.
  CONSTRAINT fk_knowledge_capsule_identity_job_in_project
    FOREIGN KEY (job_id, project_id) REFERENCES knowledge_jobs(job_id, project_id)
);

-- "Which capsule identity is this, and was it ours" — the reverse lookup used
-- when a result arrives carrying a capsule id. Project-scoped so a capsule id
-- from another project reads as absent rather than as someone else's dispatch.
CREATE INDEX IF NOT EXISTS idx_knowledge_capsule_identity_capsule
  ON knowledge_capsule_identity (project_id, capsule_id);

-- Per-job scan: every bounded operation dispatched for one job, oldest first.
CREATE INDEX IF NOT EXISTS idx_knowledge_capsule_identity_job
  ON knowledge_capsule_identity (project_id, job_id, recorded_at);

-- ============================================================
-- 3. Forward-only supersession, enforced by the database.
--
-- The adapter's upsert already refuses to overwrite a conflicting identity, but
-- an adapter is application code and a future writer may not be this one. These
-- are the rules that must hold no matter who issues the UPDATE:
--
--   * The identity of the operation and of the capsule is IMMUTABLE. Letting
--     capsule_id, capsule_digest, or source_digest be rewritten would mean a
--     recorded dispatch could silently come to describe a DIFFERENT capsule
--     than the one a host actually received — so a result that should be
--     refused as `result_capsule_mismatch` would instead be graded and
--     admitted. That is the exact substitution content-addressing prevents.
--   * `attempt` may only INCREASE. A newer attempt supersedes an older one; an
--     older attempt writing over a newer one is a straggler landing work the
--     lease already fenced out.
--   * (generation, lease_epoch) may never go BACKWARDS. A new generation is a
--     new lease scope and a bumped epoch is a new acquisition, so a decrease
--     means a dead holder's fence is being restored over a live one.
--
-- The error code is stable and greppable so tests assert on it, not on wording.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION knowledge_capsule_identity_forward_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.project_id <> OLD.project_id
     OR NEW.job_id <> OLD.job_id
     OR NEW.operation_id <> OLD.operation_id
     OR NEW.capsule_id <> OLD.capsule_id
     OR NEW.capsule_digest <> OLD.capsule_digest
     OR NEW.source_digest <> OLD.source_digest
     OR NEW.schema_version <> OLD.schema_version
     OR NEW.capsule_contract_version <> OLD.capsule_contract_version THEN
    RAISE EXCEPTION 'knowledge_capsule_forward_only: capsule identity for job % operation % is immutable', OLD.job_id, OLD.operation_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.attempt <= OLD.attempt THEN
    RAISE EXCEPTION 'knowledge_capsule_forward_only: attempt % cannot supersede attempt %', NEW.attempt, OLD.attempt
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.generation, NEW.lease_epoch) < (OLD.generation, OLD.lease_epoch) THEN
    RAISE EXCEPTION 'knowledge_capsule_forward_only: lease fence for job % cannot move backwards', OLD.job_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_capsule_identity_forward_only ON knowledge_capsule_identity;
CREATE TRIGGER trg_knowledge_capsule_identity_forward_only
  BEFORE UPDATE ON knowledge_capsule_identity
  FOR EACH ROW EXECUTE FUNCTION knowledge_capsule_identity_forward_only();
