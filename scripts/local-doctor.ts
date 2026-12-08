#!/usr/bin/env tsx
/** Read-only local setup diagnostics. Does not load .env, connect to PostgreSQL,
 * run migrations, start services, certify acceptance/runtime readiness, or probe
 * harness login. */
import {
  execFile,
  spawn as childSpawn,
  spawnSync,
  type ChildProcess,
  type ExecFileOptions,
} from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pgBinDir } from './acceptance/local-pg.js';
import { ACCEPTANCE_TARGET, validateAcceptanceDatabaseUrl } from './acceptance/guard.js';

// Release baseline: the current Node Active LTS (26.x "Lithium"). Must match
// package.json engines.node and .nvmrc; a regression test fences drift.
export const NODE_REQUIREMENT = '>=26.14.0';
export function supportsNode(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [, major, minor] = match.map(Number);
  return (major === 26 && minor >= 14) || major > 26;
}

/** D-US20-002 (supersedes D-US20-001). Bounds `--version` and `acp --help`. Login is not probed. */
export const ACP_PROBE_TIMEOUT_MS = 2000;
export const ACP_PROBE_MAX_BUFFER = 4096;
const MAX_PATH_ENTRIES = 128;
const DEFAULT_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD'];
const SAFE_WINDOWS_EXTENSIONS = new Set(DEFAULT_PATHEXT);
const WINDOWS_SHELL_META = /([()\][%!^"`<>&|;,= \t*?])/g;
const UNSAFE_WINDOWS_SHIM_PATH = /[\0\r\n"%]/;
const PRESENT_HARNESS_CODES = new Set(['acp_capable', 'acp_probe_failed', 'version_probe_failed']);

type PortResult = 'reachable' | 'unreachable' | 'timeout';
type ClaudeResult = 'available' | 'unavailable';
export const ACP_HARNESS_NAMES = ['cursor-agent', 'agy'] as const;
export type AcpHarnessName = (typeof ACP_HARNESS_NAMES)[number];
export type DoctorFs = {
  stat: (candidate: string) => { isFile: boolean; mode: number } | null;
};
export type AcpHarnessObservation = {
  name: AcpHarnessName;
  found: boolean;
  acp: boolean;
  path?: string;
  version?: string;
  probeError?: boolean;
};
export type DoctorDependencies = {
  nodeVersion: string;
  env: Readonly<NodeJS.ProcessEnv>;
  envFileExists: () => boolean;
  resolveDependency: (name: string) => string;
  findPostgres: () => string;
  probePort: () => Promise<PortResult>;
  probeClaude: () => Promise<ClaudeResult>;
  probeAcpHarnesses: () => Promise<readonly AcpHarnessObservation[]>;
};
type Check = {
  id: string;
  status: 'pass' | 'fail' | 'warn' | 'info';
  code: string;
  hint: string;
  version?: string;
  path?: string;
};
export type DoctorReport = { scope: 'local_setup_only'; checks: Check[]; exitCode: 0 | 1 };

/** TCP handshake only; no protocol bytes, database credentials, or SQL sent. */
export function probeAcceptancePort(connect: () => Socket = () => createConnection({
  host: ACCEPTANCE_TARGET.host, port: ACCEPTANCE_TARGET.port,
})): Promise<PortResult> {
  return new Promise((resolve) => {
    let socket: Socket | undefined;
    let settled = false;
    const finish = (result: PortResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish('timeout'), 500);
    try {
      socket = connect();
      socket.once('connect', () => finish('reachable'));
      socket.once('error', () => finish('unreachable'));
      socket.once('close', () => finish('unreachable'));
    } catch { finish('unreachable'); }
  });
}

/**
 * Absolute path to the native Claude executable inside the installed npm
 * package. npm only puts wrapper shims (`claude`, `claude.cmd`, `claude.ps1`)
 * on PATH, so a PATH lookup alone reports "unavailable" on a perfectly working
 * install. Resolving the package gives the real binary, which is what we are
 * allowed to execute. Throws when the package or binary is absent.
 */
export const CLAUDE_BINARY_NAME = process.platform === 'win32' ? 'claude.exe' : 'claude';

/**
 * Where npm places the Claude CLI's own executable inside its package. Declared
 * here, in tooling, and imported by the test: `architecture/src` is fenced by
 * the non-host-lifecycle guard from naming the host package at all, and the
 * lifecycle runtime has no business knowing this path. Diagnostics only — this
 * is used to run `--version`, never to start a host or an agent.
 */
export const CLAUDE_PACKAGE_BINARY = `@anthropic-ai/claude-code/bin/${CLAUDE_BINARY_NAME}`;

export function nativeClaudePath(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  const suffix = CLAUDE_PACKAGE_BINARY;
  // The shim's own directory locates the package without ever running it:
  // npm-global puts the package in `<dir>/node_modules`, a local dependency
  // puts the shim in `node_modules/.bin` with the package one level up.
  const entries = (env.PATH ?? env.Path ?? '').split(process.platform === 'win32' ? ';' : ':');
  // Bounded: a pathological PATH must not turn a diagnostic into a long scan.
  for (const entry of entries.slice(0, 128)) {
    if (!entry) continue;
    // Separators are normalised and the parent is taken by dropping the last
    // segment rather than appending `..`, so every candidate is a plain path
    // that can be compared and probed without resolution against the cwd.
    const base = entry.replace(/\\/g, '/').replace(/\/+$/, '');
    const parent = base.slice(0, base.lastIndexOf('/'));
    const candidates = [`${base}/node_modules/${suffix}`];
    if (parent) candidates.push(`${parent}/${suffix}`);
    for (const candidate of candidates) if (exists(candidate)) return candidate;
  }
  throw new Error('claude_binary_absent');
}

/** No shell or .cmd wrapper on Windows; use the native Claude executable.
 * PATH first, then the installed package's own binary. Both attempts execute a
 * native executable with `shell: false`; a shim is never run.
 * Only success/failure leaves this function, never subprocess output. */
export function probeClaude(
  run: typeof execFile = execFile,
  resolveNative: () => string = () => nativeClaudePath(),
): Promise<ClaudeResult> {
  const attempt = (command: string) => new Promise<ClaudeResult>((resolve) => {
    try {
      run(command, ['--version'], {
        timeout: ACP_PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: ACP_PROBE_MAX_BUFFER,
        windowsHide: true, shell: false,
      }, (error) => resolve(error ? 'unavailable' : 'available'));
    } catch { resolve('unavailable'); }
  });
  return attempt(process.platform === 'win32' ? 'claude.exe' : 'claude').then((onPath) => {
    if (onPath === 'available') return onPath;
    // Resolution failure is an absent install, not an error worth surfacing:
    // no path, message, or stack from either attempt may leave this function.
    let native: string;
    try { native = resolveNative(); } catch { return 'unavailable'; }
    return attempt(native);
  });
}

const defaultFs: DoctorFs = {
  stat(candidate) {
    try {
      const info = statSync(candidate);
      return { isFile: info.isFile(), mode: info.mode };
    } catch {
      return null;
    }
  },
};

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function readEnvLast(env: Readonly<NodeJS.ProcessEnv>, name: string): string | undefined {
  let found: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === name && value !== undefined) found = value;
  }
  return found;
}

function normalizeDir(entry: string): string {
  let value = entry.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
  if (!value || /[\0\r\n]/.test(value)) return '';
  const stripped = value.replace(/[\\/]+$/, '');
  if (stripped.length === 0) return value;
  if (/^[A-Za-z]:$/.test(stripped) && /[\\/]$/.test(value)) return `${stripped}\\`;
  return stripped;
}

function pathList(env: Readonly<NodeJS.ProcessEnv>, platform: NodeJS.Platform): string[] {
  const api = pathApi(platform);
  const raw = platform === 'win32' ? (readEnvLast(env, 'PATH') ?? '') : (env.PATH ?? '');
  const delimiter = platform === 'win32' ? ';' : ':';
  const dirs: string[] = [];
  for (const part of raw.split(delimiter)) {
    const dir = normalizeDir(part);
    if (!dir || !api.isAbsolute(dir)) continue;
    dirs.push(dir);
    if (dirs.length >= MAX_PATH_ENTRIES) break;
  }
  return dirs;
}

function windowsExtensions(env: Readonly<NodeJS.ProcessEnv>): string[] {
  const raw = readEnvLast(env, 'PATHEXT');
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_PATHEXT];
  const parsed: string[] = [];
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const ext = (trimmed.startsWith('.') ? trimmed : `.${trimmed}`).toUpperCase();
    if (!SAFE_WINDOWS_EXTENSIONS.has(ext) || parsed.includes(ext)) continue;
    parsed.push(ext);
  }
  return parsed;
}

function commandNames(name: string, platform: NodeJS.Platform, extensions: readonly string[]): string[] {
  if (platform !== 'win32') return [name];
  const names: string[] = [];
  for (const ext of extensions) {
    const upper = `${name}${ext}`;
    const lower = `${name}${ext.toLowerCase()}`;
    if (!names.includes(upper)) names.push(upper);
    if (!names.includes(lower)) names.push(lower);
  }
  return names;
}

function runnable(
  info: { isFile: boolean; mode: number } | null,
  candidate: string,
  platform: NodeJS.Platform,
  extensions: readonly string[],
): boolean {
  if (!info?.isFile) return false;
  if (platform !== 'win32') return (info.mode & 0o111) !== 0;
  return extensions.includes(path.win32.extname(candidate).toUpperCase());
}

function safeStat(fs: DoctorFs, candidate: string): { isFile: boolean; mode: number } | null {
  try { return fs.stat(candidate); } catch { return null; }
}

function findInDirectory(
  dir: string,
  name: AcpHarnessName,
  platform: NodeJS.Platform,
  extensions: readonly string[],
  fs: DoctorFs,
): string | null {
  const api = pathApi(platform);
  for (const candidate of commandNames(name, platform, extensions)) {
    const full = api.join(dir, candidate);
    if (runnable(safeStat(fs, full), full, platform, extensions)) return full;
  }
  return null;
}

function dirKey(dir: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? dir.toLowerCase() : dir;
}

function safeHome(): string {
  try { return homedir(); } catch { return ''; }
}

function knownInstallDirs(name: AcpHarnessName, env: Readonly<NodeJS.ProcessEnv>, platform: NodeJS.Platform): string[] {
  const api = pathApi(platform);
  const dirs: string[] = [];
  if (platform === 'win32') {
    const profile = (readEnvLast(env, 'USERPROFILE') ?? readEnvLast(env, 'HOME') ?? '').trim();
    const configuredLocal = readEnvLast(env, 'LOCALAPPDATA')?.trim();
    const local = configuredLocal || (profile ? api.join(profile, 'AppData', 'Local') : '');
    if (local) dirs.push(name === 'agy' ? api.join(local, 'agy', 'bin') : api.join(local, 'cursor-agent'));
    if (profile) dirs.push(api.join(profile, '.local', 'bin'));
  } else {
    const home = (env.HOME ?? '').trim() || safeHome();
    if (home) dirs.push(api.join(home, '.local', 'bin'));
  }
  return dirs.map(normalizeDir).filter((dir) => dir.length > 0 && api.isAbsolute(dir));
}

/** PATH order first. A non-file or non-executable candidate falls through to the next entry,
 * then to the vendor install directory. */
export function resolveAcpHarness(name: AcpHarnessName, input: {
  env: Readonly<NodeJS.ProcessEnv>;
  fs: DoctorFs;
  platform?: NodeJS.Platform;
}): string | null {
  const platform = input.platform ?? process.platform;
  const extensions = platform === 'win32' ? windowsExtensions(input.env) : [];
  const seen = new Set<string>();
  for (const dir of [...pathList(input.env, platform), ...knownInstallDirs(name, input.env, platform)]) {
    const key = dirKey(dir, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    const found = findInDirectory(dir, name, platform, extensions, input.fs);
    if (found) return found;
  }
  return null;
}

function escapeWindowsCommand(binary: string): string {
  return path.win32.normalize(binary).replace(WINDOWS_SHELL_META, '^$1');
}

function escapeWindowsShellArg(arg: string): string {
  let escaped = arg.replace(/(\\*)"/g, '$1$1\\"');
  escaped = escaped.replace(/(\\*)$/, '$1$1');
  escaped = `"${escaped}"`;
  return escaped.replace(WINDOWS_SHELL_META, '^$1');
}

function isAbsoluteWindowsPath(candidate: string): boolean {
  return !/[\0\r\n]/.test(candidate)
    && path.win32.isAbsolute(candidate)
    && /^[A-Za-z]:[\\/]/.test(candidate);
}

function windowsSystemRoot(env: Readonly<NodeJS.ProcessEnv>): string {
  const raw = readEnvLast(env, 'SYSTEMROOT')?.trim();
  if (raw && isAbsoluteWindowsPath(raw)) return raw;
  return 'C:\\Windows';
}

function commandInterpreter(env: Readonly<NodeJS.ProcessEnv>): string {
  const comSpec = readEnvLast(env, 'COMSPEC')?.trim();
  if (comSpec && isAbsoluteWindowsPath(comSpec) && /[\\/]cmd\.exe$/i.test(comSpec)) {
    return comSpec;
  }
  return path.win32.join(windowsSystemRoot(env), 'System32', 'cmd.exe');
}

function windowsTaskkill(env: Readonly<NodeJS.ProcessEnv>): string {
  return path.win32.join(windowsSystemRoot(env), 'System32', 'taskkill.exe');
}

export function killProbeProcessTree(
  pid: number | undefined,
  child: Pick<ChildProcess, 'kill'> | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
  runSync: typeof spawnSync = spawnSync,
  killPid: typeof process.kill = process.kill,
): void {
  if (typeof pid === 'number' && pid > 0) {
    if (platform === 'win32') {
      try {
        runSync(windowsTaskkill(env), ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        // Fall through to direct kill below.
      }
    } else {
      try {
        killPid(-pid, 'SIGKILL');
      } catch {
        // Process group may already have exited.
      }
    }
  }
  try {
    child?.kill('SIGKILL');
  } catch {
    // Process may already have exited.
  }
}

type ProbeArgv = readonly ['--version'] | readonly ['acp', '--help'];

function runDetachedProbe(
  command: string,
  commandArgs: readonly string[],
  options: ExecFileOptions,
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let aborted = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const chunks: Buffer[] = [];
    let child: ChildProcess | undefined;
    let killFallbackTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killFallbackTimer) clearTimeout(killFallbackTimer);
      resolve({
        ok,
        stdout: ok ? Buffer.concat(chunks).toString('utf8') : '',
      });
    };

    const abortAndKill = () => {
      if (settled || aborted) return;
      aborted = true;
      clearTimeout(timer);
      killProbeProcessTree(child?.pid, child, env, platform);
      killFallbackTimer = setTimeout(() => {
        child?.stdout?.destroy();
        child?.stderr?.destroy();
        finish(false);
      }, 150);
      killFallbackTimer.unref?.();
    };

    const timer = setTimeout(abortAndKill, ACP_PROBE_TIMEOUT_MS);

    try {
      child = childSpawn(command, commandArgs, {
        env: options.env,
        shell: false,
        windowsHide: true,
        detached: platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch {
      finish(false);
      return;
    }

    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled || aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > ACP_PROBE_MAX_BUFFER) {
        abortAndKill();
        return;
      }
      chunks.push(buf);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled || aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrBytes += buf.length;
      if (stderrBytes > ACP_PROBE_MAX_BUFFER) {
        abortAndKill();
      }
    });

    child.once('error', () => finish(false));
    child.once('close', (code, signal) => {
      finish(!aborted && code === 0 && signal === null);
    });
  });
}

function invokeProbe(
  binary: string,
  args: ProbeArgv,
  env: Readonly<NodeJS.ProcessEnv>,
  spawn: typeof execFile | undefined,
  platform: NodeJS.Platform,
): Promise<{ ok: boolean; stdout: string }> {
  const script = platform === 'win32' && ['.cmd', '.bat'].includes(path.win32.extname(binary).toLowerCase());
  if (script && UNSAFE_WINDOWS_SHIM_PATH.test(binary)) {
    return Promise.resolve({ ok: false, stdout: '' });
  }
  const command = script ? commandInterpreter(env) : binary;
  const shellCommand = script
    ? [escapeWindowsCommand(binary), ...args.map(escapeWindowsShellArg)].join(' ')
    : '';
  const commandArgs = script ? ['/d', '/s', '/c', `"${shellCommand}"`] : [...args];
  const options: ExecFileOptions = {
    timeout: ACP_PROBE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: ACP_PROBE_MAX_BUFFER,
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
    env: { ...env },
    ...(script ? { windowsVerbatimArguments: true } : {}),
  };
  if (!spawn || spawn === execFile) {
    return runDetachedProbe(command, commandArgs, options, env, platform);
  }
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    try {
      child = spawn(command, commandArgs, options, (error, stdout) => {
        if (error && (error.killed || error.signal === 'SIGKILL')) {
          killProbeProcessTree(child?.pid, child, env, platform);
        }
        resolve({ ok: !error, stdout: typeof stdout === 'string' ? stdout : '' });
      });
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });
}

function versionFrom(stdout: string): string | null {
  const line = (stdout.split(/\r?\n/, 1)[0] ?? '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 160);
  return line.length > 0 ? line : null;
}

async function probeBinary(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  spawn: typeof execFile | undefined,
  platform: NodeJS.Platform,
): Promise<{ version: string | null; acp: boolean }> {
  const version = await invokeProbe(binary, ['--version'], env, spawn, platform);
  const parsed = version.ok ? versionFrom(version.stdout) : null;
  if (!parsed) return { version: null, acp: false };
  const acp = await invokeProbe(binary, ['acp', '--help'], env, spawn, platform);
  return { version: parsed, acp: acp.ok };
}

async function observeHarness(
  name: AcpHarnessName,
  env: Readonly<NodeJS.ProcessEnv>,
  fs: DoctorFs,
  spawn: typeof execFile | undefined,
  platform: NodeJS.Platform,
): Promise<AcpHarnessObservation> {
  try {
    const binary = resolveAcpHarness(name, { env, fs, platform });
    if (!binary) return { name, found: false, acp: false };
    const probed = await probeBinary(binary, env, spawn, platform);
    return {
      name,
      found: true,
      path: binary,
      acp: probed.acp,
      ...(probed.version ? { version: probed.version } : {}),
    };
  } catch {
    return { name, found: false, acp: false, probeError: true };
  }
}

export function probeAcpHarnesses(options: {
  env?: Readonly<NodeJS.ProcessEnv>;
  fs?: DoctorFs;
  spawn?: typeof execFile;
  platform?: NodeJS.Platform;
} = {}): Promise<AcpHarnessObservation[]> {
  const env = options.env ?? process.env;
  const fs = options.fs ?? defaultFs;
  const platform = options.platform ?? process.platform;
  return Promise.all(ACP_HARNESS_NAMES.map((name) => observeHarness(name, env, fs, options.spawn, platform)));
}

function sanitizeVersion(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const line = value.split(/\r?\n/, 1)[0] ?? '';
  const cleaned = line.replace(/[^\x20-\x7E]/g, '').trim().slice(0, 160);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizePath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/[\0\r\n]/g, '').trim().slice(0, 4096);
  return cleaned.length > 0 ? cleaned : undefined;
}

function harnessReport(name: AcpHarnessName, item: AcpHarnessObservation | undefined): Check {
  if (!item || item.probeError) {
    return item?.probeError
      ? {
        id: name, status: 'warn', code: 'probe_failed',
        hint: 'Harness probe failed before a result was recorded. Authentication is not checked.',
      }
      : { id: name, status: 'info', code: 'not_found', hint: 'Not on PATH or in known install directories.' };
  }
  const executable = item.found ? sanitizePath(item.path) : undefined;
  if (!executable) return { id: name, status: 'info', code: 'not_found', hint: 'Not on PATH or in known install directories.' };
  const version = sanitizeVersion(item.version);
  if (!version) {
    return {
      id: name, status: 'warn', code: 'version_probe_failed', path: executable,
      hint: `Found at ${executable}, but --version did not succeed. Authentication is not checked.`,
    };
  }
  if (!item.acp) {
    return {
      id: name, status: 'warn', code: 'acp_probe_failed', version, path: executable,
      hint: `Found ${version} at ${executable}, but acp --help did not succeed. Authentication is not checked.`,
    };
  }
  return {
    id: name, status: 'pass', code: 'acp_capable', version, path: executable,
    hint: `ACP-capable ${version} at ${executable}. Version and acp --help only; authentication is not checked.`,
  };
}

function harnessChecks(observations: readonly AcpHarnessObservation[]): Check[] {
  const byName = new Map(observations.map((item) => [item.name, item]));
  const reported = ACP_HARNESS_NAMES.map((name) => harnessReport(name, byName.get(name)));
  const present = reported.some((item) => PRESENT_HARNESS_CODES.has(item.code));
  if (present) {
    return reported.map((item) => item.code === 'not_found'
      ? { ...item, status: 'info', hint: 'Not on PATH or in known install directories.' }
      : item);
  }
  return reported.map((item) => item.code === 'probe_failed'
    ? { ...item, status: 'fail' }
    : {
      ...item,
      status: 'fail',
      hint: 'Not on PATH or in known install directories. The ACP desk needs cursor-agent or agy.',
    });
}

function defaults(): DoctorDependencies {
  const require = createRequire(import.meta.url);
  return {
    nodeVersion: process.versions.node,
    env: process.env,
    envFileExists: () => existsSync(fileURLToPath(new URL('../.env', import.meta.url))),
    resolveDependency: (name) => require.resolve(name),
    findPostgres: () => pgBinDir(),
    probePort: () => probeAcceptancePort(),
    probeClaude: () => probeClaude(),
    probeAcpHarnesses: () => probeAcpHarnesses(),
  };
}

export async function runDoctor(deps: DoctorDependencies = defaults()): Promise<DoctorReport> {
  const checks: Check[] = [];
  const add = (id: string, status: Check['status'], code: string, hint: string) => checks.push({ id, status, code, hint });
  const nodeOk = supportsNode(deps.nodeVersion);
  add('node', nodeOk ? 'pass' : 'fail', nodeOk ? 'supported' : 'unsupported', `Nous requires Node ${NODE_REQUIREMENT} (Active LTS baseline, see .nvmrc).`);
  for (const name of ['tsx', 'pg', 'vite']) {
    try {
      deps.resolveDependency(name);
      add(`dependency:${name}`, 'pass', 'resolvable', 'Package entry point resolves; execution is not tested.');
    } catch {
      add(`dependency:${name}`, 'fail', 'missing_dependency', 'Run npm ci in the primary checkout.');
    }
  }
  try {
    deps.findPostgres();
    add('postgres', 'pass', 'binaries_found', 'Required PostgreSQL executables found; initdb and server readiness are not tested.');
  } catch {
    add('postgres', 'fail', 'binaries_missing', 'Install PostgreSQL (macOS: brew install postgresql@18), or set NOUS_PG_BIN to its bin directory.');
  }
  const acceptanceUrl = deps.env.NOUS_ACCEPTANCE_DATABASE_URL;
  if (!acceptanceUrl) {
    add('acceptance-url', 'warn', 'missing_acceptance_url', 'Set NOUS_ACCEPTANCE_DATABASE_URL explicitly before acceptance; see scripts/acceptance/README.md.');
  } else {
    const validation = validateAcceptanceDatabaseUrl({ acceptanceUrl,
      developerUrl: deps.env.NOUS_DATABASE_URL, workerUrl: deps.env.NOUS_WORKER_DATABASE_URL });
    // Guard messages may include credentials or arbitrary input. Only fixed codes escape.
    add('acceptance-url', validation.ok ? 'pass' : 'fail', validation.ok ? 'guard_passed' : validation.error,
      'Only explicit process environment is checked; .env is not loaded. See scripts/acceptance/README.md.');
  }
  try {
    add('env-file', 'info', deps.envFileExists() ? 'present_not_loaded' : 'absent', 'Optional .env presence only; contents are never read.');
  } catch {
    add('env-file', 'info', 'presence_unknown', 'Could not determine optional .env presence.');
  }
  let port: PortResult | 'probe_failed';
  try { port = await deps.probePort(); } catch { port = 'probe_failed'; }
  add('acceptance-port', 'info', port, 'TCP only at 127.0.0.1:55433; does not establish PostgreSQL identity, ownership, or readiness.');
  let claude: ClaudeResult;
  try { claude = await deps.probeClaude(); } catch { claude = 'unavailable'; }
  add('claude', 'info', claude, 'Optional; legacy PTY target, the ACP desk uses cursor-agent or agy.');
  let observations: readonly AcpHarnessObservation[];
  try { observations = await deps.probeAcpHarnesses(); } catch {
    observations = ACP_HARNESS_NAMES.map((name) => ({ name, found: false, acp: false, probeError: true }));
  }
  for (const item of harnessChecks(observations)) checks.push(item);
  return { scope: 'local_setup_only', checks, exitCode: checks.some((item) => item.status === 'fail') ? 1 : 0 };
}

export async function doctorCli(args: string[], deps?: DoctorDependencies): Promise<{ output: string; exitCode: 0 | 1 | 2 }> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--json' && args[0] !== '--help')) {
    return { output: 'Usage: npm run doctor -- [--json|--help]\n', exitCode: 2 };
  }
  if (args[0] === '--help') return { output: 'Usage: npm run doctor -- [--json|--help]\nRead-only local setup checks; no runtime or acceptance certification.\n', exitCode: 0 };
  const report = await runDoctor(deps);
  return { output: args[0] === '--json' ? `${JSON.stringify(report, null, 2)}\n`
    : `Nous local setup diagnostics\n${report.checks.map((item) => `[${item.status}] ${item.id}: ${item.code}\n  ${item.hint}`).join('\n')}\n`, exitCode: report.exitCode };
}

function isDirectEntry(): boolean {
  try { return !!process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url; }
  catch { return false; }
}
if (isDirectEntry()) {
  doctorCli(process.argv.slice(2)).then(({ output, exitCode }) => {
    process.stdout.write(output);
    process.exitCode = exitCode;
  }).catch(() => {
    process.stderr.write('Local setup diagnostics failed unexpectedly.\n');
    process.exitCode = 1;
  });
}
