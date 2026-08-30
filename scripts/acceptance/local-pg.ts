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
import { existsSync, rmSync } from 'node:fs';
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

function pgBinDir(): string {
  const candidates = [
    process.env.NOUS_PG_BIN,
    'C:/Program Files/PostgreSQL/18/bin',
    'C:/Program Files/PostgreSQL/17/bin',
    'C:/Program Files/PostgreSQL/16/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/local/bin',
  ].filter((c): c is string => Boolean(c));
  for (const dir of candidates) {
    if (existsSync(join(dir, `initdb${EXE}`))) return dir;
  }
  throw new Error('PostgreSQL binaries not found. Set NOUS_PG_BIN to the bin directory containing initdb.');
}

export function childStdio(bin: string, args: string[]): StdioOptions {
  // On Windows, postgres inherits pg_ctl's captured stdout/stderr pipe. The
  // launcher then waits forever for EOF even though the server is ready.
  return bin === 'pg_ctl' && args.includes('start')
    ? ['ignore', 'ignore', 'ignore']
    : 'pipe';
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
    '-o', `-p ${PORT} -c listen_addresses=${ACCEPTANCE_TARGET.host}`,
    '-w', 'start',
  ]);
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
