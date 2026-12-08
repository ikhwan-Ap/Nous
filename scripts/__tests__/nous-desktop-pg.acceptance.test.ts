// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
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
import { join } from 'node:path';
import pg from 'pg';
import {
  bootstrapDesktopProject,
  createDesktopLogger,
  MIGRATIONS_TABLE,
  runDesktopMigrations,
  spawnManagedProcess,
  startManagedPostgres,
  waitForHttpHealth,
  type ManagedPostgresHandle,
  type ManagedProcessHandle,
} from '../nous-desktop.js';
import { pgBinDir } from '../acceptance/local-pg.js';
import { readHostEndpointHandoff } from '../../architecture/src/lib/integrations/host-endpoint-handoff.js';
import { delay, getFreePort, isPidAlive, REPO_ROOT } from './nous-desktop.fixtures.js';

const { Client } = pg;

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
