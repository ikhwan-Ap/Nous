#!/usr/bin/env npx tsx
/**
 * Stop-hook drain launcher.
 *
 * `lifecycle-worker.ts` is a one-shot CLI whose header states that the host
 * owns repetition. Claude Code IS that host. Every turn ends in a Stop hook,
 * and a turn that appended events is precisely when draining is worth doing —
 * so the hook launches a drain instead of a scheduler existing anywhere.
 *
 * The launcher exists as a separate entrypoint from the worker because the two
 * have opposite timing contracts. The worker runs until the backlog is clear;
 * the hook must return within its 10s timeout. This file is the adapter: it
 * spawns the worker detached, unrefs it, and returns immediately. Claude Code
 * never waits, and the drain outlives the turn that started it.
 *
 * A pid lockfile keeps at most one drain alive. The lanes are individually
 * advisory-locked, so overlapping runs cannot corrupt lifecycle state — but a
 * rapid series of turns would otherwise pile up processes all blocked on the
 * same locks, which is its own failure. A launch while a drain is live is a
 * no-op, not a queue: the running drain will observe whatever the finished
 * turn appended, because it reads the ledger, not a snapshot.
 *
 * Failure posture is silence. A missing worker URL, an unwritable lock, or a
 * failed spawn all return a status and never throw: a hook that fails on every
 * turn is worse than a drain that does not run.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type DrainStatus = 'started' | 'already_running' | 'not_configured' | 'failed';

export type DrainResult = { status: DrainStatus };

type SpawnedProcess = { pid?: number; unref: () => void };

export type DrainLauncherDeps = {
  env: NodeJS.ProcessEnv;
  spawn?: (
    command: string,
    args: string[],
    options: { detached: boolean; cwd: string; logPath: string; env: NodeJS.ProcessEnv },
  ) => SpawnedProcess;
  /** Injected so a stale-pid test does not depend on real process table state. */
  isAlive?: (pid: number) => boolean;
  /** Test-only: pre-seed a lockfile to simulate a previous drain. */
  seedLock?: string;
};

const LOCK_RELATIVE = join('data', 'nous-drain.pid');
const LOG_RELATIVE = join('data', 'nous-drain.log');

function defaultIsAlive(pid: number): boolean {
  try {
    // Signal 0 performs the permission/existence check without delivering.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but is owned by someone else. Treat that
    // as alive: refusing to stack is the safe reading of an ambiguous pid.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function defaultSpawn(
  command: string,
  args: string[],
  options: { detached: boolean; cwd: string; logPath: string; env: NodeJS.ProcessEnv },
): SpawnedProcess {
  // stdout/stderr go to a file rather than 'ignore' so a drain that fails at
  // 3am leaves a diagnosable trace. data/ is gitignored, so worker output can
  // never reach a commit.
  const log = openSync(options.logPath, 'a');
  return nodeSpawn(command, args, {
    detached: options.detached,
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
}

export function runDrainLauncher(deps: DrainLauncherDeps): DrainResult {
  const env = deps.env;
  const spawn = deps.spawn ?? defaultSpawn;
  const isAlive = deps.isAlive ?? defaultIsAlive;

  const nousRoot = env.NOUS_ROOT?.trim();
  // The worker refuses `--lane all` without all three, so checking here keeps
  // the hook from spawning a process guaranteed to exit 1 every turn.
  // NOUS_WORKER_DATABASE_URL specifically: the worker must never fall through
  // to the shared developer NOUS_DATABASE_URL, and neither may this launcher.
  if (
    !nousRoot
    || !env.NOUS_PROJECT_ID?.trim()
    || !env.NOUS_PROJECT_SLUG?.trim()
    || !env.NOUS_WORKER_DATABASE_URL?.trim()
  ) return { status: 'not_configured' };

  const lockPath = join(nousRoot, LOCK_RELATIVE);
  const logPath = join(nousRoot, LOG_RELATIVE);

  try {
    mkdirSync(dirname(lockPath), { recursive: true });
    if (deps.seedLock !== undefined) writeFileSync(lockPath, deps.seedLock, 'utf8');

    if (existsSync(lockPath)) {
      const raw = readFileSync(lockPath, 'utf8').trim();
      const pid = Number(raw);
      // A live drain already covers this turn's backlog. An unparseable or
      // dead pid is stale residue and is replaced below.
      if (Number.isSafeInteger(pid) && pid > 0 && isAlive(pid)) {
        return { status: 'already_running' };
      }
    }
  } catch {
    return { status: 'failed' };
  }

  const workerPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    'lifecycle-worker.ts',
  );

  let child: SpawnedProcess;
  try {
    child = spawn(
      process.execPath,
      ['--import', 'tsx', workerPath, '--lane', 'all'],
      { detached: true, cwd: nousRoot, logPath, env },
    );
  } catch {
    // Leave no lockfile claiming a drain that never started.
    try { rmSync(lockPath, { force: true }); } catch { /* nothing to clean */ }
    return { status: 'failed' };
  }

  try {
    if (typeof child.pid === 'number') writeFileSync(lockPath, String(child.pid), 'utf8');
    // Unref is what lets this process exit while the drain keeps running.
    child.unref();
  } catch {
    return { status: 'failed' };
  }

  return { status: 'started' };
}

async function main(): Promise<void> {
  // The hook pipes JSON on stdin. Nothing here reads it: the drain is
  // unconditional for the Stop event, and consuming stdin risks blocking.
  const result = runDrainLauncher({ env: process.env });
  // Always exit 0. A launcher failure must never surface as a hook error.
  process.stdout.write(`${JSON.stringify({ suppressOutput: true, drain: result.status })}\n`);
  process.exitCode = 0;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) void main();
