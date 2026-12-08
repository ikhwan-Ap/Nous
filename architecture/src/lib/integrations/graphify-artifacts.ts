import { execFile } from 'child_process';
import { promisify } from 'util';
import { existsSync, readFileSync, statSync } from 'fs';
import { isAbsolute, join, relative, resolve } from 'path';
import { projectRoot } from '../core/domain.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';

const execFileAsync = promisify(execFile);

export type GraphifyMcpFreshness = 'fresh' | 'stale_risk' | 'missing';

export function resolveRegisteredProjectRoot(projectSlug: string): string | null {
  return projectRoot(projectSlug);
}

/**
 * The ONE lifecycle-owned Graphify output directory for a project.
 *
 * Canonical only: `projects/<validated-slug>/runtime/graphify`. The previous
 * implementation probed four legacy locations first (`projects/<slug>/.graphify`,
 * `projects/<slug>/graphify-out`, and the same two inside the target repo) and
 * returned whichever happened to hold a `graph.json` or `GRAPH_REPORT.md`. That
 * ladder inverted authority: a stale artifact left by the 0.8.x binary outranked
 * the directory the schedule and publication workers actually write, so a reader
 * could be served an old graph while publication reported success against a path
 * nobody read. Those legacy layouts have no writer left in this repository.
 *
 * The slug is validated by `normalizeProjectSlug`, so an unusable identity THROWS
 * rather than being rewritten into an invented project. This is deliberately the
 * same strictness `graphifyViewDto` already applies at the read boundary.
 */
export function graphifyOutputDir(nousRoot: string, projectSlug: string): string {
  return join(nousRoot, 'projects', normalizeProjectSlug(projectSlug), 'runtime', 'graphify');
}

export function graphifyOutPath(nousRoot: string, projectSlug: string): string {
  return join(graphifyOutputDir(nousRoot, projectSlug), 'graph.json');
}

// Freshness (Tier 2.7): derived from graph.json mtime. Nx uses a 7-day staleness window.
const FRESHNESS_STALE_HOURS = 24 * 7; // 7 days (Nx precedent)

export function toMcpFreshness(f: 'fresh' | 'stale' | 'missing'): GraphifyMcpFreshness {
  if (f === 'stale') return 'stale_risk';
  return f;
}

export function readGraphifyFreshness(outDir: string): {
  freshness: 'fresh' | 'stale' | 'missing';
  builtAt: string | null;
  ageHours: number | null;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
} {
  const graphPath = join(outDir, 'graph.json');
  if (!existsSync(graphPath)) {
    return { freshness: 'missing', builtAt: null, ageHours: null };
  }
  let builtAt: string | null = null;
  let ageHours: number | null = null;
  try {
    const mtime = statSync(graphPath).mtime;
    builtAt = mtime.toISOString();
    ageHours = Math.max(0, (Date.now() - mtime.getTime()) / 3_600_000);
  } catch {
    // ignore stat failure; treat as missing freshness info
  }
  // Native lifecycle signal (0.15.x): .graphify/branch.json carries a stale flag.
  let lifecycleStale: boolean | undefined;
  let lifecycleReason: string | null | undefined;
  const branchPath = join(outDir, 'branch.json');
  if (existsSync(branchPath)) {
    try {
      const b = JSON.parse(readFileSync(branchPath, 'utf8')) as { stale?: boolean; staleReason?: string | null };
      lifecycleStale = b.stale === true;
      lifecycleReason = b.staleReason ?? null;
    } catch {
      // ignore parse failure
    }
  }
  // Stale if either the build is old OR Graphify's own lifecycle flag says so.
  const ageStale = ageHours !== null && ageHours > FRESHNESS_STALE_HOURS;
  const freshness: 'fresh' | 'stale' = ageStale || lifecycleStale === true ? 'stale' : 'fresh';
  return { freshness, builtAt, ageHours, lifecycleStale, lifecycleReason };
}

export function graphArtifactPaths(outDir: string): {
  graphPath: string;
  reportPath: string;
  graphExists: boolean;
  reportExists: boolean;
} {
  const graphPath = join(outDir, 'graph.json');
  const reportPath = join(outDir, 'GRAPH_REPORT.md');
  return {
    graphPath,
    reportPath,
    graphExists: existsSync(graphPath),
    reportExists: existsSync(reportPath),
  };
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function resolveWorkspacePath(nousRoot: string, inputPath: string): string {
  const workspaceRoot = resolve(nousRoot, '..');
  const target = isAbsolute(inputPath) ? resolve(inputPath) : resolve(workspaceRoot, inputPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('path must be an existing directory');
  const nous = resolve(nousRoot);
  if (isInsideRoot(target, nous)) throw new Error('refusing to import Nous internal path as external project');
  return target;
}

// --- CLI invocation -----------------------------------------------------------

function graphifyBin(): string {
  if (process.env.GRAPHIFY_BIN) return process.env.GRAPHIFY_BIN;
  const nousRoot = process.env.NOUS_ROOT || process.cwd();
  const engramBinName = process.platform === 'win32' ? 'engram.cmd' : 'engram';
  const localEngramBin = join(nousRoot, 'node_modules', '.bin', engramBinName);
  if (existsSync(localEngramBin)) return localEngramBin;
  const localBinName = process.platform === 'win32' ? 'graphify.cmd' : 'graphify';
  const localBin = join(nousRoot, 'node_modules', '.bin', localBinName);
  if (existsSync(localBin)) return localBin;
  return join(process.env.USERPROFILE || process.env.HOME || '.', '.local', 'bin', 'graphify.exe');
}

function graphifyInvocation(): { cmd: string; baseArgs: string[] } {
  if (process.env.GRAPHIFY_BIN) return { cmd: process.env.GRAPHIFY_BIN, baseArgs: [] };
  const nousRoot = process.env.NOUS_ROOT || process.cwd();
  const cliJs = join(nousRoot, 'node_modules', '@sentropic', 'engram', 'dist', 'cli.js');
  if (existsSync(cliJs)) return { cmd: process.execPath, baseArgs: [cliJs] };
  return { cmd: graphifyBin(), baseArgs: [] };
}

export function graphifyAvailable(): boolean {
  const { cmd } = graphifyInvocation();
  return existsSync(cmd);
}

export async function runGraphify(
  args: string[],
  opts: { timeout?: number; cwd?: string; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { cmd, baseArgs } = graphifyInvocation();
  const result = await execFileAsync(cmd, [...baseArgs, ...args], {
    encoding: 'utf8',
    ...opts,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}
