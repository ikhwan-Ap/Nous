import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ACCEPTANCE_TARGET,
  ACCEPTANCE_URL_EXAMPLE,
  validateAcceptanceDatabaseUrl,
} from '../../../../scripts/acceptance/guard.js';
import {
  APPLIED_SCHEMA_MANIFEST,
  POSTGRES_SUITES,
  LOGIC_SUITES,
  acquireRunLock,
  armHarnessSession,
  classifySuite,
  cleanAcceptanceSchema,
  orderMigrations,
  summarizeProvenance,
  verifyAppliedSchema,
} from '../../../../scripts/acceptance/run-acceptance.js';
import { childStdio, pgCtlServerOptions } from '../../../../scripts/acceptance/local-pg.js';
import { KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS } from '../../lib/knowledge/capsule-persistence.js';
import {
  ADMIT_KNOWLEDGE_VERSION_SQL,
  KNOWLEDGE_RECORD_COLUMNS,
  KNOWLEDGE_RECORD_VERSION_COLUMNS,
} from '../../lib/knowledge/canonical-identity.js';
import {
  KNOWLEDGE_PUBLICATION_COLUMNS,
  KNOWLEDGE_RELATION_COLUMNS,
  PUBLISH_KNOWLEDGE_VERSION_SQL,
} from '../../lib/knowledge/publication.js';
import { DECISION_DEPENDENT_KINDS } from '../../lib/lifecycle/invalidation.js';

test('acceptance harness is local-only and has no Docker dependency', () => {
  const guard = readFileSync(new URL('../../../../scripts/acceptance/guard.ts', import.meta.url), 'utf8');
  const runner = readFileSync(new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../../../../scripts/acceptance/README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(`${guard}\n${runner}\n${readme}`, /docker|compose/i);
});

test('ordinary npm test does not invoke the acceptance harness or require PostgreSQL', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.doesNotMatch(pkg.scripts.test, /run-acceptance|local-pg|NOUS_ACCEPTANCE_DATABASE_URL/);
});

test('harness never reads dotenv and blanks developer/worker URLs in child processes', () => {
  const runner = readFileSync(new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(runner, /from ['"]dotenv['"]|require\(['"]dotenv['"]\)/);
  assert.match(runner, /NOUS_DATABASE_URL:\s*''/);
  assert.match(runner, /NOUS_WORKER_DATABASE_URL:\s*''/);
  // Skip/pass/fail counts are parsed from the TAP summary at the stdout tail.
  assert.match(runner, /--test-reporter',\s*'tap'/);
});

test('CLI validates the acceptance URL before taking the run lock or connecting', () => {
  const runner = readFileSync(new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url), 'utf8');
  const main = runner.slice(runner.indexOf('async function main'));
  // The live path (not --print-suite-plan) is marked by this comment.
  const live = main.slice(main.indexOf('Fail-closed guard FIRST'));
  const guardAt = live.indexOf('validateAcceptanceDatabaseUrl');
  const lockAt = live.indexOf('acquireRunLock');
  const connectAt = live.indexOf('runAcceptance');
  assert.ok(guardAt >= 0 && lockAt > guardAt && connectAt > lockAt);
});

test('local PostgreSQL start detaches stdio so the launcher exits on Windows', () => {
  assert.deepEqual(childStdio('pg_ctl', ['-D', 'tmp', '-w', 'start']), ['ignore', 'ignore', 'ignore']);
  assert.equal(childStdio('createdb', ['nous_acceptance']), 'pipe');
});

test('acceptance harness resets the disposable public schema before bootstrap', async () => {
  const calls: string[] = [];
  await cleanAcceptanceSchema({
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: [] };
    },
  });
  assert.deepEqual(calls, [
    'DROP SCHEMA public CASCADE',
    'CREATE SCHEMA public',
  ]);
});

test('acceptance harness includes the browser-task concurrency suite', () => {
  const runner = readFileSync(
    new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url),
    'utf8',
  );
  assert.match(runner, /browser-tasks-concurrency\.test\.ts/);
});

test('browser task migration is safe before its code-owned table exists', () => {
  const sql = readFileSync(
    new URL('../../../../architecture/db/migrations/2026-08-18_browser_tasks_project_id.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /to_regclass\('public\.browser_tasks'\) IS NOT NULL/);
});

test('migration order places artifact_registry CREATE before its same-day ALTERs', () => {
  // Filename sort alone is wrong: batch_a_polish/fk_fix ALTER artifact_registry,
  // which 2026-06-25_executor_artifact_persistence.sql CREATEs, yet they sort first.
  const files = [
    '2026-06-25_advisor_job_persistence.sql',
    '2026-06-25_artifact_registry_batch_a_polish.sql',
    '2026-06-25_artifact_registry_fk_fix.sql',
    '2026-06-25_executor_artifact_persistence.sql',
    '2026-07-02_decision_candidates.sql',
  ];
  const ordered = orderMigrations(files);
  const idx = (name: string) => ordered.indexOf(name);
  assert.equal(ordered.length, files.length);
  assert.ok(idx('2026-06-25_executor_artifact_persistence.sql') < idx('2026-06-25_artifact_registry_batch_a_polish.sql'));
  assert.ok(idx('2026-06-25_executor_artifact_persistence.sql') < idx('2026-06-25_artifact_registry_fk_fix.sql'));
  // fk_fix ADDs the job_type column that batch_a_polish's CHECK constraint needs.
  assert.ok(idx('2026-06-25_artifact_registry_fk_fix.sql') < idx('2026-06-25_artifact_registry_batch_a_polish.sql'));
  // Everything else keeps plain filename order.
  assert.equal(ordered[0], '2026-06-25_advisor_job_persistence.sql');
  assert.equal(ordered[ordered.length - 1], '2026-07-02_decision_candidates.sql');
});

// --- Fix 1: real-PostgreSQL suites are reported apart from logic/mock suites ---

test('only suites that open a real PostgreSQL connection are classified postgres', () => {
  // Provenance must come from the suite source, not from a hand-kept list that
  // can drift: a suite counts as PostgreSQL only if it reads the acceptance URL
  // and constructs a pg client/pool.
  for (const suite of POSTGRES_SUITES) {
    const source = readFileSync(new URL(`../../../../${suite}`, import.meta.url), 'utf8');
    assert.match(source, /NOUS_ACCEPTANCE_DATABASE_URL/, suite);
    assert.match(source, /new pg\.(Client|Pool)|new (Client|Pool)\(/, suite);
  }
  for (const suite of LOGIC_SUITES) {
    const source = readFileSync(new URL(`../../../../${suite}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /NOUS_ACCEPTANCE_DATABASE_URL/, suite);
  }
});

test('print-suite-plan reports postgres and logic suites as distinct lists', async () => {
  const { runAcceptance } = await import('../../../../scripts/acceptance/run-acceptance.js');
  const output = await runAcceptance({}, ['--print-suite-plan']);
  assert.equal(output.exitCode, 0);
  const plan = JSON.parse(output.stdout) as {
    postgresSuites: string[];
    logicSuites: string[];
    suites: string[];
  };
  assert.deepEqual(plan.postgresSuites, POSTGRES_SUITES);
  assert.deepEqual(plan.logicSuites, LOGIC_SUITES);
  assert.equal(plan.suites.length, POSTGRES_SUITES.length + LOGIC_SUITES.length);
});

test('the two suite classes are disjoint and cover the whole plan', () => {
  assert.equal(POSTGRES_SUITES.some((s) => LOGIC_SUITES.includes(s)), false);
  assert.ok(POSTGRES_SUITES.length > 0);
  assert.ok(LOGIC_SUITES.length > 0);
  for (const suite of [...POSTGRES_SUITES, ...LOGIC_SUITES]) {
    assert.equal(classifySuite(suite), POSTGRES_SUITES.includes(suite) ? 'postgres' : 'logic');
  }
});

test('provenance counts never call mock-only suites PostgreSQL acceptance', () => {
  const summary = summarizeProvenance([
    { name: POSTGRES_SUITES[0], provenance: 'postgres', status: 'pass', skipped: 0, assertions: 3 },
    { name: LOGIC_SUITES[0], provenance: 'logic', status: 'pass', skipped: 0, assertions: 9 },
  ]);
  assert.equal(summary.postgres.total, 1);
  assert.equal(summary.postgres.passed, 1);
  assert.equal(summary.logic.total, 1);
  // The headline claim is the PostgreSQL number alone — logic suites are never
  // folded into it.
  assert.equal(summary.postgres.total + summary.logic.total, 2);
  assert.notEqual(summary.postgres.total, 2);
});

test('a PostgreSQL suite that only skipped is not counted as PostgreSQL evidence', () => {
  // node --test exits 0 for an all-skipped file. Exit code alone would report
  // "11 PostgreSQL suites passed" against no database at all.
  const summary = summarizeProvenance([
    { name: POSTGRES_SUITES[0], provenance: 'postgres', status: 'pass', skipped: 1, assertions: 0 },
  ]);
  assert.equal(summary.postgres.passed, 0);
  assert.equal(summary.postgres.skipped, 1);
  assert.equal(summary.postgres.executed, 0);
  assert.equal(summary.honest, false);
});

test('a failed PostgreSQL suite is still honest evidence, not a skip', () => {
  const summary = summarizeProvenance([
    { name: POSTGRES_SUITES[0], provenance: 'postgres', status: 'fail', skipped: 0, assertions: 2 },
  ]);
  assert.equal(summary.postgres.failed, 1);
  assert.equal(summary.postgres.executed, 1);
  assert.equal(summary.honest, true);
});

test('logic-only provenance is not PostgreSQL acceptance evidence', () => {
  const summary = summarizeProvenance([
    { name: LOGIC_SUITES[0], provenance: 'logic', status: 'pass', skipped: 0, assertions: 9 },
  ]);
  assert.equal(summary.postgres.total, 0);
  assert.equal(summary.postgres.executed, 0);
  assert.equal(summary.honest, false);
});

test('a real run with only logic suites is refused before connecting', async () => {
  const { runAcceptance } = await import('../../../../scripts/acceptance/run-acceptance.js');
  const output = await runAcceptance({}, ['--suites', LOGIC_SUITES[0]]);
  assert.equal(output.exitCode, 2);
  assert.match(output.stderr, /postgres_suites_required/);
  assert.equal(output.stdout, '');
});

test('runAcceptance refuses a missing URL before connecting', async () => {
  const { runAcceptance } = await import('../../../../scripts/acceptance/run-acceptance.js');
  const output = await runAcceptance({}, []);
  assert.equal(output.exitCode, 1);
  assert.match(output.stderr, /missing_acceptance_url/);
  assert.equal(output.stdout, '');
});

test('harness session releases the lock and never stops a caller-owned cluster', async () => {
  const signals = new EventEmitter();
  let released = 0;
  let signalled: string[] = [];
  const session = armHarnessSession({
    lock: { release: () => { released += 1; } },
    signals,
    onSignal: (signal) => { signalled.push(signal); },
  });
  session.release();
  assert.equal(released, 1);
  signals.emit('SIGINT');
  signals.emit('SIGTERM');
  assert.equal(released, 1);
  assert.deepEqual(signalled, []);
});

test('SIGINT during a run releases the lock once and does not stop the cluster', async () => {
  const signals = new EventEmitter();
  let released = 0;
  let signalled: string[] = [];
  const session = armHarnessSession({
    lock: { release: () => { released += 1; } },
    signals,
    onSignal: (signal) => { signalled.push(signal); },
  });
  signals.emit('SIGINT');
  assert.equal(released, 1);
  assert.deepEqual(signalled, ['SIGINT']);
  session.release();
  signals.emit('SIGTERM');
  assert.equal(released, 1);
  assert.deepEqual(signalled, ['SIGINT']);
});

test('runner does not import or call stopCluster', () => {
  const runner = readFileSync(new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(runner, /stopCluster/);
});

// --- Fix 2: applied-schema readback manifest ---

test('applied-schema manifest names lifecycle authority objects only', () => {
  assert.ok(APPLIED_SCHEMA_MANIFEST.tables.length > 0);
  // Code-owned at test runtime, not created by migrations — must not be asserted.
  assert.equal(APPLIED_SCHEMA_MANIFEST.tables.includes('browser_tasks'), false);
  for (const table of ['projects', 'nous_events', 'artifact_registry', 'lifecycle_projection_state', 'graphify_build_state']) {
    assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes(table), table);
  }
  // Minimal, not every object: the manifest is an authority subset.
  //
  // The cap is a deliberate ratchet, not a running total. Readback costs one
  // round trip per name, but the real point is that every addition is a claim
  // that a migration — not a code-owned bootstrap constant — creates the
  // object. Raising this number should require justifying that claim, so the
  // manifest cannot quietly drift into "every table we happen to have".
  //
  // 13 as of 2026-08-26_decision_invalidation_dead_letters.sql. That table
  // earns a slot because the decision-invalidation worker INSERTs quarantined
  // poison events into it in the same transaction as the cursor advance: if
  // the migration no-ops, the lane fails at runtime with `relation does not
  // exist` on the first poison event, which readback must catch here rather
  // than in production.
  //
  // 14 as of the E5 watermark manifest checks. decision_invalidation_cursor is
  // created by 2026-08-14_decision_invalidation.sql (a migration, not a
  // bootstrap constant), and it earns its slot structurally rather than for
  // its own sake: verifyAppliedSchema SKIPS a table's column assertions when
  // the table itself is missing. Naming only the watermark columns would mean
  // a dropped or never-created cursor table silently passes both of them. The
  // table entry is what makes those column checks unconditional.
  //
  // 16 as of 2026-08-28_ledger_worker_watermarks.sql, which extends the same
  // watermark to the two remaining ledger workers. Both additions are
  // migration-created, not bootstrap constants:
  //   * milestone_projection_cursor comes from 2026-08-16_milestone_projection
  //     .sql and earns its slot for exactly the structural reason above — it
  //     is the table the new watermark columns are ALTERed onto, so without it
  //     a dropped cursor table would silently pass both column checks.
  //   * lifecycle_projection_watermark is CREATEd by the new migration itself.
  //     The lifecycle projection lane reads the ledger across projects, so its
  //     watermark cannot live on a per-project cursor; the lane SELECTs this
  //     table on every run and fails with `relation does not exist` if the
  //     migration no-ops.
  //
  // 19 as of 2026-09-01_evidence_binding_admission.sql. All three are CREATEd by
  // that migration and all three are written inside the promoteVerifiedArtifact
  // transaction, so a no-op leaves promotion failing at runtime rather than at
  // readback. They are named individually rather than as one representative
  // because they are three separate identities, not one table's columns:
  //   * evidence_bindings carries binding identity — distinct from artifact,
  //     content, operation, and run-receipt identity — and is the row the
  //     current/history projection groups on.
  //   * evidence_binding_events is the append-only log the rebuild replays; it
  //     is the only source that can reproduce grouping without the bodies, so
  //     its absence is unrecoverable rather than merely degraded.
  //   * evidence_admission_receipts holds the bounded E3/E4 verdict, which is
  //     the only durable record that admission was actually gated.
  //
  // 20 as of 2026-08-29_orchestration_execution_identity.sql, which CREATEs
  // orchestration_executions. It is migration-created, not a bootstrap
  // constant, and registration INSERTs one identity row per dispatched task in
  // the same transaction as the submission row: a no-op migration fails at
  // runtime with `relation does not exist` on the first dispatch, so readback
  // must catch it here. The table is metadata-only — it carries dispatch
  // lineage and no check, evidence, or achievement state.
  //
  // 23 as of 2026-09-02_knowledge_job_persistence.sql. All three are CREATEd by
  // that migration — none is a bootstrap constant — and each fails at runtime,
  // not at readback, if the migration no-ops:
  //   * knowledge_jobs carries the derived K1 job identity AND the lease fence.
  //     The worker re-states holder/epoch/generation/live-expiry in the WHERE
  //     clause of every mutating statement, so without the table the first
  //     enqueue dies on `relation does not exist`.
  //   * knowledge_job_cursor is the durable restart position, written in the
  //     SAME transaction as the completion fence. Its absence is the quiet
  //     case: the lane would appear to work while never recording progress,
  //     which is exactly the present-but-wrong drift readback exists to catch.
  //   * evidence_publication_reservations is the ONLY place a reserved-but-not-
  //     yet-available body can be expressed, and the only database-level
  //     idempotency anchor for (project, operation). It is a separate table
  //     rather than new artifact_registry columns precisely so a reserved row
  //     can never be mistaken for a promoted artifact.
  //
  // 24 as of 2026-09-03_knowledge_capsule_identity.sql, which CREATEs
  // knowledge_capsule_identity. It is migration-created, not a bootstrap
  // constant, and it fails at runtime rather than at readback: the K2 fenced
  // write is one INSERT ... SELECT against knowledge_jobs, so the first
  // dispatch dies on `relation does not exist`. It earns its own slot rather
  // than riding on knowledge_jobs because it is a DIFFERENT identity — a job
  // answers "who may work on this", a capsule row answers "what was actually
  // sent" — and it is keyed strictly finer, by (project, job, operation).
  // Without it no result arriving after a crash or takeover can be matched
  // back to the capsule that requested it.
  //
  // 25 as of 2026-09-04_knowledge_eligible_quarantine.sql, which CREATEs
  // knowledge_eligible_quarantine. It is migration-created, not a bootstrap
  // constant, and it is not merely observability: the K1 eligible lane
  // ANTI-JOINS it in the WHERE clause of its selection on every pass, so a
  // no-op migration fails at runtime with `relation does not exist` on the
  // first run rather than at readback. It also carries the only durable record
  // of a settled refusal — without it, residual poison the SQL prefilter cannot
  // express is reselected forever and starves valid work out of the bounded
  // batch window, which is a live starvation bug rather than a degraded
  // projection.
  //
  // 27 as of 2026-09-05_knowledge_canonical_identity.sql, which CREATEs both
  // knowledge_records and knowledge_record_versions. TWO slots rather than one
  // because they are two lifetimes with two different failure modes, and a
  // single slot would let either go missing behind the other:
  //   * knowledge_records is the identity every evidence, decision, checkpoint,
  //     and Graphify reference points at. Its absence is loud — the admission
  //     statement's identity CTE dies on the first admit.
  //   * knowledge_record_versions is the append-only statement history. Its
  //     absence is the quiet case: identities would still be created while
  //     every assertion silently vanished, which is precisely the
  //     present-but-wrong drift readback exists to catch.
  //
  // 29 as of 2026-09-06_knowledge_publication.sql, which CREATEs both
  // knowledge_publications and knowledge_relations. TWO slots for the same
  // reason as the pair above — two identities, two failure modes:
  //   * knowledge_publications is the reviewed act that turns an admitted
  //     version into accepted meaning. It is a SEPARATE table from the version
  //     precisely so the producer that wrote a statement cannot be one UPDATE
  //     away from ratifying it. Its absence is loud: the publication
  //     statement's priorpub CTE dies on the first publish.
  //   * knowledge_relations is the typed composition surface. Its absence is
  //     the quiet case, and the dangerous one: publications would still be
  //     written while every composition edge vanished, and the recursive cycle
  //     gate would find nothing to walk — so a publication that should have
  //     been refused as cyclic would succeed.
  // No third slot is added for the dependency graph: K3-B writes into E5's
  // existing decision_dependency_edges rather than creating a second graph.
  //
  // 32 as of 2026-09-07_knowledge_lineage_alias_freshness.sql, which CREATEs
  // three tables. THREE slots because they are three identities with three
  // distinct failure modes, and in each case the QUIET failure is the dangerous
  // one — a missing table that leaves the lane reporting success:
  //   * knowledge_lineage_edges is the append-only act that RETIRES a record.
  //     Its loud failure is the persistence statement's revival CTE dying on the
  //     first plan. Its quiet consequence is worse: without it `superseded` and
  //     `revoked` are unreachable, so every retired record keeps resolving as
  //     current authority forever and nothing in the system disagrees.
  //   * knowledge_aliases carries the scoped versioned lookup vocabulary AND the
  //     partial unique index that makes an ambiguous accepted alias a database
  //     refusal. Its absence would silently remove that refusal rather than fail
  //     loudly — ambiguity would resolve to whichever row was read first.
  //   * knowledge_freshness_state is the durable four-facet projection and the
  //     parent-summary composition watermark. This is the quietest of the three:
  //     a reconciliation pass would complete, report a count, and persist
  //     nothing, leaving every stale parent summary reading as current.
  // Still no slot for a second dependency graph or a reconciliation cursor:
  // K3-F READS E5's existing decision_dependency_edges and resumes from the
  // reconciled_at watermark on the state row it already maintains.
  //
  // 35 as of 2026-09-09_mandatory_context_authority.sql, which CREATEs all
  // three tables. THREE slots because they are three identities with three
  // distinct failure modes:
  //   * mandatory_context_events is the forward-only append log and the sole
  //     idempotency anchor for (project, key). Its absence is loud — every
  //     ingestion dies on the first append — but it is also the only thing a
  //     head rebuild can replay from, so losing it is unrecoverable rather than
  //     merely degraded.
  //   * mandatory_context_heads is the rebuildable current-head projection the
  //     resolver reads, and it carries the partial unique index that makes more
  //     than one current active_task per project a database refusal. Its
  //     absence is the quiet case: appends would keep succeeding while every
  //     resolve returned nothing and the uniqueness law stopped being enforced.
  //   * mandatory_context_project_locks is the fencing anchor: one row per
  //     project, locked FOR UPDATE so ingest and rebuild serialize per project
  //     without colliding across projects. Its absence is the most dangerous
  //     case of the three, because it is silent in the common path — single
  //     writers keep working and only concurrent ingest/rebuild corrupts head
  //     state, so a missing table would surface as rare unexplained conflicts.
  //
  // 38 as of 2026-09-13_knowledge_candidate_receipts.sql. The preceding E5
  // migration contributes two resumable-frontier tables: both are migration-
  // created, and both earn their slots because the worker locks/reads them on
  // every resumed radius. The receipt table adds the independently durable K3
  // classification/attention half of dispatch admission. Without it a candidate
  // version can be written while its review request disappears, allowing K1 to
  // appear complete without the bounded attention the producer actually raised.
  //
  // The child table is named separately because it fails differently and more
  // quietly. The root row only records THAT a radius is open; the child rows
  // carry the §6 visited identity set and the per-node edge keyset, so without
  // them a resumed pass restarts from the root and a radius wider than one pass
  // never terminates — a livelock, not an error. The frontier is normalized
  // rows rather than bounded id arrays precisely so the cumulative visited set
  // is not capped at a per-pass quantity, which would cap the total reachable
  // radius and pin the cursor forever on a legitimately wide graph.
  assert.ok(
    // Scoped event/head successors are FK-bound to admitted executions and
    // independently required by registration and task-context resolution.
    // V2 cache is now written/read by the composer and swept by its own lane.
    APPLIED_SCHEMA_MANIFEST.tables.length <= 41,
    `manifest grew to ${APPLIED_SCHEMA_MANIFEST.tables.length}; justify the migration-created claim before raising the cap`,
  );
  // These tables are migration-created and transaction-critical; naming them
  // here keeps each cap increase honest rather than a bare number.
  for (const table of [
    'evidence_bindings',
    'evidence_binding_events',
    'evidence_admission_receipts',
    'orchestration_executions',
    'knowledge_jobs',
    'knowledge_job_cursor',
    'evidence_publication_reservations',
    'knowledge_capsule_identity',
    'knowledge_candidate_receipts',
    'knowledge_eligible_quarantine',
    'knowledge_records',
    'knowledge_record_versions',
    'knowledge_publications',
    'knowledge_relations',
    'mandatory_context_events',
    'mandatory_context_heads',
    'mandatory_context_project_locks',
    'task_mandatory_context_events',
    'task_mandatory_context_heads',
    'compiled_context_cache_v2_entries',
  ]) {
    assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes(table), table);
  }
});

test('the K3 publication manifest names the authority a publication carried', () => {
  // The durable surfaces are frozen by KNOWLEDGE_PUBLICATION_COLUMNS and
  // KNOWLEDGE_RELATION_COLUMNS, and the acceptance suite asserts the APPLIED
  // tables against them EXACTLY, both ways. This guard is the half that needs
  // no database: it proves the manifest names the authority fields, so a no-op
  // migration cannot pass readback while producer self-PASS and tier grading
  // silently stop being enforceable.
  const publicationColumns = APPLIED_SCHEMA_MANIFEST.columns
    .filter((c) => c.table === 'knowledge_publications').map((c) => c.column).sort();
  assert.deepEqual(publicationColumns, [
    'durable_authority', 'governing_decision_id', 'operation_id',
    'producer_id', 'reviewer_clearance', 'reviewer_id', 'tier',
  ]);

  const relationColumns = APPLIED_SCHEMA_MANIFEST.columns
    .filter((c) => c.table === 'knowledge_relations').map((c) => c.column).sort();
  assert.deepEqual(relationColumns, ['relation_type', 'required', 'target_knowledge_id']);

  // Every manifest column must be a real column of a frozen durable surface.
  for (const column of publicationColumns) {
    assert.ok((KNOWLEDGE_PUBLICATION_COLUMNS as readonly string[]).includes(column), column);
  }
  for (const column of relationColumns) {
    assert.ok((KNOWLEDGE_RELATION_COLUMNS as readonly string[]).includes(column), column);
  }

  // The frozen surfaces carry no raw sink, whatever a column is named. Note
  // there is no `rationale` column at all: S5 keeps bounded rationale on the
  // DECISION, and knowledge references decision IDs rather than duplicating it.
  assert.equal(KNOWLEDGE_PUBLICATION_COLUMNS.length, 14);
  assert.equal(KNOWLEDGE_RELATION_COLUMNS.length, 7);
  for (const column of [...KNOWLEDGE_PUBLICATION_COLUMNS, ...KNOWLEDGE_RELATION_COLUMNS]) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|_body|content|rationale|proposal|statement|provider|account|model|credential|secret|token|password|path|payload|cwd/i,
      `column ${column} names a forbidden raw sink`,
    );
  }
});

test('the K3 publication migration is forward-only and enforces its law in the database', () => {
  const sql = readFileSync(
    new URL('../../../../architecture/db/migrations/2026-09-06_knowledge_publication.sql', import.meta.url),
    'utf8',
  );
  // Forward-only for durable data. The one DROP CONSTRAINT is a CHECK being
  // widened in place — PostgreSQL cannot widen a CHECK any other way — and it
  // is re-ADDed in the same transaction with a strictly LARGER accepted set,
  // so no row can fail it and no unconstrained window exists.
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+COLUMN|TRUNCATE/i);
  assert.doesNotMatch(sql, /DELETE\s+FROM|UPDATE\s+decision_dependency_edges\s+SET/i);

  // Publication may only name a version that was genuinely admitted, in this
  // project — authority resting on a nonexistent statement is not authority.
  assert.match(sql, /REFERENCES knowledge_record_versions \(knowledge_id, version_no\)/);
  assert.match(sql, /REFERENCES knowledge_records \(knowledge_id, project_id\)/);
  // Producer self-PASS is refused by the DATABASE, not only by the gate.
  assert.match(sql, /CHECK \(reviewer_id <> producer_id\)/);
  // Both relation endpoints are project-contained, which is what makes "no
  // dangling edge may survive" a structural property rather than a promise.
  assert.match(sql, /fk_knowledge_relations_source/);
  assert.match(sql, /fk_knowledge_relations_target/);
  // Append-only, enforced by trigger for both surfaces.
  assert.match(sql, /BEFORE UPDATE OR DELETE ON knowledge_publications/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON knowledge_relations/);

  // ONE dependency graph. The migration EXTENDS E5's existing dependent-kind
  // CHECK and creates no parallel knowledge-only edge table.
  assert.match(sql, /dependent_kind IN \('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge'\)/);
  assert.doesNotMatch(sql, /CREATE TABLE[\s\S]*knowledge_dependency_edges/i);

  // No durable column may be a generic raw sink.
  assert.doesNotMatch(sql, /^\s*(?:raw_\w+|source_body|content|body|prompt|transcript|stdout|stderr|payload|credential|rationale)\s+(?:TEXT|CHAR|VARCHAR|BYTEA|JSONB?)/im);
});

test('K3 publication reuses the E5 graph instead of creating a second one', () => {
  // The claim that matters most in this slice, asserted against the frozen
  // statement: the dependency edge goes into E5's EXISTING table, under the
  // kind the migration added, and nothing here creates a table.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /INSERT INTO decision_dependency_edges/);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /'knowledge'/);
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /CREATE TABLE/i);
  // And the TypeScript vocabulary agrees with the database CHECK, so a
  // knowledge edge the statement writes is one the worker will also traverse.
  assert.ok((DECISION_DEPENDENT_KINDS as readonly string[]).includes('knowledge'));
  assert.equal(DECISION_DEPENDENT_KINDS.length, 6);
});

test('the K2 capsule identity manifest names the exact durable table and its lease fence', () => {
  // The durable surface is frozen at thirteen columns by
  // KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS, and the acceptance suite asserts the
  // APPLIED table against that list. This guard is the half that needs no
  // database: it proves the manifest names the table and the four fence
  // columns, so a no-op migration cannot pass readback while supersession
  // control and straggler rejection silently stop being enforceable.
  assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes('knowledge_capsule_identity'));
  const columns = APPLIED_SCHEMA_MANIFEST.columns
    .filter((c) => c.table === 'knowledge_capsule_identity')
    .map((c) => c.column)
    .sort();
  assert.deepEqual(columns, [
    'attempt', 'capsule_digest', 'capsule_id', 'generation',
    'lease_epoch', 'lease_id', 'operation_id',
  ]);
  // Every manifest column must be a real column of the frozen durable surface.
  for (const column of columns) {
    assert.ok(
      (KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS as readonly string[]).includes(column),
      `${column} is not part of the frozen capsule identity surface`,
    );
  }
  // The frozen surface itself carries no raw sink, whatever a column is named.
  assert.equal(KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS.length, 13);
  for (const column of KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|body|result|proposal|statement|provider|account|model|credential|secret|token|password|path|payload/i,
      `column ${column} names a forbidden raw sink`,
    );
  }
});

test('the K2 capsule identity migration is forward-only and owns no raw sink', () => {
  const sql = readFileSync(
    new URL('../../../../architecture/db/migrations/2026-09-03_knowledge_capsule_identity.sql', import.meta.url),
    'utf8',
  );
  // Forward-only: it CREATEs and additively ALTERs, and drops nothing durable.
  // (DROP TRIGGER IF EXISTS before CREATE TRIGGER is the established
  // re-runnable idiom and is not a durable drop.)
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+COLUMN|TRUNCATE/i);
  // Cross-project isolation is structural, by composite FK — not a convention.
  assert.match(sql, /FOREIGN KEY \(job_id, project_id\) REFERENCES knowledge_jobs\(job_id, project_id\)/);
  // The identity/fence rules are enforced by the database, not only the adapter.
  assert.match(sql, /knowledge_capsule_identity_forward_only/);
  assert.match(sql, /attempt <= OLD\.attempt/);
  // No durable column may be a raw sink.
  assert.doesNotMatch(sql, /^\s*(?:capsule_body|source_body|prompt|transcript|result|proposals?|statement|provider|model|payload|path)\s/im);
});

test('the K3 canonical identity manifest names the scope that makes an identity', () => {
  // The durable surfaces are frozen by KNOWLEDGE_RECORD_COLUMNS and
  // KNOWLEDGE_RECORD_VERSION_COLUMNS, and the acceptance suite asserts the
  // APPLIED tables against them EXACTLY, both ways. This guard is the half
  // that needs no database: it proves the manifest names the scope fields, so
  // a no-op migration cannot pass readback while distinct concepts silently
  // stop being distinguishable.
  for (const table of ['knowledge_records', 'knowledge_record_versions']) {
    assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes(table), table);
  }
  const recordColumns = APPLIED_SCHEMA_MANIFEST.columns
    .filter((c) => c.table === 'knowledge_records').map((c) => c.column).sort();
  // The three scope fields minus project_id (the FK to projects already
  // guarantees it), plus the watermark. The scope fields are what the derived
  // id hashes and the natural key dedupes on, and losing any one collapses two
  // concepts into one record; `updated_at` is named because an inert retry must
  // provably not move it.
  assert.deepEqual(recordColumns, ['context_id', 'knowledge_kind', 'normalized_local_key', 'updated_at']);

  const versionColumns = APPLIED_SCHEMA_MANIFEST.columns
    .filter((c) => c.table === 'knowledge_record_versions').map((c) => c.column).sort();
  assert.deepEqual(versionColumns, [
    'assertion_class', 'capsule_id', 'operation_id', 'statement_digest', 'version_no',
  ]);

  // Every manifest column must be a real column of a frozen durable surface.
  for (const column of recordColumns) {
    assert.ok((KNOWLEDGE_RECORD_COLUMNS as readonly string[]).includes(column), column);
  }
  for (const column of versionColumns) {
    assert.ok((KNOWLEDGE_RECORD_VERSION_COLUMNS as readonly string[]).includes(column), column);
  }

  // The frozen surfaces carry no raw sink, whatever a column is named.
  assert.equal(KNOWLEDGE_RECORD_COLUMNS.length, 9);
  assert.equal(KNOWLEDGE_RECORD_VERSION_COLUMNS.length, 12);
  for (const column of [...KNOWLEDGE_RECORD_COLUMNS, ...KNOWLEDGE_RECORD_VERSION_COLUMNS]) {
    // `normalized_statement` and `display_label` are permitted BOUNDED text —
    // MASTER_PLAN §9.2 freezes a bounded statement as a knowledge field and the
    // migration CHECKs the cap. What is forbidden is the generic raw sink.
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|_body|content|result|proposal|provider|account|model|credential|secret|token|password|path|payload|cwd/i,
      `column ${column} names a forbidden raw sink`,
    );
  }
});

test('the K3 canonical identity migration is forward-only and enforces its law in the database', () => {
  const sql = readFileSync(
    new URL('../../../../architecture/db/migrations/2026-09-05_knowledge_canonical_identity.sql', import.meta.url),
    'utf8',
  );
  // Forward-only: it CREATEs only. (DROP TRIGGER IF EXISTS before CREATE
  // TRIGGER is the established re-runnable idiom, not a durable drop.)
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|ALTER\s+COLUMN|TRUNCATE/i);
  // Exact scoped identity is a database fact, not a caller convention.
  assert.match(sql, /UNIQUE \(project_id, context_id, knowledge_kind, normalized_local_key\)/);
  // K2 provenance is a composite FK, so a version cannot claim a dispatch that
  // never happened or borrow another project's.
  assert.match(sql, /REFERENCES knowledge_capsule_identity \(project_id, job_id, operation_id\)/);
  assert.match(sql, /REFERENCES knowledge_records \(knowledge_id, project_id\)/);
  // Append-only and stable scope are enforced by the database, not only the adapter.
  assert.match(sql, /knowledge_record_versions_immutable/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON knowledge_record_versions/);
  assert.match(sql, /knowledge_records_identity_stable/);
  // The bounded text caps are structural, matching the §9.2 ceilings.
  assert.match(sql, /octet_length\(normalized_statement\) BETWEEN 1 AND 1000/);
  // No durable column may be a generic raw sink.
  assert.doesNotMatch(sql, /^\s*(?:raw_\w+|source_body|content|body|prompt|transcript|stdout|stderr|payload|credential)\s+(?:TEXT|CHAR|VARCHAR|BYTEA|JSONB?)/im);
});

test('K3 admission binds the whole K2 lease fence, not the caller-claimed attempt', () => {
  // The reviewed defect: matching `attempt` alone against a value the CALLER
  // supplies is not a fence. An evicted worker does not know it was evicted, so
  // it will declare whatever attempt number it believes is current — and an
  // attempt-only comparison matches that lie.
  //
  // This guard needs no database. It reads the frozen statement and proves all
  // four capsule fence columns are compared, and that each is bound to a
  // PARAMETER rather than to a literal a future edit could quietly relax.
  for (const fence of [
    /AND kci\.lease_id = \$14::text/,
    /AND kci\.attempt = \$15::int/,
    /AND kci\.lease_epoch = \$16::int/,
    /AND kci\.generation = \$17::int/,
  ]) {
    assert.match(ADMIT_KNOWLEDGE_VERSION_SQL, fence);
  }
  // Every fence column named here must be a real column of the frozen K2
  // surface, so K3 cannot fence on a column K2 does not actually record.
  for (const column of ['lease_id', 'attempt', 'lease_epoch', 'generation']) {
    assert.ok(
      (KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS as readonly string[]).includes(column),
      `${column} is not part of the frozen K2 capsule identity surface`,
    );
  }
  // And the identity watermark moves only behind the append decision, so an
  // exact retry cannot rewrite the record's tuple.
  assert.match(
    ADMIT_KNOWLEDGE_VERSION_SQL,
    /DO UPDATE SET updated_at = clock_timestamp\(\)\s*\n\s*WHERE EXISTS \(SELECT 1 FROM appendable\)/,
  );
});


test('applied-schema manifest includes Graphify prepared-receipt columns and not bootstrap-only nous_events fields', () => {
  const columns = APPLIED_SCHEMA_MANIFEST.columns.map((c) => `${c.table}.${c.column}`);
  assert.ok(columns.includes('graphify_build_state.prepared_fingerprint'));
  assert.ok(columns.includes('graphify_build_state.prepared_digest'));
  // These already exist in NOUS_EVENTS_SCHEMA_SQL bootstrap; asserting them
  // cannot catch a no-op of 2026-08-14_lifecycle_event_idempotency.sql.
  assert.equal(columns.includes('nous_events.idempotency_key'), false);
  assert.equal(columns.includes('nous_events.project_id'), false);
  assert.equal(columns.includes('nous_events.generation'), false);
});

test('schema readback fails when a conditional migration silently no-ops', async () => {
  // artifact_registry.job_type comes from a same-day ALTER; batch_a_polish's
  // CHECK needs it. A wrongly-ordered or skipped ALTER leaves the table present
  // but the column missing — exactly the drift a table-only check misses.
  const present = new Set(APPLIED_SCHEMA_MANIFEST.tables);
  const columns = APPLIED_SCHEMA_MANIFEST.columns.filter(
    (c) => !(c.table === 'artifact_registry' && c.column === 'job_type'),
  );
  const result = await verifyAppliedSchema({
    query: async (sql: string, params?: unknown[]) => {
      if (/to_regclass/.test(sql)) {
        return { rows: [{ present: present.has(String(params?.[0])) }] };
      }
      return {
        rows: columns
          .filter((c) => c.table === String(params?.[0]))
          .map((c) => ({ column_name: c.column })),
      };
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingColumns, ['artifact_registry.job_type']);
});

test('schema readback passes when every manifest object is present', async () => {
  const present = new Set(APPLIED_SCHEMA_MANIFEST.tables);
  const result = await verifyAppliedSchema({
    query: async (sql: string, params?: unknown[]) => {
      if (/to_regclass/.test(sql)) {
        return { rows: [{ present: present.has(String(params?.[0])) }] };
      }
      return {
        rows: APPLIED_SCHEMA_MANIFEST.columns
          .filter((c) => c.table === String(params?.[0]))
          .map((c) => ({ column_name: c.column })),
      };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.missingTables, []);
  assert.deepEqual(result.missingColumns, []);
});

test('schema readback reports a dropped authority table', async () => {
  const result = await verifyAppliedSchema({
    query: async (sql: string, params?: unknown[]) => {
      if (/to_regclass/.test(sql)) {
        return { rows: [{ present: String(params?.[0]) !== 'main_resume_deliveries' }] };
      }
      return {
        rows: APPLIED_SCHEMA_MANIFEST.columns
          .filter((c) => c.table === String(params?.[0]))
          .map((c) => ({ column_name: c.column })),
      };
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingTables, ['main_resume_deliveries']);
});

// --- Fix 3: migration dependency ordering fails clearly instead of silently ---

test('migration ordering throws a clear error on an unconvergeable cycle', () => {
  assert.throws(
    () => orderMigrations(['a.sql', 'b.sql'], [['a.sql', 'b.sql'], ['b.sql', 'a.sql']]),
    (err: Error) => {
      assert.match(err.message, /migration_order_cycle/);
      // Naming the participants is the point: a bare "did not converge" is not
      // actionable.
      assert.match(err.message, /a\.sql/);
      assert.match(err.message, /b\.sql/);
      return true;
    },
  );
});

test('migration ordering still converges for real transitive chains', () => {
  const ordered = orderMigrations(
    ['c.sql', 'b.sql', 'a.sql'],
    [['a.sql', 'b.sql'], ['b.sql', 'c.sql']],
  );
  assert.deepEqual(ordered, ['c.sql', 'b.sql', 'a.sql']);
});

// --- Fix 4: one run at a time, cluster stopped on failure and on signals ---

test('a second concurrent harness run is refused while the first holds the lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-acceptance-lock-'));
  const lockPath = join(dir, 'run.lock');
  try {
    const first = acquireRunLock(lockPath);
    assert.equal(first.ok, true);
    const second = acquireRunLock(lockPath);
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.error, 'harness_already_running');
      assert.match(second.message, /already running/i);
    }
    // Releasing lets the next run through — the lock is not a permanent tombstone.
    if (first.ok) first.release();
    const third = acquireRunLock(lockPath);
    assert.equal(third.ok, true);
    if (third.ok) third.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stale lock from a dead process does not wedge the harness forever', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-acceptance-lock-'));
  const lockPath = join(dir, 'run.lock');
  try {
    // PID 0 is never a live user process on either platform.
    writeFileSync(lockPath, JSON.stringify({ pid: 0, startedAt: new Date().toISOString() }));
    const result = acquireRunLock(lockPath);
    assert.equal(result.ok, true);
    if (result.ok) result.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DEV_URL = 'postgresql://postgres:password@localhost:5432/adsad';
const WORKER_URL = 'postgresql://postgres:password@localhost:5433/adsad_worker';

test('guard rejects a missing acceptance URL (fail closed)', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: undefined });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error, 'missing_acceptance_url');
    assert.match(result.message, /NOUS_ACCEPTANCE_DATABASE_URL/);
  }
});

test('guard rejects an empty acceptance URL (fail closed)', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: '' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'missing_acceptance_url');
});

test('guard rejects the developer database URL (raw equality)', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: DEV_URL,
    developerUrl: DEV_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_developer_url');
});

test('guard rejects the developer database even with different credentials (normalized equality)', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@localhost:5432/adsad',
    developerUrl: DEV_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_developer_url');
});

test('guard rejects the worker database URL', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: WORKER_URL,
    workerUrl: WORKER_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_worker_url');
});

test('guard rejects a non-acceptance host', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@db.internal:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'host_mismatch');
});

test('guard rejects a non-acceptance port', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:5432/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'port_mismatch');
});

test('guard rejects a non-acceptance database name', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_dev',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'database_mismatch');
});

test('guard rejects a non-postgres scheme', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'mysql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'unsupported_scheme');
});

test('guard rejects an unparseable URL', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: 'not a url' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'invalid_url');
});

test('guard accepts the exact acceptance URL', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: ACCEPTANCE_URL_EXAMPLE });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.url, ACCEPTANCE_URL_EXAMPLE);
    assert.deepEqual(result.target, ACCEPTANCE_TARGET);
  }
});

test('guard accepts postgres:// on 127.0.0.1, matching the cluster bind', () => {
  const url = 'postgres://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance';
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: url });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.target.host, '127.0.0.1');
    assert.equal(result.target.port, ACCEPTANCE_TARGET.port);
    assert.equal(result.target.database, ACCEPTANCE_TARGET.database);
  }
});

test('guard rejects localhost because it may resolve to ::1 while the cluster binds 127.0.0.1', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@localhost:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'host_mismatch');
});

test('guard rejects ::1 because the cluster binds 127.0.0.1 only', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@[::1]:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'host_mismatch');
});

test('canonical acceptance URL and cluster bind are 127.0.0.1', () => {
  assert.equal(ACCEPTANCE_TARGET.host, '127.0.0.1');
  assert.match(ACCEPTANCE_URL_EXAMPLE, /@127\.0\.0\.1:55433\/nous_acceptance/);
  const localPg = readFileSync(new URL('../../../../scripts/acceptance/local-pg.ts', import.meta.url), 'utf8');
  assert.match(localPg, /listen_addresses=\$\{ACCEPTANCE_TARGET\.host\}/);
  assert.match(localPg, /unix_socket_directories=/);
  assert.match(localPg, /'-h', ACCEPTANCE_TARGET\.host, '-p'/);
  const plain = pgCtlServerOptions('/tmp/nous-acceptance-pg');
  assert.equal(
    plain,
    "-p 55433 -c listen_addresses=127.0.0.1 -c unix_socket_directories='/tmp/nous-acceptance-pg'",
  );
  const spaced = pgCtlServerOptions("/tmp/nous data/it's-pg");
  assert.equal(
    spaced,
    "-p 55433 -c listen_addresses=127.0.0.1 -c unix_socket_directories='/tmp/nous data/it'\\''s-pg'",
  );
  assert.equal(spaced.includes('/var/run/postgresql'), false);
  const readme = readFileSync(new URL('../../../../scripts/acceptance/README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /@localhost:55433/);
});

test('acceptance documentation derives suite and migration counts from the executable plan', () => {
  const readme = readFileSync(new URL('../../../../scripts/acceptance/README.md', import.meta.url), 'utf8');
  assert.match(
    readme,
    new RegExp(`\\| PostgreSQL \\|[^\\n]*\\| ${POSTGRES_SUITES.length} \\|`),
  );
  assert.match(
    readme,
    new RegExp(`\\| logic \\|[^\\n]*\\| ${LOGIC_SUITES.length} \\|`),
  );
  assert.match(
    readme,
    new RegExp(`the ${POSTGRES_SUITES.length} live suites skip`),
  );

  const architecture = readFileSync(
    new URL('../../../../docs/architecture/NOUS_LIVING_ARCHITECTURE.md', import.meta.url),
    'utf8',
  );
  const migrationCount = readdirSync(
    new URL('../../../../architecture/db/migrations/', import.meta.url),
  ).filter((name) => name.endsWith('.sql')).length;
  assert.match(
    architecture,
    new RegExp(
      `Suites \\(${POSTGRES_SUITES.length + LOGIC_SUITES.length} registered[^\\n]*\\): ${POSTGRES_SUITES.length} PostgreSQL[^\\n]*plus ${LOGIC_SUITES.length} logic suites`,
    ),
  );
  const migrationCountSurfaces = [
    '../../../../AGENTS.md',
    '../../../../README.md',
    '../../../../docs/plans/NOUS_MASTER_PLAN.md',
    '../../../../docs/product/NOUS_DEFINITION_OF_DONE.md',
    '../../../../docs/product/NOUS_LIVING_PRD.md',
    '../../../../docs/architecture/NOUS_LIVING_ARCHITECTURE.md',
  ];
  for (const path of migrationCountSurfaces) {
    const document = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(
      document,
      /synthetic semantic fixtures/,
      path,
    );
    assert.match(
      document,
      new RegExp(`\\b${migrationCount} migrations?\\b`),
      path,
    );
    // This exact receipt remains durable historical provenance when later corpora
    // are added; it is not a claim that this stays the newest corpus forever.
    assert.match(document, /7a99e0fd05a2ad30243153d2e92ac867cfe86c02/, path);
    assert.match(document, /\b0\/20\b/, path);
    assert.match(document, /\b(?:all )?20 degraded\b/, path);
    assert.match(document, /\bP0=4\b/, path);
    assert.match(document, /\bP2=0\b/, path);
    assert.match(document, /\bactivationEligible\b[^\n]*\bfalse\b/i, path);
    assert.doesNotMatch(
      document,
      /(?:Next(?: run| actions)?(?: is|:)?|pending)[^.;\n]*(?:Hermes[^.;\n]*(?:baseline-versus-HEAD|exact-HEAD|HEAD)[^.;\n]*pilot|(?:baseline-versus-HEAD|exact-HEAD)[^.;\n]*Hermes[^.;\n]*pilot)/i,
      path,
    );
  }
  assert.match(architecture, new RegExp(`tree carries ${migrationCount} migrations`));
});

test('UJI EKO-1 docs do not hardcode a generic project slug', () => {
  const readme = readFileSync(new URL('../../../../scripts/acceptance/README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /NOUS_PROJECT_SLUG=hermes/);
});

test('G8: DoD 2.3 and PRD 2.2 maintain BYOK/H0-ACP governance revisions and chronological change logs', () => {
  const dod = readFileSync(new URL('../../../../docs/product/NOUS_DEFINITION_OF_DONE.md', import.meta.url), 'utf8');
  const prd = readFileSync(new URL('../../../../docs/product/NOUS_LIVING_PRD.md', import.meta.url), 'utf8');

  assert.match(dod, /^\*\*Version:\*\*\s+2\.3$/m);
  assert.match(dod, /^\*\*Updated:\*\*\s+2026-12-07$/m);
  assert.match(dod, /\|\s*B1 — Operator-supplied inference credentials \(BYOK\)\s*\|\s*`\[ \]`/);
  assert.match(dod, /\|\s*H0-ACP — ACP desk/);
  assert.match(dod, /^### H0-ACP — ACP desk is done when$/m);
  assert.match(dod, /credential store/);
  assert.match(dod, /`configured`/);
  assert.match(dod, /\*\*No silent failover\.\*\*/);
  assert.match(dod, /UNPROVEN/);
  assert.match(dod, /mock-proven only/);

  const obsoleteClaimRe =
    /direct inference, provider URLs\/API keys, branded\/OpenAI-compatible gateways, and neutral compatibility wrappers are absent/;
  for (const [idx, line] of dod.split(/\r?\n/).entries()) {
    if (!obsoleteClaimRe.test(line)) continue;
    assert.ok(
      line.includes('Superseded 2.3') || /^\|\s*2\.2\s*\|/.test(line),
      `DoD line ${idx + 1} retains superseded D10 text without Superseded 2.3 label`,
    );
  }

  const changeLogSection = dod.split(/\n##\s+12\.\s+Change log\s*\n/)[1] ?? '';
  const versions = [...changeLogSection.matchAll(/^\|\s*(\d+\.\d+)\s*\|/gm)].map((m) => m[1]);
  assert.ok(versions.length >= 20, `expected full DoD change log history, got ${versions.length}`);
  assert.deepEqual(versions.slice(0, 4), ['2.3', '2.2', '2.1', '2.0']);
  assert.equal(versions.at(-1), '0.1');

  assert.match(prd, /^\*\*Version:\*\*\s+2\.2$/m);
  assert.match(prd, /^\*\*Updated:\*\*\s+2026-12-07$/m);
  assert.match(prd, /Nous is a caller, never a gateway/);
  assert.match(prd, /no silent failover/);
});
