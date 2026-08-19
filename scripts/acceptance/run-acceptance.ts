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
 *     (localhost:55433/nous_acceptance). Anything else aborts before any
 *     connection is opened.
 *   * Refuses if that URL equals NOUS_DATABASE_URL or
 *     NOUS_WORKER_DATABASE_URL (normalized host:port/database comparison).
 *   * Never reads .env / dotenv. Environment values come from the caller only.
 *   * Applies migrations from `architecture/db/migrations/` in filename order
 *     to the acceptance database only.
 *
 * Migration-file existence is never proof of applied state: every migration
 * runs through a live connection to the acceptance DB, and a missing file is
 * a hard abort, never a silent skip.
 *
 * Usage (see scripts/acceptance/README.md):
 *   npx tsx scripts/acceptance/local-pg.ts start
 *   NOUS_ACCEPTANCE_DATABASE_URL=postgresql://nous_acceptance:nous_acceptance_password@localhost:55433/nous_acceptance \
 *     npx tsx scripts/acceptance/run-acceptance.ts [--suites a,b,c] [--print-suite-plan]
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { NOUS_EVENTS_SCHEMA_SQL } from '../../architecture/src/lib/events/index.js';
import { validateAcceptanceDatabaseUrl } from './guard.js';

const { Client } = pg;

/** Integration suites that talk to PostgreSQL (relative to repo root). */
const INTEGRATION_SUITES = [
  'architecture/src/lib/persistence/__tests__/memory-hybrid.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-event-persistence.test.ts',
  'architecture/src/lib/orchestration/__tests__/orchestration-submissions.test.ts',
  'architecture/src/lib/events/__tests__/host-event-projector.test.ts',
  'architecture/src/lib/lifecycle/__tests__/decision-invalidation-worker.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-achievement.test.ts',
  'architecture/src/lib/lifecycle/__tests__/milestone-worker.test.ts',
  'architecture/src/lib/lifecycle/__tests__/main-resume-delivery.test.ts',
  'architecture/src/lib/lifecycle/__tests__/graphify-publication-reconcile.test.ts',
  'architecture/src/lib/browser-tasks/__tests__/browser-tasks-concurrency.test.ts',
];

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
  status: 'pass' | 'fail';
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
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
  };
  suites: SuiteOutcome[];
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

export function orderMigrations(files: string[]): string[] {
  const ordered = [...files].sort();
  // Each violated constraint moves `late` to directly AFTER `early` — demoting
  // a file can never break an already-satisfied "must follow" it participates
  // in as the later side. Loop to fixpoint for transitive chains; bounded to
  // avoid an infinite loop on a (config-error) cycle.
  for (let pass = 0; pass < MIGRATION_MUST_FOLLOW.length + 1; pass += 1) {
    let moved = false;
    for (const [late, early] of MIGRATION_MUST_FOLLOW) {
      const lateIdx = ordered.indexOf(late);
      const earlyIdx = ordered.indexOf(early);
      if (lateIdx === -1 || earlyIdx === -1 || earlyIdx < lateIdx) continue;
      ordered.splice(lateIdx, 1);
      ordered.splice(ordered.indexOf(early) + 1, 0, late);
      moved = true;
    }
    if (!moved) break;
  }
  return ordered;
}

function runSuite(suite: string, env: NodeJS.ProcessEnv): Promise<SuiteOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    const rel = suite.replace(/\\/g, '/');
    const child = spawn(
      NODE,
      ['--import', 'tsx', '--test', rel],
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
    child.on('error', (err) => {
      resolve({
        name: rel,
        status: 'fail',
        exitCode: null,
        durationMs: Date.now() - started,
        stdoutTail: stdout,
        stderrTail: stderr || err.message,
      });
    });
    child.on('close', (code) => {
      resolve({
        name: rel,
        status: code === 0 ? 'pass' : 'fail',
        exitCode: code,
        durationMs: Date.now() - started,
        stdoutTail: stdout,
        stderrTail: stderr,
      });
    });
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
    return { dir: MIGRATIONS_DIR, count: files.length, status: 'applied', files };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runAcceptance(
  env: NodeJS.ProcessEnv,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const parsed = parseArgs(args);
  const suitePlan = validateSuites(parsed.suites);
  if (!suitePlan.ok) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: `run_acceptance_failed:${suitePlan.message}\n`,
    };
  }
  if (parsed.printPlan) {
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ suites: suitePlan.suites, migrationDir: MIGRATIONS_DIR })}\n`,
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
  for (const suite of suitePlan.suites) {
    const outcome = await runSuite(suite, targetEnv);
    result.suites.push(outcome);
  }
  result.status = result.suites.every((s) => s.status === 'pass')
    ? 'acceptance_pass'
    : 'acceptance_fail';

  return {
    exitCode: result.status === 'acceptance_pass' ? 0 : 1,
    stdout: `${JSON.stringify(result)}\n`,
    stderr: '',
  };
}

async function main(): Promise<void> {
  const output = await runAcceptance(process.env, process.argv.slice(2));
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
