#!/usr/bin/env tsx
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * nous-desktop.ts — One-command supervisor for the Nous desktop stack (US-06).
 *
 * Orchestrates:
 *   1. Managed local PostgreSQL 17 on 127.0.0.1 (or external DATABASE_URL)
 *   2. Idempotent migration runner for architecture/db/migrations (nous_schema_migrations)
 *   3. Project bootstrap (reusing scripts/project-bootstrap.ts + durable registration)
 *   4. Frontend dist/ build check (build if absent/stale in desktop; skip in desktop:dev)
 *   5. Backend server (architecture/src/server.ts) + /api/health readiness wait
 *      (with debounced, non-concurrent post-turn projection wired in server.ts)
 *   6. Vite dev server in desktop:dev mode
 *   7. Cargo-built Tauri desktop host (nous-host; built if missing)
 *
 * On exit or SIGINT/SIGTERM, tears down in strict reverse order:
 *   host -> (vite) -> server -> PG (pg_ctl stop -m fast)
 * leaving zero orphan child PIDs. Unexpected death of any runtime tears down
 * the rest cleanly and exits non-zero.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { childStdio, pgBinDir } from './acceptance/local-pg.js';
import { verifyAppliedSchema, type AppliedSchemaResult } from './acceptance/applied-schema.js';
import { orderMigrations } from './acceptance/run-acceptance.js';
import { NODE_REQUIREMENT, supportsNode } from './local-doctor.js';
import { isValidProjectSlug, resolveProjectSlug } from './project-bootstrap.js';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  type BuildFreshness,
} from '../src/lib/build-freshness.js';
import { DEFAULTS } from '../architecture/src/lib/core/runtime-config.js';
import { NOUS_EVENTS_SCHEMA_SQL } from '../architecture/src/lib/events/index.js';
import { ensureProject } from '../architecture/src/lib/persistence/project-ensure.js';
import { redactSecrets } from '../architecture/src/lib/security/redaction.js';

const { Client } = pg;

export const DEFAULT_DESKTOP_PG_PORT = 54329;
export const DEFAULT_DESKTOP_PG_USER = 'nous';
export const DEFAULT_DESKTOP_PG_DB = 'nous';
export const MIGRATIONS_TABLE = 'nous_schema_migrations';
export const VITE_DEV_PORT = 4501;

const ROOT_BUILD_INPUTS = ['index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js'] as const;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_LOCK_KEY = 'nous:desktop-migrations:v1';

export type RuntimeTag = 'desktop' | 'pg' | 'migrate' | 'bootstrap' | 'build' | 'server' | 'vite' | 'host';

export type ParsedDesktopArgs =
  | {
    ok: true;
    dev: boolean;
    smoke: boolean;
    release: boolean;
    help: boolean;
    projectArg?: string;
  }
  | { ok: false; error: string };

export function parseDesktopArgs(args: readonly string[]): ParsedDesktopArgs {
  let dev = false;
  let smoke = false;
  let release = false;
  let help = false;
  let projectArg: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--dev') {
      dev = true;
    } else if (arg === '--smoke') {
      smoke = true;
    } else if (arg === '--release') {
      release = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--project') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        return { ok: false, error: '--project requires a valid project slug' };
      }
      projectArg = next.trim();
      i += 1;
    } else {
      return { ok: false, error: `unknown argument: ${arg}` };
    }
  }

  return { ok: true, dev, smoke, release, help, ...(projectArg !== undefined ? { projectArg } : {}) };
}

export function desktopUsage(): string {
  return [
    'Usage: npm run desktop [-- --project <slug> --release]',
    '       npm run desktop:dev [-- --project <slug>]',
    '       npm run desktop:smoke [-- --project <slug>]',
    '',
    'Environment:',
    '  DATABASE_URL        External PostgreSQL URL (skips managed local PG)',
    '  NOUS_PG_BIN         Override PostgreSQL bin directory (initdb, pg_ctl, createdb, postgres)',
    '  NOUS_PG_DATA        Override managed PG data directory (default: ~/.local/share/nous/pg)',
    `  NOUS_PG_PORT        Override managed PG loopback port (default: ${DEFAULT_DESKTOP_PG_PORT})`,
    '  NOUS_PROJECT_SLUG   Active project slug (default: nous)',
    '  NOUS_V2_PORT        Backend server port (default: 4500)',
    '  NOUS_V2_API_TOKEN   Optional >=32 char API token (ephemeral random token generated if unset)',
    '  CARGO_TARGET_DIR    Optional Cargo target directory for nous-host',
    '  NOUS_HOST_BIN       Optional explicit path to a prebuilt nous-host binary',
    '',
  ].join('\n');
}

// ── Secret-safe logging & URL redaction ─────────────────────────────────

const REDACT_PLACEHOLDER = '__NOUS_REDACTED__';
const QUERY_SECRET_KEYS = new Set(['password', 'sslpassword']);
const QUERY_SECRET_RE = /([?&](?:ssl)?password=)[^&#\s]+/gi;

export function redactDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    if (parsed.password) {
      parsed.password = REDACT_PLACEHOLDER;
      mutated = true;
    }
    for (const key of [...new Set(parsed.searchParams.keys())]) {
      if (QUERY_SECRET_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, REDACT_PLACEHOLDER);
        mutated = true;
      }
    }
    const rendered = parsed.toString();
    return mutated ? rendered.split(REDACT_PLACEHOLDER).join('[REDACTED]') : rendered;
  } catch {
    return rawUrl
      .replace(
        /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/@\s:]+:)[^/@\s]+(@)/gi,
        '$1[REDACTED]$2',
      )
      .replace(QUERY_SECRET_RE, '$1[REDACTED]');
  }
}

export function extractSecretValues(
  env: Readonly<NodeJS.ProcessEnv>,
  extras: readonly string[] = [],
): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed.length >= 4) found.add(trimmed);
  };
  const addUrlPassword = (rawUrl: string | undefined) => {
    if (!rawUrl) return;
    const trimmedUrl = rawUrl.trim();
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.password) {
        add(parsed.password);
        try {
          add(decodeURIComponent(parsed.password));
        } catch {
          // Malformed percent-encoding; raw form is already added.
        }
      }
      for (const [key, value] of parsed.searchParams.entries()) {
        if (QUERY_SECRET_KEYS.has(key.toLowerCase())) {
          add(value);
        }
      }
      for (const match of parsed.search.matchAll(/[?&](?:ssl)?password=([^&#\s]+)/gi)) {
        if (match[1]) add(match[1]);
      }
    } catch {
      const match = /:\/\/[^/@\s:]+:([^/@\s]+)@/.exec(trimmedUrl);
      if (match?.[1]) add(match[1]);
      for (const qm of trimmedUrl.matchAll(/[?&](?:ssl)?password=([^&#\s]+)/gi)) {
        if (qm[1]) {
          add(qm[1]);
          try { add(decodeURIComponent(qm[1])); } catch { /* ignore */ }
        }
      }
    }
  };

  addUrlPassword(env.DATABASE_URL);
  addUrlPassword(env.NOUS_DATABASE_URL);
  addUrlPassword(env.NOUS_WORKER_DATABASE_URL);
  addUrlPassword(env.NOUS_HOOK_DATABASE_URL);
  add(env.NOUS_V2_API_TOKEN);
  add(env.N8N_API_KEY);
  for (const extra of extras) add(extra);

  return [...found].sort((a, b) => b.length - a.length);
}

export function sanitizeLogLine(line: string, knownSecrets: readonly string[] = []): string {
  let out = line;
  for (const secret of knownSecrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out
    .replace(
      /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/@\s:]+:)[^/@\s]+(@)/gi,
      '$1[REDACTED]$2',
    )
    .replace(QUERY_SECRET_RE, '$1[REDACTED]');
  return redactSecrets(out).redacted;
}

export type DesktopLogger = {
  info: (tag: RuntimeTag, message: string) => void;
  error: (tag: RuntimeTag, message: string) => void;
  pipeStream: (tag: RuntimeTag, stream: NodeJS.ReadableStream | null | undefined, isError?: boolean) => void;
  addSecret: (secret: string) => void;
};

export function createDesktopLogger(opts: {
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  secrets?: readonly string[];
} = {}): DesktopLogger {
  const writeOut = opts.writeOut ?? ((text: string) => { process.stdout.write(text); });
  const writeErr = opts.writeErr ?? ((text: string) => { process.stderr.write(text); });
  const secretSet = new Set<string>((opts.secrets ?? []).filter((s) => s.length >= 4));
  let sortedSecrets = [...secretSet].sort((a, b) => b.length - a.length);

  const emit = (target: (text: string) => void, tag: RuntimeTag, message: string) => {
    const lines = message.split(/\r?\n/);
    for (const raw of lines) {
      if (raw.length === 0 && lines.length > 1) continue;
      target(`[${tag}] ${sanitizeLogLine(raw, sortedSecrets)}\n`);
    }
  };

  return {
    addSecret(secret: string) {
      const trimmed = secret.trim();
      if (trimmed.length < 4 || secretSet.has(trimmed)) return;
      secretSet.add(trimmed);
      sortedSecrets = [...secretSet].sort((a, b) => b.length - a.length);
    },
    info(tag, message) {
      emit(writeOut, tag, message);
    },
    error(tag, message) {
      emit(writeErr, tag, message);
    },
    pipeStream(tag, stream, isError = false) {
      if (!stream) return;
      const writer = isError ? writeErr : writeOut;
      let remainder = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        remainder += chunk;
        const parts = remainder.split('\n');
        remainder = parts.pop() ?? '';
        for (const part of parts) {
          const line = part.replace(/\r$/, '');
          if (line.length > 0) emit(writer, tag, line);
        }
      });
      stream.on('end', () => {
        const line = remainder.replace(/\r$/, '');
        remainder = '';
        if (line.length > 0) emit(writer, tag, line);
      });
    },
  };
}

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

// ── Idempotent Migration Runner ─────────────────────────────────────────

export type MigrationQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type DesktopMigrationsResult = {
  total: number;
  applied: string[];
  skipped: number;
  files: string[];
  schema: AppliedSchemaResult;
};

export function planPendingMigrations(
  orderedFiles: readonly string[],
  appliedFilenames: ReadonlySet<string>,
): string[] {
  return orderedFiles.filter((file) => !appliedFilenames.has(file));
}

export async function runDesktopMigrations(opts: {
  databaseUrl: string;
  repoRoot?: string;
  migrationsDir?: string;
  baseSchemaSqlPath?: string;
  client?: MigrationQueryClient;
  log?: DesktopLogger;
}): Promise<DesktopMigrationsResult> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const migrationsDir = opts.migrationsDir ?? join(repoRoot, 'architecture', 'db', 'migrations');
  const baseSchemaSqlPath = opts.baseSchemaSqlPath ?? join(repoRoot, 'architecture', 'db', 'schema.sql');

  if (!existsSync(migrationsDir)) {
    throw new Error(`migrations directory not found: ${migrationsDir}`);
  }
  const orderedFiles = orderMigrations(
    readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')),
  );
  if (orderedFiles.length === 0) {
    throw new Error(`no .sql migration files found in ${migrationsDir}`);
  }

  let ownClient: pg.Client | null = null;
  let client: MigrationQueryClient;
  if (opts.client) {
    client = opts.client;
  } else {
    ownClient = new Client({ connectionString: opts.databaseUrl });
    await ownClient.connect();
    client = ownClient;
  }

  let lockHeld = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATIONS_LOCK_KEY]);
    lockHeld = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
        filename TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const appliedRows = await client.query(
      `SELECT filename, sha256 FROM ${MIGRATIONS_TABLE} ORDER BY filename ASC`,
    );
    const appliedSet = new Set<string>(
      appliedRows.rows.map((row) => String(row.filename)),
    );
    const pending = planPendingMigrations(orderedFiles, appliedSet);

    if (pending.length > 0) {
      const projectsCheck = await client.query(
        "SELECT to_regclass('public.projects') IS NOT NULL AS present",
      );
      if (!projectsCheck.rows[0]?.present) {
        if (!existsSync(baseSchemaSqlPath)) {
          throw new Error(`base schema file missing: ${baseSchemaSqlPath}`);
        }
        opts.log?.info('migrate', 'applying base schema (architecture/db/schema.sql)');
        await client.query('BEGIN');
        try {
          await client.query(readFileSync(baseSchemaSqlPath, 'utf8'));
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`base schema failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      await client.query('BEGIN');
      try {
        await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`uuid-ossp extension bootstrap failed: ${err instanceof Error ? err.message : String(err)}`);
      }

      // Guard NOUS_EVENTS_SCHEMA_SQL: it runs `ALTER TABLE nous_events ALTER COLUMN
      // task_id TYPE TEXT`, which PostgreSQL rejects once migration #48 has created
      // the `lifecycle_events` view referencing `nous_events`.
      const eventsCheck = await client.query(
        "SELECT to_regclass('public.nous_events') IS NOT NULL AS events_present, to_regclass('public.lifecycle_events') IS NOT NULL AS view_present",
      );
      const eventsPresent = Boolean(eventsCheck.rows[0]?.events_present);
      const viewPresent = Boolean(eventsCheck.rows[0]?.view_present);
      if (!eventsPresent && !viewPresent) {
        await client.query('BEGIN');
        try {
          await client.query(NOUS_EVENTS_SCHEMA_SQL);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`nous_events bootstrap failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    const applied: string[] = [];
    for (const file of pending) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const digest = createHash('sha256').update(sql, 'utf8').digest('hex');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO ${MIGRATIONS_TABLE} (filename, sha256) VALUES ($1, $2)`,
          [file, digest],
        );
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(
          `migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const schema = await verifyAppliedSchema(client);
    if (!schema.ok) {
      const missing = [...schema.missingTables, ...schema.missingColumns].join(', ');
      throw new Error(`applied-schema verification failed; missing: ${missing}`);
    }

    const skipped = orderedFiles.length - applied.length;
    opts.log?.info(
      'migrate',
      `applied ${applied.length}/${orderedFiles.length} migrations (${skipped} already applied); schema verified`,
    );
    return {
      total: orderedFiles.length,
      applied,
      skipped,
      files: orderedFiles,
      schema,
    };
  } finally {
    if (lockHeld) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATIONS_LOCK_KEY]).catch(() => undefined);
    }
    if (ownClient) {
      await ownClient.end().catch(() => undefined);
    }
  }
}

// ── Project Bootstrap (reusing scripts/project-bootstrap.ts) ────────────

export function resolveDesktopProjectSlug(
  projectArg: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  if (projectArg !== undefined) {
    const resolved = resolveProjectSlug([projectArg], {});
    if (!resolved) {
      throw new Error(`invalid project slug: ${JSON.stringify(projectArg)}`);
    }
    return resolved;
  }
  if (env.NOUS_PROJECT_SLUG !== undefined) {
    const resolved = resolveProjectSlug([], env as Record<string, string | undefined>);
    if (!resolved) {
      throw new Error(`invalid NOUS_PROJECT_SLUG: ${JSON.stringify(env.NOUS_PROJECT_SLUG)}`);
    }
    return resolved;
  }
  return DEFAULTS.PROJECT_SLUG;
}

export async function bootstrapDesktopProject(opts: {
  repoRoot?: string;
  nousRoot: string;
  slug: string;
  databaseUrl: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  log?: DesktopLogger;
}): Promise<void> {
  if (!isValidProjectSlug(opts.slug)) {
    throw new Error(`invalid project slug: ${JSON.stringify(opts.slug)}`);
  }
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const bootstrapScript = join(repoRoot, 'scripts', 'project-bootstrap.ts');

  opts.log?.info('bootstrap', `bootstrapping project '${opts.slug}'`);
  const proc = spawnSync(
    process.execPath,
    ['--import', 'tsx', bootstrapScript, opts.slug],
    {
      cwd: repoRoot,
      env: {
        ...(opts.env ?? process.env),
        NOUS_ROOT: opts.nousRoot,
        NOUS_PROJECT_SLUG: opts.slug,
      },
      encoding: 'utf8',
    },
  );
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    const detail = `${proc.stderr || proc.stdout || ''}`.trim();
    throw new Error(`project-bootstrap failed (exit ${proc.status})${detail ? `: ${detail}` : ''}`);
  }
  if (proc.stdout?.trim()) {
    for (const line of proc.stdout.trim().split(/\r?\n/)) {
      if (line.trim()) opts.log?.info('bootstrap', line.trim());
    }
  }

  // Ensure durable PostgreSQL registration + lazy nous-workspace scaffold so
  // native session bootstrap and lifecycle reads find the project immediately.
  await ensureProject(
    { slug: opts.slug },
    {
      nousRoot: opts.nousRoot,
      upsertDb: async (args) => {
        const client = new Client({ connectionString: opts.databaseUrl });
        await client.connect();
        try {
          await client.query(
            `INSERT INTO projects (slug, name, type, lifecycle_stage)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (slug) DO UPDATE SET
               name = CASE WHEN $5::boolean THEN EXCLUDED.name ELSE projects.name END,
               updated_at = now()`,
            [args.slug, args.displayName, 'desktop_bootstrap', 'local', args.nameExplicit === true],
          );
          await client.query(
            `INSERT INTO project_topic_sources (project_id, topic, label, authority, conflicts, next_action)
             SELECT id, 'general', 'General', $2::text[], $3::text[], 'Desktop bootstrap registration'
             FROM projects WHERE slug = $1
             ON CONFLICT (project_id, topic) DO NOTHING`,
            [args.slug, [], []],
          );
          return { status: 'upserted', note: 'db: upserted projects + project_topic_sources(general)' };
        } finally {
          await client.end().catch(() => undefined);
        }
      },
    },
  );
  opts.log?.info('bootstrap', `project '${opts.slug}' registered and ready`);
}

// ── Frontend dist/ Build Check ──────────────────────────────────────────

export function checkDistFreshness(repoRoot: string = REPO_ROOT): BuildFreshness {
  const distDir = join(repoRoot, 'dist');
  const buildPresent = existsSync(join(distDir, 'index.html'));
  const stampPath = join(distDir, '.source-stamp');
  const stampHash = existsSync(stampPath) ? (readFileSync(stampPath, 'utf8').trim() || null) : null;
  const srcDir = join(repoRoot, 'src');
  const inputs = [
    ...(existsSync(srcDir) ? collectBuildInputs(repoRoot, srcDir) : []),
    ...ROOT_BUILD_INPUTS.filter((file) => existsSync(join(repoRoot, file))),
  ];
  const sourceHash = hashSources(inputs.map((relPath) => ({
    path: relPath,
    content: readFileSync(join(repoRoot, relPath), 'utf8'),
  })));
  return describeBuildFreshness({ buildPresent, stampHash, sourceHash });
}

export async function ensureDistBuild(opts: {
  repoRoot?: string;
  dev: boolean;
  smoke?: boolean;
  env?: Readonly<NodeJS.ProcessEnv>;
  log?: DesktopLogger;
  abortSignal?: AbortSignal;
  checkFreshness?: (repoRoot: string) => BuildFreshness;
  runBuild?: (repoRoot: string, env: Readonly<NodeJS.ProcessEnv>) => Promise<void>;
}): Promise<{ action: 'skipped_dev' | 'skipped_smoke' | 'fresh' | 'rebuilt'; rebuilt: boolean }> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  if (opts.dev) {
    opts.log?.info('build', 'desktop:dev mode — skipping dist/ build (Vite dev server will serve frontend)');
    return { action: 'skipped_dev', rebuilt: false };
  }
  if (opts.smoke) {
    opts.log?.info('build', 'smoke mode — skipping GUI dist/ build');
    return { action: 'skipped_smoke', rebuilt: false };
  }
  const freshness = (opts.checkFreshness ?? checkDistFreshness)(repoRoot);
  if (freshness.state === 'fresh') {
    opts.log?.info('build', 'dist/ is fresh — skipping rebuild');
    return { action: 'fresh', rebuilt: false };
  }
  opts.log?.info('build', `dist/ is ${freshness.state} (${freshness.reason}) — running npm run build`);
  const runBuild = opts.runBuild ?? ((root, env) => defaultRunNpmBuild(root, env, opts.log, opts.abortSignal));
  await runBuild(repoRoot, opts.env ?? process.env);
  opts.log?.info('build', 'dist/ build complete');
  return { action: 'rebuilt', rebuilt: true };
}

function npmCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

async function defaultRunNpmBuild(
  repoRoot: string,
  env: Readonly<NodeJS.ProcessEnv>,
  log?: DesktopLogger,
  abortSignal?: AbortSignal,
): Promise<void> {
  await runForegroundCommand(npmCommand(), ['run', 'build'], { cwd: repoRoot, env, log, abortSignal });
}

// ── Cargo Host Binary Resolution & Build ────────────────────────────────

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveHostBinaryPath(opts: {
  repoRoot?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  release?: boolean;
  platform?: NodeJS.Platform;
}): { binaryPath: string; explicitOverride: boolean; profileDir: string } {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const explicit = env.NOUS_HOST_BIN?.trim();
  if (explicit) {
    const resolvedPath = resolve(explicit);
    return { binaryPath: resolvedPath, explicitOverride: true, profileDir: dirname(resolvedPath) };
  }
  const targetDir = env.CARGO_TARGET_DIR?.trim()
    ? resolve(repoRoot, env.CARGO_TARGET_DIR.trim())
    : join(repoRoot, 'src-tauri', 'target');
  const profile = opts.release ? 'release' : 'debug';
  const profileDir = join(targetDir, profile);
  const exe = platform === 'win32' ? '.exe' : '';
  return {
    binaryPath: join(profileDir, `nous-host${exe}`),
    explicitOverride: false,
    profileDir,
  };
}

export async function ensureHostBinary(opts: {
  repoRoot?: string;
  dev: boolean;
  release?: boolean;
  distRebuilt?: boolean;
  env?: Readonly<NodeJS.ProcessEnv>;
  platform?: NodeJS.Platform;
  log?: DesktopLogger;
  abortSignal?: AbortSignal;
  isExecutable?: (path: string) => boolean;
  runCargoBuild?: (args: string[], repoRoot: string, env: Readonly<NodeJS.ProcessEnv>) => Promise<void>;
}): Promise<{ binaryPath: string; built: boolean }> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const checkExec = opts.isExecutable ?? isExecutableFile;
  const { binaryPath, explicitOverride, profileDir } = resolveHostBinaryPath({
    repoRoot,
    env,
    release: opts.release,
    platform,
  });

  if (explicitOverride) {
    if (!checkExec(binaryPath)) {
      throw new Error(`NOUS_HOST_BIN does not point to an executable binary: ${binaryPath}`);
    }
    opts.log?.info('build', `using explicit host binary: ${binaryPath}`);
    return { binaryPath, built: false };
  }

  const desiredMode = opts.dev ? 'dev' : 'desktop';
  const modeStampPath = join(profileDir, '.nous-host-mode');
  const currentMode = existsSync(modeStampPath) ? readFileSync(modeStampPath, 'utf8').trim() : null;
  const binaryExists = checkExec(binaryPath);
  const needsBuild = !binaryExists
    || Boolean(opts.distRebuilt)
    || (opts.dev && currentMode !== 'dev')
    || (!opts.dev && currentMode === 'dev');

  if (!needsBuild) {
    opts.log?.info('build', `reusing existing nous-host binary (${binaryPath})`);
    return { binaryPath, built: false };
  }

  const cargoArgs = [
    'build',
    '--manifest-path', join(repoRoot, 'src-tauri', 'Cargo.toml'),
    '--bin', 'nous-host',
    ...(opts.dev ? ['--no-default-features'] : []),
    ...(opts.release ? ['--release'] : []),
  ];
  opts.log?.info(
    'build',
    `building nous-host (${desiredMode}${opts.release ? ', release' : ', debug'}) via cargo`,
  );
  const runCargo = opts.runCargoBuild ?? ((args, root, env) => defaultRunCargoBuild(args, root, env, opts.log, opts.abortSignal));
  await runCargo(cargoArgs, repoRoot, env);

  if (!checkExec(binaryPath)) {
    throw new Error(`cargo build succeeded but nous-host binary is missing at ${binaryPath}`);
  }
  try {
    writeFileSync(modeStampPath, `${desiredMode}\n`, 'utf8');
  } catch {
    // Non-fatal if target dir metadata write fails.
  }
  opts.log?.info('build', `nous-host ready at ${binaryPath}`);
  return { binaryPath, built: true };
}

async function defaultRunCargoBuild(
  args: string[],
  repoRoot: string,
  env: Readonly<NodeJS.ProcessEnv>,
  log?: DesktopLogger,
  abortSignal?: AbortSignal,
): Promise<void> {
  const cargoBin = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  await runForegroundCommand(cargoBin, args, { cwd: repoRoot, env, log, abortSignal });
}

export function runForegroundCommand(
  command: string,
  args: string[],
  opts: {
    cwd: string;
    env: Readonly<NodeJS.ProcessEnv>;
    log?: DesktopLogger;
    abortSignal?: AbortSignal;
    graceMs?: number;
  },
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const isPosix = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: { ...opts.env },
      detached: isPosix,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    const logger = opts.log ?? createDesktopLogger({ secrets: extractSecretValues(opts.env) });
    logger.pipeStream('build', child.stdout, false);
    logger.pipeStream('build', child.stderr, true);

    let abortStopPromise: Promise<void> | null = null;
    const onAbort = () => {
      if (!abortStopPromise) {
        abortStopPromise = stopChildProcessTree(child, { graceMs: opts.graceMs ?? 2_000 }).catch(() => undefined);
      }
    };
    if (opts.abortSignal) {
      if (opts.abortSignal.aborted) onAbort();
      else opts.abortSignal.addEventListener('abort', onAbort, { once: true });
    }
    const cleanup = () => {
      opts.abortSignal?.removeEventListener('abort', onAbort);
    };
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) rejectPromise(err);
      else resolvePromise();
    };
    child.once('error', (err) => {
      const pendingStop = abortStopPromise;
      if (pendingStop) {
        void pendingStop.finally(() => finish(err));
      } else {
        finish(err);
      }
    });
    child.once('close', (code, signal) => {
      const settle = () => {
        if (code === 0 && !abortStopPromise) finish();
        else finish(new Error(`${command} ${args[0] ?? ''} failed (code=${code}, signal=${signal})`));
      };
      const pendingStop = abortStopPromise;
      if (pendingStop) {
        void pendingStop.finally(settle);
      } else {
        settle();
      }
    });
  });
}

// ── Health / HTTP Polling ───────────────────────────────────────────────

export async function waitForHttpHealth(opts: {
  url: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  expectJsonStatusOk?: boolean;
  isAborted?: () => string | null;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const pollIntervalMs = opts.pollIntervalMs ?? 150;
  const fetchFn = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';

  while (Date.now() < deadline) {
    const abortedReason = opts.isAborted?.();
    if (abortedReason) {
      throw new Error(abortedReason);
    }
    try {
      const res = await fetchFn(opts.url, {
        method: 'GET',
        signal: AbortSignal.timeout(2_000),
      });
      if (opts.expectJsonStatusOk) {
        if (res.status === 200) {
          const body = await res.json() as { status?: unknown };
          if (body?.status === 'ok') return;
          lastError = `unexpected health payload status=${String(body?.status)}`;
        } else {
          lastError = `HTTP ${res.status}`;
        }
      } else if (res.status >= 200 && res.status < 500) {
        return;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await delay(pollIntervalMs);
  }
  throw new Error(`timed out waiting for ${opts.url} after ${timeoutMs}ms (${lastError})`);
}

// ── Process-Tree Supervision & Zero-Orphan Teardown ─────────────────────

function isProcessGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalProcessGroup(pgid: number, signal: NodeJS.Signals): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    return false;
  }
}

export async function stopChildProcessTree(
  child: ChildProcess,
  opts: { graceMs?: number; platform?: NodeJS.Platform } = {},
): Promise<void> {
  const platform = opts.platform ?? process.platform;
  const graceMs = opts.graceMs ?? 5_000;
  const pid = child.pid;
  const exited = child.exitCode !== null || child.signalCode !== null;

  const waitForClose = exited
    ? Promise.resolve()
    : new Promise<void>((resolveClose) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveClose();
      };
      const timer = setTimeout(finish, graceMs);
      timer.unref?.();
      child.once('exit', finish);
      child.once('close', finish);
    });

  if (platform !== 'win32' && pid && pid > 0) {
    // Each managed child is spawned with `detached: true` on POSIX so its PID
    // is its own process group leader. Signaling `-pid` terminates the leader
    // and every descendant together without leaving orphan grandchildren.
    if (!signalProcessGroup(pid, 'SIGTERM') && !exited) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
    }
    await waitForClose;

    const groupGraceDeadline = Date.now() + Math.min(graceMs, 500);
    while (isProcessGroupAlive(pid) && Date.now() < groupGraceDeadline) {
      signalProcessGroup(pid, 'SIGTERM');
      await delay(25);
    }

    if (child.exitCode === null && child.signalCode === null) {
      signalProcessGroup(pid, 'SIGKILL');
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    } else if (isProcessGroupAlive(pid)) {
      signalProcessGroup(pid, 'SIGKILL');
    }

    const killDeadline = Date.now() + 2_000;
    while (
      ((child.exitCode === null && child.signalCode === null) || isProcessGroupAlive(pid))
      && Date.now() < killDeadline
    ) {
      signalProcessGroup(pid, 'SIGKILL');
      await delay(25);
    }
    return;
  }

  // Windows path: graceful kill, then taskkill /T /F tree cleanup.
  if (!exited) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
    await waitForClose;
    if (child.exitCode === null && child.signalCode === null && pid) {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    }
  }
}

export type ManagedProcessHandle = {
  name: RuntimeTag;
  pid: number | null;
  exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stop: () => Promise<void>;
};

export function spawnManagedProcess(opts: {
  name: RuntimeTag;
  command: string;
  args: string[];
  cwd: string;
  env: Readonly<NodeJS.ProcessEnv>;
  log: DesktopLogger;
  graceMs?: number;
}): ManagedProcessHandle {
  const isPosix = process.platform !== 'win32';
  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: { ...opts.env },
    detached: isPosix,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  opts.log.pipeStream(opts.name, child.stdout, false);
  opts.log.pipeStream(opts.name, child.stderr, true);

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    let settled = false;
    const settle = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      resolveExit({ code, signal });
    };
    child.once('error', (err) => {
      opts.log.error(opts.name, `spawn error: ${err.message}`);
      settle(1, null);
    });
    child.once('exit', (code, signal) => {
      settle(code, signal);
    });
  });

  let stopped = false;
  return {
    name: opts.name,
    pid: child.pid ?? null,
    exitPromise,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await stopChildProcessTree(child, { graceMs: opts.graceMs });
    },
  };
}

// ── Top-Level Desktop Supervisor ────────────────────────────────────────

export type SignalEmitterLike = {
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  off(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
};

export type DesktopSupervisorDeps = {
  repoRoot?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  nodeVersion?: string;
  platform?: NodeJS.Platform;
  signals?: SignalEmitterLike;
  log?: DesktopLogger;
  pgPollIntervalMs?: number;
  graceMs?: number;
  startPg?: (cfg: Extract<DatabaseConfig, { managed: true }>, log: DesktopLogger) => Promise<ManagedPostgresHandle>;
  runMigrations?: (databaseUrl: string, repoRoot: string, log: DesktopLogger) => Promise<DesktopMigrationsResult>;
  bootstrapProject?: (opts: {
    repoRoot: string;
    nousRoot: string;
    slug: string;
    databaseUrl: string;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
  }) => Promise<void>;
  ensureDist?: (opts: {
    repoRoot: string;
    dev: boolean;
    smoke: boolean;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
  }) => Promise<{ action: string; rebuilt: boolean }>;
  ensureHost?: (opts: {
    repoRoot: string;
    dev: boolean;
    release: boolean;
    distRebuilt: boolean;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
  }) => Promise<{ binaryPath: string; built: boolean }>;
  spawnServer?: (opts: {
    repoRoot: string;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
    graceMs: number;
  }) => ManagedProcessHandle;
  waitForServerHealth?: (opts: {
    url: string;
    isAborted: () => string | null;
  }) => Promise<void>;
  spawnVite?: (opts: {
    repoRoot: string;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
    graceMs: number;
  }) => ManagedProcessHandle;
  waitForViteHealth?: (opts: {
    url: string;
    isAborted: () => string | null;
  }) => Promise<void>;
  spawnHost?: (opts: {
    binaryPath: string;
    repoRoot: string;
    env: Readonly<NodeJS.ProcessEnv>;
    log: DesktopLogger;
    graceMs: number;
  }) => ManagedProcessHandle;
};

export type DesktopSupervisorResult = {
  exitCode: number;
  reason: string;
};

export function resolveHealthHost(serverBind: string): string {
  const trimmed = serverBind.trim();
  if (!trimmed || trimmed === '0.0.0.0') return '127.0.0.1';
  if (trimmed === '::' || trimmed === '[::]') return '[::1]';
  if (trimmed.includes(':') && !trimmed.startsWith('[')) return `[${trimmed}]`;
  return trimmed;
}

export async function runDesktopSupervisor(
  options: {
    dev?: boolean;
    smoke?: boolean;
    release?: boolean;
    projectArg?: string;
  } = {},
  deps: DesktopSupervisorDeps = {},
): Promise<DesktopSupervisorResult> {
  const dev = Boolean(options.dev);
  const smoke = Boolean(options.smoke);
  const release = Boolean(options.release);
  const repoRoot = deps.repoRoot ?? REPO_ROOT;
  const rawEnv = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const signals = deps.signals ?? process;
  const graceMs = deps.graceMs ?? 5_000;
  const pgPollIntervalMs = deps.pgPollIntervalMs ?? 1_000;

  // Resolve or synthesize per-run API token (never logged).
  const existingToken = rawEnv.NOUS_V2_API_TOKEN?.trim() ?? '';
  const apiToken = existingToken.length >= 32
    ? existingToken
    : randomBytes(32).toString('hex');

  const log = deps.log ?? createDesktopLogger({
    secrets: extractSecretValues(rawEnv, [apiToken]),
  });
  log.addSecret(apiToken);

  if (!supportsNode(nodeVersion)) {
    log.error('desktop', `unsupported Node.js version ${nodeVersion}; required ${NODE_REQUIREMENT}`);
    return { exitCode: 1, reason: 'unsupported_node' };
  }

  let slug: string;
  let dbConfig: DatabaseConfig;
  try {
    slug = resolveDesktopProjectSlug(options.projectArg, rawEnv);
    dbConfig = resolveDatabaseConfig(rawEnv, { platform });
  } catch (err) {
    log.error('desktop', err instanceof Error ? err.message : String(err));
    return { exitCode: 1, reason: 'invalid_config' };
  }

  const nousRoot = rawEnv.NOUS_ROOT?.trim() ? resolve(rawEnv.NOUS_ROOT.trim()) : repoRoot;
  const serverBind = rawEnv.NOUS_V2_BIND?.trim() || DEFAULTS.V2_BIND;
  const serverPort = rawEnv.NOUS_V2_PORT?.trim() || DEFAULTS.V2_PORT;
  const healthHost = resolveHealthHost(serverBind);
  const serverHealthUrl = `http://${healthHost}:${serverPort}/api/health`;
  const viteHealthUrl = `http://127.0.0.1:${VITE_DEV_PORT}/`;

  // Stack of active runtimes in startup order; teardown walks strictly in reverse.
  const started: Array<{ name: RuntimeTag; stop: () => Promise<void> }> = [];
  let shuttingDown = false;
  let teardownPromise: Promise<void> | null = null;
  let pgWatcher: ReturnType<typeof setInterval> | null = null;

  const stopAllInReverseOrder = (): Promise<void> => {
    if (teardownPromise) return teardownPromise;
    shuttingDown = true;
    if (pgWatcher !== null) {
      clearInterval(pgWatcher);
      pgWatcher = null;
    }
    teardownPromise = (async () => {
      const reverse = [...started].reverse();
      for (const entry of reverse) {
        log.info('desktop', `stopping ${entry.name}`);
        try {
          await entry.stop();
        } catch (err) {
          log.error('desktop', `failed stopping ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })();
    return teardownPromise;
  };

  const buildAbort = new AbortController();
  let resolveSignal: ((signal: 'SIGINT' | 'SIGTERM') => void) | null = null;
  const signalPromise = new Promise<'SIGINT' | 'SIGTERM'>((res) => {
    resolveSignal = res;
  });
  let receivedSignal: 'SIGINT' | 'SIGTERM' | null = null;
  const onSigInt = () => {
    if (receivedSignal) return;
    receivedSignal = 'SIGINT';
    buildAbort.abort();
    log.info('desktop', 'received SIGINT, tearing down in reverse order');
    resolveSignal?.('SIGINT');
  };
  const onSigTerm = () => {
    if (receivedSignal) return;
    receivedSignal = 'SIGTERM';
    buildAbort.abort();
    log.info('desktop', 'received SIGTERM, tearing down in reverse order');
    resolveSignal?.('SIGTERM');
  };
  signals.on('SIGINT', onSigInt);
  signals.on('SIGTERM', onSigTerm);

  const cleanupSignals = () => {
    signals.off('SIGINT', onSigInt);
    signals.off('SIGTERM', onSigTerm);
    if (pgWatcher !== null) {
      clearInterval(pgWatcher);
      pgWatcher = null;
    }
  };

  const maybeAbortOnSignal = async (): Promise<DesktopSupervisorResult | null> => {
    if (!receivedSignal) return null;
    await stopAllInReverseOrder();
    return { exitCode: 0, reason: `signal:${receivedSignal}` };
  };

  try {
    // 1. PostgreSQL (managed local PG 17 or external DATABASE_URL)
    let pgHandle: ManagedPostgresHandle | null = null;
    let databaseUrl: string;
    if (dbConfig.managed) {
      const startPgFn = deps.startPg ?? ((cfg, logger) => startManagedPostgres({
        dataDir: cfg.dataDir,
        port: cfg.port,
        user: cfg.user,
        database: cfg.database,
        pgBinOverride: rawEnv.NOUS_PG_BIN,
        platform,
        log: logger,
      }));
      pgHandle = await startPgFn(dbConfig, log);
      databaseUrl = pgHandle.databaseUrl;
      started.push({ name: 'pg', stop: () => pgHandle!.stop() });
    } else {
      databaseUrl = dbConfig.databaseUrl;
      log.info('pg', `using external PostgreSQL from ${dbConfig.source} (${redactDatabaseUrl(databaseUrl)})`);
    }

    let aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // 2. Migrations (all 49 files, idempotent via nous_schema_migrations)
    const runMigrationsFn = deps.runMigrations ?? ((url, root, logger) =>
      runDesktopMigrations({ databaseUrl: url, repoRoot: root, log: logger }));
    await runMigrationsFn(databaseUrl, repoRoot, log);

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // 3. Project bootstrap (reusing scripts/project-bootstrap.ts)
    const bootstrapFn = deps.bootstrapProject ?? bootstrapDesktopProject;
    await bootstrapFn({
      repoRoot,
      nousRoot,
      slug,
      databaseUrl,
      env: rawEnv,
      log,
    });

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // 4. Frontend dist/ freshness check (skip in desktop:dev and smoke)
    const ensureDistFn = deps.ensureDist ?? ((args) => ensureDistBuild({
      ...args,
      abortSignal: buildAbort.signal,
    }));
    const distResult = await ensureDistFn({
      repoRoot,
      dev,
      smoke,
      env: rawEnv,
      log,
    });

    // 5. Build child environment (propagate DB URL + ephemeral token without logging them)
    const allowedOrigins = rawEnv.NOUS_V2_ALLOWED_ORIGIN?.trim()
      || (dev ? `http://127.0.0.1:${VITE_DEV_PORT},http://localhost:${VITE_DEV_PORT}` : '');
    const childEnv: NodeJS.ProcessEnv = {
      ...rawEnv,
      NOUS_ROOT: nousRoot,
      NOUS_PROJECT_SLUG: slug,
      NOUS_DATABASE_URL: databaseUrl,
      DATABASE_URL: databaseUrl,
      NOUS_WORKER_DATABASE_URL: rawEnv.NOUS_WORKER_DATABASE_URL?.trim() || databaseUrl,
      NOUS_V2_BIND: serverBind,
      NOUS_V2_PORT: serverPort,
      NOUS_V2_API_TOKEN: apiToken,
      ...(allowedOrigins ? { NOUS_V2_ALLOWED_ORIGIN: allowedOrigins } : {}),
    };

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // 6. Start backend server and wait for /api/health
    log.info('server', `starting architecture/src/server.ts on ${serverBind}:${serverPort}`);
    const spawnServerFn = deps.spawnServer ?? ((args) => spawnManagedProcess({
      name: 'server',
      command: process.execPath,
      args: ['--import', 'tsx', join(args.repoRoot, 'architecture', 'src', 'server.ts')],
      cwd: args.repoRoot,
      env: args.env,
      log: args.log,
      graceMs: args.graceMs,
    }));
    const serverHandle = spawnServerFn({ repoRoot, env: childEnv, log, graceMs });
    started.push({ name: 'server', stop: () => serverHandle.stop() });

    let serverExitedReason: string | null = null;
    void serverHandle.exitPromise.then(({ code, signal }) => {
      serverExitedReason = `server exited before ready (code=${code}, signal=${signal})`;
    });

    const waitServerFn = deps.waitForServerHealth ?? ((args) => waitForHttpHealth({
      url: args.url,
      expectJsonStatusOk: true,
      isAborted: args.isAborted,
    }));
    await waitServerFn({
      url: serverHealthUrl,
      isAborted: () => (receivedSignal ? `aborted by ${receivedSignal}` : serverExitedReason),
    });
    log.info('server', `healthy at ${serverHealthUrl}`);

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // Smoke mode exits cleanly after proving PG -> migrations -> bootstrap -> server health.
    if (smoke) {
      log.info('desktop', 'smoke check passed — tearing down in reverse order');
      await stopAllInReverseOrder();
      return { exitCode: 0, reason: 'smoke_ok' };
    }

    // 7. In desktop:dev mode, start Vite dev server and wait for readiness
    let viteHandle: ManagedProcessHandle | null = null;
    if (dev) {
      log.info('vite', `starting Vite dev server on 127.0.0.1:${VITE_DEV_PORT}`);
      const spawnViteFn = deps.spawnVite ?? ((args) => spawnManagedProcess({
        name: 'vite',
        command: npmCommand(platform),
        args: ['exec', '--', 'vite'],
        cwd: args.repoRoot,
        env: args.env,
        log: args.log,
        graceMs: args.graceMs,
      }));
      viteHandle = spawnViteFn({ repoRoot, env: childEnv, log, graceMs });
      started.push({ name: 'vite', stop: () => viteHandle!.stop() });

      let viteExitedReason: string | null = null;
      void viteHandle.exitPromise.then(({ code, signal }) => {
        viteExitedReason = `vite exited before ready (code=${code}, signal=${signal})`;
      });
      const waitViteFn = deps.waitForViteHealth ?? ((args) => waitForHttpHealth({
        url: args.url,
        expectJsonStatusOk: false,
        isAborted: args.isAborted,
      }));
      await waitViteFn({
        url: viteHealthUrl,
        isAborted: () => (receivedSignal ? `aborted by ${receivedSignal}` : viteExitedReason),
      });
      log.info('vite', `ready at ${viteHealthUrl}`);
    }

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    // 8. Ensure and launch Tauri desktop host (nous-host)
    const ensureHostFn = deps.ensureHost ?? ((args) => ensureHostBinary({
      ...args,
      platform,
      abortSignal: buildAbort.signal,
    }));
    const hostBin = await ensureHostFn({
      repoRoot,
      dev,
      release,
      distRebuilt: distResult.rebuilt,
      env: childEnv,
      log,
    });

    aborted = await maybeAbortOnSignal();
    if (aborted) return aborted;

    log.info('host', `launching ${hostBin.binaryPath}`);
    const spawnHostFn = deps.spawnHost ?? ((args) => spawnManagedProcess({
      name: 'host',
      command: args.binaryPath,
      args: [],
      cwd: args.repoRoot,
      env: args.env,
      log: args.log,
      graceMs: args.graceMs,
    }));
    const hostHandle = spawnHostFn({
      binaryPath: hostBin.binaryPath,
      repoRoot,
      env: childEnv,
      log,
      graceMs,
    });
    started.push({ name: 'host', stop: () => hostHandle.stop() });

    // Supervise every running runtime concurrently; first terminal event wins.
    const watchers: Array<Promise<{ kind: 'signal' | 'host_exit' | 'unexpected_exit'; runtime?: RuntimeTag; code: number }>> = [
      signalPromise.then((sig) => ({
        kind: 'signal' as const,
        code: 0,
        runtime: undefined,
        signal: sig,
      })),
      hostHandle.exitPromise.then(({ code, signal }) => {
        if (code === 0 && signal === null) {
          return { kind: 'host_exit' as const, runtime: 'host' as const, code: 0 };
        }
        return { kind: 'unexpected_exit' as const, runtime: 'host' as const, code: code && code > 0 ? code : 1 };
      }),
      serverHandle.exitPromise.then(({ code }) => ({
        kind: 'unexpected_exit' as const,
        runtime: 'server' as const,
        code: code && code > 0 ? code : 1,
      })),
    ];

    if (viteHandle) {
      watchers.push(
        viteHandle.exitPromise.then(({ code }) => ({
          kind: 'unexpected_exit' as const,
          runtime: 'vite' as const,
          code: code && code > 0 ? code : 1,
        })),
      );
    }

    if (pgHandle) {
      const pgDownPromise = new Promise<{ kind: 'unexpected_exit'; runtime: 'pg'; code: number }>((resolvePgDown) => {
        pgWatcher = setInterval(() => {
          if (shuttingDown) return;
          if (!pgHandle!.isAlive()) {
            if (pgWatcher !== null) {
              clearInterval(pgWatcher);
              pgWatcher = null;
            }
            resolvePgDown({ kind: 'unexpected_exit', runtime: 'pg', code: 1 });
          }
        }, pgPollIntervalMs);
        pgWatcher.unref?.();
      });
      watchers.push(pgDownPromise);
    }

    const outcome = await Promise.race(watchers);
    if (outcome.kind === 'signal') {
      await stopAllInReverseOrder();
      return { exitCode: 0, reason: `signal:${receivedSignal ?? 'TERM'}` };
    }
    if (outcome.kind === 'host_exit') {
      log.info('host', 'exited cleanly (code 0); tearing down remaining runtimes');
      await stopAllInReverseOrder();
      return { exitCode: 0, reason: 'host_exited' };
    }
    log.error(
      outcome.runtime ?? 'desktop',
      `exited unexpectedly (exit ${outcome.code}); shutting down remaining runtimes`,
    );
    await stopAllInReverseOrder();
    return { exitCode: outcome.code || 1, reason: `unexpected_exit:${outcome.runtime ?? 'unknown'}` };
  } catch (err) {
    if (receivedSignal) {
      await stopAllInReverseOrder();
      return { exitCode: 0, reason: `signal:${receivedSignal}` };
    }
    log.error('desktop', `startup failed: ${err instanceof Error ? err.message : String(err)}`);
    await stopAllInReverseOrder();
    return { exitCode: 1, reason: 'startup_failed' };
  } finally {
    cleanupSignals();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function main(): Promise<void> {
  const parsed = parseDesktopArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`nous-desktop: ${parsed.error}\n${desktopUsage()}`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(desktopUsage());
    process.exitCode = 0;
    return;
  }
  const result = await runDesktopSupervisor({
    dev: parsed.dev,
    smoke: parsed.smoke,
    release: parsed.release,
    projectArg: parsed.projectArg,
  });
  process.exitCode = result.exitCode;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
