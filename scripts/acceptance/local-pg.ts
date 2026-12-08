#!/usr/bin/env tsx
/**
 * local-pg.ts — disposable LOCAL PostgreSQL for the acceptance harness, no docker.
 *
 * Uses the machine's own PostgreSQL binaries (initdb/pg_ctl/createdb) to build a
 * throwaway cluster in the OS temp dir, listening ONLY on 127.0.0.1:55433 — the
 * exact target `guard.ts` enforces. The developer cluster on :5432 is never
 * touched: separate data directory, separate port, separate superuser.
 *
 * Commands:
 *   start   create + start the throwaway cluster, print the acceptance URL
 *   stop    stop the cluster and DELETE its data directory
 *   status  pg_ctl status for the throwaway cluster
 *
 * Auth is `trust` bound to loopback only — acceptable because the cluster is
 * disposable, local-only, and holds no real data.
 */
import { spawnSync, type StdioOptions } from 'node:child_process';
import { accessSync, constants, existsSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ACCEPTANCE_TARGET, ACCEPTANCE_URL_EXAMPLE } from './guard.js';

// Defaults to the OS temp dir, but `NOUS_PG_DATA_DIR` moves the cluster off it.
// On Windows `tmpdir()` sits on C:, and a cluster plus its WAL is easily a few
// hundred MB — an override keeps that off a small system drive. The directory is
// still disposable: `stop` deletes whatever path this resolves to, so never
// point it at a path holding anything you intend to keep.
const DATA_DIR = process.env.NOUS_PG_DATA_DIR?.trim()
  ? resolve(process.env.NOUS_PG_DATA_DIR.trim())
  : join(tmpdir(), 'nous-acceptance-pg');
const EXE = process.platform === 'win32' ? '.exe' : '';
const PORT = ACCEPTANCE_TARGET.port;
const DB = ACCEPTANCE_TARGET.database;
const SUPERUSER = 'nous_acceptance';

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function pgBinDir(options: {
  platform?: NodeJS.Platform;
  override?: string;
  isExecutable?: (path: string) => boolean;
} = {}): string {
  const platform = options.platform ?? process.platform;
  const override = (options.override ?? process.env.NOUS_PG_BIN)?.trim();
  const isExecutable = options.isExecutable ?? isExecutableFile;
  const exe = platform === 'win32' ? '.exe' : '';
  const binaries = ['initdb', 'pg_ctl', 'createdb', 'postgres'];
  const complete = (dir: string) => binaries.every((bin) => isExecutable(join(dir, bin + exe)));
  // An explicit pin must never silently fall back to another major version.
  if (override) {
    if (complete(override)) return override;
    throw new Error(`NOUS_PG_BIN must contain executable ${binaries.join(', ')} files from one PostgreSQL installation.`);
  }
  const candidates = [
    ...(platform === 'darwin'
      ? ['/opt/homebrew', '/usr/local'].flatMap((prefix) =>
        ['18', '17', '16'].map((version) => join(prefix, 'opt', `postgresql@${version}`, 'bin')))
      : []),
    'C:/Program Files/PostgreSQL/18/bin',
    'C:/Program Files/PostgreSQL/17/bin',
    'C:/Program Files/PostgreSQL/16/bin',
    // Debian/Ubuntu packages land in /usr/lib/postgresql/<major>/bin.
    // Newest supported major wins. An explicit NOUS_PG_BIN never reaches this list.
    ...(platform === 'linux'
      ? ['18', '17', '16'].map((version) => `/usr/lib/postgresql/${version}/bin`)
      : ['/usr/lib/postgresql/16/bin']),
    '/usr/local/bin',
  ];
  for (const dir of candidates) {
    if (complete(dir)) return dir;
  }
  const installHint = platform === 'darwin'
    ? ' On macOS, install binaries with brew install postgresql@18 (no service needed).'
    : '';
  throw new Error(`PostgreSQL binaries not found. Set NOUS_PG_BIN to a directory containing executable ${binaries.join(', ')} files.${installHint}`);
}

export function childStdio(bin: string, args: string[]): StdioOptions {
  // On Windows, postgres inherits pg_ctl's captured stdout/stderr pipe. The
  // launcher then waits forever for EOF even though the server is ready.
  return bin === 'pg_ctl' && args.includes('start')
    ? ['ignore', 'ignore', 'ignore']
    : 'pipe';
}

/** POSIX single quotes. pg_ctl hands `-o` to `/bin/sh -c`, which re-parses it. */
function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Options passed through `pg_ctl -o` to postgres.
 *
 * TCP stays on 127.0.0.1:55433. On Unix, the socket stays inside the throwaway
 * data directory: the packaged default socket directory is not writable by an
 * unprivileged user, and postgres exits when it cannot create the lock file.
 * `pg_ctl.exe` does not parse POSIX quotes, so Windows keeps the TCP options
 * only. `stop` removes the data directory and any socket with it.
 */
export function pgCtlServerOptions(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const tcp = `-p ${PORT} -c listen_addresses=${ACCEPTANCE_TARGET.host}`;
  if (platform === 'win32') return tcp;
  return `${tcp} -c unix_socket_directories=${shellSingleQuote(dataDir)}`;
}

function run(bin: string, args: string[], allowFail = false): string {
  const result = spawnSync(join(pgBinDir(), `${bin}${EXE}`), args, {
    encoding: 'utf8',
    stdio: childStdio(bin, args),
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFail) {
    throw new Error(`${bin} ${args.join(' ')} failed (exit ${result.status}):\n${result.stderr || result.stdout}`);
  }
  return `${result.stdout}${result.stderr}`;
}

function isRunning(): boolean {
  if (!existsSync(DATA_DIR)) return false;
  const result = spawnSync(join(pgBinDir(), `pg_ctl${EXE}`), ['-D', DATA_DIR, 'status'], { encoding: 'utf8' });
  return result.status === 0;
}

function start(): void {
  if (isRunning()) {
    process.stdout.write(`already running\n${ACCEPTANCE_URL_EXAMPLE}\n`);
    return;
  }
  // Disposable by definition: a stale non-running data dir is just deleted.
  rmSync(DATA_DIR, { recursive: true, force: true });
  run('initdb', ['-D', DATA_DIR, '-U', SUPERUSER, '-A', 'trust', '-E', 'UTF8']);
  run('pg_ctl', [
    '-D', DATA_DIR,
    '-l', join(DATA_DIR, 'server.log'),
    '-o', pgCtlServerOptions(DATA_DIR),
    '-w', 'start',
  ]);
  // TCP, not the unix socket. libpq would otherwise try the default socket dir.
  run('createdb', ['-h', ACCEPTANCE_TARGET.host, '-p', String(PORT), '-U', SUPERUSER, DB]);
  process.stdout.write(`started\n${ACCEPTANCE_URL_EXAMPLE}\n`);
}

function stopCluster(): void {
  if (isRunning()) run('pg_ctl', ['-D', DATA_DIR, '-m', 'fast', '-w', 'stop']);
  rmSync(DATA_DIR, { recursive: true, force: true });
}

function stop(): void {
  stopCluster();
  process.stdout.write('stopped and removed\n');
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const command = process.argv[2];
  if (command === 'start') start();
  else if (command === 'stop') stop();
  else if (command === 'status') process.stdout.write(run('pg_ctl', ['-D', DATA_DIR, 'status'], true));
  else {
    process.stderr.write('usage: local-pg.ts start|stop|status\n');
    process.exitCode = 2;
  }
}
