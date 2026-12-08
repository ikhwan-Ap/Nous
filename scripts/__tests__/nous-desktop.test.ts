// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import {
  bootstrapDesktopProject,
  buildManagedPgCtlOptions,
  createDesktopLogger,
  DEFAULT_DESKTOP_PG_PORT,
  DEFAULT_PG_SHUTDOWN_WAIT_MS,
  ensureDistBuild,
  ensureHostBinary,
  extractSecretValues,
  isPostgresShuttingDownError,
  MIGRATIONS_TABLE,
  parseDesktopArgs,
  planPendingMigrations,
  redactDatabaseUrl,
  renderManagedPgHba,
  resolveDatabaseConfig,
  resolveDesktopPgDataDir,
  resolveDesktopPgPort,
  resolveHealthHost,
  resolveHostBinaryPath,
  runDesktopMigrations,
  runDesktopSupervisor,
  sanitizeLogLine,
  spawnManagedProcess,
  stopOwnedPostgres,
  waitForShuttingDownPostgres,
  type DesktopMigrationsResult,
  type ManagedPostgresHandle,
  type ManagedProcessHandle,
} from '../nous-desktop.js';
import { APPLIED_SCHEMA_MANIFEST } from '../acceptance/applied-schema.js';
import { orderMigrations } from '../acceptance/run-acceptance.js';
import {
  ACP_ACTIVITY_PATH,
  createDebouncedPostTurnTrigger,
  routeAcpActivity,
} from '../../architecture/src/routes/acp-activity-routes.js';
import {
  createFakeProcessHandle,
  delay,
  getFreePort,
  mockAcpPost,
  REPO_ROOT,
} from './nous-desktop.fixtures.js';

const { Client } = pg;

/**
 * Node 22's test runner cancels a test whose promise is still pending when the
 * event loop has nothing ref'd left ("Promise resolution is still pending but the
 * event loop has already resolved"). The code under test deliberately unref()s its
 * debounce, grace and PG-watch timers so they never block shutdown, so these suites
 * hold one ref'd keepalive interval for their duration. Node 24+ (including the Node 26 baseline) does not need it,
 * and production timers stay unref'd.
 */
function holdEventLoopDuringSuite(): void {
  let keepalive: ReturnType<typeof setInterval> | undefined;
  before(() => {
    keepalive = setInterval(() => {}, 60_000);
  });
  after(() => {
    clearInterval(keepalive);
    keepalive = undefined;
  });
}

// ── 1. Unit tests: CLI, config, PG hardening, build checks, redaction ───

describe('US-06 unit: configuration, PG hardening, build checks, and secret redaction', () => {
  test('parseDesktopArgs handles desktop, dev, smoke, release, project, help, and rejects bad flags', () => {
    assert.deepEqual(parseDesktopArgs([]), {
      ok: true,
      dev: false,
      smoke: false,
      release: false,
      help: false,
    });
    assert.deepEqual(parseDesktopArgs(['--dev', '--project', 'my-app']), {
      ok: true,
      dev: true,
      smoke: false,
      release: false,
      help: false,
      projectArg: 'my-app',
    });
    assert.deepEqual(parseDesktopArgs(['--smoke', '--release']), {
      ok: true,
      dev: false,
      smoke: true,
      release: true,
      help: false,
    });
    assert.deepEqual(parseDesktopArgs(['--help']), {
      ok: true,
      dev: false,
      smoke: false,
      release: false,
      help: true,
    });
    const missingProject = parseDesktopArgs(['--project']);
    assert.equal(missingProject.ok, false);
    const unknown = parseDesktopArgs(['--nope']);
    assert.equal(unknown.ok, false);
  });

  test('resolveDatabaseConfig uses external DATABASE_URL when set and managed local PG otherwise', () => {
    const ext = resolveDatabaseConfig({
      DATABASE_URL: 'postgresql://nous:supersecretpw@127.0.0.1:5432/nous_ext',
    });
    assert.equal(ext.managed, false);
    if (!ext.managed) {
      assert.equal(ext.source, 'DATABASE_URL');
      assert.equal(ext.databaseUrl, 'postgresql://nous:supersecretpw@127.0.0.1:5432/nous_ext');
    }

    const managedDefault = resolveDatabaseConfig({}, { homeDir: '/tmp/fake-home', platform: 'linux' });
    assert.equal(managedDefault.managed, true);
    if (managedDefault.managed) {
      assert.equal(managedDefault.host, '127.0.0.1');
      assert.equal(managedDefault.port, DEFAULT_DESKTOP_PG_PORT);
      assert.equal(managedDefault.dataDir, join('/tmp/fake-home', '.local', 'share', 'nous', 'pg'));
      assert.equal(managedDefault.databaseUrl, `postgresql://nous@127.0.0.1:${DEFAULT_DESKTOP_PG_PORT}/nous`);
    }

    const managedOverride = resolveDatabaseConfig({
      NOUS_PG_DATA: '/tmp/custom-nous-pg',
      NOUS_PG_PORT: '55111',
    });
    assert.equal(managedOverride.managed, true);
    if (managedOverride.managed) {
      assert.equal(managedOverride.port, 55111);
      assert.equal(managedOverride.dataDir, resolve('/tmp/custom-nous-pg'));
    }

    assert.throws(() => resolveDesktopPgPort({ NOUS_PG_PORT: '0' }), /NOUS_PG_PORT/);
    assert.throws(() => resolveDesktopPgPort({ NOUS_PG_PORT: '70000' }), /NOUS_PG_PORT/);
    assert.throws(() => resolveDesktopPgPort({ NOUS_PG_PORT: 'not-a-port' }), /NOUS_PG_PORT/);
    assert.equal(
      resolveDesktopPgDataDir({ XDG_DATA_HOME: '/tmp/xdg-data' }, '/tmp/home', 'linux'),
      join(resolve('/tmp/xdg-data'), 'nous', 'pg'),
    );
  });

  test('managed PG hba and pg_ctl options enforce 127.0.0.1-only with no trust auth from other hosts', () => {
    const posixHba = renderManagedPgHba('linux');
    assert.match(posixHba, /^host\s+all\s+nous\s+127\.0\.0\.1\/32\s+trust$/m);
    assert.match(posixHba, /^host\s+all\s+all\s+0\.0\.0\.0\/0\s+reject$/m);
    assert.match(posixHba, /^host\s+all\s+all\s+::\/0\s+reject$/m);
    assert.doesNotMatch(posixHba, /0\.0\.0\.0\/0\s+trust/);
    assert.doesNotMatch(posixHba, /::\/0\s+trust/);

    const winHba = renderManagedPgHba('win32');
    assert.doesNotMatch(winHba, /^local\s+/m);
    assert.match(winHba, /^host\s+all\s+all\s+0\.0\.0\.0\/0\s+reject$/m);

    const optsLinux = buildManagedPgCtlOptions({
      port: 54329,
      socketDir: "/tmp/nous pg/it's-dir",
      platform: 'linux',
    });
    assert.equal(
      optsLinux,
      "-p 54329 -c listen_addresses=127.0.0.1 -c unix_socket_directories='/tmp/nous pg/it'\\''s-dir'",
    );
    const optsWin = buildManagedPgCtlOptions({
      port: 54329,
      socketDir: 'C:/nous/pg',
      platform: 'win32',
    });
    assert.equal(optsWin, '-p 54329 -c listen_addresses=127.0.0.1');
  });

  test('ensureDistBuild builds when absent or stale in desktop, skips when fresh or in desktop:dev', async () => {
    let buildCalls = 0;
    const runBuild = async () => { buildCalls += 1; };

    const devRes = await ensureDistBuild({
      dev: true,
      checkFreshness: () => ({ state: 'absent', reason: 'no build output', usable: false }),
      runBuild,
    });
    assert.deepEqual(devRes, { action: 'skipped_dev', rebuilt: false });
    assert.equal(buildCalls, 0);

    const freshRes = await ensureDistBuild({
      dev: false,
      checkFreshness: () => ({ state: 'fresh', reason: '', usable: true }),
      runBuild,
    });
    assert.deepEqual(freshRes, { action: 'fresh', rebuilt: false });
    assert.equal(buildCalls, 0);

    const absentRes = await ensureDistBuild({
      dev: false,
      checkFreshness: () => ({ state: 'absent', reason: 'no build output', usable: false }),
      runBuild,
    });
    assert.deepEqual(absentRes, { action: 'rebuilt', rebuilt: true });
    assert.equal(buildCalls, 1);

    const staleRes = await ensureDistBuild({
      dev: false,
      checkFreshness: () => ({ state: 'stale', reason: 'sources changed', usable: false }),
      runBuild,
    });
    assert.deepEqual(staleRes, { action: 'rebuilt', rebuilt: true });
    assert.equal(buildCalls, 2);
  });

  test('ensureHostBinary respects CARGO_TARGET_DIR, builds when missing, and switches features for dev', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-host-bin-test-'));
    try {
      const targetDir = join(tmp, 'cargo-target');
      const resolved = resolveHostBinaryPath({
        repoRoot: REPO_ROOT,
        env: { CARGO_TARGET_DIR: targetDir },
        platform: 'linux',
      });
      assert.equal(resolved.binaryPath, join(targetDir, 'debug', 'nous-host'));

      const cargoCalls: string[][] = [];
      const first = await ensureHostBinary({
        repoRoot: REPO_ROOT,
        dev: false,
        env: { CARGO_TARGET_DIR: targetDir },
        platform: 'linux',
        runCargoBuild: async (args) => {
          cargoCalls.push(args);
          mkdirSync(join(targetDir, 'debug'), { recursive: true });
          writeFileSync(resolved.binaryPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        },
      });
      assert.equal(first.built, true);
      assert.equal(cargoCalls.length, 1);
      assert.equal(cargoCalls[0]!.includes('--no-default-features'), false);

      // Second desktop call with unchanged dist reuses binary without invoking cargo.
      const second = await ensureHostBinary({
        repoRoot: REPO_ROOT,
        dev: false,
        distRebuilt: false,
        env: { CARGO_TARGET_DIR: targetDir },
        platform: 'linux',
        runCargoBuild: async (args) => { cargoCalls.push(args); },
      });
      assert.equal(second.built, false);
      assert.equal(cargoCalls.length, 1);

      // Switching to dev mode rebuilds with --no-default-features.
      const devBuild = await ensureHostBinary({
        repoRoot: REPO_ROOT,
        dev: true,
        env: { CARGO_TARGET_DIR: targetDir },
        platform: 'linux',
        runCargoBuild: async (args) => { cargoCalls.push(args); },
      });
      assert.equal(devBuild.built, true);
      assert.equal(cargoCalls.length, 2);
      assert.equal(cargoCalls[1]!.includes('--no-default-features'), true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('logger prefixes runtime lines and never prints DATABASE_URL passwords or secrets', () => {
    const dbPassword = 'supersecretpw';
    const apiToken = 'testonly-desktop-token-0123456789abcdef';
    const dbUrl = `postgresql://nous:${dbPassword}@127.0.0.1:5432/nous`;
    const bareSecret = 'sk-ant-testonly-1234567890abcdef';

    assert.equal(redactDatabaseUrl(dbUrl).includes(dbPassword), false);
    assert.match(redactDatabaseUrl(dbUrl), /\[REDACTED\]/);

    const secrets = extractSecretValues({
      DATABASE_URL: dbUrl,
      NOUS_V2_API_TOKEN: apiToken,
    });
    assert.ok(secrets.includes(dbPassword));
    assert.ok(secrets.includes(apiToken));

    const out: string[] = [];
    const err: string[] = [];
    const logger = createDesktopLogger({
      writeOut: (text) => out.push(text),
      writeErr: (text) => err.push(text),
      secrets,
    });

    logger.info('pg', `connecting to ${dbUrl}`);
    logger.info('server', `NOUS_V2_API_TOKEN=${apiToken}`);
    logger.error('host', `leaked ${bareSecret} and ${dbPassword}`);

    const combined = [...out, ...err].join('');
    assert.match(combined, /^\[pg\] /m);
    assert.match(combined, /^\[server\] /m);
    assert.match(combined, /^\[host\] /m);
    assert.equal(combined.includes(dbPassword), false);
    assert.equal(combined.includes(apiToken), false);
    assert.equal(combined.includes(bareSecret), false);
  });

  test('query-string ?password= and ?sslpassword= are redacted and IPv6 wildcard :: maps to ::1', () => {
    const queryPw = 'testonly-query-pw';
    const sslPw = 'testonly-ssl-pw';
    const queryUrl = `postgresql://nous@127.0.0.1:5432/nous?sslmode=require&password=${queryPw}&sslpassword=${sslPw}`;

    const redacted = redactDatabaseUrl(queryUrl);
    assert.equal(redacted.includes(queryPw), false);
    assert.equal(redacted.includes(sslPw), false);
    assert.match(redacted, /sslmode=require/);
    assert.match(redacted, /password=\[REDACTED\]/);
    assert.match(redacted, /sslpassword=\[REDACTED\]/);

    const malformed = `not a valid url ?password=${queryPw}&sslpassword=${sslPw}`;
    const redactedMalformed = redactDatabaseUrl(malformed);
    assert.equal(redactedMalformed.includes(queryPw), false);
    assert.equal(redactedMalformed.includes(sslPw), false);

    const extracted = extractSecretValues({ DATABASE_URL: queryUrl });
    assert.ok(extracted.includes(queryPw));
    assert.ok(extracted.includes(sslPw));

    const sanitizedLine = sanitizeLogLine(`connect failed for ${queryUrl}`, []);
    assert.equal(sanitizedLine.includes(queryPw), false);
    assert.equal(sanitizedLine.includes(sslPw), false);

    assert.equal(resolveHealthHost('127.0.0.1'), '127.0.0.1');
    assert.equal(resolveHealthHost('0.0.0.0'), '127.0.0.1');
    assert.equal(resolveHealthHost('::'), '[::1]');
    assert.equal(resolveHealthHost('[::]'), '[::1]');
    assert.equal(resolveHealthHost('::1'), '[::1]');
    assert.equal(resolveHealthHost('[::1]'), '[::1]');
    assert.equal(resolveHealthHost('localhost'), 'localhost');
  });

  test('stopOwnedPostgres uses bounded -t 10 fast stop, escalates to -m immediate -t 5, then SIGKILLs only owned pid', async () => {
    // Case A: fast stop succeeds immediately -> no escalation.
    {
      const calls: string[][] = [];
      const kills: Array<[number, NodeJS.Signals]> = [];
      let alive = true;
      await stopOwnedPostgres({
        dataDir: '/tmp/fake-pg-a',
        pgPid: 77001,
        platform: 'linux',
        isRunning: () => alive,
        runPgCtl: (args) => {
          calls.push(args);
          alive = false;
          return { status: 0 };
        },
        isPidAliveFn: () => alive,
        killPid: (pid, sig) => { kills.push([pid, sig]); },
      });
      assert.deepEqual(calls, [['-D', '/tmp/fake-pg-a', '-m', 'fast', '-t', '10', '-w', 'stop']]);
      assert.deepEqual(kills, []);
    }

    // Case B: fast stop times out -> escalates to -m immediate -t 5 -> stops without SIGKILL.
    {
      const calls: string[][] = [];
      const kills: Array<[number, NodeJS.Signals]> = [];
      let alive = true;
      await stopOwnedPostgres({
        dataDir: '/tmp/fake-pg-b',
        pgPid: 77002,
        platform: 'linux',
        isRunning: () => alive,
        runPgCtl: (args) => {
          calls.push(args);
          if (args.includes('immediate')) alive = false;
          return { status: alive ? 1 : 0 };
        },
        isPidAliveFn: () => alive,
        killPid: (pid, sig) => { kills.push([pid, sig]); },
      });
      assert.deepEqual(calls, [
        ['-D', '/tmp/fake-pg-b', '-m', 'fast', '-t', '10', '-w', 'stop'],
        ['-D', '/tmp/fake-pg-b', '-m', 'immediate', '-t', '5', '-w', 'stop'],
      ]);
      assert.deepEqual(kills, []);
    }

    // Case C: both fast and immediate leave owned pgPid alive -> SIGKILL only that owned pid.
    {
      const calls: string[][] = [];
      const kills: Array<[number, NodeJS.Signals]> = [];
      let alive = true;
      await stopOwnedPostgres({
        dataDir: '/tmp/fake-pg-c',
        pgPid: 77003,
        platform: 'linux',
        isRunning: () => alive,
        runPgCtl: (args) => {
          calls.push(args);
          return { status: 1 };
        },
        isPidAliveFn: () => alive,
        killPid: (pid, sig) => {
          kills.push([pid, sig]);
          alive = false;
        },
        reapWaitMs: 200,
      });
      assert.deepEqual(calls, [
        ['-D', '/tmp/fake-pg-c', '-m', 'fast', '-t', '10', '-w', 'stop'],
        ['-D', '/tmp/fake-pg-c', '-m', 'immediate', '-t', '5', '-w', 'stop'],
      ]);
      assert.deepEqual(kills, [[77003, 'SIGKILL']]);
    }
  });

  test('waitForShuttingDownPostgres reuses healthy cluster, waits up to 5s on ECONNREFUSED/57P03, and rethrows other errors or timeout', async () => {
    // Classifier checks: ECONNREFUSED, AggregateError, SQLSTATE 57P03 shutting down vs starting up / unrelated.
    assert.equal(isPostgresShuttingDownError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), true);
    assert.equal(
      isPostgresShuttingDownError(new AggregateError([Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })])),
      true,
    );
    assert.equal(
      isPostgresShuttingDownError(Object.assign(new Error('the database system is shutting down'), { code: '57P03' })),
      true,
    );
    assert.equal(isPostgresShuttingDownError({ code: '57P03' }), true);
    assert.equal(
      isPostgresShuttingDownError(Object.assign(new Error('the database system is starting up'), { code: '57P03' })),
      false,
    );
    assert.equal(
      isPostgresShuttingDownError(Object.assign(new Error('password authentication failed'), { code: '28P01' })),
      false,
    );

    // Case A: healthy cluster -> reused immediately without polling.
    {
      let polls = 0;
      const state = await waitForShuttingDownPostgres({
        ensureDatabaseExists: async () => {},
        isRunning: () => {
          polls += 1;
          return true;
        },
      });
      assert.equal(state, 'reused');
      assert.equal(polls, 0);
    }

    // Case B: SQLSTATE 57P03 'the database system is shutting down' -> waits with injected clock until postmaster exits.
    {
      let clock = 1_000;
      const sleeps: number[] = [];
      let checks = 0;
      const state = await waitForShuttingDownPostgres({
        ensureDatabaseExists: async () => {
          throw Object.assign(new Error('the database system is shutting down'), { code: '57P03' });
        },
        isRunning: () => {
          checks += 1;
          return checks <= 3;
        },
        now: () => clock,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      });
      assert.equal(state, 'exited');
      assert.equal(checks, 4);
      assert.deepEqual(sleeps, [100, 100, 100]);
    }

    // Case C: ECONNREFUSED when postmaster already exited -> returns 'exited' with 0 sleeps.
    {
      const sleeps: number[] = [];
      const state = await waitForShuttingDownPostgres({
        ensureDatabaseExists: async () => {
          throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54329'), { code: 'ECONNREFUSED' });
        },
        isRunning: () => false,
        sleep: async (ms) => { sleeps.push(ms); },
      });
      assert.equal(state, 'exited');
      assert.deepEqual(sleeps, []);
    }

    // Case D: postmaster never exits within 5s ceiling -> rethrows original error after exactly 5000ms.
    {
      let clock = 0;
      let sleptTotal = 0;
      const err = Object.assign(new Error('the database system is shutting down'), { code: '57P03' });
      await assert.rejects(
        () => waitForShuttingDownPostgres({
          ensureDatabaseExists: async () => { throw err; },
          isRunning: () => true,
          now: () => clock,
          sleep: async (ms) => {
            sleptTotal += ms;
            clock += ms;
          },
        }),
        (caught: unknown) => caught === err,
      );
      assert.equal(sleptTotal, DEFAULT_PG_SHUTDOWN_WAIT_MS);
    }

    // Case E: unrelated error (28P01 auth failure) -> rethrows immediately with 0 polls/sleeps.
    {
      let polls = 0;
      const authErr = Object.assign(new Error('password authentication failed'), { code: '28P01' });
      await assert.rejects(
        () => waitForShuttingDownPostgres({
          ensureDatabaseExists: async () => { throw authErr; },
          isRunning: () => {
            polls += 1;
            return true;
          },
        }),
        (caught: unknown) => caught === authErr,
      );
      assert.equal(polls, 0);
    }
  });
});

// ── 2. Unit tests: migration bookkeeping ────────────────────────────────

describe('US-06 unit: migration bookkeeping', () => {
  test('planPendingMigrations skips applied files and preserves orderMigrations ordering', () => {
    const ordered = orderMigrations([
      '2026-06-25_artifact_registry_batch_a_polish.sql',
      '2026-06-25_artifact_registry_fk_fix.sql',
      '2026-06-25_executor_artifact_persistence.sql',
      '2026-06-08_workspace_sessions_llm_metrics.sql',
    ]);
    assert.deepEqual(ordered, [
      '2026-06-08_workspace_sessions_llm_metrics.sql',
      '2026-06-25_executor_artifact_persistence.sql',
      '2026-06-25_artifact_registry_fk_fix.sql',
      '2026-06-25_artifact_registry_batch_a_polish.sql',
    ]);

    const pending = planPendingMigrations(
      ordered,
      new Set(['2026-06-08_workspace_sessions_llm_metrics.sql']),
    );
    assert.deepEqual(pending, [
      '2026-06-25_executor_artifact_persistence.sql',
      '2026-06-25_artifact_registry_fk_fix.sql',
      '2026-06-25_artifact_registry_batch_a_polish.sql',
    ]);
  });

  test('runDesktopMigrations tracks applied files in nous_schema_migrations and re-applies 0 on second run', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-mig-unit-'));
    try {
      const migrationsDir = join(tmp, 'migrations');
      mkdirSync(migrationsDir, { recursive: true });
      writeFileSync(join(migrationsDir, '001_first.sql'), 'CREATE TABLE first_t (id INT);', 'utf8');
      writeFileSync(join(migrationsDir, '002_second.sql'), 'CREATE TABLE second_t (id INT);', 'utf8');
      const baseSchema = join(tmp, 'schema.sql');
      writeFileSync(baseSchema, 'CREATE TABLE projects (id UUID PRIMARY KEY);', 'utf8');

      const appliedRows = new Map<string, string>();
      const executedSql: string[] = [];
      const columnsByTable = new Map<string, string[]>();
      for (const { table, column } of APPLIED_SCHEMA_MANIFEST.columns) {
        columnsByTable.set(table, [...(columnsByTable.get(table) ?? []), column]);
      }

      const fakeClient = {
        async query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> {
          executedSql.push(sql.trim());
          if (sql.includes(`SELECT filename, sha256 FROM ${MIGRATIONS_TABLE}`)) {
            return {
              rows: [...appliedRows.entries()].map(([filename, sha256]) => ({ filename, sha256 })),
            };
          }
          if (sql.includes(`INSERT INTO ${MIGRATIONS_TABLE}`)) {
            appliedRows.set(String(params?.[0]), String(params?.[1]));
            return { rows: [] };
          }
          if (sql.includes("to_regclass('public.projects')")) {
            return { rows: [{ present: true }] };
          }
          if (sql.includes("to_regclass('public.nous_events')")) {
            return { rows: [{ events_present: true, view_present: true }] };
          }
          if (sql.includes("to_regclass('public.' || $1)")) {
            return { rows: [{ present: true }] };
          }
          if (sql.includes('FROM information_schema.columns')) {
            const table = String(params?.[0]);
            return {
              rows: (columnsByTable.get(table) ?? []).map((column_name) => ({ column_name })),
            };
          }
          return { rows: [] };
        },
      };

      const first = await runDesktopMigrations({
        databaseUrl: 'postgresql://nous@127.0.0.1:54329/nous',
        migrationsDir,
        baseSchemaSqlPath: baseSchema,
        client: fakeClient,
      });
      assert.deepEqual(first.applied, ['001_first.sql', '002_second.sql']);
      assert.equal(first.skipped, 0);
      assert.equal(first.schema.ok, true);
      assert.equal(appliedRows.size, 2);
      assert.ok(executedSql.some((s) => s.includes('pg_advisory_lock')));
      assert.ok(executedSql.some((s) => s.includes('pg_advisory_unlock')));

      const second = await runDesktopMigrations({
        databaseUrl: 'postgresql://nous@127.0.0.1:54329/nous',
        migrationsDir,
        baseSchemaSqlPath: baseSchema,
        client: fakeClient,
      });
      assert.deepEqual(second.applied, []);
      assert.equal(second.skipped, 2);
      assert.equal(second.schema.ok, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ── 3. Unit tests: post-turn debounce, non-concurrency, error isolation ─

describe('US-06 unit: debounced non-concurrent post-turn projection trigger', () => {
  holdEventLoopDuringSuite();

  test('debounces bursts, never overlaps runs, queues one trailing rerun, and survives errors', async () => {
    let active = 0;
    let maxActive = 0;
    let runCount = 0;
    const errors: string[] = [];

    let releaseFirstRun!: () => void;
    let markFirstStarted!: () => void;
    const waitFirstStarted = new Promise<void>((res) => { markFirstStarted = res; });
    const waitFirstGate = new Promise<void>((res) => { releaseFirstRun = res; });

    let markSecondFinished!: () => void;
    const waitSecondFinished = new Promise<void>((res) => { markSecondFinished = res; });
    let markThirdFinished!: () => void;
    const waitThirdFinished = new Promise<void>((res) => { markThirdFinished = res; });

    const trigger = createDebouncedPostTurnTrigger({
      debounceMs: 25,
      run: async () => {
        runCount += 1;
        active += 1;
        if (active > maxActive) maxActive = active;
        try {
          if (runCount === 1) {
            markFirstStarted();
            await waitFirstGate;
          } else if (runCount === 2) {
            await delay(10);
            markSecondFinished();
            throw new Error('simulated projection failure');
          } else if (runCount === 3) {
            await delay(5);
            markThirdFinished();
          }
        } finally {
          active -= 1;
        }
      },
      onError: (err) => {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });

    try {
      // Burst of 4 calls within debounce window collapses into run #1.
      trigger.schedule();
      trigger.schedule();
      trigger.schedule();
      trigger.schedule();

      await waitFirstStarted;
      assert.equal(runCount, 1);
      assert.equal(trigger.isRunning(), true);

      // Schedules arriving mid-flight must NOT overlap; they coalesce into one trailing run #2.
      trigger.schedule();
      trigger.schedule();
      assert.equal(runCount, 1);
      assert.equal(maxActive, 1);

      releaseFirstRun();
      await waitSecondFinished;
      await delay(20);
      assert.equal(runCount, 2);
      assert.equal(maxActive, 1);
      assert.deepEqual(errors, ['simulated projection failure']);

      // Trigger remains healthy after an error.
      trigger.schedule();
      await waitThirdFinished;
      await delay(15);
      assert.equal(runCount, 3);
      assert.equal(maxActive, 1);
    } finally {
      trigger.dispose();
    }
  });

  test('routeAcpActivity invokes onTurnCompleted only on host:turn:completed and swallows hook throws', async () => {
    const triggered: LifecycleEventEnvelope[] = [];
    const ctx = {
      maxBodyBytes: 8192,
      activeProjectId: 'proj.us06',
      activeSessionId: 'sess.us06',
      now: () => '2026-12-08T00:00:00.000Z',
      appendHostEvent: async (envelope: LifecycleEventEnvelope) => ({
        ok: true as const,
        status: 'success' as const,
        eventId: '42',
        event: envelope,
      }),
      onTurnCompleted: (envelope: LifecycleEventEnvelope) => {
        triggered.push(envelope);
        throw new Error('hook boom');
      },
    };

    const toolCall = mockAcpPost(ACP_ACTIVITY_PATH, {
      executionId: 'exec.1',
      observationId: 'obs.tool.1',
      activity: 'tool_completed',
      harness: 'cursor-agent',
      label: 'Read file',
      toolName: 'Read',
    });
    assert.equal(await routeAcpActivity(toolCall.req, toolCall.res, ctx), true);
    assert.equal(toolCall.reply().status, 200);
    assert.equal(triggered.length, 0);

    const turnCall = mockAcpPost(ACP_ACTIVITY_PATH, {
      executionId: 'exec.1',
      observationId: 'obs.turn.1',
      activity: 'turn_completed',
      harness: 'cursor-agent',
      label: 'Turn completed',
      status: 'completed',
      outcome: 'succeeded',
    });
    assert.equal(await routeAcpActivity(turnCall.req, turnCall.res, ctx), true);
    assert.equal(turnCall.reply().status, 200);
    assert.equal(turnCall.reply().body.eventType, 'host:turn:completed');
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0]?.type, 'host:turn:completed');
  });
});

// ── 4. Unit tests: supervisor spawn order, reverse teardown, failures ───

describe('US-06 unit: supervisor spawn order, reverse teardown, and unexpected death handling', () => {
  holdEventLoopDuringSuite();

  function baseMockDeps(events: string[], overrides: Record<string, unknown> = {}) {
    const signals = new EventEmitter();
    const serverProc = createFakeProcessHandle('server', events);
    const viteProc = createFakeProcessHandle('vite', events);
    const hostProc = createFakeProcessHandle('host', events);
    let pgAlive = true;

    const fakePg: ManagedPostgresHandle = {
      databaseUrl: 'postgresql://nous@127.0.0.1:54329/nous',
      dataDir: '/tmp/fake-pg',
      port: 54329,
      pid: 42424,
      owned: true,
      isAlive: () => pgAlive,
      stop: async () => {
        events.push('stop:pg');
        pgAlive = false;
      },
    };

    const log = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });

    const deps = {
      repoRoot: REPO_ROOT,
      env: { NOUS_PROJECT_SLUG: 'nous' },
      signals,
      log,
      pgPollIntervalMs: 20,
      graceMs: 200,
      startPg: async () => {
        events.push('start:pg');
        return fakePg;
      },
      runMigrations: async (): Promise<DesktopMigrationsResult> => {
        events.push('migrate');
        return {
          total: 49,
          applied: [],
          skipped: 49,
          files: [],
          schema: { ok: true, missingTables: [], missingColumns: [] },
        };
      },
      bootstrapProject: async () => {
        events.push('bootstrap');
      },
      ensureDist: async ({ dev }: { dev: boolean }) => {
        events.push(dev ? 'dist:skip-dev' : 'dist:check');
        return { action: dev ? 'skipped_dev' : 'fresh', rebuilt: false };
      },
      spawnServer: () => {
        events.push('start:server');
        return serverProc.handle;
      },
      waitForServerHealth: async () => {
        events.push('health:server');
      },
      spawnVite: () => {
        events.push('start:vite');
        return viteProc.handle;
      },
      waitForViteHealth: async () => {
        events.push('health:vite');
      },
      ensureHost: async () => {
        events.push('ensure:host');
        return { binaryPath: '/tmp/fake-nous-host', built: false };
      },
      spawnHost: () => {
        events.push('start:host');
        return hostProc.handle;
      },
      ...overrides,
    };

    return {
      deps,
      signals,
      serverProc,
      viteProc,
      hostProc,
      killPg: () => { pgAlive = false; },
    };
  }

  test('desktop mode starts pg -> migrate -> bootstrap -> dist -> server -> host and tears down host -> server -> pg', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events);

    const runPromise = runDesktopSupervisor({ dev: false }, harness.deps);
    await delay(25);
    harness.hostProc.exit(0, null);
    const result = await runPromise;

    assert.equal(result.exitCode, 0);
    assert.equal(result.reason, 'host_exited');
    assert.deepEqual(events, [
      'start:pg',
      'migrate',
      'bootstrap',
      'dist:check',
      'start:server',
      'health:server',
      'ensure:host',
      'start:host',
      'stop:host',
      'stop:server',
      'stop:pg',
    ]);
  });

  test('desktop:dev skips dist build, runs vite, and tears down host -> vite -> server -> pg on SIGTERM', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events);

    const runPromise = runDesktopSupervisor({ dev: true }, harness.deps);
    await delay(25);
    harness.signals.emit('SIGTERM');
    const result = await runPromise;

    assert.equal(result.exitCode, 0);
    assert.equal(result.reason, 'signal:SIGTERM');
    assert.deepEqual(events, [
      'start:pg',
      'migrate',
      'bootstrap',
      'dist:skip-dev',
      'start:server',
      'health:server',
      'start:vite',
      'health:vite',
      'ensure:host',
      'start:host',
      'stop:host',
      'stop:vite',
      'stop:server',
      'stop:pg',
    ]);
  });

  test('external DATABASE_URL skips starting and stopping managed PG', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events, {
      env: {
        NOUS_PROJECT_SLUG: 'nous',
        DATABASE_URL: 'postgresql://nous:supersecretpw@127.0.0.1:5432/nous_external',
      },
    });

    const runPromise = runDesktopSupervisor({ dev: false }, harness.deps);
    await delay(25);
    harness.hostProc.exit(0, null);
    const result = await runPromise;

    assert.equal(result.exitCode, 0);
    assert.equal(events.includes('start:pg'), false);
    assert.equal(events.includes('stop:pg'), false);
    assert.deepEqual(events.slice(-2), ['stop:server', 'stop:host'].reverse());
  });

  test('unexpected server exit tears down host -> server -> pg and exits non-zero', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events);

    const runPromise = runDesktopSupervisor({ dev: false }, harness.deps);
    await delay(25);
    harness.serverProc.exit(1, null);
    const result = await runPromise;

    assert.notEqual(result.exitCode, 0);
    assert.equal(result.reason, 'unexpected_exit:server');
    assert.deepEqual(events.slice(-3), ['stop:host', 'stop:server', 'stop:pg']);
  });

  test('unexpected managed PG death tears down host -> server -> pg and exits non-zero', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events);

    const runPromise = runDesktopSupervisor({ dev: false }, harness.deps);
    await delay(25);
    harness.killPg();
    const result = await runPromise;

    assert.notEqual(result.exitCode, 0);
    assert.equal(result.reason, 'unexpected_exit:pg');
    assert.deepEqual(events.slice(-3), ['stop:host', 'stop:server', 'stop:pg']);
  });

  test('unexpected host crash (non-zero exit) tears down host -> server -> pg and exits non-zero', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events);

    const runPromise = runDesktopSupervisor({ dev: false }, harness.deps);
    await delay(25);
    harness.hostProc.exit(2, null);
    const result = await runPromise;

    assert.equal(result.exitCode, 2);
    assert.equal(result.reason, 'unexpected_exit:host');
    assert.deepEqual(events.slice(-3), ['stop:host', 'stop:server', 'stop:pg']);
  });

  test('startup failure partway through tears down already-started runtimes cleanly', async () => {
    const events: string[] = [];
    const harness = baseMockDeps(events, {
      waitForServerHealth: async () => {
        events.push('health:server:fail');
        throw new Error('health check failed');
      },
    });

    const result = await runDesktopSupervisor({ dev: false }, harness.deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.reason, 'startup_failed');
    assert.deepEqual(events, [
      'start:pg',
      'migrate',
      'bootstrap',
      'dist:check',
      'start:server',
      'health:server:fail',
      'stop:server',
      'stop:pg',
    ]);
  });

  test('signal arriving during ensureHost or runMigrations stops cleanly without spawning next stage', async () => {
    // Signal during ensureHost -> spawnHost must NOT run.
    {
      const events: string[] = [];
      const harness = baseMockDeps(events);
      const result = await runDesktopSupervisor({ dev: false }, {
        ...harness.deps,
        ensureHost: async () => {
          events.push('ensure:host');
          harness.signals.emit('SIGTERM');
          return { binaryPath: '/tmp/fake-nous-host', built: false };
        },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.reason, 'signal:SIGTERM');
      assert.equal(events.includes('start:host'), false, 'spawnHost must not run after SIGTERM in ensureHost');
      assert.deepEqual(events.slice(-2), ['stop:server', 'stop:pg']);
    }

    // Signal during runMigrations -> bootstrap, dist, server, host must NOT run.
    {
      const events: string[] = [];
      const harness = baseMockDeps(events);
      const result = await runDesktopSupervisor({ dev: false }, {
        ...harness.deps,
        runMigrations: async () => {
          events.push('migrate');
          harness.signals.emit('SIGINT');
          return {
            total: 49,
            applied: [],
            skipped: 49,
            files: [],
            schema: { ok: true, missingTables: [], missingColumns: [] },
          };
        },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.reason, 'signal:SIGINT');
      assert.deepEqual(events, ['start:pg', 'migrate', 'stop:pg']);
    }
  });
});
