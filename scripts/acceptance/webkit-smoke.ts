#!/usr/bin/env tsx
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * webkit-smoke.ts — Real Tauri WebKitGTK GUI smoke under `xvfb-run` (US-22).
 *
 * Boots the real compiled `nous-host` binary inside a virtual X display
 * (`xvfb-run`), loads the real packaged `dist/` assets under Tauri's
 * `freezePrototype: true` + strict CSP inside WebKitGTK, and asserts:
 *   - `#root` mounts (`mounted === true && rootChildren > 0`)
 *   - `Object.prototype` is frozen (`prototypeFrozen === true`)
 *   - `0` uncaught JS exceptions or unhandled rejections (`errorCount === 0`)
 *   - React `ErrorBoundary` did not trip (`errorBoundaryTriggered === false`)
 *   - Workspace shell (`[aria-label="Workspace"]` / `AgentDesk`) mounted when a
 *     service or ephemeral stub handoff is present
 *   - Clean `SIGTERM` teardown with `0` surviving `nous-host` or mock harness PIDs
 *
 * Self-skips cleanly (exit 0 + clear `SKIP:` message) whenever running on a
 * non-Linux host or when `xvfb-run` / WebKitGTK (`webkit2gtk-4.1`) are absent.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leakedPids, listProcessCommands, type ProcessRow } from './cursor-acp-real-turn-smoke.js';
import {
  createDesktopLogger,
  ensureDistBuild,
  ensureHostBinary,
  stopChildProcessTree,
} from '../nous-desktop.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WEBKIT_SMOKE_STDOUT_PREFIX = 'NOUS_WEBKIT_SMOKE_RESULT ';

export type WebkitSmokeSkipReason =
  | 'non_linux_platform'
  | 'missing_xvfb_run'
  | 'missing_webkitgtk';

export type WebkitSmokeEnvironment =
  | { available: true; xvfbBin: string; webkitCheck: string }
  | { available: false; reason: WebkitSmokeSkipReason; message: string };

export type WebkitSmokeProbeError = {
  kind: string;
  message: string;
};

export type WebkitSmokeProbeResult = {
  mounted: boolean;
  rootChildren: number;
  prototypeFrozen: boolean;
  route: string;
  workspaceReady: boolean;
  agentDeskMounted: boolean;
  serviceUnavailable: boolean;
  errorBoundaryTriggered: boolean;
  errorCount: number;
  errors: WebkitSmokeProbeError[];
  elapsedMs: number;
};

export type WebkitSmokeRunResult =
  | {
      status: 'skipped';
      reason: WebkitSmokeSkipReason;
      message: string;
    }
  | {
      status: 'passed';
      spawnedPid: number;
      survivingHostPids: number;
      survivingHarnessPids: number;
      probe: WebkitSmokeProbeResult;
    };

export type ParsedWebkitSmokeArgs =
  | { ok: true; help: boolean; binaryPath?: string; localAppData?: string; requireWorkspace: boolean }
  | { ok: false; error: string };

export function parseWebkitSmokeArgs(argv: readonly string[]): ParsedWebkitSmokeArgs {
  let help = false;
  let binaryPath: string | undefined;
  let localAppData: string | undefined;
  let requireWorkspace = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--binary') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { ok: false, error: '--binary requires a path' };
      binaryPath = next;
      i += 1;
    } else if (arg === '--local-app-data') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { ok: false, error: '--local-app-data requires a directory' };
      localAppData = next;
      i += 1;
    } else if (arg === '--allow-no-workspace') {
      requireWorkspace = false;
    } else {
      return { ok: false, error: `unknown argument: ${arg}` };
    }
  }
  return { ok: true, help, binaryPath, localAppData, requireWorkspace };
}

function defaultWhich(name: string): string | null {
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  const out = (res.stdout ?? '').trim();
  return res.status === 0 && out ? out : null;
}

function defaultCheckWebkitGtk(): string | null {
  const pkg = spawnSync('pkg-config', ['--modversion', 'webkit2gtk-4.1'], { encoding: 'utf8' });
  if (pkg.status === 0 && (pkg.stdout ?? '').trim()) {
    return `webkit2gtk-4.1 ${(pkg.stdout ?? '').trim()}`;
  }
  const ld = spawnSync('ldconfig', ['-p'], { encoding: 'utf8' });
  if (ld.status === 0 && /libwebkit2gtk-4\.1\.so/.test(ld.stdout ?? '')) {
    return 'libwebkit2gtk-4.1.so (ldconfig)';
  }
  return null;
}

export function detectWebkitSmokeEnvironment(deps: {
  platform?: NodeJS.Platform;
  whichBinary?: (name: string) => string | null;
  checkWebkitGtk?: () => string | null;
} = {}): WebkitSmokeEnvironment {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'linux') {
    return {
      available: false,
      reason: 'non_linux_platform',
      message: `SKIP: Tauri WebKitGTK Xvfb smoke requires Linux (current platform: ${platform}).`,
    };
  }
  const xvfbBin = (deps.whichBinary ?? defaultWhich)('xvfb-run');
  if (!xvfbBin) {
    return {
      available: false,
      reason: 'missing_xvfb_run',
      message: 'SKIP: xvfb-run is not available on PATH; install xvfb to run the Tauri WebKit GUI smoke.',
    };
  }
  const webkitCheck = (deps.checkWebkitGtk ?? defaultCheckWebkitGtk)();
  if (!webkitCheck) {
    return {
      available: false,
      reason: 'missing_webkitgtk',
      message: 'SKIP: WebKitGTK (webkit2gtk-4.1 / libwebkit2gtk-4.1.so) is absent; install WebKitGTK to run the Tauri WebKit GUI smoke.',
    };
  }
  return { available: true, xvfbBin, webkitCheck };
}

export function parseWebkitSmokeResult(output: string): WebkitSmokeProbeResult | null {
  const line = output
    .split(/\r?\n/)
    .map((row) => row.trim())
    .find((row) => row.startsWith(WEBKIT_SMOKE_STDOUT_PREFIX));
  if (!line) return null;
  const raw = line.slice(WEBKIT_SMOKE_STDOUT_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const r = parsed as Record<string, unknown>;
  if (
    typeof r.mounted !== 'boolean'
    || typeof r.rootChildren !== 'number'
    || !Number.isFinite(r.rootChildren)
    || typeof r.errorCount !== 'number'
    || !Number.isFinite(r.errorCount)
  ) {
    return null;
  }
  const errorsRaw = Array.isArray(r.errors) ? r.errors : [];
  const errors: WebkitSmokeProbeError[] = errorsRaw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((item) => ({
      kind: typeof item.kind === 'string' ? item.kind : 'Error',
      message: typeof item.message === 'string' ? item.message : '',
    }));

  return {
    mounted: r.mounted,
    rootChildren: r.rootChildren,
    prototypeFrozen: r.prototypeFrozen === true,
    route: typeof r.route === 'string' ? r.route : '/',
    workspaceReady: r.workspaceReady === true,
    agentDeskMounted: r.agentDeskMounted === true,
    serviceUnavailable: r.serviceUnavailable === true,
    errorBoundaryTriggered: r.errorBoundaryTriggered === true,
    errorCount: r.errorCount,
    errors,
    elapsedMs: typeof r.elapsedMs === 'number' && Number.isFinite(r.elapsedMs) ? r.elapsedMs : 0,
  };
}

export function validateWebkitSmokeResult(
  probe: WebkitSmokeProbeResult,
  opts: { requireWorkspace?: boolean } = {},
): void {
  if (probe.errorCount !== 0 || probe.errors.length !== 0) {
    const summary = probe.errors.map((e) => `${e.kind}: ${e.message}`).join('; ');
    throw new Error(`Tauri WebKit reported ${probe.errorCount} JS exception(s): ${summary || 'unknown'}`);
  }
  if (!probe.mounted || probe.rootChildren <= 0) {
    throw new Error(`Tauri WebKit #root did not mount (mounted=${probe.mounted}, rootChildren=${probe.rootChildren})`);
  }
  if (!probe.prototypeFrozen) {
    throw new Error('Tauri WebKit Object.prototype was not frozen (freezePrototype invariant failed)');
  }
  if (probe.errorBoundaryTriggered) {
    throw new Error('React ErrorBoundary tripped during Tauri WebKit GUI smoke');
  }
  if (opts.requireWorkspace && !probe.workspaceReady) {
    throw new Error(
      `Tauri WebKit #root mounted but workspace shell did not settle to ready `
      + `(serviceUnavailable=${probe.serviceUnavailable}, route=${probe.route})`,
    );
  }
}

function isNousHostCommand(command: string): boolean {
  return command.split(/\s+/).some((token) => token === 'nous-host' || token.endsWith('/nous-host'));
}

function nousHostPids(rows: readonly ProcessRow[]): number[] {
  return rows.filter((row) => isNousHostCommand(row.command)).map((row) => row.pid);
}

function mockHarnessPids(rows: readonly ProcessRow[]): number[] {
  return rows
    .filter((row) => row.command.includes('mock-cursor-golden') || row.command.includes('mock-agy-golden'))
    .map((row) => row.pid);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function startStubControlPlane(appDataRoot: string): Promise<{ port: number; close: () => Promise<void> }> {
  const token = randomBytes(32).toString('hex');
  const held = new Set<ServerResponse>();
  const server: Server = createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
      return;
    }
    if (pathname.startsWith('/api/events')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      held.add(res);
      res.on('close', () => held.delete(res));
      return;
    }

    const body =
      pathname === '/api/host-control/session/bootstrap'
        ? { projectSlug: 'nous', sessionToken: 'webkit-smoke-session' }
        : pathname === '/api/project'
          ? { activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] }
          : pathname === '/api/projects'
            ? { activeProject: 'nous', projects: [{ slug: 'nous', label: 'nous' }] }
            : pathname === '/api/session'
              ? { projectSlug: 'nous', sessionToken: 'webkit-smoke-session' }
              : pathname === '/api/lifecycle/recent-work'
                ? { state: 'ready', projectSlug: 'nous', projectId: '00000000-0000-4000-8000-000000000001', entries: [], count: 0 }
                : pathname === '/api/lifecycle/workspace-projection'
                  ? { state: 'unavailable', reason: 'smoke_stub' }
                  : pathname === '/api/artifacts'
                    ? { artifacts: [], count: 0 }
                    : pathname === '/api/knowledge/overview'
                      ? {
                          state: 'ready',
                          contractVersion: 'knowledge_k3_overview/v1',
                          projectSlug: 'nous',
                          projectId: '00000000-0000-4000-8000-000000000001',
                          publishedCount: 0,
                          publishedByTier: { A: 0, B: 0, C: 0 },
                          heldCount: 0,
                          discussionRequiredCount: 0,
                          heldCandidates: [],
                          limit: 50,
                          truncated: false,
                        }
                      : {};
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });

  const port = await new Promise<number>((resolvePort, rejectPort) => {
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        rejectPort(new Error('failed to bind webkit smoke stub server'));
        return;
      }
      resolvePort(addr.port);
    });
  });

  const nousDir = join(appDataRoot, 'nous');
  mkdirSync(nousDir, { recursive: true });
  const endpointFile = join(nousDir, 'host-endpoint.json');
  writeFileSync(endpointFile, JSON.stringify({ bind: '127.0.0.1', port, token }), { mode: 0o600 });
  chmodSync(endpointFile, 0o600);

  return {
    port,
    close: async () => {
      for (const r of held) r.destroy();
      held.clear();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export async function runWebkitGuiSmoke(opts: {
  binaryPath?: string;
  localAppData?: string;
  serverPort?: number;
  requireWorkspace?: boolean;
  timeoutMs?: number;
} = {}): Promise<WebkitSmokeRunResult> {
  const envCheck = detectWebkitSmokeEnvironment();
  if (!envCheck.available) {
    return {
      status: 'skipped',
      reason: envCheck.reason,
      message: envCheck.message,
    };
  }

  const log = createDesktopLogger();
  let binaryPath = opts.binaryPath;
  if (!binaryPath) {
    const distBuild = await ensureDistBuild({
      repoRoot: REPO_ROOT,
      dev: false,
      smoke: false,
      env: process.env,
      log,
    });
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
    binaryPath = hostBin.binaryPath;
  }

  const xvfbRoot = mkdtempSync(join(tmpdir(), 'nous-webkit-smoke-'));
  const xvfbHome = join(xvfbRoot, 'home');
  const xvfbCwd = join(xvfbRoot, 'cwd');
  const stubAppData = join(xvfbRoot, 'appdata');
  mkdirSync(xvfbHome, { recursive: true });
  mkdirSync(xvfbCwd, { recursive: true });
  mkdirSync(stubAppData, { recursive: true });

  let stubServer: { port: number; close: () => Promise<void> } | null = null;
  let effectiveAppData = opts.localAppData;
  let effectivePort = opts.serverPort;
  if (!effectiveAppData) {
    stubServer = await startStubControlPlane(stubAppData);
    effectiveAppData = stubAppData;
    effectivePort = stubServer.port;
  }

  const beforeHost = nousHostPids(listProcessCommands());
  const beforeHarness = mockHarnessPids(listProcessCommands());

  const child = spawn(envCheck.xvfbBin, ['-a', '-s', '-screen 0 1280x800x24', binaryPath], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: xvfbHome,
      XDG_CONFIG_HOME: join(xvfbHome, '.config'),
      XDG_DATA_HOME: join(xvfbHome, '.local', 'share'),
      XDG_CACHE_HOME: join(xvfbHome, '.cache'),
      LOCALAPPDATA: effectiveAppData,
      NOUS_HARNESS: 'cursor-agent',
      NOUS_HARNESS_CWD: xvfbCwd,
      NOUS_WEBKIT_SMOKE: '1',
      LIBGL_ALWAYS_SOFTWARE: '1',
      WEBKIT_DISABLE_DMABUF_RENDERER: '1',
    },
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    if (stdoutBuf.length < 16_384) stdoutBuf += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderrBuf.length < 8_192) stderrBuf += chunk.toString('utf8');
  });

  try {
    const timeoutMs = opts.timeoutMs ?? 25_000;
    const deadline = Date.now() + timeoutMs;
    let spawnedPid: number | null = null;
    let probe: WebkitSmokeProbeResult | null = null;

    while (Date.now() < deadline) {
      if (spawnedPid === null) {
        const newHosts = leakedPids(beforeHost, nousHostPids(listProcessCommands()));
        if (newHosts.length > 0) spawnedPid = newHosts[0]!;
      }
      probe = parseWebkitSmokeResult(stdoutBuf);
      if (probe) break;
      if (child.exitCode !== null) {
        throw new Error(
          `xvfb-run nous-host exited early (code=${child.exitCode}) before emitting WebKit smoke result: ${stderrBuf.trim()}`,
        );
      }
      await delay(100);
    }

    if (!probe) {
      throw new Error(
        `nous-host did not emit ${WEBKIT_SMOKE_STDOUT_PREFIX} within ${timeoutMs}ms `
        + `(stdout=${stdoutBuf.trim().slice(-400)}, stderr=${stderrBuf.trim().slice(-400)})`,
      );
    }
    if (spawnedPid === null) {
      const newHosts = leakedPids(beforeHost, nousHostPids(listProcessCommands()));
      spawnedPid = newHosts[0] ?? child.pid ?? 0;
    }

    validateWebkitSmokeResult(probe, { requireWorkspace: opts.requireWorkspace ?? true });

    if (effectivePort) {
      const health = await fetch(`http://127.0.0.1:${effectivePort}/api/health`);
      if (health.status !== 200) {
        throw new Error(`server /api/health returned ${health.status} while nous-host running`);
      }
    }

    // Send SIGTERM directly to nous-host, then tear down xvfb-run cleanly.
    if (spawnedPid > 0) {
      try {
        process.kill(spawnedPid, 'SIGTERM');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
      }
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
      status: 'passed',
      spawnedPid,
      survivingHostPids: survivingHost.length,
      survivingHarnessPids: survivingHarness.length,
      probe,
    };
  } finally {
    await stopChildProcessTree(child, { graceMs: 3_000 }).catch(() => undefined);
    await stubServer?.close().catch(() => undefined);
    rmSync(xvfbRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const parsed = parseWebkitSmokeArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`webkit-smoke: ${parsed.error}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(
      'Usage: tsx scripts/acceptance/webkit-smoke.ts [--binary <path>] [--local-app-data <dir>] [--allow-no-workspace]\n',
    );
    process.exitCode = 0;
    return;
  }
  try {
    const result = await runWebkitGuiSmoke({
      binaryPath: parsed.binaryPath,
      localAppData: parsed.localAppData,
      requireWorkspace: parsed.requireWorkspace,
    });
    if (result.status === 'skipped') {
      process.stdout.write(`${result.message}\n`);
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = 0;
  } catch (err) {
    process.stderr.write(
      `webkit-smoke FAILED: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
