#!/usr/bin/env tsx
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * golden-path-usability-smoke.ts — US-09 scripted Linux Golden-Path Proof.
 *
 * Implements USABILITY-PLAN section A.3 items 1-7 against a throwaway local
 * PostgreSQL 17 cluster on 127.0.0.1:55433/nous_acceptance:
 *   1. Cluster & schema: local-pg.ts on 127.0.0.1:55433/nous_acceptance (PG 17);
 *      applies all 49 migrations via US-06 `nous_schema_migrations` ledger +
 *      bootstraps slug='nous'; asserts count = 49 & idempotent rerun = 0.
 *   2. One-command supervisor boot: runs `scripts/nous-desktop.ts --smoke`
 *      against the acceptance DB, then boots `architecture/src/server.ts` and
 *      verifies GET /api/health = 200, unauthenticated GET /api/project = 401,
 *      and `host-endpoint.json` mode 0600.
 *   3. Session 1 (cursor-agent, MOCK-ACP default; real cursor-agent only behind
 *      explicit `--confirm-live-cursor` opt-in): host_session_bootstrap ->
 *      acp_open -> k5Attached === true on Turn 1 (NOUS_GOLDEN_TURN_1), read +
 *      workspace edit + pathless command approved via acp_respond_permission +
 *      acp_record_git_sha; verifies PG `nous_events` + `lifecycle_events` +
 *      0 raw leaks + automatic `/api/lifecycle/recent-work` reflection.
 *   4. Close & reap: Session 1 `AcpRuntime::shutdown` + `xvfb-run nous-host`
 *      SIGTERM reap check -> 0 surviving nous-host or harness child PIDs;
 *      `acp-thread-index.json` carries `cwdDigest` and 0 raw workspace path bytes.
 *   5. Session 2 (cold restart same-harness resume): fresh `AcpRuntime`
 *      (`session_token == ""`), `host_session_bootstrap` binds token without
 *      `acp_open`, `acp_list_resumable` -> `acp_resume(exec1)` -> Turn 2; PG
 *      records `host:session:resumed` + second `host:turn:completed` with 0
 *      replay-duplicated events.
 *   6. Session 3 (cross-harness continuation -> agy MOCK-ACP stdio; never live
 *      agy, never login): `acp_continue_thread(sessionToken, exec1, "agy")`;
 *      `claude-*` badged "third-party via agy" & never defaulted (H6/OQ-2);
 *      Turn 1 receives `[Nous K5 Task Context v1]` + `[Nous Continuity Handoff v1]`
 *      referencing exec1 (`baseSha`/`headSha` + touched relative files, <= 2 KiB);
 *      PG records linked agy `host:session:started` + `host:turn:completed`.
 *   7. Browser & teardown: Playwright via `resolveBrowserExecutable()`
 *      (`/usr/bin/google-chrome`) renders built `dist/` in Dark & Light with 0
 *      console errors and 0 skips; `local-pg.ts stop` destroys throwaway PG dir.
 *
 * OQ-7 gate: NEVER spawns live `grok` or live `agy`. Stops short of WP-05/US-09
 * final acceptance (owner must confirm live grok smoke or OQ-7 waiver).
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { ACCEPTANCE_URL_EXAMPLE } from './guard.js';
import { pgBinDir } from './local-pg.js';
import { verifyAppliedSchema } from './applied-schema.js';
import { orderMigrations } from './run-acceptance.js';
import { countPayloadLeaks, leakedPids, listProcessCommands, redactCargoTail, type ProcessRow } from './cursor-acp-real-turn-smoke.js';
import {
  checkDistFreshness,
  createDesktopLogger,
  ensureDistBuild,
  ensureHostBinary,
  MIGRATIONS_TABLE,
  runDesktopMigrations,
  spawnManagedProcess,
  stopChildProcessTree,
  waitForHttpHealth,
  type ManagedProcessHandle,
} from '../nous-desktop.js';
import { handoffPath, readHostEndpointHandoff } from '../../architecture/src/lib/integrations/host-endpoint-handoff.js';
import { resolveBrowserExecutable } from '../../src/lib/browser-executable.js';

const { Client } = pg;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GOLDEN_METRICS_PREFIX = 'NOUS_GOLDEN_E2E_METRICS ';
const EXPECTED_MIGRATION_COUNT = 49;

export const FORBIDDEN_SQL_MARKERS = [
  'NOUS_GOLDEN_TURN_1',
  'NOUS_GOLDEN_TURN_2',
  'NOUS_GOLDEN_AGY_TURN_1',
  'NOUS_GOLDEN_THOUGHT_SENTINEL',
  'NOUS_SECRET_DIFF_OLD_SENTINEL',
  'NOUS_SECRET_DIFF_NEW_SENTINEL',
  'NOUS_PATHLESS_CMD_SENTINEL',
  'NOUS_GOLDEN_ASSISTANT_PROSE_1',
  'NOUS_GOLDEN_ASSISTANT_PROSE_2',
  'NOUS_GOLDEN_AGY_ASSISTANT_PROSE_1',
] as const;

export type GoldenRustMetrics = {
  exec1: string;
  exec2: string;
  baseSha: string;
  headSha: string;
  sessionToken1: string;
  sessionToken2: string;
  cwdDigest: string;
  handoffBytes: number;
  k5AttachedSession1: boolean;
  k5AttachedSession3: boolean;
  recentWorkReflectedExec1: boolean;
};

export type ParsedNodeTestSummary = {
  tests: number;
  pass: number;
  fail: number;
  skipped: number;
};

export type ParsedGoldenArgs =
  | { ok: true; help: boolean; confirmLiveCursor: boolean }
  | { ok: false; error: string };

export function parseGoldenPathArgs(argv: readonly string[]): ParsedGoldenArgs {
  let help = false;
  let confirmLiveCursor = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--confirm-live-cursor') {
      confirmLiveCursor = true;
    } else {
      return { ok: false, error: `unknown argument: ${arg}` };
    }
  }
  return { ok: true, help, confirmLiveCursor };
}

export function parseGoldenRustMetrics(output: string): GoldenRustMetrics | null {
  const line = output
    .split(/\r?\n/)
    .map((row) => row.trim())
    .find((row) => row.includes(GOLDEN_METRICS_PREFIX));
  if (!line) return null;
  const raw = line.slice(line.indexOf(GOLDEN_METRICS_PREFIX) + GOLDEN_METRICS_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const r = parsed as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === 'string' && (r[k] as string).length > 0 ? (r[k] as string) : null);
  const exec1 = str('exec1');
  const exec2 = str('exec2');
  const baseSha = str('baseSha');
  const headSha = str('headSha');
  const sessionToken1 = str('sessionToken1');
  const sessionToken2 = str('sessionToken2');
  const cwdDigest = str('cwdDigest');
  if (!exec1 || !exec2 || !baseSha || !headSha || !sessionToken1 || !sessionToken2 || !cwdDigest) return null;
  if (typeof r.handoffBytes !== 'number' || !Number.isFinite(r.handoffBytes)) return null;
  if (
    typeof r.k5AttachedSession1 !== 'boolean'
    || typeof r.k5AttachedSession3 !== 'boolean'
    || typeof r.recentWorkReflectedExec1 !== 'boolean'
  ) {
    return null;
  }
  return {
    exec1,
    exec2,
    baseSha,
    headSha,
    sessionToken1,
    sessionToken2,
    cwdDigest,
    handoffBytes: r.handoffBytes,
    k5AttachedSession1: r.k5AttachedSession1,
    k5AttachedSession3: r.k5AttachedSession3,
    recentWorkReflectedExec1: r.recentWorkReflectedExec1,
  };
}

export function parseNodeTestSummary(output: string): ParsedNodeTestSummary | null {
  const readMetric = (name: string): number | null => {
    const matches = [...output.matchAll(new RegExp(`^[#ℹ]\\s+${name}\\s+(\\d+)\\s*$`, 'gm'))];
    const last = matches.at(-1);
    return last ? Number(last[1]) : null;
  };
  const tests = readMetric('tests');
  const pass = readMetric('pass');
  const fail = readMetric('fail');
  const skipped = readMetric('skipped');
  if (tests === null || pass === null || fail === null || skipped === null) return null;
  return { tests, pass, fail, skipped };
}

export function isNousHostCommand(command: string): boolean {
  return command.split(/\s+/).some((token) => token === 'nous-host' || token.endsWith('/nous-host'));
}

export function nousHostPids(rows: readonly ProcessRow[]): number[] {
  return rows.filter((row) => isNousHostCommand(row.command)).map((row) => row.pid);
}

export function mockHarnessPids(rows: readonly ProcessRow[]): number[] {
  return rows
    .filter((row) => row.command.includes('mock-cursor-golden') || row.command.includes('mock-agy-golden'))
    .map((row) => row.pid);
}

export function verifyHandoffFileMode0600(filePath: string, platform: NodeJS.Platform = process.platform): number {
  const lstat = lstatSync(filePath);
  if (!lstat.isFile() || lstat.isSymbolicLink()) {
    throw new Error(`host-endpoint.json must be a regular file, not a symlink: ${filePath}`);
  }
  const mode = statSync(filePath).mode & 0o777;
  if (platform !== 'win32' && mode !== 0o600) {
    throw new Error(`host-endpoint.json mode must be 0600, got 0${mode.toString(8)}`);
  }
  return mode;
}

export type NousEventAuditRow = {
  event_type: string;
  subject_id: string | null;
  payload: Record<string, unknown>;
  payload_text: string;
};

export function auditGoldenNousEvents(
  rows: readonly NousEventAuditRow[],
  metrics: Pick<GoldenRustMetrics, 'exec1' | 'exec2' | 'baseSha' | 'headSha'>,
): {
  totalEvents: number;
  exec1Counts: Record<string, number>;
  exec2Counts: Record<string, number>;
  rawLeakCount: number;
} {
  const exec1Rows = rows.filter((row) => row.subject_id === metrics.exec1);
  const exec2Rows = rows.filter((row) => row.subject_id === metrics.exec2);

  const countByType = (subset: readonly NousEventAuditRow[]): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const row of subset) {
      counts[row.event_type] = (counts[row.event_type] ?? 0) + 1;
    }
    return counts;
  };
  const exec1Counts = countByType(exec1Rows);
  const exec2Counts = countByType(exec2Rows);

  // Session 1 assertions
  if (exec1Counts['host:session:started'] !== 1) {
    throw new Error(`exec1 expected 1 host:session:started, got ${exec1Counts['host:session:started'] ?? 0}`);
  }
  const s1Started = exec1Rows.find((r) => r.event_type === 'host:session:started')!;
  if (typeof s1Started.payload.activeSource !== 'string' || !s1Started.payload.activeSource) {
    throw new Error('exec1 host:session:started missing activeSource');
  }
  if (exec1Counts['host:permission:decided'] !== 1) {
    throw new Error(`exec1 expected 1 host:permission:decided, got ${exec1Counts['host:permission:decided'] ?? 0}`);
  }
  const perm = exec1Rows.find((r) => r.event_type === 'host:permission:decided')!;
  if (perm.payload.decision !== 'allowed' || perm.payload.toolKind !== 'command') {
    throw new Error(`unexpected permission_decided payload: ${JSON.stringify(perm.payload)}`);
  }
  if (exec1Counts['host:tool:completed'] !== 4) {
    throw new Error(
      `exec1 expected 4 host:tool:completed (read+edit+command+git_sha, 0 replay dupes), got ${exec1Counts['host:tool:completed'] ?? 0}`,
    );
  }
  const hasGitShaTool = exec1Rows.some(
    (r) =>
      r.event_type === 'host:tool:completed'
      && r.payload.baseSha === metrics.baseSha
      && r.payload.headSha === metrics.headSha,
  );
  if (!hasGitShaTool) {
    throw new Error('exec1 host:tool:completed missing baseSha/headSha record from acp_record_git_sha');
  }
  if (exec1Counts['host:file:changed'] !== 1) {
    throw new Error(`exec1 expected 1 host:file:changed (0 replay dupes), got ${exec1Counts['host:file:changed'] ?? 0}`);
  }

  // Session 2 cold-restart resume assertions
  if (exec1Counts['host:session:resumed'] !== 1) {
    throw new Error(`exec1 expected 1 host:session:resumed, got ${exec1Counts['host:session:resumed'] ?? 0}`);
  }
  const exec1Turns = exec1Rows.filter((r) => r.event_type === 'host:turn:completed');
  if (exec1Turns.length !== 2) {
    throw new Error(`exec1 expected 2 host:turn:completed (Turn 1 + Turn 2), got ${exec1Turns.length}`);
  }
  for (const turn of exec1Turns) {
    if (turn.payload.outcome !== 'succeeded' || !(Number(turn.payload.byteCount) > 0)) {
      throw new Error(`exec1 host:turn:completed must have outcome=succeeded and byteCount>0: ${JSON.stringify(turn.payload)}`);
    }
  }

  // Session 3 cross-harness agy continuation assertions
  if (exec2Counts['host:session:started'] !== 1) {
    throw new Error(`exec2 expected 1 host:session:started, got ${exec2Counts['host:session:started'] ?? 0}`);
  }
  const s3Started = exec2Rows.find((r) => r.event_type === 'host:session:started')!;
  if (
    s3Started.payload.harness !== 'agy'
    || s3Started.payload.fromHarness !== 'cursor-agent'
    || s3Started.payload.toHarness !== 'agy'
    || s3Started.payload.baseSha !== metrics.baseSha
    || s3Started.payload.headSha !== metrics.headSha
    || typeof s3Started.payload.activeSource !== 'string'
  ) {
    throw new Error(`exec2 host:session:started missing linked agy metadata: ${JSON.stringify(s3Started.payload)}`);
  }
  if (exec2Counts['host:turn:completed'] !== 1) {
    throw new Error(`exec2 expected 1 host:turn:completed, got ${exec2Counts['host:turn:completed'] ?? 0}`);
  }
  const s3Turn = exec2Rows.find((r) => r.event_type === 'host:turn:completed')!;
  if (
    s3Turn.payload.harness !== 'agy'
    || s3Turn.payload.outcome !== 'succeeded'
    || !(Number(s3Turn.payload.byteCount) > 0)
  ) {
    throw new Error(`exec2 host:turn:completed invalid: ${JSON.stringify(s3Turn.payload)}`);
  }

  // Zero raw prompt/prose/diff/command leaks across all nous_events rows
  const rawLeakCount = countPayloadLeaks(
    rows.map((r) => r.payload_text),
    FORBIDDEN_SQL_MARKERS,
  );
  if (rawLeakCount !== 0) {
    throw new Error(`nous_events.payload::text leaked forbidden raw content (${rawLeakCount} rows)`);
  }

  return {
    totalEvents: rows.length,
    exec1Counts,
    exec2Counts,
    rawLeakCount,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('failed to allocate free loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

function whichBinary(name: string): string | null {
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  const out = (res.stdout ?? '').trim();
  return res.status === 0 && out ? out : null;
}

function runLocalPg(command: 'start' | 'stop', pgDataDir: string): void {
  const res = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(REPO_ROOT, 'scripts', 'acceptance', 'local-pg.ts'), command],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NOUS_PG_DATA_DIR: pgDataDir },
      timeout: 60_000,
    },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`local-pg.ts ${command} failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
}

async function runXvfbHostSmoke(opts: {
  binaryPath: string;
  localAppData: string;
  serverPort: number;
}): Promise<{ spawnedPid: number; survivingHostPids: number; survivingHarnessPids: number }> {
  if (process.platform !== 'linux') {
    throw new Error(`xvfb-run nous-host smoke requires linux, got ${process.platform}`);
  }
  const xvfbBin = whichBinary('xvfb-run');
  if (!xvfbBin) {
    throw new Error('xvfb-run is missing on PATH (required for A.3 step 4 window reap check)');
  }

  const xvfbHome = mkdtempSync(join(tmpdir(), 'nous-golden-xvfb-home-'));
  const xvfbCwd = mkdtempSync(join(tmpdir(), 'nous-golden-xvfb-cwd-'));
  const beforeHost = nousHostPids(listProcessCommands());
  const beforeHarness = mockHarnessPids(listProcessCommands());

  const child = spawn(xvfbBin, ['-a', opts.binaryPath], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: xvfbHome,
      LOCALAPPDATA: opts.localAppData,
      NOUS_HARNESS: 'cursor-agent',
      NOUS_HARNESS_CWD: xvfbCwd,
    },
  });

  let stderrBuf = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
  });

  try {
    // Wait up to 10s for the owned nous-host process to appear.
    let spawnedPid: number | null = null;
    const appearDeadline = Date.now() + 10_000;
    while (Date.now() < appearDeadline) {
      if (child.exitCode !== null) {
        throw new Error(`xvfb-run nous-host exited early (code=${child.exitCode}): ${stderrBuf.trim()}`);
      }
      const newHosts = leakedPids(beforeHost, nousHostPids(listProcessCommands()));
      if (newHosts.length > 0) {
        spawnedPid = newHosts[0]!;
        break;
      }
      await delay(100);
    }
    if (spawnedPid === null) {
      throw new Error(`nous-host process did not appear under xvfb-run within 10s: ${stderrBuf.trim()}`);
    }

    // Confirm alive briefly while server /api/health remains 200.
    await delay(1_500);
    const health = await fetch(`http://127.0.0.1:${opts.serverPort}/api/health`);
    if (health.status !== 200) {
      throw new Error(`server /api/health returned ${health.status} while nous-host running`);
    }

    // Send SIGTERM directly to nous-host, then ensure xvfb-run group tears down.
    try {
      process.kill(spawnedPid, 'SIGTERM');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }

    const exitDeadline = Date.now() + 10_000;
    while (Date.now() < exitDeadline) {
      const stillAlive = leakedPids(beforeHost, nousHostPids(listProcessCommands()));
      if (stillAlive.length === 0) break;
      await delay(100);
    }

    await stopChildProcessTree(child, { graceMs: 5_000 });
    await delay(250);

    const survivingHost = leakedPids(beforeHost, nousHostPids(listProcessCommands()));
    const survivingHarness = leakedPids(beforeHarness, mockHarnessPids(listProcessCommands()));
    if (survivingHost.length !== 0) {
      throw new Error(`surviving nous-host PIDs after SIGTERM: ${survivingHost.join(', ')}`);
    }
    if (survivingHarness.length !== 0) {
      throw new Error(`surviving harness child PIDs after SIGTERM: ${survivingHarness.join(', ')}`);
    }

    return {
      spawnedPid,
      survivingHostPids: survivingHost.length,
      survivingHarnessPids: survivingHarness.length,
    };
  } finally {
    await stopChildProcessTree(child, { graceMs: 3_000 }).catch(() => undefined);
    rmSync(xvfbHome, { recursive: true, force: true });
    rmSync(xvfbCwd, { recursive: true, force: true });
  }
}

export async function runGoldenPathSmoke(opts: { confirmLiveCursor?: boolean } = {}): Promise<number> {
  const startedAt = Date.now();
  const databaseUrl = ACCEPTANCE_URL_EXAMPLE;
  const detectedPgBin = pgBinDir();
  const pgDataDir = mkdtempSync(join(tmpdir(), 'nous-golden-pg-'));
  const supervisorAppData = mkdtempSync(join(tmpdir(), 'nous-golden-sup-appdata-'));
  const liveAppData = mkdtempSync(join(tmpdir(), 'nous-golden-live-appdata-'));

  const apiToken = randomBytes(32).toString('hex');
  const log = createDesktopLogger({ secrets: [apiToken] });

  let serverHandle: ManagedProcessHandle | null = null;
  let pgStarted = false;

  try {
    // ── A.3 Step 1: Start throwaway PG 17 on 127.0.0.1:55433/nous_acceptance ─
    log.info('pg', `starting throwaway PG 17 via local-pg.ts (${detectedPgBin})`);
    runLocalPg('start', pgDataDir);
    pgStarted = true;

    let pgServerVersion = '';
    {
      const verClient = new Client({ connectionString: databaseUrl });
      await verClient.connect();
      try {
        const res = await verClient.query<{ server_version: string; version_num: string }>(
          "SELECT current_setting('server_version') AS server_version, current_setting('server_version_num') AS version_num",
        );
        pgServerVersion = res.rows[0]?.server_version ?? '';
        const verNum = Number(res.rows[0]?.version_num ?? '0');
        if (!Number.isInteger(verNum) || verNum < 170000) {
          throw new Error(`expected PostgreSQL 17+, got ${pgServerVersion} (${verNum})`);
        }
      } finally {
        await verClient.end();
      }
    }
    log.info('pg', `PG ${pgServerVersion} ready on 127.0.0.1:55433/nous_acceptance`);

    // ── A.3 Step 2: One-command supervisor boot (scripts/nous-desktop.ts --smoke)
    const supervisorPort = await getFreeLoopbackPort();
    log.info('desktop', `running scripts/nous-desktop.ts --smoke against 127.0.0.1:55433 (port ${supervisorPort})`);
    const supEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      NOUS_DATABASE_URL: databaseUrl,
      NOUS_WORKER_DATABASE_URL: databaseUrl,
      LOCALAPPDATA: supervisorAppData,
      NOUS_ROOT: REPO_ROOT,
      NOUS_PROJECT_SLUG: 'nous',
      NOUS_V2_BIND: '127.0.0.1',
      NOUS_V2_PORT: String(supervisorPort),
      NOUS_V2_API_TOKEN: randomBytes(32).toString('hex'),
    };
    const supRes = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(REPO_ROOT, 'scripts', 'nous-desktop.ts'), '--smoke'],
      {
        cwd: REPO_ROOT,
        env: supEnv,
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    if (supRes.error) throw supRes.error;
    if (supRes.status !== 0) {
      throw new Error(
        `nous-desktop.ts --smoke failed (exit ${supRes.status}):\n${(supRes.stderr || supRes.stdout || '').trim().slice(-1200)}`,
      );
    }

    // Verify 49 migrations recorded in US-06 ledger `nous_schema_migrations` + idempotent rerun + slug='nous'.
    const diskMigrations = orderMigrations(
      readdirSync(join(REPO_ROOT, 'architecture', 'db', 'migrations')).filter((f) => f.endsWith('.sql')),
    );
    if (diskMigrations.length !== EXPECTED_MIGRATION_COUNT) {
      throw new Error(`expected ${EXPECTED_MIGRATION_COUNT} migration files on disk, found ${diskMigrations.length}`);
    }
    let migrationLedgerCount = 0;
    {
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        const migRows = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM ${MIGRATIONS_TABLE}`);
        migrationLedgerCount = Number(migRows.rows[0]?.cnt ?? 0);
        if (migrationLedgerCount !== EXPECTED_MIGRATION_COUNT) {
          throw new Error(
            `expected ${EXPECTED_MIGRATION_COUNT} rows in ${MIGRATIONS_TABLE}, got ${migrationLedgerCount}`,
          );
        }
        const schemaCheck = await verifyAppliedSchema(client);
        if (!schemaCheck.ok) {
          throw new Error(`applied-schema verification failed: ${JSON.stringify(schemaCheck)}`);
        }
        const projRows = await client.query<{ slug: string }>(`SELECT slug FROM projects WHERE slug = 'nous'`);
        if (projRows.rows.length !== 1) {
          throw new Error(`expected bootstrapped project slug='nous', got ${projRows.rows.length} rows`);
        }
      } finally {
        await client.end();
      }
    }
    const idempotentCheck = await runDesktopMigrations({ databaseUrl, repoRoot: REPO_ROOT });
    if (idempotentCheck.applied.length !== 0 || idempotentCheck.skipped !== EXPECTED_MIGRATION_COUNT) {
      throw new Error(
        `expected idempotent second migration run (applied=0, skipped=${EXPECTED_MIGRATION_COUNT}), got applied=${idempotentCheck.applied.length}, skipped=${idempotentCheck.skipped}`,
      );
    }
    log.info('migrate', `${MIGRATIONS_TABLE} verified: ${migrationLedgerCount}/49 applied (idempotent rerun=0)`);

    // Start live server.ts for HTTP security checks + Sessions 1..3 + xvfb window smoke.
    const livePort = await getFreeLoopbackPort();
    const serverEnv: NodeJS.ProcessEnv = {
      ...process.env,
      LOCALAPPDATA: liveAppData,
      NOUS_ROOT: REPO_ROOT,
      NOUS_PROJECT_SLUG: 'nous',
      NOUS_DATABASE_URL: databaseUrl,
      DATABASE_URL: databaseUrl,
      NOUS_WORKER_DATABASE_URL: databaseUrl,
      NOUS_V2_BIND: '127.0.0.1',
      NOUS_V2_PORT: String(livePort),
      NOUS_V2_API_TOKEN: apiToken,
      NOUS_POST_TURN_PROJECTION_DEBOUNCE_MS: '50',
    };
    delete serverEnv.NOUS_ACCEPTANCE_DATABASE_URL;

    serverHandle = spawnManagedProcess({
      name: 'server',
      command: process.execPath,
      args: ['--import', 'tsx', join(REPO_ROOT, 'architecture', 'src', 'server.ts')],
      cwd: REPO_ROOT,
      env: serverEnv,
      log,
      graceMs: 5_000,
    });
    await waitForHttpHealth({
      url: `http://127.0.0.1:${livePort}/api/health`,
      expectJsonStatusOk: true,
      timeoutMs: 30_000,
    });

    // Verify GET /api/health = 200, unauthenticated GET /api/project = 401, host-endpoint.json mode 0600.
    const healthRes = await fetch(`http://127.0.0.1:${livePort}/api/health`);
    if (healthRes.status !== 200) {
      throw new Error(`GET /api/health expected 200, got ${healthRes.status}`);
    }
    const unauthProjRes = await fetch(`http://127.0.0.1:${livePort}/api/project`);
    if (unauthProjRes.status !== 401) {
      throw new Error(`unauthenticated GET /api/project expected 401, got ${unauthProjRes.status}`);
    }
    const endpointFile = handoffPath(liveAppData);
    const handoffMode = verifyHandoffFileMode0600(endpointFile);
    const handoff = readHostEndpointHandoff(liveAppData);
    if (!handoff || handoff.port !== livePort || handoff.bind !== '127.0.0.1') {
      throw new Error(`host-endpoint.json invalid or mismatched port (expected ${livePort})`);
    }
    log.info(
      'server',
      `verified /api/health=200, unauth /api/project=401, host-endpoint.json mode=0${handoffMode.toString(8)}`,
    );

    // ── Build-order invariant: ensure fresh dist/ BEFORE Cargo compile ───────
    const distBefore = checkDistFreshness(REPO_ROOT);
    const distBuild = await ensureDistBuild({
      repoRoot: REPO_ROOT,
      dev: false,
      smoke: false,
      env: process.env,
      log,
    });
    log.info('build', `dist/ freshness=${distBefore.state} -> action=${distBuild.action}`);

    // ── A.3 Steps 3, 4(A), 5, 6: Rust desktop_acp_e2e live-server proof ──────
    log.info('host', 'running cargo test --test desktop_acp_e2e golden_path_live_server_e2e (MOCK-ACP)');
    const cargoEnv: NodeJS.ProcessEnv = {
      ...process.env,
      LOCALAPPDATA: liveAppData,
    };
    delete cargoEnv.TAURI_CONFIG;
    const cargoRes = spawnSync(
      'cargo',
      [
        'test',
        '--manifest-path', 'src-tauri/Cargo.toml',
        '--test', 'desktop_acp_e2e',
        '--',
        '--ignored',
        '--exact',
        'golden_path_live_server_e2e',
        '--nocapture',
      ],
      {
        cwd: REPO_ROOT,
        env: cargoEnv,
        encoding: 'utf8',
        timeout: 300_000,
      },
    );
    const cargoOutput = `${cargoRes.stdout ?? ''}\n${cargoRes.stderr ?? ''}`;
    if (cargoRes.error) throw cargoRes.error;
    if (cargoRes.status !== 0) {
      throw new Error(`desktop_acp_e2e failed (exit ${cargoRes.status}):\n${redactCargoTail(cargoOutput, 2400)}`);
    }
    const metrics = parseGoldenRustMetrics(cargoOutput);
    if (!metrics) {
      throw new Error(`desktop_acp_e2e did not emit ${GOLDEN_METRICS_PREFIX} payload:\n${redactCargoTail(cargoOutput, 1600)}`);
    }
    if (!metrics.k5AttachedSession1 || !metrics.k5AttachedSession3) {
      throw new Error(`expected k5Attached=true in Session 1 & Session 3: ${JSON.stringify(metrics)}`);
    }
    if (metrics.handoffBytes <= 0 || metrics.handoffBytes > 2048) {
      throw new Error(`continuity handoff bytes out of bounds (1..=2048): ${metrics.handoffBytes}`);
    }

    // Audit PG 17 nous_events + lifecycle_events directly.
    let eventAudit: ReturnType<typeof auditGoldenNousEvents>;
    let aliasViewCount = 0;
    {
      const pgClient = new Client({ connectionString: databaseUrl });
      await pgClient.connect();
      try {
        const rows = await pgClient.query<NousEventAuditRow>(
          `SELECT event_type, subject_id, payload, payload::text AS payload_text
             FROM nous_events
            ORDER BY id ASC`,
        );
        eventAudit = auditGoldenNousEvents(rows.rows, metrics);
        const viewRes = await pgClient.query<{ cnt: number }>('SELECT count(*)::int AS cnt FROM lifecycle_events');
        aliasViewCount = Number(viewRes.rows[0]?.cnt ?? 0);
        if (aliasViewCount !== eventAudit.totalEvents) {
          throw new Error(
            `lifecycle_events view count (${aliasViewCount}) != nous_events count (${eventAudit.totalEvents})`,
          );
        }
      } finally {
        await pgClient.end();
      }
    }

    // Verify /api/lifecycle/recent-work reflects both exec1 and exec2 automatically.
    let recentWorkReady = false;
    const rwDeadline = Date.now() + 10_000;
    while (Date.now() < rwDeadline) {
      const rwRes = await fetch(
        `http://127.0.0.1:${livePort}/api/lifecycle/recent-work?projectSlug=nous&limit=50`,
        {
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'x-nous-session': metrics.sessionToken2,
          },
        },
      );
      if (rwRes.status === 200) {
        const body = await rwRes.json() as { state?: string; entries?: Array<{ executionId?: string | null }> };
        const ids = new Set((body.entries ?? []).map((entry) => entry.executionId));
        if (body.state === 'ready' && ids.has(metrics.exec1) && ids.has(metrics.exec2)) {
          recentWorkReady = true;
          break;
        }
      }
      await delay(150);
    }
    if (!recentWorkReady) {
      throw new Error('/api/lifecycle/recent-work did not reflect exec1 and exec2 automatically');
    }

    // ── A.3 Step 4(B): xvfb-run nous-host launch & SIGTERM reap check ────────
    const hostBuildEnv: NodeJS.ProcessEnv = { ...process.env };
    delete hostBuildEnv.TAURI_CONFIG;
    const hostBin = await ensureHostBinary({
      repoRoot: REPO_ROOT,
      dev: false,
      release: false,
      distRebuilt: distBuild.rebuilt,
      env: hostBuildEnv,
      log,
    });
    log.info('host', `running xvfb-run nous-host SIGTERM reap check (${hostBin.binaryPath})`);
    const xvfbResult = await runXvfbHostSmoke({
      binaryPath: hostBin.binaryPath,
      localAppData: liveAppData,
      serverPort: livePort,
    });

    // Optional explicit live cursor opt-in (NEVER invoked in automated default runs).
    let liveCursorOptIn: 'skipped_default_mock' | 'passed' = 'skipped_default_mock';
    if (opts.confirmLiveCursor) {
      log.info('host', 'opt-in --confirm-live-cursor requested: running cursor-acp-real-turn-smoke.ts');
      const liveRes = spawnSync(
        process.execPath,
        ['--import', 'tsx', join(REPO_ROOT, 'scripts', 'acceptance', 'cursor-acp-real-turn-smoke.ts'), '--confirm-real-cursor-turn'],
        { cwd: REPO_ROOT, env: process.env, encoding: 'utf8', timeout: 240_000 },
      );
      if (liveRes.status !== 0) {
        throw new Error(`opt-in live cursor smoke failed (exit ${liveRes.status})`);
      }
      liveCursorOptIn = 'passed';
    }

    // ── A.3 Step 7(A): Playwright Dark & Light browser check on built dist/ ──
    const browserExecutable = resolveBrowserExecutable();
    log.info('desktop', `running Dark & Light Playwright suite via ${browserExecutable}`);
    const browserRes = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--test', join(REPO_ROOT, 'src', 'lib', 'acp-desk.browser.test.ts')],
      {
        cwd: REPO_ROOT,
        env: process.env,
        encoding: 'utf8',
        timeout: 180_000,
      },
    );
    const browserOut = `${browserRes.stdout ?? ''}\n${browserRes.stderr ?? ''}`;
    if (browserRes.error) throw browserRes.error;
    const browserSummary = parseNodeTestSummary(browserOut);
    if (
      browserRes.status !== 0
      || !browserSummary
      || browserSummary.fail !== 0
      || browserSummary.skipped !== 0
      || browserSummary.pass === 0
    ) {
      throw new Error(
        `Playwright browser suite failed (exit=${browserRes.status}, summary=${JSON.stringify(browserSummary)}):\n${browserOut.slice(-1600)}`,
      );
    }

    // ── Teardown live server & throwaway PG 17 cluster ───────────────────────
    await serverHandle.stop();
    serverHandle = null;

    runLocalPg('stop', pgDataDir);
    pgStarted = false;
    if (existsSync(pgDataDir)) {
      throw new Error(`local-pg.ts stop did not destroy throwaway PG data dir: ${pgDataDir}`);
    }

    const summary = {
      status: 'golden_path_smoke_passed',
      durationMs: Date.now() - startedAt,
      oq7Gate: 'held_pending_owner_waiver_or_live_grok_smoke',
      wp05Status: 'acceptance_held_mock_proven_only',
      pg17: {
        binDir: detectedPgBin,
        serverVersion: pgServerVersion,
        target: '127.0.0.1:55433/nous_acceptance',
        migrationLedger: MIGRATIONS_TABLE,
        migrationsApplied: migrationLedgerCount,
        idempotentRerunApplied: idempotentCheck.applied.length,
        throwawayDirDestroyed: !existsSync(pgDataDir),
      },
      supervisor: {
        smokeExitCode: supRes.status,
        healthStatus: healthRes.status,
        unauthProjectStatus: unauthProjRes.status,
        handoffMode: `0${handoffMode.toString(8)}`,
      },
      sessions: {
        mode: opts.confirmLiveCursor ? 'mock_plus_opt_in_live_cursor' : 'mock_acp_zero_live_agy_grok',
        liveCursorOptIn,
        exec1: metrics.exec1,
        exec2: metrics.exec2,
        baseSha: metrics.baseSha,
        headSha: metrics.headSha,
        k5AttachedSession1: metrics.k5AttachedSession1,
        k5AttachedSession3: metrics.k5AttachedSession3,
        continuityHandoffBytes: metrics.handoffBytes,
        recentWorkAutoReflected: recentWorkReady,
        eventsAudit: {
          ...eventAudit,
          lifecycleEventsAliasCount: aliasViewCount,
        },
      },
      xvfbWindowReap: xvfbResult,
      browser: {
        executable: browserExecutable,
        themes: ['dark', 'light'],
        ...browserSummary,
      },
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  } finally {
    if (serverHandle) {
      await serverHandle.stop().catch(() => undefined);
    }
    if (pgStarted) {
      try {
        runLocalPg('stop', pgDataDir);
      } catch {
        // Best-effort cleanup in finally.
      }
    }
    rmSync(pgDataDir, { recursive: true, force: true });
    rmSync(supervisorAppData, { recursive: true, force: true });
    rmSync(liveAppData, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const parsed = parseGoldenPathArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`golden-path-usability-smoke: ${parsed.error}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(
      'Usage: tsx scripts/acceptance/golden-path-usability-smoke.ts [--confirm-live-cursor]\n',
    );
    process.exitCode = 0;
    return;
  }
  try {
    process.exitCode = await runGoldenPathSmoke({ confirmLiveCursor: parsed.confirmLiveCursor });
  } catch (err) {
    process.stderr.write(
      `golden-path-usability-smoke FAILED: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
