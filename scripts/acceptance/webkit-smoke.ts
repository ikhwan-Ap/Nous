#!/usr/bin/env tsx
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Standalone Tauri WebKitGTK GUI smoke under `xvfb-run` (US-22).
 * Boots `nous-host` with `NOUS_WEBKIT_SMOKE=1` against an ephemeral authenticated
 * stub control plane, asserts `#root` mount, frozen `Object.prototype`, workspace
 * mount, 0 JS exceptions, and clean SIGTERM reap. Self-skips cleanly without xvfb/WebKitGTK.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leakedPids, listProcessCommands } from './cursor-acp-real-turn-smoke.js';
import { createDesktopLogger, ensureDistBuild, ensureHostBinary, stopChildProcessTree } from '../nous-desktop.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WEBKIT_SMOKE_STDOUT_PREFIX = 'NOUS_WEBKIT_SMOKE_RESULT ';

export type WebkitSmokeSkipReason = 'non_linux_platform' | 'missing_xvfb_run' | 'missing_webkitgtk';
export type WebkitSmokeEnvironment =
  | { available: true; xvfbBin: string; webkitCheck: string }
  | { available: false; reason: WebkitSmokeSkipReason; message: string };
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
  errors: Array<{ kind: string; message: string }>;
  elapsedMs: number;
};
export type WebkitSmokeRunResult =
  | { status: 'skipped'; reason: WebkitSmokeSkipReason; message: string }
  | { status: 'passed'; spawnedPid: number; survivingHostPids: number; probe: WebkitSmokeProbeResult };

const STUB_ROUTES: Record<string, unknown> = {
  '/api/host-control/session/bootstrap': { projectSlug: 'nous', sessionToken: 'webkit-smoke-session' },
  '/api/project': { activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] },
  '/api/projects': { activeProject: 'nous', projects: [{ slug: 'nous', label: 'nous' }] },
  '/api/session': { projectSlug: 'nous', sessionToken: 'webkit-smoke-session' },
  '/api/lifecycle/recent-work': { state: 'ready', projectSlug: 'nous', projectId: '00000000-0000-4000-8000-000000000001', entries: [], count: 0 },
  '/api/lifecycle/workspace-projection': { state: 'unavailable', reason: 'smoke_stub' },
  '/api/artifacts': { artifacts: [], count: 0 },
};

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const nousHostPids = () => listProcessCommands()
  .filter((r) => r.command.split(/\s+/).some((t) => t === 'nous-host' || t.endsWith('/nous-host')))
  .map((r) => r.pid);

export function parseWebkitSmokeArgs(
  argv: readonly string[],
): { ok: true; help: boolean; binaryPath?: string } | { ok: false; error: string } {
  let help = false;
  let binaryPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--binary') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) return { ok: false, error: '--binary requires a path' };
      binaryPath = next;
    } else return { ok: false, error: `unknown argument: ${arg}` };
  }
  return { ok: true, help, binaryPath };
}

function defaultWhich(name: string): string | null {
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  const out = (res.stdout ?? '').trim();
  return res.status === 0 && out ? out : null;
}

function defaultCheckWebkitGtk(): string | null {
  const pkg = spawnSync('pkg-config', ['--modversion', 'webkit2gtk-4.1'], { encoding: 'utf8' });
  if (pkg.status === 0 && (pkg.stdout ?? '').trim()) return `webkit2gtk-4.1 ${(pkg.stdout ?? '').trim()}`;
  const ld = spawnSync('ldconfig', ['-p'], { encoding: 'utf8' });
  return ld.status === 0 && /libwebkit2gtk-4\.1\.so/.test(ld.stdout ?? '') ? 'libwebkit2gtk-4.1.so (ldconfig)' : null;
}

export function detectWebkitSmokeEnvironment(deps: {
  platform?: NodeJS.Platform;
  whichBinary?: (name: string) => string | null;
  checkWebkitGtk?: () => string | null;
} = {}): WebkitSmokeEnvironment {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'linux') {
    return { available: false, reason: 'non_linux_platform', message: `SKIP: WebKitGTK Xvfb smoke requires Linux (got ${platform}).` };
  }
  const xvfbBin = (deps.whichBinary ?? defaultWhich)('xvfb-run');
  if (!xvfbBin) {
    return { available: false, reason: 'missing_xvfb_run', message: 'SKIP: xvfb-run is missing on PATH.' };
  }
  const webkitCheck = (deps.checkWebkitGtk ?? defaultCheckWebkitGtk)();
  if (!webkitCheck) {
    return { available: false, reason: 'missing_webkitgtk', message: 'SKIP: WebKitGTK (webkit2gtk-4.1) is absent.' };
  }
  return { available: true, xvfbBin, webkitCheck };
}

export function parseWebkitSmokeResult(output: string): WebkitSmokeProbeResult | null {
  const line = output.split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith(WEBKIT_SMOKE_STDOUT_PREFIX));
  if (!line) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(line.slice(WEBKIT_SMOKE_STDOUT_PREFIX.length)); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.mounted !== 'boolean' || typeof r.rootChildren !== 'number' || typeof r.errorCount !== 'number') return null;
  const errors = Array.isArray(r.errors)
    ? r.errors
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && !Array.isArray(e)))
      .map((e) => ({ kind: typeof e.kind === 'string' ? e.kind : 'Error', message: typeof e.message === 'string' ? e.message : '' }))
    : [];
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

export function validateWebkitSmokeResult(probe: WebkitSmokeProbeResult): void {
  if (probe.errorCount !== 0 || probe.errors.length !== 0) {
    throw new Error(`Tauri WebKit reported ${probe.errorCount} JS exception(s): ${probe.errors.map((e) => `${e.kind}: ${e.message}`).join('; ') || 'unknown'}`);
  }
  if (!probe.mounted || probe.rootChildren <= 0) {
    throw new Error(`Tauri WebKit #root did not mount (mounted=${probe.mounted}, rootChildren=${probe.rootChildren})`);
  }
  if (!probe.prototypeFrozen) throw new Error('Tauri WebKit Object.prototype was not frozen (freezePrototype invariant failed)');
  if (probe.errorBoundaryTriggered) throw new Error('React ErrorBoundary tripped during Tauri WebKit GUI smoke');
  if (!probe.workspaceReady) throw new Error(`Workspace shell did not settle (serviceUnavailable=${probe.serviceUnavailable}, route=${probe.route})`);
}

async function startStubControlPlane(appDataRoot: string): Promise<{ close: () => Promise<void> }> {
  const token = randomBytes(32).toString('hex');
  const held = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}'); return; }
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"unauthorized"}}'); return; }
    if (pathname.startsWith('/api/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': connected\n\n');
      held.add(res);
      res.on('close', () => held.delete(res));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(STUB_ROUTES[pathname] ?? {}));
  });
  const port = await new Promise<number>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') fail(new Error('failed to bind stub server'));
      else ok(addr.port);
    });
  });
  const dir = join(appDataRoot, 'nous');
  mkdirSync(dir, { recursive: true });
  const endpointFile = join(dir, 'host-endpoint.json');
  writeFileSync(endpointFile, JSON.stringify({ bind: '127.0.0.1', port, token }), { mode: 0o600 });
  chmodSync(endpointFile, 0o600);
  return {
    close: async () => {
      for (const r of held) r.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export async function runWebkitGuiSmoke(opts: { binaryPath?: string; timeoutMs?: number } = {}): Promise<WebkitSmokeRunResult> {
  const envCheck = detectWebkitSmokeEnvironment();
  if (!envCheck.available) return { status: 'skipped', reason: envCheck.reason, message: envCheck.message };

  let binaryPath = opts.binaryPath;
  if (!binaryPath) {
    const log = createDesktopLogger();
    const dist = await ensureDistBuild({ repoRoot: REPO_ROOT, dev: false, smoke: false, env: process.env, log });
    const buildEnv: NodeJS.ProcessEnv = { ...process.env };
    delete buildEnv.TAURI_CONFIG;
    binaryPath = (await ensureHostBinary({ repoRoot: REPO_ROOT, dev: false, release: false, distRebuilt: dist.rebuilt, env: buildEnv, log })).binaryPath;
  }

  const root = mkdtempSync(join(tmpdir(), 'nous-webkit-smoke-'));
  const home = join(root, 'home');
  const cwd = join(root, 'cwd');
  const appData = join(root, 'appdata');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(appData, { recursive: true });

  const stub = await startStubControlPlane(appData);
  const beforeHost = nousHostPids();
  const child = spawn(envCheck.xvfbBin, ['-a', '-s', '-screen 0 1280x800x24', binaryPath], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      LOCALAPPDATA: appData,
      NOUS_HARNESS: 'cursor-agent',
      NOUS_HARNESS_CWD: cwd,
      NOUS_WEBKIT_SMOKE: '1',
      LIBGL_ALWAYS_SOFTWARE: '1',
      WEBKIT_DISABLE_DMABUF_RENDERER: '1',
    },
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (c: Buffer) => { if (stdout.length < 16_384) stdout += c.toString('utf8'); });
  child.stderr?.on('data', (c: Buffer) => { if (stderr.length < 8_192) stderr += c.toString('utf8'); });

  try {
    const timeoutMs = opts.timeoutMs ?? 25_000;
    const deadline = Date.now() + timeoutMs;
    let spawnedPid: number | null = null;
    let probe: WebkitSmokeProbeResult | null = null;
    while (Date.now() < deadline) {
      spawnedPid ??= leakedPids(beforeHost, nousHostPids())[0] ?? null;
      probe = parseWebkitSmokeResult(stdout);
      if (probe) break;
      if (child.exitCode !== null) throw new Error(`nous-host exited early (code=${child.exitCode}): ${stderr.trim()}`);
      await delay(100);
    }
    if (!probe) throw new Error(`nous-host did not emit ${WEBKIT_SMOKE_STDOUT_PREFIX} within ${timeoutMs}ms (stderr=${stderr.trim().slice(-400)})`);
    validateWebkitSmokeResult(probe);

    spawnedPid ??= leakedPids(beforeHost, nousHostPids())[0] ?? child.pid ?? 0;
    if (spawnedPid > 0) {
      try { process.kill(spawnedPid, 'SIGTERM'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    }
    for (const end = Date.now() + 10_000; Date.now() < end && leakedPids(beforeHost, nousHostPids()).length > 0;) {
      await delay(100);
    }
    await stopChildProcessTree(child, { graceMs: 5_000 });
    await delay(250);

    const surviving = leakedPids(beforeHost, nousHostPids());
    if (surviving.length !== 0) throw new Error(`surviving nous-host PIDs after SIGTERM: ${surviving.join(', ')}`);
    return { status: 'passed', spawnedPid, survivingHostPids: 0, probe };
  } finally {
    await stopChildProcessTree(child, { graceMs: 3_000 }).catch(() => undefined);
    await stub.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const parsed = parseWebkitSmokeArgs(process.argv.slice(2));
  if (!parsed.ok) { process.stderr.write(`webkit-smoke: ${parsed.error}\n`); process.exitCode = 2; return; }
  if (parsed.help) { process.stdout.write('Usage: tsx scripts/acceptance/webkit-smoke.ts [--binary <path>]\n'); return; }
  try {
    const result = await runWebkitGuiSmoke({ binaryPath: parsed.binaryPath });
    if (result.status === 'skipped') process.stdout.write(`${result.message}\n`);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`webkit-smoke FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
