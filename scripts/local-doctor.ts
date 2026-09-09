#!/usr/bin/env tsx
/** Read-only local setup diagnostics. Does not load .env, connect to PostgreSQL,
 * run migrations, start services, or certify acceptance/runtime readiness. */
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection, type Socket } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pgBinDir } from './acceptance/local-pg.js';
import { ACCEPTANCE_TARGET, validateAcceptanceDatabaseUrl } from './acceptance/guard.js';

// Vite 7.3.6's installed engine requirement. A regression test fences drift.
export const NODE_REQUIREMENT = '^20.19.0 || >=22.12.0';
export function supportsNode(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [, major, minor] = match.map(Number);
  return (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22;
}

type PortResult = 'reachable' | 'unreachable' | 'timeout';
type ClaudeResult = 'available' | 'unavailable';
export type DoctorDependencies = {
  nodeVersion: string;
  env: Readonly<NodeJS.ProcessEnv>;
  envFileExists: () => boolean;
  resolveDependency: (name: string) => string;
  findPostgres: () => string;
  probePort: () => Promise<PortResult>;
  probeClaude: () => Promise<ClaudeResult>;
};
type Check = { id: string; status: 'pass' | 'fail' | 'warn' | 'info'; code: string; hint: string };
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
        timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 4096,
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
  };
}

export async function runDoctor(deps: DoctorDependencies = defaults()): Promise<DoctorReport> {
  const checks: Check[] = [];
  const add = (id: string, status: Check['status'], code: string, hint: string) => checks.push({ id, status, code, hint });
  const nodeOk = supportsNode(deps.nodeVersion);
  add('node', nodeOk ? 'pass' : 'fail', nodeOk ? 'supported' : 'unsupported', `Vite requires Node ${NODE_REQUIREMENT}.`);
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
  add('claude', claude === 'available' ? 'pass' : 'warn', claude,
    'Optional for local setup; full orientation acceptance needs Claude CLI. Native executable required on Windows. Version probe only; authentication is not checked.');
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
