/**
 * applied-schema.ts — pure applied-schema manifest and readback verification
 * for the Nous acceptance harness.
 *
 * Split out of run-acceptance.ts: this half has no process spawning, no
 * PostgreSQL connection construction, and no filesystem mutation — only the
 * static manifest of tables/columns the real PostgreSQL suites depend on, and
 * a pure comparison against whatever a caller-supplied client reads back.
 * run-acceptance.ts still owns opening the actual `pg` client and calling
 * verifyAppliedSchema with it.
 */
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
    // Created by 2026-09-13_knowledge_candidate_receipts.sql. This append-only
    // companion preserves bounded K2→K3 classification and attention without
    // publishing or granting authority. If it is absent, submit would either
    // lose producer-raised review requests or complete K1 before they are durable.
    'knowledge_candidate_receipts',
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
    'task_mandatory_context_events',
    'task_mandatory_context_heads',
    // Active cache writer/reader and one-shot janitor require the v2 successor.
    'compiled_context_cache_v2_entries',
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
    // K3 candidate receipt authority boundary. Attention is typed, bounded, and
    // permanently non-authoritative; these columns distinguish review request
    // preservation from publication or producer self-approval.
    { table: 'knowledge_candidate_receipts', column: 'proposal_id' },
    { table: 'knowledge_candidate_receipts', column: 'classification' },
    { table: 'knowledge_candidate_receipts', column: 'review_kind' },
    { table: 'knowledge_candidate_receipts', column: 'review_reason' },
    { table: 'knowledge_candidate_receipts', column: 'authority_granted' },
    { table: 'knowledge_candidate_receipts', column: 'p_calibrated' },
    { table: 'knowledge_candidate_receipts', column: 'uncertainty' },
    { table: 'knowledge_candidate_receipts', column: 'calibration_profile_id' },
    { table: 'knowledge_candidate_receipts', column: 'choice_reason_code' },
    { table: 'knowledge_candidate_receipts', column: 'active_source' },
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
