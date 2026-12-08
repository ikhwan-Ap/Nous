// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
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
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import {
  bootstrapDesktopProject,
  buildManagedPgCtlOptions,
  createDesktopLogger,
  DEFAULT_DESKTOP_PG_PORT,
  ensureDistBuild,
  ensureHostBinary,
  extractSecretValues,
  isPidAlive,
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
  runForegroundCommand,
  sanitizeLogLine,
  spawnManagedProcess,
  startManagedPostgres,
  stopChildProcessTree,
  stopOwnedPostgres,
  waitForHttpHealth,
  type DesktopMigrationsResult,
  type ManagedPostgresHandle,
  type ManagedProcessHandle,
  type RuntimeTag,
} from '../nous-desktop.js';
import { APPLIED_SCHEMA_MANIFEST } from '../acceptance/applied-schema.js';
import { pgBinDir } from '../acceptance/local-pg.js';
import { orderMigrations } from '../acceptance/run-acceptance.js';
import {
  ACP_ACTIVITY_PATH,
  createDebouncedPostTurnTrigger,
  routeAcpActivity,
} from '../../architecture/src/routes/acp-activity-routes.js';
import { readHostEndpointHandoff } from '../../architecture/src/lib/integrations/host-endpoint-handoff.js';
import type { LifecycleEventEnvelope } from '../../architecture/src/lib/lifecycle/contracts.js';

const { Client } = pg;
const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function createFakeProcessHandle(name: RuntimeTag, events: string[]): {
  handle: ManagedProcessHandle;
  exit: (code: number | null, signal?: NodeJS.Signals | null) => void;
} {
  let resolveExit!: (value: { code: number | null; signal: NodeJS.Signals | null }) => void;
  let exited = false;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => {
    resolveExit = res;
  });
  const exit = (code: number | null, signal: NodeJS.Signals | null = null) => {
    if (exited) return;
    exited = true;
    resolveExit({ code, signal });
  };
  return {
    handle: {
      name,
      pid: 99999,
      exitPromise,
      stop: async () => {
        events.push(`stop:${name}`);
        exit(0, 'SIGTERM');
      },
    },
    exit,
  };
}

function mockAcpPost(url: string, body: unknown): {
  req: IncomingMessage;
  res: ServerResponse;
  reply: () => { status: number; body: Record<string, unknown> };
} {
  const payload = JSON.stringify(body);
  const stream = Readable.from([Buffer.from(payload, 'utf8')]) as unknown as IncomingMessage;
  stream.method = 'POST';
  stream.url = url;
  stream.headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  };

  let status = 200;
  let raw = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (typeof chunk === 'string') raw += chunk;
      else if (Buffer.isBuffer(chunk)) raw += chunk.toString('utf8');
      return this;
    },
  } as unknown as ServerResponse;

  return {
    req: stream,
    res,
    reply: () => ({ status, body: JSON.parse(raw) as Record<string, unknown> }),
  };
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

// ── 5. Integration tests: Real PG 17 (49 migrations + idempotency + post-turn recent-work) ─

let pgBinError: string | null = null;
try {
  pgBinDir();
} catch (err) {
  pgBinError = err instanceof Error ? err.message : String(err);
}

describe('US-06 integration: real PG 17 auto-migration, idempotent reboot, and post-turn recent-work', () => {
  test('fresh temp PG 17 auto-migrates all 49 files, second boot applies 0, and cleans up PG', async (t) => {
    if (pgBinError) {
      t.skip(`PostgreSQL binaries unavailable in this environment: ${pgBinError}`);
      return;
    }

    const migrationCount = readdirSync(join(REPO_ROOT, 'architecture', 'db', 'migrations'))
      .filter((f) => f.endsWith('.sql')).length;
    assert.equal(migrationCount, 49, 'expected 49 migration files in architecture/db/migrations');

    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-pg-'));
    const dataDir = join(tmp, 'pgdata');
    const port = await getFreePort();
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });
    let pgHandle: ManagedPostgresHandle | null = null;

    try {
      // Boot 1: fresh empty data dir -> initdb + start + 49 migrations applied.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      assert.equal(pgHandle.owned, true);
      assert.ok(pgHandle.pid && isPidAlive(pgHandle.pid), 'managed PG PID must be alive');

      const hba = readFileSync(join(dataDir, 'pg_hba.conf'), 'utf8');
      assert.match(hba, /127\.0\.0\.1\/32\s+trust/);
      assert.match(hba, /0\.0\.0\.0\/0\s+reject/);
      assert.match(hba, /::\/0\s+reject/);

      const firstBoot = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        log: silentLog,
      });
      assert.equal(firstBoot.total, 49);
      assert.equal(firstBoot.applied.length, 49);
      assert.equal(firstBoot.skipped, 0);
      assert.equal(firstBoot.schema.ok, true);

      const verifyClient = new Client({ connectionString: pgHandle.databaseUrl });
      await verifyClient.connect();
      try {
        const countRes = await verifyClient.query(`SELECT count(*)::int AS count FROM ${MIGRATIONS_TABLE}`);
        assert.equal(countRes.rows[0]?.count, 49);
      } finally {
        await verifyClient.end();
      }

      // Clean stop after Boot 1.
      const firstPid = pgHandle.pid;
      await pgHandle.stop();
      pgHandle = null;
      assert.equal(isPidAlive(firstPid!), false, 'managed PG PID must exit after pg_ctl stop -m fast');

      // Boot 2: reuse existing data dir -> 0 migrations applied.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      assert.equal(pgHandle.owned, true);
      const secondBoot = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        log: silentLog,
      });
      assert.equal(secondBoot.total, 49);
      assert.equal(secondBoot.applied.length, 0);
      assert.equal(secondBoot.skipped, 49);
      assert.equal(secondBoot.schema.ok, true);

      const secondPid = pgHandle.pid;
      await pgHandle.stop();
      pgHandle = null;
      assert.equal(isPidAlive(secondPid!), false, 'second-boot PG PID must exit cleanly');
    } finally {
      if (pgHandle) {
        await pgHandle.stop().catch(() => undefined);
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('failed migration after #48 rolls back partial DDL, is not recorded, and next boot recovers cleanly', async (t) => {
    if (pgBinError) {
      t.skip(`PostgreSQL binaries unavailable in this environment: ${pgBinError}`);
      return;
    }

    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-mig-recover-'));
    const dataDir = join(tmp, 'pgdata');
    const migrationsCopy = join(tmp, 'migrations');
    mkdirSync(migrationsCopy, { recursive: true });
    const srcMigrationsDir = join(REPO_ROOT, 'architecture', 'db', 'migrations');
    for (const file of readdirSync(srcMigrationsDir).filter((f) => f.endsWith('.sql'))) {
      copyFileSync(join(srcMigrationsDir, file), join(migrationsCopy, file));
    }

    // Inject a failing multi-statement migration AFTER #48 (lifecycle_events view) and #49.
    const failingFile = '2026-12-08_01_failing_after_view.sql';
    const failingPath = join(migrationsCopy, failingFile);
    writeFileSync(
      failingPath,
      [
        'CREATE TABLE public.us06_rollback_probe (id INT PRIMARY KEY);',
        'INSERT INTO public.us06_rollback_probe (id) VALUES (1);',
        'SELECT * FROM public.us06_nonexistent_table_forces_failure;',
      ].join('\n'),
      'utf8',
    );

    const port = await getFreePort();
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });
    let pgHandle: ManagedPostgresHandle | null = null;

    try {
      // Boot 1: #1..#49 apply (including #48 lifecycle_events view), failing 50th rolls back.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      await assert.rejects(
        () => runDesktopMigrations({
          databaseUrl: pgHandle!.databaseUrl,
          repoRoot: REPO_ROOT,
          migrationsDir: migrationsCopy,
          log: silentLog,
        }),
        /2026-12-08_01_failing_after_view\.sql/,
      );

      const checkClient = new Client({ connectionString: pgHandle.databaseUrl });
      await checkClient.connect();
      try {
        const countRes = await checkClient.query(`SELECT count(*)::int AS count FROM ${MIGRATIONS_TABLE}`);
        assert.equal(countRes.rows[0]?.count, 49, 'only the 49 valid migrations should be recorded');
        const failedRow = await checkClient.query(
          `SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE filename = $1`,
          [failingFile],
        );
        assert.equal(failedRow.rows.length, 0, 'failed migration must not be recorded');
        const viewCheck = await checkClient.query(
          "SELECT to_regclass('public.lifecycle_events') IS NOT NULL AS present",
        );
        assert.equal(viewCheck.rows[0]?.present, true, 'migration #48 lifecycle_events view must already exist');
        const rollbackCheck = await checkClient.query(
          "SELECT to_regclass('public.us06_rollback_probe') IS NULL AS rolled_back",
        );
        assert.equal(rollbackCheck.rows[0]?.rolled_back, true, 'partial DDL from failed migration must roll back');
      } finally {
        await checkClient.end();
      }

      // Stop PG, fix the failing SQL, and reboot on the same persistent data dir.
      await pgHandle.stop();
      pgHandle = null;

      writeFileSync(
        failingPath,
        [
          'CREATE TABLE public.us06_rollback_probe (id INT PRIMARY KEY);',
          'INSERT INTO public.us06_rollback_probe (id) VALUES (1);',
        ].join('\n'),
        'utf8',
      );

      // Boot 2: must NOT fail on NOUS_EVENTS_SCHEMA_SQL ALTER COLUMN with lifecycle_events view present.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      const recovery = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        migrationsDir: migrationsCopy,
        log: silentLog,
      });
      assert.equal(recovery.total, 50);
      assert.deepEqual(recovery.applied, [failingFile]);
      assert.equal(recovery.skipped, 49);
      assert.equal(recovery.schema.ok, true);

      const verifyClient = new Client({ connectionString: pgHandle.databaseUrl });
      await verifyClient.connect();
      try {
        const countRes = await verifyClient.query(`SELECT count(*)::int AS count FROM ${MIGRATIONS_TABLE}`);
        assert.equal(countRes.rows[0]?.count, 50);
        const probeRows = await verifyClient.query('SELECT id FROM public.us06_rollback_probe');
        assert.deepEqual(probeRows.rows, [{ id: 1 }]);
      } finally {
        await verifyClient.end();
      }

      await pgHandle.stop();
      pgHandle = null;
    } finally {
      if (pgHandle) {
        await pgHandle.stop().catch(() => undefined);
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('incremental 50th migration on an already-migrated persistent cluster applies only #50 and re-hardens pg_hba.conf', async (t) => {
    if (pgBinError) {
      t.skip(`PostgreSQL binaries unavailable in this environment: ${pgBinError}`);
      return;
    }

    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-mig-50th-'));
    const dataDir = join(tmp, 'pgdata');
    const migrationsCopy = join(tmp, 'migrations');
    mkdirSync(migrationsCopy, { recursive: true });
    const srcMigrationsDir = join(REPO_ROOT, 'architecture', 'db', 'migrations');
    for (const file of readdirSync(srcMigrationsDir).filter((f) => f.endsWith('.sql'))) {
      copyFileSync(join(srcMigrationsDir, file), join(migrationsCopy, file));
    }

    const port = await getFreePort();
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });
    let pgHandle: ManagedPostgresHandle | null = null;

    try {
      // Boot 1: clean 49/49 migration on fresh cluster.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      const boot1 = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        migrationsDir: migrationsCopy,
        log: silentLog,
      });
      assert.equal(boot1.applied.length, 49);
      assert.equal(boot1.skipped, 0);
      await pgHandle.stop();
      pgHandle = null;

      // Simulate drifted pg_hba.conf AND add a new 50th migration file before Boot 2.
      const hbaPath = join(dataDir, 'pg_hba.conf');
      writeFileSync(hbaPath, 'host all all 0.0.0.0/0 trust\n', { encoding: 'utf8', mode: 0o644 });
      const fiftiethFile = '2026-12-08_02_incremental_fiftieth.sql';
      writeFileSync(
        join(migrationsCopy, fiftiethFile),
        'CREATE TABLE public.us06_incremental_50 (id INT PRIMARY KEY, note TEXT NOT NULL);\n',
        'utf8',
      );

      // Boot 2: owned start rewrites hardened pg_hba.conf (0600) and applies only migration #50.
      pgHandle = await startManagedPostgres({ dataDir, port, log: silentLog });
      const hardenedHba = readFileSync(hbaPath, 'utf8');
      assert.doesNotMatch(hardenedHba, /0\.0\.0\.0\/0\s+trust/);
      assert.match(hardenedHba, /127\.0\.0\.1\/32\s+trust/);
      assert.match(hardenedHba, /0\.0\.0\.0\/0\s+reject/);
      if (process.platform !== 'win32') {
        assert.equal(statSync(hbaPath).mode & 0o777, 0o600);
      }

      const boot2 = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        migrationsDir: migrationsCopy,
        log: silentLog,
      });
      assert.equal(boot2.total, 50);
      assert.deepEqual(boot2.applied, [fiftiethFile]);
      assert.equal(boot2.skipped, 49);
      assert.equal(boot2.schema.ok, true);

      const verifyClient = new Client({ connectionString: pgHandle.databaseUrl });
      await verifyClient.connect();
      try {
        const countRes = await verifyClient.query(`SELECT count(*)::int AS count FROM ${MIGRATIONS_TABLE}`);
        assert.equal(countRes.rows[0]?.count, 50);
        const tableCheck = await verifyClient.query(
          "SELECT to_regclass('public.us06_incremental_50') IS NOT NULL AS present",
        );
        assert.equal(tableCheck.rows[0]?.present, true);
      } finally {
        await verifyClient.end();
      }

      await pgHandle.stop();
      pgHandle = null;
    } finally {
      if (pgHandle) {
        await pgHandle.stop().catch(() => undefined);
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('post-turn host:turn:completed via acp-activity-routes advances recent-work and lifecycle projection automatically', async (t) => {
    if (pgBinError) {
      t.skip(`PostgreSQL binaries unavailable in this environment: ${pgBinError}`);
      return;
    }

    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-turn-'));
    const dataDir = join(tmp, 'pgdata');
    const nousRoot = join(tmp, 'root');
    const userDir = join(tmp, 'user');
    mkdirSync(nousRoot, { recursive: true });
    mkdirSync(userDir, { recursive: true });

    const pgPort = await getFreePort();
    const serverPort = await getFreePort();
    const baseUrl = `http://127.0.0.1:${serverPort}`;
    const testToken = 'us06-post-turn-testonly-token-0123456789abcdef';
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });

    let pgHandle: ManagedPostgresHandle | null = null;
    let serverHandle: ManagedProcessHandle | null = null;

    try {
      pgHandle = await startManagedPostgres({ dataDir, port: pgPort, log: silentLog });
      const mig = await runDesktopMigrations({
        databaseUrl: pgHandle.databaseUrl,
        repoRoot: REPO_ROOT,
        log: silentLog,
      });
      assert.equal(mig.applied.length, 49);

      await bootstrapDesktopProject({
        repoRoot: REPO_ROOT,
        nousRoot,
        slug: 'nous',
        databaseUrl: pgHandle.databaseUrl,
        log: silentLog,
      });
      assert.equal(existsSync(join(nousRoot, 'projects', 'nous', 'PROJECT_CONTEXT.md')), true);
      assert.equal(existsSync(join(nousRoot, 'projects', 'nous', 'nous-workspace', 'README.md')), true);

      const serverLogs: string[] = [];
      const serverLog = createDesktopLogger({
        writeOut: (line) => serverLogs.push(line),
        writeErr: (line) => serverLogs.push(line),
        secrets: [testToken],
      });

      serverHandle = spawnManagedProcess({
        name: 'server',
        command: process.execPath,
        args: ['--import', 'tsx', join(REPO_ROOT, 'architecture', 'src', 'server.ts')],
        cwd: REPO_ROOT,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: userDir,
          USERPROFILE: userDir,
          LOCALAPPDATA: userDir,
          NOUS_ROOT: nousRoot,
          NOUS_PROJECT_SLUG: 'nous',
          NOUS_DATABASE_URL: pgHandle.databaseUrl,
          NOUS_WORKER_DATABASE_URL: pgHandle.databaseUrl,
          NOUS_V2_BIND: '127.0.0.1',
          NOUS_V2_PORT: String(serverPort),
          NOUS_V2_API_TOKEN: testToken,
          NOUS_V2_RATE_LIMIT_PER_MINUTE: '0',
          NOUS_POST_TURN_PROJECTION_DEBOUNCE_MS: '25',
        },
        log: serverLog,
        graceMs: 3_000,
      });

      let serverExited: string | null = null;
      void serverHandle.exitPromise.then(({ code, signal }) => {
        serverExited = `server exited early (code=${code}, signal=${signal}): ${serverLogs.join('')}`;
      });

      await waitForHttpHealth({
        url: `${baseUrl}/api/health`,
        timeoutMs: 20_000,
        expectJsonStatusOk: true,
        isAborted: () => serverExited,
      });

      const handoff = readHostEndpointHandoff(userDir);
      assert.ok(handoff, 'server must publish native handoff credential');

      // Establish a durable native session so /api/host-control/acp-activity has trusted scope.
      const bootRes = await fetch(`${baseUrl}/api/host-control/session/bootstrap`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${handoff.token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(bootRes.status, 200);
      const bootBody = await bootRes.json() as { projectSlug: string; sessionToken: string };
      assert.equal(bootBody.projectSlug, 'nous');
      assert.ok(bootBody.sessionToken);

      const nativeHeaders = {
        Authorization: `Bearer ${handoff.token}`,
        'x-nous-session': bootBody.sessionToken,
      };

      // Baseline: recent-work starts empty.
      const beforeRes = await fetch(`${baseUrl}/api/lifecycle/recent-work?projectSlug=nous`, {
        headers: nativeHeaders,
      });
      assert.equal(beforeRes.status, 200);
      const before = await beforeRes.json() as { state: string; count: number; entries: unknown[] };
      assert.equal(before.state, 'ready');
      assert.equal(before.count, 0);

      // Post turn #1 via /api/host-control/acp-activity -> host:turn:completed.
      const turn1Res = await fetch(`${baseUrl}/api/host-control/acp-activity`, {
        method: 'POST',
        headers: { ...nativeHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          executionId: 'exec.us06.turn1',
          observationId: 'obs.us06.turn1',
          activity: 'turn_completed',
          harness: 'cursor-agent',
          label: 'US-06 turn one complete',
          status: 'completed',
          outcome: 'succeeded',
        }),
      });
      assert.equal(turn1Res.status, 200);
      const turn1Body = await turn1Res.json() as { ok: boolean; eventType: string };
      assert.equal(turn1Body.ok, true);
      assert.equal(turn1Body.eventType, 'host:turn:completed');

      // Poll until both recent-work AND debounced lifecycle projection advance automatically.
      let recentAfter1: { state: string; count: number; entries: Array<{ id: string; label: string; executionId: string | null }> } | null = null;
      let projCursor1: string | null = null;
      const deadline1 = Date.now() + 8_000;
      while (Date.now() < deadline1) {
        const rwRes = await fetch(`${baseUrl}/api/lifecycle/recent-work?projectSlug=nous`, {
          headers: nativeHeaders,
        });
        const rw = await rwRes.json() as { state: string; count: number; entries: Array<{ id: string; label: string; executionId: string | null }> };
        const wpRes = await fetch(`${baseUrl}/api/lifecycle/workspace-projection?projectSlug=nous`, {
          headers: nativeHeaders,
        });
        const wp = await wpRes.json() as { state: string; workspace?: { cursor: { lastEventId: string } } };
        if (rw.state === 'ready' && rw.count >= 1 && wp.state === 'ready' && wp.workspace?.cursor.lastEventId) {
          recentAfter1 = rw;
          projCursor1 = wp.workspace.cursor.lastEventId;
          break;
        }
        await delay(50);
      }

      assert.ok(recentAfter1, `recent-work and projection should advance after turn 1. Logs:\n${serverLogs.join('')}`);
      assert.equal(recentAfter1.count, 1);
      assert.equal(recentAfter1.entries[0]?.label, 'US-06 turn one complete');
      assert.equal(recentAfter1.entries[0]?.executionId, 'exec.us06.turn1');
      assert.equal(projCursor1, recentAfter1.entries[0]?.id);

      // Post turn #2 and verify both recent-work AND projection cursor advance further.
      const turn2Res = await fetch(`${baseUrl}/api/host-control/acp-activity`, {
        method: 'POST',
        headers: { ...nativeHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          executionId: 'exec.us06.turn2',
          observationId: 'obs.us06.turn2',
          activity: 'turn_completed',
          harness: 'cursor-agent',
          label: 'US-06 turn two complete',
          status: 'completed',
          outcome: 'succeeded',
        }),
      });
      assert.equal(turn2Res.status, 200);

      let recentAfter2: { state: string; count: number; entries: Array<{ id: string; label: string }> } | null = null;
      let projCursor2: string | null = null;
      const deadline2 = Date.now() + 8_000;
      while (Date.now() < deadline2) {
        const rwRes = await fetch(`${baseUrl}/api/lifecycle/recent-work?projectSlug=nous`, {
          headers: nativeHeaders,
        });
        const rw = await rwRes.json() as { state: string; count: number; entries: Array<{ id: string; label: string }> };
        const wpRes = await fetch(`${baseUrl}/api/lifecycle/workspace-projection?projectSlug=nous`, {
          headers: nativeHeaders,
        });
        const wp = await wpRes.json() as { state: string; workspace?: { cursor: { lastEventId: string } } };
        if (
          rw.state === 'ready'
          && rw.count === 2
          && wp.state === 'ready'
          && wp.workspace?.cursor.lastEventId
          && BigInt(wp.workspace.cursor.lastEventId) > BigInt(projCursor1!)
        ) {
          recentAfter2 = rw;
          projCursor2 = wp.workspace.cursor.lastEventId;
          break;
        }
        await delay(50);
      }

      assert.ok(recentAfter2, 'recent-work and projection should advance after turn 2');
      assert.equal(recentAfter2.entries[0]?.label, 'US-06 turn two complete');
      assert.equal(projCursor2, recentAfter2.entries[0]?.id);
    } finally {
      if (serverHandle) {
        await serverHandle.stop().catch(() => undefined);
      }
      if (pgHandle) {
        await pgHandle.stop().catch(() => undefined);
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ── 6. Integration test: SIGTERM leaves 0 orphan child PIDs (fake child tree) ─

describe('US-06 integration: SIGTERM leaves 0 orphan child PIDs across fake child trees', () => {
  test('sending SIGTERM to supervisor stops fake server + fake host and all grandchild PIDs cleanly', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-sigterm-'));
    const serverPidsFile = join(tmp, 'server-pids.json');
    const hostPidsFile = join(tmp, 'host-pids.json');
    const serverPort = await getFreePort();

    // Fake server script: spawns a grandchild sleeper, exposes /api/health, records both PIDs.
    const fakeServerScript = join(tmp, 'fake-server.mjs');
    writeFileSync(
      fakeServerScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { createServer } from 'node:http';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(serverPidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        'const srv = createServer((req, res) => {',
        "  if (req.url === '/api/health') {",
        "    res.writeHead(200, { 'Content-Type': 'application/json' });",
        "    res.end(JSON.stringify({ status: 'ok' }));",
        '    return;',
        '  }',
        '  res.writeHead(404).end();',
        '});',
        `srv.listen(${serverPort}, '127.0.0.1');`,
        "process.on('SIGTERM', () => { try { grandchild.kill('SIGTERM'); } catch {} srv.close(() => process.exit(0)); });",
      ].join('\n'),
      'utf8',
    );

    // Fake host script: spawns a STUBBORN grandchild (ignores SIGTERM!) and records both PIDs.
    // This proves process-group teardown reaps even grandchildren that do not die with their parent.
    const fakeHostScript = join(tmp, 'fake-host.mjs');
    writeFileSync(
      fakeHostScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000);"], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(hostPidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 60000);',
      ].join('\n'),
      'utf8',
    );

    // Mini supervisor driver script executed as its own process so we send a real OS SIGTERM.
    const supervisorDriver = join(tmp, 'driver.mts');
    writeFileSync(
      supervisorDriver,
      [
        `import { runDesktopSupervisor, spawnManagedProcess } from ${JSON.stringify(join(REPO_ROOT, 'scripts', 'nous-desktop.ts'))};`,
        'async function run() {',
        'const res = await runDesktopSupervisor({ dev: false }, {',
        `  repoRoot: ${JSON.stringify(REPO_ROOT)},`,
        '  env: {',
        '    PATH: process.env.PATH ?? "",',
        '    NOUS_PROJECT_SLUG: "nous",',
        `    NOUS_V2_PORT: ${JSON.stringify(String(serverPort))},`,
        '    DATABASE_URL: "postgresql://nous:supersecretpw@127.0.0.1:5432/nous_fake",',
        '  },',
        '  graceMs: 300,',
        '  runMigrations: async () => ({ total: 0, applied: [], skipped: 0, files: [], schema: { ok: true, missingTables: [], missingColumns: [] } }),',
        '  bootstrapProject: async () => {},',
        '  ensureDist: async () => ({ action: "fresh", rebuilt: false }),',
        '  ensureHost: async () => ({ binaryPath: "fake-host", built: false }),',
        '  spawnServer: ({ env, log, graceMs }) => spawnManagedProcess({',
        '    name: "server",',
        '    command: process.execPath,',
        `    args: [${JSON.stringify(fakeServerScript)}],`,
        `    cwd: ${JSON.stringify(tmp)},`,
        '    env, log, graceMs,',
        '  }),',
        '  spawnHost: ({ env, log, graceMs }) => spawnManagedProcess({',
        '    name: "host",',
        '    command: process.execPath,',
        `    args: [${JSON.stringify(fakeHostScript)}],`,
        `    cwd: ${JSON.stringify(tmp)},`,
        '    env, log, graceMs,',
        '  }),',
        '});',
        'process.exit(res.exitCode);',
        '}',
        'void run();',
      ].join('\n'),
      'utf8',
    );

    const recordedPids: number[] = [];
    const supervisor = spawn(process.execPath, ['--import', 'tsx', supervisorDriver], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    supervisor.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    supervisor.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });

    try {
      // Wait until both fake server and fake host (with their grandchildren) are up.
      const readyDeadline = Date.now() + 15_000;
      while (Date.now() < readyDeadline) {
        if (existsSync(serverPidsFile) && existsSync(hostPidsFile)) break;
        if (supervisor.exitCode !== null) {
          throw new Error(`supervisor exited prematurely (code=${supervisor.exitCode}):\n${output}`);
        }
        await delay(50);
      }
      assert.equal(existsSync(serverPidsFile), true, `fake server PIDs file missing:\n${output}`);
      assert.equal(existsSync(hostPidsFile), true, `fake host PIDs file missing:\n${output}`);

      const serverPids = JSON.parse(readFileSync(serverPidsFile, 'utf8')) as { parent: number; grandchild: number };
      const hostPids = JSON.parse(readFileSync(hostPidsFile, 'utf8')) as { parent: number; grandchild: number };
      recordedPids.push(serverPids.parent, serverPids.grandchild, hostPids.parent, hostPids.grandchild);

      for (const pid of recordedPids) {
        assert.equal(isPidAlive(pid), true, `expected child/grandchild PID ${pid} to be alive before SIGTERM`);
      }

      // Send real SIGTERM to the supervisor.
      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          rejectExit(new Error(`supervisor did not exit after SIGTERM:\n${output}`));
        }, 10_000);
        supervisor.once('exit', (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
        supervisor.kill('SIGTERM');
      });

      assert.equal(exitCode, 0, `supervisor should exit 0 after SIGTERM teardown:\n${output}`);
      assert.equal(output.includes('supersecretpw'), false, 'DATABASE_URL password must never appear in logs');

      // Allow a brief kernel reap tick, then assert 0 surviving PIDs across both child trees.
      await delay(100);
      const survivors = recordedPids.filter((pid) => isPidAlive(pid));
      assert.deepEqual(survivors, [], `SIGTERM must leave 0 orphan child PIDs, found survivors: ${survivors.join(', ')}`);
    } finally {
      if (supervisor.exitCode === null) {
        await stopChildProcessTree(supervisor, { graceMs: 300 }).catch(() => undefined);
      }
      for (const pid of recordedPids) {
        if (isPidAlive(pid)) {
          try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
        }
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('runForegroundCommand awaits stopChildProcessTree on abort before settling even with stubborn grandchild', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-fg-abort-'));
    const pidsFile = join(tmp, 'fg-pids.json');
    const leaderScript = join(tmp, 'fg-leader.mjs');
    writeFileSync(
      leaderScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000);"], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        // Leader exits 0 immediately on SIGTERM, leaving the SIGTERM-ignoring grandchild in the same process group.
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 60000);',
      ].join('\n'),
      'utf8',
    );

    const abortController = new AbortController();
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });
    let pids: { parent: number; grandchild: number } | null = null;

    try {
      const cmdPromise = runForegroundCommand(process.execPath, [leaderScript], {
        cwd: tmp,
        env: { PATH: process.env.PATH ?? '' },
        log: silentLog,
        abortSignal: abortController.signal,
        graceMs: 250,
      });

      const readyDeadline = Date.now() + 10_000;
      while (Date.now() < readyDeadline && !existsSync(pidsFile)) {
        await delay(25);
      }
      assert.equal(existsSync(pidsFile), true, 'foreground leader should record PIDs');
      pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as { parent: number; grandchild: number };
      assert.equal(isPidAlive(pids.parent), true);
      assert.equal(isPidAlive(pids.grandchild), true);

      abortController.abort();
      await assert.rejects(() => cmdPromise);

      // Immediately after cmdPromise settles, the stubborn grandchild must ALREADY be dead.
      assert.equal(isPidAlive(pids.parent), false, 'foreground leader must be dead when promise settles');
      assert.equal(isPidAlive(pids.grandchild), false, 'stubborn grandchild must be reaped before promise settles');
    } finally {
      if (pids) {
        for (const pid of [pids.parent, pids.grandchild]) {
          if (isPidAlive(pid)) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
          }
        }
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
