#!/usr/bin/env tsx
/**
 * run-acceptance.ts — Nous lifecycle MVP acceptance harness orchestrator.
 *
 * Brings up nothing by itself. It expects the disposable local acceptance
 * PostgreSQL cluster from `local-pg.ts` to already be reachable, and it runs
 * migrations + a named list of integration suites against THAT database only.
 *
 * HARD SAFETY (fail closed):
 *   * Refuses to start unless NOUS_ACCEPTANCE_DATABASE_URL is explicitly set
 *     AND resolves to exactly the local acceptance target
 *     (127.0.0.1:55433/nous_acceptance). Anything else aborts before any
 *     connection is opened. `localhost` / `::1` are rejected: the cluster
 *     binds 127.0.0.1 only, and localhost may resolve to ::1 first.
 *   * Refuses if that URL equals NOUS_DATABASE_URL or
 *     NOUS_WORKER_DATABASE_URL (normalized host:port/database comparison).
 *   * Never reads .env / dotenv. Environment values come from the caller only.
 *   * Applies migrations from `architecture/db/migrations/` in filename order
 *     to the acceptance database only, then verifies a small applied-schema
 *     manifest via to_regclass / information_schema readback.
 *   * Reports PostgreSQL suites and logic/mock suites as distinct provenance.
 *     An all-skipped PostgreSQL file is not evidence (node --test exits 0).
 *     Logic-only --suites is refused: acceptance_pass requires a real-PG suite.
 *   * One run at a time (wx lock). The runner owns the lock only; cluster
 *     start/stop stays with local-pg.ts. SIGINT/SIGTERM release the lock.
 *
 * Migration-file existence is never proof of applied state: every migration
 * runs through a live connection to the acceptance DB, and a missing file is
 * a hard abort, never a silent skip.
 *
 * Usage (see scripts/acceptance/README.md):
 *   npx tsx scripts/acceptance/local-pg.ts start
 *   NOUS_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance \
 *     npx tsx scripts/acceptance/run-acceptance.ts [--suites a,b,c] [--print-suite-plan]
 */
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { NOUS_EVENTS_SCHEMA_SQL } from '../../architecture/src/lib/events/index.js';
import { validateAcceptanceDatabaseUrl } from './guard.js';

const { Client } = pg;

/**
 * Suites that open a REAL connection to the acceptance PostgreSQL. Only these
 * may be reported as PostgreSQL acceptance evidence. Each one reads
 * NOUS_ACCEPTANCE_DATABASE_URL and constructs a pg client/pool; the guard test
 * re-derives that from the suite sources so this list cannot drift into a lie.
 */
export const POSTGRES_SUITES = [
  'architecture/src/lib/persistence/__tests__/artifact-promotion.acceptance.test.ts',
  'architecture/src/lib/orchestration/__tests__/orchestration-submissions.acceptance.test.ts',
  'architecture/src/lib/lifecycle/__tests__/main-resume-delivery.test.ts',
  'architecture/src/lib/lifecycle/__tests__/graphify-publication-reconcile.test.ts',
  'architecture/src/lib/browser-tasks/__tests__/browser-tasks-concurrency.test.ts',
  'architecture/src/lib/integrations/__tests__/orientation-projection.acceptance.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-artifact-expiry-scope.acceptance.test.ts',
  'architecture/src/lib/persistence/__tests__/artifact-version-lineage.acceptance.test.ts',
  'architecture/src/lib/persistence/__tests__/artifact-correction-lineage.acceptance.test.ts',
  'architecture/src/lib/persistence/__tests__/artifact-run-receipt.acceptance.test.ts',
  'architecture/src/lib/persistence/__tests__/evidence-binding-promotion.acceptance.test.ts',
  'architecture/src/lib/lifecycle/__tests__/decision-invalidation-visibility.acceptance.test.ts',
  'architecture/src/lib/lifecycle/__tests__/ledger-worker-visibility.acceptance.test.ts',
  'architecture/src/lib/knowledge/__tests__/knowledge-job-persistence.acceptance.test.ts',
  'architecture/src/lib/knowledge/__tests__/knowledge-capsule-identity.acceptance.test.ts',
  'architecture/src/lib/evidence/__tests__/evidence-publication-persistence.acceptance.test.ts',
  // H0 canonical-execution resolver. The sibling logic suite asserts SQL text
  // against fake rows; only a real server can prove that the generation-scoped
  // join actually excludes a superseded generation on live data.
  'architecture/src/lib/persistence/__tests__/host-control-executions.acceptance.test.ts',
  // The joined W lane: the filesystem state machine and the reservation
  // adapter driven together against a real database and real bytes.
  'architecture/src/lib/evidence/__tests__/evidence-publication-worker.acceptance.test.ts',
  // The K1 PRODUCTION SEAM: promotion emits the eligible event in the same
  // transaction as the binding admission, and the knowledge lane consumes it.
  // Distinct from the sibling job-persistence suite, which proves the lease and
  // cursor fencing but never exercises a producer or the anti-join selection.
  'architecture/src/lib/knowledge/__tests__/knowledge-eligible-event.acceptance.test.ts',
  // K3-A canonical identity and immutable versions: the durable record/statement
  // surface the K2 capsule provenance feeds. It is the only suite that drives a
  // real lease TAKEOVER through to admission, so it is the only place the
  // straggler fence and the inert-retry watermark can be proven live.
  'architecture/src/lib/knowledge/__tests__/knowledge-canonical-identity.acceptance.test.ts',
  // K3-B reviewed publication, typed composition, and the E5 dependency edge.
  // It is the only suite that drives a publication through to a REAL
  // decision_dependency_edges row and then supersedes the governing decision,
  // so it is the only place the "one graph, not two" claim can be proven live:
  // the existing E5 worker marks a knowledge dependent stale with no
  // knowledge-specific code in the path.
  'architecture/src/lib/knowledge/__tests__/knowledge-publication.acceptance.test.ts',
  // K3→K4 current published-version resolution. It is the only suite that
  // READS the durable authority chain end to end and asserts what a consumer
  // would be served: that an admitted-but-unpublished version never resolves,
  // that a newer publication supersedes an older one while history stays
  // queryable, and — the claim that matters most — that after the EXISTING E5
  // worker stales a knowledge dependent, resolution reports `stale` instead of
  // continuing to serve it as current. Only live data can prove that; the
  // sibling logic suite can only prove the statement's text.
  'architecture/src/lib/knowledge/__tests__/knowledge-resolution.acceptance.test.ts',
  // K3 PARENT LIFECYCLE. It is the only suite that drives the whole parent
  // closure end to end on live data: durable lineage actually retiring a record,
  // a committed retirement refusing to be revived by a later plan, a merge
  // preserving every source, scoped aliases failing closed on ambiguity, and —
  // the two claims that cannot be faked — a changed CHILD staling its parent
  // summary through real composition edges, and reconciliation consuming the
  // state the EXISTING E5 worker wrote without ever restoring it.
  'architecture/src/lib/knowledge/__tests__/knowledge-parent-lifecycle.acceptance.test.ts',
  // K4 ORIENTATION OVERVIEW — the bounded read-only caller. The sibling logic
  // suite proves the statement text against a fake client; only a real server
  // can prove the three claims that are properties of live data rather than of
  // emitted strings: that the DISABLED path issues zero statements against a
  // live connection, that a foreign project's real rows are excluded
  // structurally by the uuid scope rather than by convention, and that a real
  // 65-record project resolves exactly 64 identities while disclosing the
  // sentinel — never a 65th read.
  'architecture/src/lib/knowledge/__tests__/knowledge-orientation-overview.acceptance.test.ts',
  'architecture/src/lib/context/__tests__/mandatory-context-authority.acceptance.test.ts',
  // L2 compiled-context cache table. The sibling logic suite asserts SQL text
  // against fake rows; only a real server can prove the claim that matters
  // here — that the manifest size bound REFUSES an oversize manifest. The
  // obvious spelling, pg_column_size(manifest), silently admits a
  // multi-megabyte compressible manifest because TOAST compresses the value
  // before the size is taken. Only a live INSERT distinguishes the honest
  // logical-byte bound from the bypassable stored-size one.
  'architecture/src/lib/context/__tests__/compiled-context-cache.acceptance.test.ts',
];

/**
 * Suites that exercise the same logic against fake clients / mock pools. They
 * are real tests and worth running here, but they prove nothing about
 * PostgreSQL and are counted separately.
 */
export const LOGIC_SUITES = [
  'architecture/src/lib/persistence/__tests__/memory-hybrid.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-event-persistence.test.ts',
  'architecture/src/lib/orchestration/__tests__/orchestration-submissions.test.ts',
  'architecture/src/lib/events/__tests__/host-event-projector.test.ts',
  'architecture/src/lib/lifecycle/__tests__/decision-invalidation-worker.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-achievement.test.ts',
  'architecture/src/lib/lifecycle/__tests__/milestone-worker.test.ts',
];

const INTEGRATION_SUITES = [...POSTGRES_SUITES, ...LOGIC_SUITES];

export type SuiteProvenance = 'postgres' | 'logic';

export function classifySuite(suite: string): SuiteProvenance {
  return POSTGRES_SUITES.includes(suite) ? 'postgres' : 'logic';
}

/**
 * Minimal applied-schema manifest, verified by readback AFTER migrations.
 *
 * Scope is deliberately the lifecycle/acceptance authority objects the real
 * PostgreSQL suites depend on — not every schema object. The columns are the
 * ones added by conditional/`IF NOT EXISTS` ALTERs, which are exactly where a
 * mis-ordered or silently no-op migration leaves the table present but wrong.
 * `browser_tasks` is intentionally absent: it is code-owned and created at test
 * runtime, not by any migration.
 */
export const APPLIED_SCHEMA_MANIFEST: {
  tables: string[];
  columns: Array<{ table: string; column: string }>;
} = {
  tables: [
    'projects',
    'nous_events',
    'executor_jobs',
    'artifact_registry',
    'artifact_content_identity',
    'lifecycle_projection_state',
    'graph_lifecycle_annotations',
    'graphify_build_state',
    'main_resume_deliveries',
    'orchestration_submissions',
    // Created by 2026-08-29_orchestration_execution_identity.sql. The execution
    // receipt accepts only host-derived identity lineage, so a missing table
    // must fail applied-schema readback before any PostgreSQL suite can report.
    'orchestration_executions',
    // Created by 2026-08-22_orientation_projection_receipt.sql. The orientation
    // acceptance suite INSERTs and reads it, so a no-op migration must fail the
    // run rather than surface as a suite error.
    'orientation_projection_receipts',
    // Created by 2026-08-25_artifact_run_receipts.sql. The E1-c run-receipt
    // acceptance suite INSERTs and reads it; a no-op migration must fail the
    // run rather than surface as a suite error.
    'artifact_run_receipts',
    // Created by 2026-09-01_evidence_binding_admission.sql. Task 399's
    // production-promoter acceptance suite requires all three durable tables.
    'evidence_bindings',
    'evidence_binding_events',
    'evidence_admission_receipts',
    // Created by 2026-08-26_decision_invalidation_dead_letters.sql. The E5
    // worker INSERTs quarantined poison events here in the same transaction as
    // the cursor advance, so a missing table is a runtime break, not a test
    // gap — readback must fail the run.
    'decision_invalidation_dead_letters',
    // Created by 2026-08-14_decision_invalidation.sql. It earns a slot because
    // it is the table the E5 watermark columns below are ALTERed onto: a
    // column assertion is skipped when its table is missing, so without the
    // table named here a dropped cursor table would silently mask both
    // watermark checks rather than fail the run.
    'decision_invalidation_cursor',
    // Created by 2026-09-12_decision_invalidation_pending.sql. The E5 worker
    // SELECTs it FOR UPDATE on EVERY run, before it consumes any event, so a
    // no-op migration breaks the whole lane at runtime with `relation does not
    // exist` rather than surfacing as a test gap. It also carries the only
    // durable record of an open blast radius: without it a bounded traversal
    // silently drops its unreached dependents, which then keep reading as
    // current — the exact failure §6's `invalidation_pending` exists to prevent.
    'decision_invalidation_pending',
    // Its child table, from the same migration, and named separately because it
    // fails differently. The root row above only says THAT a radius is open;
    // this one holds the §6 visited identity set and the per-node edge keyset,
    // so without it every resumed pass would restart the traversal from the
    // root and a radius wider than one pass would never terminate — a quiet
    // livelock rather than a loud missing-relation error.
    'decision_invalidation_pending_nodes',
    // Created by 2026-08-16_milestone_projection.sql. Same reason as the
    // decision cursor above: it is the table Task 367's watermark columns are
    // ALTERed onto, and a column assertion is skipped when its table is
    // missing — without the table named here a dropped cursor table would
    // silently mask both watermark checks instead of failing the run.
    'milestone_projection_cursor',
    // Created by 2026-08-28_ledger_worker_watermarks.sql. The lifecycle
    // projection lane reads the ledger ACROSS projects, so its watermark
    // cannot be a column on a per-project cursor; it is this single-row table.
    // The lane SELECTs it on every run, so a missing table is a runtime break.
    'lifecycle_projection_watermark',
    // Created by 2026-09-02_knowledge_job_persistence.sql. The K1 worker
    // INSERTs the durable job and advances the cursor in the same transaction
    // as the completion fence, so a no-op migration fails at runtime with
    // `relation does not exist` on the first enqueue rather than at readback.
    // Both are named because they are two identities, not one table's columns:
    //   * knowledge_jobs carries the derived job identity and the lease fence;
    //     without it no K1 work can be claimed at all.
    //   * knowledge_job_cursor is the durable restart position; its absence is
    //     silent (the lane would simply never record progress) rather than
    //     loud, which is exactly the drift readback must catch.
    'knowledge_jobs',
    'knowledge_job_cursor',
    // Created by 2026-09-03_knowledge_capsule_identity.sql. The K2 fenced write
    // is one INSERT ... SELECT against knowledge_jobs, so the first dispatch
    // dies on `relation does not exist` rather than failing at readback. It is
    // a DIFFERENT identity from the job that carries it — a job answers "who
    // may work on this", a capsule row answers "what was actually sent" — and
    // it is keyed strictly finer, by (project, job, operation). Without it no
    // result arriving after a crash or takeover can be matched back to the
    // capsule that requested it.
    'knowledge_capsule_identity',
    // Created by 2026-09-04_knowledge_eligible_quarantine.sql. The K1 eligible
    // lane ANTI-JOINS it in the WHERE clause of its selection on every pass, so
    // a no-op migration fails at runtime with `relation does not exist` on the
    // first run rather than at readback. It also carries the only durable
    // record of a settled refusal: without it, residual poison the SQL
    // prefilter cannot express is reselected forever and starves valid work out
    // of the bounded batch window.
    'knowledge_eligible_quarantine',
    // Created by the same migration, section 3. It closes the SCHEMA CEILING in
    // evidence-publication.ts: it is the ONLY place a reserved-but-not-yet-
    // available body can be expressed, and the only database-level idempotency
    // anchor for (project, operation). Without it the crash-safe publication
    // core cannot be wired live at all.
    'evidence_publication_reservations',
    // Created by 2026-09-05_knowledge_canonical_identity.sql. Two tables
    // because they are two lifetimes, and BOTH are named because a missing one
    // fails differently:
    //   * knowledge_records is the stable identity every evidence, decision,
    //     checkpoint, and Graphify reference points at. Its absence is the loud
    //     case: the admission statement's identity CTE dies immediately and no
    //     version can be admitted at all.
    //   * knowledge_record_versions is the append-only statement history. Its
    //     absence is the quieter failure — identities would still be created
    //     while every assertion silently vanished — which is exactly the
    //     present-but-wrong drift readback exists to catch.
    'knowledge_records',
    'knowledge_record_versions',
    // Created by 2026-09-06_knowledge_publication.sql. TWO slots because they
    // are two identities with two different failure modes:
    //   * knowledge_publications is the reviewed act that turns an admitted
    //     version into accepted meaning. Its absence is loud — the publication
    //     statement's priorpub CTE dies on the first publish.
    //   * knowledge_relations is the typed composition surface. Its absence is
    //     the quiet case: publications would still be written while every
    //     composition edge silently vanished, and the recursive cycle gate
    //     would then find nothing to walk — a publication that should have
    //     been refused would succeed.
    'knowledge_publications',
    'knowledge_relations',
    // Created by 2026-09-07_knowledge_lineage_alias_freshness.sql. THREE slots
    // because they are three identities with three different failure modes:
    //   * knowledge_lineage_edges is the append-only act that RETIRES a record.
    //     Its absence is loud — the persistence statement's revival CTE dies on
    //     the first plan — but the quieter consequence matters more: without it
    //     `superseded` and `revoked` are unreachable states, and every retired
    //     record would keep resolving as current authority forever.
    //   * knowledge_aliases carries the scoped versioned lookup vocabulary and
    //     the partial unique index that makes ambiguity a database refusal. Its
    //     absence would silently disable that refusal rather than fail loudly.
    //   * knowledge_freshness_state is the durable four-facet projection and the
    //     parent-summary composition watermark. Its absence is the quietest
    //     failure of all: reconciliation would report success having persisted
    //     nothing, and every stale parent would read as current.
    'knowledge_lineage_edges',
    'knowledge_aliases',
    'knowledge_freshness_state',
    'mandatory_context_events',
    'mandatory_context_heads',
    'mandatory_context_project_locks',
  ],
  columns: [
    // Added by 2026-06-25_artifact_registry_fk_fix.sql (ADD COLUMN IF NOT EXISTS);
    // 2026-06-25_artifact_registry_batch_a_polish.sql's CHECK depends on it.
    { table: 'artifact_registry', column: 'job_type' },
    { table: 'artifact_registry', column: 'size_bytes' },
    { table: 'artifact_registry', column: 'retention_until' },
    { table: 'artifact_registry', column: 'content_id' },
    { table: 'artifact_content_identity', column: 'digest_algorithm' },
    { table: 'artifact_content_identity', column: 'digest_algorithm_version' },
    // Added by 2026-08-17_graphify_prepared_receipt.sql onto graphify_build_state.
    // The G3/G4 PostgreSQL suite INSERTs these; they are not on the CREATE TABLE.
    { table: 'graphify_build_state', column: 'prepared_fingerprint' },
    { table: 'graphify_build_state', column: 'prepared_digest' },
    // Added by 2026-08-16_coordinator_lease.sql (ADD COLUMN IF NOT EXISTS) onto
    // orchestration_submissions. The submission/lease PostgreSQL suite reads and
    // updates these; the CREATE TABLE migration does not declare them, so a
    // no-op ALTER leaves the table present and every lease claim unprovable.
    { table: 'orchestration_submissions', column: 'lease_holder_id' },
    { table: 'orchestration_submissions', column: 'lease_epoch' },
    { table: 'orchestration_submissions', column: 'lease_expires_at' },
    // Added by 2026-09-08_task_context_identity.sql onto execution identity.
    // That migration's first-application guard keyed on capsule_id ALONE, so an
    // interrupted apply could leave the other three columns and the admission
    // CHECK missing forever; 2026-09-10_task_context_identity_reapply_repair.sql
    // repairs each column independently. The table predates these fields, so
    // table-presence alone cannot prove the admission fence was applied to a
    // partially migrated acceptance cluster.
    // NOTE: this manifest verifies column NAMES only. Exact shapes for these
    // four are enforced by the 2026-09-10 repair, not here.
    { table: 'orchestration_executions', column: 'capsule_id' },
    { table: 'orchestration_executions', column: 'capsule_digest' },
    { table: 'orchestration_executions', column: 'capsule_generation' },
    { table: 'orchestration_executions', column: 'dependency_digest' },
    // Added by 2026-08-25_artifact_run_receipts.sql. The E1-c acceptance suite
    // reads this column; a no-op migration leaves the table present but wrong.
    { table: 'artifact_run_receipts', column: 'validated_input_digest' },
    // Added by 2026-08-26_decision_invalidation_dead_letters.sql onto the
    // cursor table 2026-08-14 created. These are the E5 commit-visibility
    // watermark: the worker's cursor SELECT reads both columns and computes
    // `settled` from watermark_snapshot_xmax on every run. A no-op ALTER leaves
    // decision_invalidation_cursor present but without them, and the lane then
    // fails at runtime on its first query — which is exactly the
    // present-but-wrong drift this manifest exists to catch. xid8 in
    // particular is not a type an accidental hand-patch would reproduce.
    { table: 'decision_invalidation_cursor', column: 'watermark_event_id' },
    { table: 'decision_invalidation_cursor', column: 'watermark_snapshot_xmax' },
    // Added by 2026-08-31_decision_invalidation_halt_escalation.sql onto the
    // same cursor table. These carry the restart-safe halt-age escalation for a
    // transient unknown_predecessor: the worker reads halted_event_id /
    // halted_attempts and computes DB-clock age from halted_first_seen_at on
    // every run, so a no-op ALTER leaves the table present but the escalation
    // path broken at runtime — exactly the present-but-wrong drift this
    // manifest catches.
    { table: 'decision_invalidation_cursor', column: 'halted_event_id' },
    { table: 'decision_invalidation_cursor', column: 'halted_first_seen_at' },
    { table: 'decision_invalidation_cursor', column: 'halted_attempts' },
    // The §6 visited identity set and the per-node edge keyset. Named because a
    // CREATE TABLE IF NOT EXISTS against a pre-existing wrong-shaped table is
    // exactly the present-but-wrong drift this manifest catches, and because
    // they fail differently. Without `state` there is no visited set, so every
    // resumed pass restarts at the root and a radius wider than one pass never
    // terminates. Without the two cursor columns a pass cannot stop inside one
    // decision's adjacency, so a single wide node overruns the declared budget
    // and holds the advisory lock for an unbounded transaction — the exact
    // overrun the keyset exists to bound.
    { table: 'decision_invalidation_pending_nodes', column: 'state' },
    { table: 'decision_invalidation_pending_nodes', column: 'cursor_dependent_kind' },
    { table: 'decision_invalidation_pending_nodes', column: 'cursor_dependent_id' },
    // Added by 2026-08-28_ledger_worker_watermarks.sql onto the cursor table
    // 2026-08-16 created — the same commit-visibility barrier, now on the
    // milestone lane. Its cursor SELECT reads both columns and computes
    // `settled` from watermark_snapshot_xmax on every run, so a no-op ALTER
    // leaves milestone_projection_cursor present but the lane broken at
    // runtime. xid8 in particular is not a type a hand-patch would reproduce.
    { table: 'milestone_projection_cursor', column: 'watermark_event_id' },
    { table: 'milestone_projection_cursor', column: 'watermark_snapshot_xmax' },
    // The lifecycle projection lane's watermark row. Named explicitly because
    // a CREATE TABLE IF NOT EXISTS against a pre-existing table of the wrong
    // shape is exactly the present-but-wrong drift this manifest catches.
    { table: 'lifecycle_projection_watermark', column: 'watermark_event_id' },
    { table: 'lifecycle_projection_watermark', column: 'watermark_snapshot_xmax' },
    // Added by 2026-08-27_artifact_retention_closure.sql. The E1 retention
    // two-scan boundary and payload tombstone live on these columns; a no-op
    // migration would leave retention silently single-scan.
    { table: 'artifact_registry', column: 'retention_marked_at' },
    { table: 'artifact_registry', column: 'retention_grace_until' },
    { table: 'artifact_registry', column: 'retention_class' },
    { table: 'artifact_registry', column: 'payload_deleted_at' },
    // The janitor writes this on every collection and it carries the CHECK
    // that keeps the tombstone reason bounded; a no-op migration would leave
    // payload_deleted_at present but the tombstone unwritable.
    { table: 'artifact_registry', column: 'payload_deleted_reason' },
    // The superseded candidacy clock. Without it the superseded_pointer class
    // silently selects nothing (the predicate requires it NOT NULL).
    { table: 'artifact_registry', column: 'superseded_at' },
    // Added by 2026-08-30_artifact_correction_lineage.sql. The E1 correction
    // acceptance suite reads both columns to prove a correction is distinct from
    // ordinary supersession; a no-op ALTER leaves the table present but wrong.
    { table: 'artifact_registry', column: 'corrects_artifact_id' },
    { table: 'artifact_registry', column: 'correction_reason' },
    // Task 399 writes these inside promoteVerifiedArtifact; table existence on
    // its own cannot prove the isolated binding/admission contract is usable.
    { table: 'evidence_bindings', column: 'supersedes_binding_id' },
    { table: 'evidence_bindings', column: 'corrects_binding_id' },
    // NOUS_EVIDENCE_SPEC §7 binding-identity context. These are what make a
    // changed selector/dependency/contract version a NEW evidence version
    // instead of a dedupe onto stale provenance, so a no-op migration that
    // leaves the table present without them is a silent correctness failure.
    { table: 'evidence_bindings', column: 'anchor_selected_digest' },
    { table: 'evidence_bindings', column: 'dependency_fingerprint' },
    { table: 'evidence_bindings', column: 'contract_version' },
    { table: 'evidence_binding_events', column: 'claim_id' },
    { table: 'evidence_binding_events', column: 'proof_role' },
    { table: 'evidence_admission_receipts', column: 'sanitizer_derivation_digest' },
    { table: 'evidence_admission_receipts', column: 'anchor_outcome' },
    // Added by 2026-09-02_knowledge_job_persistence.sql. These are the K1 lease
    // fence: the worker re-states holder + epoch + generation + live expiry in
    // the WHERE clause of every mutating statement, so a no-op migration would
    // leave knowledge_jobs present while one-winner election and stale-lease
    // rejection silently stopped being enforceable.
    { table: 'knowledge_jobs', column: 'lease_holder_id' },
    { table: 'knowledge_jobs', column: 'lease_epoch' },
    { table: 'knowledge_jobs', column: 'lease_expires_at' },
    { table: 'knowledge_jobs', column: 'generation' },
    // The durable restart position itself. Naming it keeps a
    // CREATE TABLE IF NOT EXISTS against a pre-existing wrong-shaped table from
    // passing as a working cursor.
    { table: 'knowledge_job_cursor', column: 'last_job_id' },
    // K2's capsule identity and its lease fence. The identity pair proves WHAT
    // was dispatched (capsule_digest is the full sha256 behind the 128-bit
    // capsule_id, so a prefix collision cannot admit a result addressed to a
    // different capsule); the fence quartet proves UNDER WHAT AUTHORITY. Naming
    // them keeps a CREATE TABLE IF NOT EXISTS against a pre-existing
    // wrong-shaped table from passing readback while supersession control and
    // straggler rejection silently stop being enforceable.
    { table: 'knowledge_capsule_identity', column: 'capsule_id' },
    { table: 'knowledge_capsule_identity', column: 'capsule_digest' },
    { table: 'knowledge_capsule_identity', column: 'operation_id' },
    { table: 'knowledge_capsule_identity', column: 'lease_id' },
    { table: 'knowledge_capsule_identity', column: 'attempt' },
    { table: 'knowledge_capsule_identity', column: 'lease_epoch' },
    { table: 'knowledge_capsule_identity', column: 'generation' },
    // The reserved/finalized availability distinction and its timestamp — the
    // exact pair artifact_registry.lifecycle_state could not express. Without
    // them a reserved body would be indistinguishable from an available one,
    // which is the failure finalize exists to prevent.
    { table: 'evidence_publication_reservations', column: 'state' },
    { table: 'evidence_publication_reservations', column: 'finalized_at' },
    { table: 'evidence_publication_reservations', column: 'operation_id' },
    // Added by 2026-09-05_knowledge_canonical_identity.sql. The scope that
    // MAKES the identity: project + context + kind + normalized lookup key are
    // the four fields the derived knowledge_id hashes and the natural key
    // dedupes on. Losing any one would collapse distinct concepts — the same
    // term in two domains — into a single record that nothing can separate
    // again. project_id is not named because the FK to projects already
    // guarantees it.
    { table: 'knowledge_records', column: 'context_id' },
    { table: 'knowledge_records', column: 'knowledge_kind' },
    { table: 'knowledge_records', column: 'normalized_local_key' },
    // The watermark. It is named because its whole contract is that it moves
    // ONLY when a version is genuinely appended: a no-op migration leaving the
    // table present without it would break the guarded conflict update, and an
    // inert retry would start rewriting the identity tuple unnoticed.
    { table: 'knowledge_records', column: 'updated_at' },
    // The version's claim and its K2 provenance. `statement_digest` is what
    // makes an exact scoped duplicate detectable at all, and version_no is the
    // dense append-only order a timestamp cannot supply.
    { table: 'knowledge_record_versions', column: 'version_no' },
    { table: 'knowledge_record_versions', column: 'statement_digest' },
    { table: 'knowledge_record_versions', column: 'assertion_class' },
    { table: 'knowledge_record_versions', column: 'operation_id' },
    { table: 'knowledge_record_versions', column: 'capsule_id' },
    // Added by 2026-09-06_knowledge_publication.sql. The authority a
    // publication CARRIED, which is the whole reason the table is separate
    // from the version it publishes: without these a publication row could not
    // record who ratified it, at what tier, or whether it minted durable
    // authority — and a no-op migration would leave the table present while
    // producer self-PASS silently stopped being refusable.
    { table: 'knowledge_publications', column: 'tier' },
    { table: 'knowledge_publications', column: 'reviewer_id' },
    { table: 'knowledge_publications', column: 'reviewer_clearance' },
    { table: 'knowledge_publications', column: 'producer_id' },
    { table: 'knowledge_publications', column: 'durable_authority' },
    // The E5 join point. A publication that names a governing decision writes
    // a dependency edge in the same statement; without this column no record
    // could rest on a decision at all and the invalidation lane would have
    // nothing to traverse.
    { table: 'knowledge_publications', column: 'governing_decision_id' },
    { table: 'knowledge_publications', column: 'operation_id' },
    // The typed composition surface. `relation_type` and `required` are the
    // pair that makes an edge a structural parent/child rather than a
    // best-effort link, and required-reference atomicity is meaningless
    // without them.
    { table: 'knowledge_relations', column: 'relation_type' },
    { table: 'knowledge_relations', column: 'target_knowledge_id' },
    { table: 'knowledge_relations', column: 'required' },
  ],
};

type SchemaReadbackClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type AppliedSchemaResult = {
  ok: boolean;
  missingTables: string[];
  missingColumns: string[];
};

/**
 * Reads the live schema back and compares it to the manifest. Migration files
 * having run without error is not proof: a conditional migration can commit
 * successfully and change nothing.
 */
export async function verifyAppliedSchema(
  client: SchemaReadbackClient,
): Promise<AppliedSchemaResult> {
  const missingTables: string[] = [];
  for (const table of APPLIED_SCHEMA_MANIFEST.tables) {
    const res = await client.query(
      "SELECT to_regclass('public.' || $1) IS NOT NULL AS present",
      [table],
    );
    if (!res.rows[0]?.present) missingTables.push(table);
  }

  const missingColumns: string[] = [];
  const byTable = new Map<string, string[]>();
  for (const { table, column } of APPLIED_SCHEMA_MANIFEST.columns) {
    byTable.set(table, [...(byTable.get(table) ?? []), column]);
  }
  for (const [table, wanted] of byTable) {
    if (missingTables.includes(table)) continue;
    const res = await client.query(
      'SELECT column_name FROM information_schema.columns WHERE table_schema = \'public\' AND table_name = $1',
      [table],
    );
    const present = new Set(res.rows.map((r) => r.column_name));
    for (const column of wanted) {
      if (!present.has(column)) missingColumns.push(`${table}.${column}`);
    }
  }

  return {
    ok: missingTables.length === 0 && missingColumns.length === 0,
    missingTables,
    missingColumns,
  };
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'architecture', 'db', 'migrations');
const BASE_SCHEMA_SQL = join(REPO_ROOT, 'architecture', 'db', 'schema.sql');
const NODE = process.execPath;

// The lifecycle migrations are NOT self-contained on a fresh database:
//   * several reference `projects` and rely on the `uuid-ossp` extension from
//     architecture/db/schema.sql (the pack's starter schema);
//   * `nous_events` is code-owned — created by NOUS_EVENTS_SCHEMA_SQL at
//     runtime, not by any file under db/migrations — and
//     `2026-08-14_lifecycle_event_idempotency.sql` ALTERs it.
// We bootstrap both into the acceptance database BEFORE migrations so the
// harness works from a disposable, freshly-created database.

type SuiteOutcome = {
  name: string;
  provenance: SuiteProvenance;
  status: 'pass' | 'fail';
  skipped: number;
  assertions: number;
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
};

export type ProvenanceCounts = {
  total: number;
  passed: number;
  skipped: number;
  executed: number;
  failed: number;
};

export type ProvenanceSummary = {
  postgres: ProvenanceCounts;
  logic: ProvenanceCounts;
  honest: boolean;
};

type HarnessResult = {
  schemaVersion: '1';
  generatedAt: string;
  status: 'acceptance_pass' | 'acceptance_fail';
  guard: 'isolated_acceptance_db';
  target: {
    host: string;
    port: number;
    database: string;
  };
  migrations: {
    dir: string;
    count: number;
    status: 'applied' | 'none_found' | 'failed';
    files: string[];
    failedFile?: string;
    schema?: AppliedSchemaResult;
  };
  suites: SuiteOutcome[];
  provenance: ProvenanceSummary;
  isolation: {
    envSource: 'explicit_environment_only';
    dotenvRead: false;
    developerDbUrlIgnored: true;
    workerDbUrlIgnored: true;
  };
};

function parseArgs(args: string[]): { suites: string[] | null; printPlan: boolean } {
  let suites: string[] | null = null;
  let printPlan = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--suites') {
      const value = args[++i];
      if (!value) throw new Error('--suites requires a comma-separated list');
      suites = value.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--print-suite-plan') {
      printPlan = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { suites, printPlan };
}

function validateSuites(requested: string[] | null): { ok: true; suites: string[] } | { ok: false; message: string } {
  if (!requested) return { ok: true, suites: INTEGRATION_SUITES };
  const unknown = requested.filter((s) => !INTEGRATION_SUITES.includes(s));
  if (unknown.length > 0) {
    return { ok: false, message: `unknown suites: ${unknown.join(', ')} — allowed: ${INTEGRATION_SUITES.join(', ')}` };
  }
  return { ok: true, suites: requested };
}

function planAcceptance(args: string[]):
  | { ok: true; printPlan: boolean; suites: string[] }
  | { ok: false; message: string } {
  let parsed: { suites: string[] | null; printPlan: boolean };
  try {
    parsed = parseArgs(args);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  const suitePlan = validateSuites(parsed.suites);
  if (!suitePlan.ok) return { ok: false, message: suitePlan.message };
  if (!parsed.printPlan && !suitePlan.suites.some((s) => classifySuite(s) === 'postgres')) {
    return {
      ok: false,
      message: 'postgres_suites_required: acceptance_pass requires at least one real PostgreSQL suite; logic-only --suites is not database evidence',
    };
  }
  return { ok: true, printPlan: parsed.printPlan, suites: suitePlan.suites };
}

// Filename order is authoritative EXCEPT where a same-day file ALTERs a table
// another same-day file CREATEs. UJI 1 (2026-08-16) proved the sort is wrong:
// batch_a_polish/fk_fix ALTER artifact_registry but sort before
// executor_artifact_persistence which CREATEs it. Explicit, minimal override:
// each key must run AFTER the named file. ponytail: hand-maintained pair list;
// upgrade to parsed CREATE/ALTER dependency graph if a third case ever appears.
const MIGRATION_MUST_FOLLOW: Array<[late: string, early: string]> = [
  ['2026-06-25_artifact_registry_fk_fix.sql', '2026-06-25_executor_artifact_persistence.sql'],
  // batch_a_polish's CHECK constraint needs the job_type column fk_fix ADDs.
  ['2026-06-25_artifact_registry_batch_a_polish.sql', '2026-06-25_artifact_registry_fk_fix.sql'],
];

export async function cleanAcceptanceSchema(
  client: { query(sql: string): Promise<{ rows: any[] }> },
): Promise<void> {
  await client.query('DROP SCHEMA public CASCADE');
  await client.query('CREATE SCHEMA public');
}

export type RunLock =
  | { ok: true; release: () => void }
  | { ok: false; error: 'harness_already_running'; message: string };

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function acquireRunLock(lockPath: string): RunLock {
  const payload = `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`;
  try {
    writeFileSync(lockPath, payload, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    let holderPid = 0;
    try {
      const existing = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown };
      holderPid = typeof existing.pid === 'number' ? existing.pid : 0;
    } catch {
      holderPid = 0;
    }
    if (pidAlive(holderPid)) {
      return {
        ok: false,
        error: 'harness_already_running',
        message: `acceptance harness already running (pid ${holderPid}). Refusing concurrent run.`,
      };
    }
    // Stale lock from a dead process — take over.
    try { unlinkSync(lockPath); } catch { /* raced */ }
    try {
      writeFileSync(lockPath, payload, { flag: 'wx' });
    } catch (retryErr) {
      if ((retryErr as NodeJS.ErrnoException).code === 'EEXIST') {
        return {
          ok: false,
          error: 'harness_already_running',
          message: 'acceptance harness already running. Refusing concurrent run.',
        };
      }
      throw retryErr;
    }
  }
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      try { unlinkSync(lockPath); } catch { /* already gone */ }
    },
  };
}

type SignalSource = {
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
};

/**
 * Owns the harness lock and the SIGINT/SIGTERM listeners. Does not own the
 * PostgreSQL cluster — local-pg.ts started it, local-pg.ts stops it.
 * finish() drops the lock and disarms the listeners so a later signal cannot
 * act on a lock this process no longer holds.
 */
export function armHarnessSession(opts: {
  lock: { release: () => void };
  signals: SignalSource;
  onSignal: (signal: string) => void;
}): { release: () => void } {
  let done = false;
  const onSigint = () => finish('SIGINT');
  const onSigterm = () => finish('SIGTERM');
  const finish = (signal?: string) => {
    if (done) return;
    done = true;
    opts.signals.removeListener('SIGINT', onSigint);
    opts.signals.removeListener('SIGTERM', onSigterm);
    opts.lock.release();
    if (signal) opts.onSignal(signal);
  };
  opts.signals.once('SIGINT', onSigint);
  opts.signals.once('SIGTERM', onSigterm);
  return { release: () => finish() };
}

export const DEFAULT_RUN_LOCK_PATH = join(tmpdir(), 'nous-acceptance-run.lock');

function emptyCounts(): ProvenanceCounts {
  return { total: 0, passed: 0, skipped: 0, executed: 0, failed: 0 };
}

export function summarizeProvenance(
  outcomes: Array<Pick<SuiteOutcome, 'name' | 'provenance' | 'status' | 'skipped' | 'assertions'>>,
): ProvenanceSummary {
  const postgres = emptyCounts();
  const logic = emptyCounts();
  for (const outcome of outcomes) {
    const bucket = outcome.provenance === 'postgres' ? postgres : logic;
    bucket.total += 1;
    if (outcome.status === 'fail') bucket.failed += 1;
    if (outcome.provenance === 'postgres' && outcome.skipped > 0 && outcome.assertions === 0) {
      // All-skipped PostgreSQL suite: node --test exits 0. That is not evidence.
      bucket.skipped += 1;
    } else if (outcome.status === 'pass') {
      bucket.passed += 1;
      bucket.executed += 1;
    } else {
      bucket.executed += 1;
    }
  }
  return {
    postgres,
    logic,
    // Failures are real evidence (and already fail the run). Dishonest means
    // we would have reported PostgreSQL acceptance from all-skipped files or
    // from a logic-only selection with zero PostgreSQL suites.
    honest: postgres.skipped === 0 && postgres.executed > 0,
  };
}

export function orderMigrations(
  files: string[],
  constraints: Array<[late: string, early: string]> = MIGRATION_MUST_FOLLOW,
): string[] {
  const ordered = [...files].sort();
  // Each violated constraint moves `late` to directly AFTER `early`. Loop to
  // fixpoint for transitive chains. A cycle never converges — fail clearly
  // rather than return a silently-wrong order.
  const bound = constraints.length + 1;
  let pass = 0;
  for (; pass < bound; pass += 1) {
    let moved = false;
    for (const [late, early] of constraints) {
      const lateIdx = ordered.indexOf(late);
      const earlyIdx = ordered.indexOf(early);
      if (lateIdx === -1 || earlyIdx === -1 || earlyIdx < lateIdx) continue;
      ordered.splice(lateIdx, 1);
      ordered.splice(ordered.indexOf(early) + 1, 0, late);
      moved = true;
    }
    if (!moved) return ordered;
  }
  const involved = [...new Set(constraints.flat())].filter((f) => files.includes(f));
  throw new Error(`migration_order_cycle: constraints did not converge involving ${involved.join(', ')}`);
}

function parseTapCounts(text: string): { skipped: number; assertions: number } {
  const skipped = Number((/# skipped (\d+)/.exec(text) ?? [])[1] ?? 0);
  const passed = Number((/# pass (\d+)/.exec(text) ?? [])[1] ?? 0);
  const failed = Number((/# fail (\d+)/.exec(text) ?? [])[1] ?? 0);
  return { skipped, assertions: passed + failed };
}

function runSuite(suite: string, env: NodeJS.ProcessEnv): Promise<SuiteOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    const rel = suite.replace(/\\/g, '/');
    const provenance = classifySuite(rel);
    const child = spawn(
      NODE,
      ['--import', 'tsx', '--test', '--test-reporter', 'tap', rel],
      {
        cwd: REPO_ROOT,
        env: {
          ...env,
          // The acceptance suites under test must only ever see the
          // acceptance URL. Explicitly blank the developer/worker URLs so
          // nothing in the test process can fall through to them.
          NOUS_DATABASE_URL: '',
          NOUS_WORKER_DATABASE_URL: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      },
    );
    let stdout = '';
    let stderr = '';
    const cap = (acc: string, chunk: Buffer) => (acc + chunk.toString('utf8')).slice(-4000);
    child.stdout.on('data', (chunk) => { stdout = cap(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = cap(stderr, chunk); });
    const finish = (code: number | null, extraStderr = '') => {
      const counts = parseTapCounts(`${stdout}\n${stderr}`);
      resolve({
        name: rel,
        provenance,
        status: code === 0 ? 'pass' : 'fail',
        skipped: counts.skipped,
        assertions: counts.assertions,
        exitCode: code,
        durationMs: Date.now() - started,
        stdoutTail: stdout,
        stderrTail: extraStderr || stderr,
      });
    };
    child.on('error', (err) => finish(null, stderr || err.message));
    child.on('close', (code) => finish(code));
  });
}

async function applyMigrations(databaseUrl: string): Promise<HarnessResult['migrations']> {
  const files = existsSync(MIGRATIONS_DIR)
    ? orderMigrations(readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')))
    : [];

  if (files.length === 0) {
    return { dir: MIGRATIONS_DIR, count: 0, status: 'none_found', files: [] };
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await cleanAcceptanceSchema(client);
    // Bootstrap base objects first (see BASE_SCHEMA_FILES note above).
    if (!existsSync(BASE_SCHEMA_SQL)) {
      return {
        dir: MIGRATIONS_DIR,
        count: files.length,
        status: 'failed',
        files,
        failedFile: 'architecture/db/schema.sql (base schema missing)',
      };
    }
    await client.query(readFileSync(BASE_SCHEMA_SQL, 'utf8'));
    await client.query(NOUS_EVENTS_SCHEMA_SQL);

    for (const file of files) {
      const path = join(MIGRATIONS_DIR, file);
      const sql = readFileSync(path, 'utf8');
      // One transaction per migration file; a broken file aborts only that
      // migration, and the run is reported failed. The acceptance database is
      // disposable — local-pg.ts stop removes the whole data directory.
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        return {
          dir: MIGRATIONS_DIR,
          count: files.length,
          status: 'failed',
          files,
          failedFile: file,
        };
      }
    }
    const schema = await verifyAppliedSchema(client);
    if (!schema.ok) {
      return {
        dir: MIGRATIONS_DIR,
        count: files.length,
        status: 'failed',
        files,
        failedFile: `schema_readback:${[...schema.missingTables, ...schema.missingColumns].join(',')}`,
        schema,
      };
    }
    return { dir: MIGRATIONS_DIR, count: files.length, status: 'applied', files, schema };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runAcceptance(
  env: NodeJS.ProcessEnv,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const planned = planAcceptance(args);
  if (!planned.ok) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: `run_acceptance_failed:${planned.message}\n`,
    };
  }
  if (planned.printPlan) {
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({
        postgresSuites: planned.suites.filter((s) => classifySuite(s) === 'postgres'),
        logicSuites: planned.suites.filter((s) => classifySuite(s) === 'logic'),
        suites: planned.suites,
        migrationDir: MIGRATIONS_DIR,
      })}\n`,
      stderr: '',
    };
  }

  // Fail-closed guard FIRST — before any pool, connection, or file mutation.
  const guard = validateAcceptanceDatabaseUrl({
    acceptanceUrl: env.NOUS_ACCEPTANCE_DATABASE_URL,
    developerUrl: env.NOUS_DATABASE_URL,
    workerUrl: env.NOUS_WORKER_DATABASE_URL,
  });
  if (!guard.ok) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `run_acceptance_failed:${guard.error}\n${guard.message}\n`,
    };
  }

  const result: HarnessResult = {
    schemaVersion: '1',
    generatedAt: new Date().toISOString(),
    status: 'acceptance_fail',
    guard: 'isolated_acceptance_db',
    target: { host: guard.target.host, port: guard.target.port, database: guard.target.database },
    migrations: { dir: MIGRATIONS_DIR, count: 0, status: 'none_found', files: [] },
    suites: [],
    provenance: summarizeProvenance([]),
    isolation: {
      envSource: 'explicit_environment_only',
      dotenvRead: false,
      developerDbUrlIgnored: true,
      workerDbUrlIgnored: true,
    },
  };

  try {
    result.migrations = await applyMigrations(guard.url);
  } catch (err) {
    result.migrations = {
      dir: MIGRATIONS_DIR,
      count: 0,
      status: 'failed',
      files: [],
    };
    const detail = err instanceof Error
      ? `${(err as Error & { code?: string }).code ?? 'error'}:${err.message}`
      : String(err);
    return {
      exitCode: 1,
      stdout: `${JSON.stringify(result)}\n`,
      stderr: `run_acceptance_failed:migrations_failed:${detail}\n`,
    };
  }
  if (result.migrations.status !== 'applied') {
    return {
      exitCode: 1,
      stdout: `${JSON.stringify(result)}\n`,
      stderr: `run_acceptance_failed:migrations_${result.migrations.status}\n`,
    };
  }

  const targetEnv = { ...env, NOUS_ACCEPTANCE_DATABASE_URL: guard.url };
  for (const suite of planned.suites) {
    const outcome = await runSuite(suite, targetEnv);
    result.suites.push(outcome);
  }
  result.provenance = summarizeProvenance(result.suites);
  const suitesOk = result.suites.every((s) => s.status === 'pass');
  result.status = suitesOk && result.provenance.honest
    ? 'acceptance_pass'
    : 'acceptance_fail';

  return {
    exitCode: result.status === 'acceptance_pass' ? 0 : 1,
    stdout: `${JSON.stringify(result)}\n`,
    stderr: result.provenance.honest
      ? ''
      : 'run_acceptance_failed:postgres_suites_skipped_not_evidence\n',
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const planned = planAcceptance(args);
  if (!planned.ok) {
    process.stderr.write(`run_acceptance_failed:${planned.message}\n`);
    process.exitCode = 2;
    return;
  }
  // --print-suite-plan is a dry read of the suite lists. No lock, no cluster.
  if (planned.printPlan) {
    const output = await runAcceptance(process.env, args);
    if (output.stdout) process.stdout.write(output.stdout);
    if (output.stderr) process.stderr.write(output.stderr);
    process.exitCode = output.exitCode;
    return;
  }

  // Fail-closed guard FIRST — before the lock, before any connection or mutation.
  const guard = validateAcceptanceDatabaseUrl({
    acceptanceUrl: process.env.NOUS_ACCEPTANCE_DATABASE_URL,
    developerUrl: process.env.NOUS_DATABASE_URL,
    workerUrl: process.env.NOUS_WORKER_DATABASE_URL,
  });
  if (!guard.ok) {
    process.stderr.write(`run_acceptance_failed:${guard.error}\n${guard.message}\n`);
    process.exitCode = 1;
    return;
  }

  const lock = acquireRunLock(DEFAULT_RUN_LOCK_PATH);
  if (!lock.ok) {
    process.stderr.write(`run_acceptance_failed:${lock.error}\n${lock.message}\n`);
    process.exitCode = 1;
    return;
  }

  const session = armHarnessSession({
    lock,
    signals: process,
    onSignal: () => process.exit(1),
  });

  try {
    const output = await runAcceptance(process.env, args);
    if (output.stdout) process.stdout.write(output.stdout);
    if (output.stderr) process.stderr.write(output.stderr);
    process.exitCode = output.exitCode;
    session.release();
  } catch (err) {
    session.release();
    throw err;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
