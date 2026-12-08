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
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_REQUIREMENT, supportsNode } from './local-doctor.js';
import { DEFAULTS } from '../architecture/src/lib/core/runtime-config.js';
import {
  createDesktopLogger,
  extractSecretValues,
  redactDatabaseUrl,
  type DesktopLogger,
  type RuntimeTag,
} from './desktop/logger.js';
import {
  DEFAULT_DESKTOP_PG_PORT,
  resolveDatabaseConfig,
  startManagedPostgres,
  type DatabaseConfig,
  type ManagedPostgresHandle,
} from './desktop/managed-postgres.js';
import {
  bootstrapDesktopProject,
  resolveDesktopProjectSlug,
  runDesktopMigrations,
  type DesktopMigrationsResult,
} from './desktop/migrations.js';
import {
  VITE_DEV_PORT,
  ensureDistBuild,
  ensureHostBinary,
  npmCommand,
  spawnManagedProcess,
  waitForHttpHealth,
  type ManagedProcessHandle,
} from './desktop/process-runner.js';

export * from './desktop/logger.js';
export * from './desktop/managed-postgres.js';
export * from './desktop/migrations.js';
export {
  VITE_DEV_PORT,
  checkDistFreshness,
  ensureDistBuild,
  resolveHostBinaryPath,
  ensureHostBinary,
  runForegroundCommand,
  waitForHttpHealth,
  stopChildProcessTree,
  spawnManagedProcess,
  type ManagedProcessHandle,
} from './desktop/process-runner.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
