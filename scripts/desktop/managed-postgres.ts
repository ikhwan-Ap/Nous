// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Managed local PostgreSQL 17 lifecycle and configuration for the Nous desktop supervisor.
 *
 * Extracted from scripts/nous-desktop.ts (PR-M1).
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { childStdio, pgBinDir } from '../acceptance/local-pg.js';
import type { DesktopLogger } from './logger.js';

const { Client } = pg;

export const DEFAULT_DESKTOP_PG_PORT = 54329;
export const DEFAULT_DESKTOP_PG_USER = 'nous';
export const DEFAULT_DESKTOP_PG_DB = 'nous';

// ── Managed local PostgreSQL 17 ─────────────────────────────────────────

export type DatabaseConfig =
  | {
    managed: false;
    databaseUrl: string;
    source: 'DATABASE_URL' | 'NOUS_DATABASE_URL';
  }
  | {
    managed: true;
    databaseUrl: string;
    host: '127.0.0.1';
    port: number;
    user: string;
    database: string;
    dataDir: string;
  };

export function resolveDesktopPgDataDir(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = env.NOUS_PG_DATA?.trim();
  if (explicit) return resolve(explicit);
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return join(resolve(xdg), 'nous', 'pg');
  if (platform === 'win32' && env.LOCALAPPDATA?.trim()) {
    return join(resolve(env.LOCALAPPDATA.trim()), 'nous', 'pg');
  }
  return join(home, '.local', 'share', 'nous', 'pg');
}

export function resolveDesktopPgPort(env: Readonly<NodeJS.ProcessEnv> = process.env): number {
  const raw = env.NOUS_PG_PORT?.trim();
  if (!raw) return DEFAULT_DESKTOP_PG_PORT;
  if (!/^\d{1,5}$/.test(raw)) {
    throw new Error(`NOUS_PG_PORT must be a TCP port between 1 and 65535 (got ${JSON.stringify(raw)})`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`NOUS_PG_PORT must be a TCP port between 1 and 65535 (got ${port})`);
  }
  return port;
}

export function resolveDatabaseConfig(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  opts: { homeDir?: string; platform?: NodeJS.Platform } = {},
): DatabaseConfig {
  const externalDatabaseUrl = env.DATABASE_URL?.trim();
  if (externalDatabaseUrl) {
    return { managed: false, databaseUrl: externalDatabaseUrl, source: 'DATABASE_URL' };
  }
  const externalNousUrl = env.NOUS_DATABASE_URL?.trim();
  if (externalNousUrl) {
    return { managed: false, databaseUrl: externalNousUrl, source: 'NOUS_DATABASE_URL' };
  }
  const port = resolveDesktopPgPort(env);
  const dataDir = resolveDesktopPgDataDir(env, opts.homeDir ?? homedir(), opts.platform ?? process.platform);
  const user = DEFAULT_DESKTOP_PG_USER;
  const database = DEFAULT_DESKTOP_PG_DB;
  return {
    managed: true,
    host: '127.0.0.1',
    port,
    user,
    database,
    dataDir,
    databaseUrl: `postgresql://${user}@127.0.0.1:${port}/${database}`,
  };
}

/** POSIX single quotes for pg_ctl `-o`, which delegates to `/bin/sh -c`. */
function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function renderManagedPgHba(platform: NodeJS.Platform = process.platform): string {
  const lines = [
    '# Managed by Nous desktop supervisor — loopback only, no remote trust auth.',
    ...(platform === 'win32'
      ? []
      : [`local   all             ${DEFAULT_DESKTOP_PG_USER}                                    trust`]),
    `host    all             ${DEFAULT_DESKTOP_PG_USER}            127.0.0.1/32            trust`,
    'host    all             all             0.0.0.0/0               reject',
    'host    all             all             ::/0                    reject',
    '',
  ];
  return lines.join('\n');
}

export function buildManagedPgCtlOptions(opts: {
  port: number;
  socketDir: string;
  platform?: NodeJS.Platform;
}): string {
  const platform = opts.platform ?? process.platform;
  const tcp = `-p ${opts.port} -c listen_addresses=127.0.0.1`;
  if (platform === 'win32') return tcp;
  return `${tcp} -c unix_socket_directories=${shellSingleQuote(opts.socketDir)}`;
}

export function readPostmasterPid(dataDir: string): { pid: number; port: number | null } | null {
  const pidPath = join(dataDir, 'postmaster.pid');
  if (!existsSync(pidPath)) return null;
  try {
    const lines = readFileSync(pidPath, 'utf8').split(/\r?\n/);
    const pid = Number(lines[0]?.trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    const rawPort = Number(lines[3]?.trim());
    const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : null;
    return { pid, port };
  } catch {
    return null;
  }
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type ManagedPostgresHandle = {
  databaseUrl: string;
  dataDir: string;
  port: number;
  pid: number | null;
  owned: boolean;
  isAlive: () => boolean;
  stop: () => Promise<void>;
};

export async function stopOwnedPostgres(opts: {
  dataDir: string;
  pgPid: number | null;
  platform?: NodeJS.Platform;
  log?: DesktopLogger;
  isRunning: () => boolean;
  runPgCtl: (args: string[]) => { status: number | null };
  isPidAliveFn?: (pid: number) => boolean;
  killPid?: (pid: number, signal: NodeJS.Signals) => void;
  fastTimeoutSec?: number;
  immediateTimeoutSec?: number;
  reapWaitMs?: number;
}): Promise<void> {
  const platform = opts.platform ?? process.platform;
  const checkAlive = opts.isPidAliveFn ?? isPidAlive;
  const sendKill = opts.killPid ?? ((pid, sig) => { process.kill(pid, sig); });
  const fastTimeoutSec = opts.fastTimeoutSec ?? 10;
  const immediateTimeoutSec = opts.immediateTimeoutSec ?? 5;
  const reapWaitMs = opts.reapWaitMs ?? 2_000;

  const stillAlive = () => {
    if (opts.pgPid !== null && platform !== 'win32') return checkAlive(opts.pgPid);
    return opts.isRunning();
  };

  if (opts.isRunning() || stillAlive()) {
    opts.log?.info('pg', `stopping managed PostgreSQL (pg_ctl stop -m fast -t ${fastTimeoutSec})`);
    opts.runPgCtl(['-D', opts.dataDir, '-m', 'fast', '-t', String(fastTimeoutSec), '-w', 'stop']);
  }

  if (stillAlive()) {
    opts.log?.error(
      'pg',
      `fast stop did not terminate postmaster; escalating to pg_ctl stop -m immediate -t ${immediateTimeoutSec}`,
    );
    opts.runPgCtl(['-D', opts.dataDir, '-m', 'immediate', '-t', String(immediateTimeoutSec), '-w', 'stop']);
  }

  if (opts.pgPid !== null && checkAlive(opts.pgPid)) {
    opts.log?.error('pg', `immediate stop did not terminate owned postmaster pid ${opts.pgPid}; sending SIGKILL`);
    try {
      sendKill(opts.pgPid, 'SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
    const deadline = Date.now() + reapWaitMs;
    while (checkAlive(opts.pgPid) && Date.now() < deadline) {
      await delay(50);
    }
  }
}

export const DEFAULT_PG_SHUTDOWN_WAIT_MS = 5_000;

export function isPostgresShuttingDownError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown; errors?: unknown; cause?: unknown };
  if (e.code === 'ECONNREFUSED') return true;
  const msg = typeof e.message === 'string' ? e.message : '';
  if (e.code === '57P03') return !/starting up/i.test(msg);
  if (/the database system is shutting down/i.test(msg)) return true;
  if (Array.isArray(e.errors) && e.errors.some((inner) => isPostgresShuttingDownError(inner))) {
    return true;
  }
  return e.cause !== undefined && e.cause !== err && isPostgresShuttingDownError(e.cause);
}

/**
 * Probes an apparently-running managed cluster; if an immediate restart races a
 * shutting-down postmaster (ECONNREFUSED or SQLSTATE 57P03), waits up to 5 s
 * for it to exit so the caller can start an owned cluster instead of aborting.
 */
export async function waitForShuttingDownPostgres(opts: {
  ensureDatabaseExists: () => Promise<void>;
  isRunning: () => boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: DesktopLogger;
}): Promise<'reused' | 'exited'> {
  try {
    await opts.ensureDatabaseExists();
    return 'reused';
  } catch (err) {
    if (!isPostgresShuttingDownError(err)) throw err;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_PG_SHUTDOWN_WAIT_MS;
    const pollIntervalMs = opts.pollIntervalMs ?? 100;
    const sleep = opts.sleep ?? delay;
    const now = opts.now ?? Date.now;
    opts.log?.info(
      'pg',
      `postmaster is shutting down; waiting up to ${timeoutMs}ms for exit before starting owned PostgreSQL`,
    );
    const deadline = now() + timeoutMs;
    while (opts.isRunning()) {
      const remaining = deadline - now();
      if (remaining <= 0) throw err;
      await sleep(Math.min(pollIntervalMs, remaining));
    }
    return 'exited';
  }
}

export async function startManagedPostgres(opts: {
  dataDir: string;
  port: number;
  user?: string;
  database?: string;
  pgBinOverride?: string;
  platform?: NodeJS.Platform;
  log?: DesktopLogger;
}): Promise<ManagedPostgresHandle> {
  const platform = opts.platform ?? process.platform;
  const exe = platform === 'win32' ? '.exe' : '';
  const binDir = pgBinDir({ platform, override: opts.pgBinOverride });
  const user = opts.user ?? DEFAULT_DESKTOP_PG_USER;
  const database = opts.database ?? DEFAULT_DESKTOP_PG_DB;
  const dataDir = resolve(opts.dataDir);
  const databaseUrl = `postgresql://${user}@127.0.0.1:${opts.port}/${database}`;

  const runPgBin = (bin: string, args: string[], allowFail = false) => {
    const result = spawnSync(join(binDir, `${bin}${exe}`), args, {
      encoding: 'utf8',
      stdio: childStdio(bin, args),
    });
    if (result.error) throw result.error;
    if (result.status !== 0 && !allowFail) {
      const detail = `${result.stderr || result.stdout || ''}`.trim();
      throw new Error(`${bin} failed (exit ${result.status})${detail ? `: ${detail}` : ''}`);
    }
    return result;
  };

  const isRunning = () => {
    if (!existsSync(join(dataDir, 'PG_VERSION'))) return false;
    const status = spawnSync(join(binDir, `pg_ctl${exe}`), ['-D', dataDir, 'status'], { encoding: 'utf8' });
    return status.status === 0;
  };

  const ensureDatabaseExists = async () => {
    const adminClient = new Client({
      connectionString: `postgresql://${user}@127.0.0.1:${opts.port}/postgres`,
    });
    await adminClient.connect();
    try {
      const existing = await adminClient.query(
        'SELECT 1 FROM pg_database WHERE datname = $1',
        [database],
      );
      if (existing.rows.length === 0) {
        opts.log?.info('pg', `creating database '${database}'`);
        runPgBin('createdb', ['-h', '127.0.0.1', '-p', String(opts.port), '-U', user, database]);
      }
    } finally {
      await adminClient.end().catch(() => undefined);
    }
  };

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') {
    try { chmodSync(dataDir, 0o700); } catch { /* ignore on filesystems without chmod */ }
  }

  let tempSocketDir: string | null = null;
  let owned = false;

  if (isRunning()) {
    const runningInfo = readPostmasterPid(dataDir);
    if (runningInfo?.port && runningInfo.port !== opts.port) {
      throw new Error(
        `managed PostgreSQL in ${dataDir} is already running on port ${runningInfo.port}, not ${opts.port}`,
      );
    }
    opts.log?.info('pg', `reusing already-running cluster at ${dataDir} on 127.0.0.1:${opts.port}`);
    const clusterState = await waitForShuttingDownPostgres({
      ensureDatabaseExists,
      isRunning,
      log: opts.log,
    });
    if (clusterState === 'reused') {
      return {
        databaseUrl,
        dataDir,
        port: opts.port,
        pid: runningInfo?.pid ?? null,
        owned: false,
        isAlive: () => (runningInfo?.pid ? isPidAlive(runningInfo.pid) : isRunning()),
        stop: async () => {
          opts.log?.info('pg', 'leaving pre-existing cluster running');
        },
      };
    }
  }

  if (!existsSync(join(dataDir, 'PG_VERSION'))) {
    opts.log?.info('pg', `initializing fresh PostgreSQL cluster in ${dataDir}`);
    runPgBin('initdb', ['-D', dataDir, '-U', user, '-A', 'trust', '-E', 'UTF8']);
  }
  // Enforce hardened loopback-only pg_hba.conf on every owned start to close
  // any drift or post-initdb crash window.
  const hbaPath = join(dataDir, 'pg_hba.conf');
  writeFileSync(hbaPath, renderManagedPgHba(platform), { encoding: 'utf8', mode: 0o600 });
  if (platform !== 'win32') {
    try { chmodSync(hbaPath, 0o600); } catch { /* ignore on filesystems without chmod */ }
  }

  let socketDir = dataDir;
  if (platform !== 'win32' && Buffer.byteLength(join(dataDir, `.s.PGSQL.${opts.port}`)) >= 100) {
    tempSocketDir = mkdtempSync(join(tmpdir(), 'nous-pgsock-'));
    chmodSync(tempSocketDir, 0o700);
    socketDir = tempSocketDir;
  }

  const serverOpts = buildManagedPgCtlOptions({ port: opts.port, socketDir, platform });
  opts.log?.info('pg', `starting managed PostgreSQL on 127.0.0.1:${opts.port} (${dataDir})`);
  try {
    runPgBin('pg_ctl', [
      '-D', dataDir,
      '-l', join(dataDir, 'server.log'),
      '-o', serverOpts,
      '-w', 'start',
    ]);
    owned = true;
    await ensureDatabaseExists();
  } catch (err) {
    if (owned) {
      const startedPid = readPostmasterPid(dataDir)?.pid ?? null;
      await stopOwnedPostgres({
        dataDir,
        pgPid: startedPid,
        platform,
        log: opts.log,
        isRunning,
        runPgCtl: (args) => runPgBin('pg_ctl', args, true),
      }).catch(() => undefined);
    }
    if (tempSocketDir) rmSync(tempSocketDir, { recursive: true, force: true });
    throw err;
  }

  const postmaster = readPostmasterPid(dataDir);
  const pgPid = postmaster?.pid ?? null;
  let stopped = false;

  return {
    databaseUrl,
    dataDir,
    port: opts.port,
    pid: pgPid,
    owned: true,
    isAlive: () => {
      if (stopped) return false;
      if (pgPid !== null && platform !== 'win32') return isPidAlive(pgPid);
      return isRunning();
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      try {
        await stopOwnedPostgres({
          dataDir,
          pgPid,
          platform,
          log: opts.log,
          isRunning,
          runPgCtl: (args) => runPgBin('pg_ctl', args, true),
        });
      } finally {
        if (tempSocketDir) {
          rmSync(tempSocketDir, { recursive: true, force: true });
        }
      }
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}
