// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Build checks, HTTP health polling, and zero-orphan child process supervision
 * for the Nous desktop supervisor.
 *
 * Extracted from scripts/nous-desktop.ts (PR-M1).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  type BuildFreshness,
} from '../../src/lib/build-freshness.js';
import {
  createDesktopLogger,
  extractSecretValues,
  type DesktopLogger,
  type RuntimeTag,
} from './logger.js';

export const VITE_DEV_PORT = 4501;

const ROOT_BUILD_INPUTS = ['index.html', 'vite.config.ts', 'postcss.config.js'] as const;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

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

export function npmCommand(platform: NodeJS.Platform = process.platform): string {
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

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}
