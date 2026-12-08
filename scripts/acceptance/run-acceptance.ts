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
import {
  APPLIED_SCHEMA_MANIFEST,
  verifyAppliedSchema,
  type AppliedSchemaResult,
} from './applied-schema.js';
// Re-exported so existing consumers that import these from run-acceptance.js
// (e.g. architecture/src/__tests__/guards/acceptance-harness-guard.test.ts and
// architecture/src/lib/orchestration/__tests__/orchestration-submissions.acceptance.test.ts)
// keep working unchanged after this module moved to applied-schema.ts.
export { APPLIED_SCHEMA_MANIFEST, verifyAppliedSchema, type AppliedSchemaResult };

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
  'architecture/src/lib/orchestration/__tests__/orchestration-submissions-migrations.acceptance.test.ts',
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
  'architecture/src/lib/lifecycle/__tests__/decision-invalidation-visibility-halt.acceptance.test.ts',
  // The PRODUCER side of the same lane: a PM ratification typed at the CLI,
  // through appendNousEvent, consumed by the invalidation worker, landing as an
  // authority row. Registered beside the visibility suite because the two are
  // halves of one path — that suite proved the consumer against hand-authored
  // events while nothing in production wrote them.
  'architecture/src/lib/lifecycle/__tests__/decision-ratification.acceptance.test.ts',
  // The first CONSUMER of that authority: Graphify annotations are admitted
  // only against a live authority row, so this suite is RED before the
  // ratification and GREEN after it, on the same input. Registered here
  // because it depends on the producer above actually working.
  'architecture/src/lib/lifecycle/__tests__/graph-annotation-authority.acceptance.test.ts',
  'architecture/src/lib/lifecycle/__tests__/ledger-worker-visibility.acceptance.test.ts',
  'architecture/src/lib/knowledge/__tests__/knowledge-job-persistence.acceptance.test.ts',
  'architecture/src/lib/knowledge/__tests__/knowledge-capsule-identity.acceptance.test.ts',
  // Current-session MCP pull/return bridge. This suite drives the production
  // claim/submit facade across real K1 lease, durable K2 identity, unpublished
  // K3 admission, attention receipt, atomic completion, and rollback fences.
  'architecture/src/lib/knowledge/__tests__/knowledge-dispatch-runtime.acceptance.test.ts',
  // Genuine K1 production caller: explicit accepted-checkpoint authority drives
  // real body publication, evidence binding, eligible event, and durable job.
  'architecture/src/lib/knowledge/__tests__/accepted-checkpoint-producer.acceptance.test.ts',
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
  // The E3 PRODUCTION SEAM at the same transaction boundary: admitting a
  // binding announces `lifecycle:evidence:verified`, a type that had two
  // consumers and no producer until task 558. Registered separately from the
  // K1 suite because the claim is different — not that work is enqueued, but
  // that the milestone worker, dormant for this type, actually writes a
  // milestone naming the binding.
  'architecture/src/lib/evidence/__tests__/evidence-verified-event.acceptance.test.ts',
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
  // K3 PARENT LIFECYCLE. Split into two sibling suites that drive the whole
  // parent closure end to end on live data:
  //   - knowledge-parent-lifecycle.acceptance.test.ts: durable lineage retiring
  //     a record, committed retirement refusing revival, merges preserving every
  //     source, and scoped aliases failing closed on ambiguity;
  //   - knowledge-parent-lifecycle-freshness.acceptance.test.ts: the two claims
  //     that cannot be faked — a changed CHILD staling its parent summary
  //     through real composition edges, and reconciliation consuming the state
  //     the EXISTING E5 worker wrote without ever restoring it.
  'architecture/src/lib/knowledge/__tests__/knowledge-parent-lifecycle.acceptance.test.ts',
  'architecture/src/lib/knowledge/__tests__/knowledge-parent-lifecycle-freshness.acceptance.test.ts',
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
  'architecture/src/lib/orchestration/__tests__/task-started-emit.test.ts',
  'architecture/src/cli/__tests__/graph-annotate.test.ts',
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
