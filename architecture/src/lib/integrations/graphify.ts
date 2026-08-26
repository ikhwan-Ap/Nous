import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { promisify } from 'util';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { isKnownProject, projectRoot, resolveProjectAlias } from '../core/domain.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import {
  projectRuntimeDir,
  requireGraphifyIgnore,
  writeStagingGraphifyIgnore,
} from './graphify-stack-detect.js';
export {
  autoWriteGraphifyIgnore,
  detectStack,
  detectStackDetailed,
  projectRuntimeDir,
  resolveGraphifyIgnore,
} from './graphify-stack-detect.js';
export type {
  GraphifyIgnoreResolution,
  GraphifyStack,
  StackDetection,
} from './graphify-stack-detect.js';

const execFileAsync = promisify(execFile);

export interface GraphifyStatus {
  available: boolean;
  version: string | null;
  installHint?: string;
  nodes?: number;
  edges?: number;
  communities?: number;
  error?: string;
  // Freshness (Tier 2.7): derived from graph.json mtime. Nx uses a 7-day staleness window.
  freshness?: 'fresh' | 'stale' | 'missing';
  builtAt?: string | null;     // ISO timestamp of graph.json mtime
  ageHours?: number | null;    // hours since last build
  lifecycleStale?: boolean;    // native branch.json stale flag, if present
  lifecycleReason?: string | null;
}

const FRESHNESS_STALE_HOURS = 24 * 7; // 7 days (Nx precedent)

function readGraphifyFreshness(outDir: string): {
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

export interface GraphifyQueryResult {
  question: string;
  answer: string;
  nodes: string[];
  graphPath: string;
}

function graphifyBin(): string {
  if (process.env.GRAPHIFY_BIN) return process.env.GRAPHIFY_BIN;
  // Prefer the pinned local @sentropic/graphify (0.15.x) shipped as a Nous devDependency.
  // Falls back to the legacy global 0.8.37 binary only if the local one is missing.
  const nousRoot = process.env.NOUS_ROOT || process.cwd();
  const localBinName = process.platform === 'win32' ? 'graphify.cmd' : 'graphify';
  const localBin = join(nousRoot, 'node_modules', '.bin', localBinName);
  if (existsSync(localBin)) return localBin;
  return join(process.env.USERPROFILE || process.env.HOME || '.', '.local', 'bin', 'graphify.exe');
}

// Resolve the Graphify CLI entry. The 0.15.x npm package ships an ESM entry at
// node_modules/@sentropic/graphify/dist/cli.js. Invoking that JS directly with the
// current node binary avoids the Windows `.cmd` shim, which fails execFile with
// `spawn EINVAL` (execFile does not use a shell). Returns { cmd, baseArgs }.
function graphifyInvocation(): { cmd: string; baseArgs: string[] } {
  if (process.env.GRAPHIFY_BIN) return { cmd: process.env.GRAPHIFY_BIN, baseArgs: [] };
  const nousRoot = process.env.NOUS_ROOT || process.cwd();
  const cliJs = join(nousRoot, 'node_modules', '@sentropic', 'graphify', 'dist', 'cli.js');
  if (existsSync(cliJs)) return { cmd: process.execPath, baseArgs: [cliJs] };
  // Legacy global 0.8.37 binary (native exe, spawns fine).
  return { cmd: graphifyBin(), baseArgs: [] };
}

// Whether any Graphify CLI is resolvable (local JS entry or legacy exe).
function graphifyAvailable(): boolean {
  const { cmd } = graphifyInvocation();
  return existsSync(cmd);
}

// Thin wrapper over execFileAsync that prepends the resolved CLI invocation.
// Forces string encoding so callers get .stdout / .stderr as string.
async function runGraphify(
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

function graphifyOutPath(nousRoot: string, projectSlug: string): string {
  return join(graphifyOutputDir(nousRoot, projectSlug), 'graph.json');
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveWorkspacePath(nousRoot: string, inputPath: string): string {
  const workspaceRoot = resolve(nousRoot, '..');
  const target = isAbsolute(inputPath) ? resolve(inputPath) : resolve(workspaceRoot, inputPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error('path must be an existing directory');
  const nous = resolve(nousRoot);
  if (isInsideRoot(target, nous)) throw new Error('refusing to import Nous internal path as external project');
  return target;
}

export async function checkGraphifyStatus(nousRoot?: string, projectSlug?: string): Promise<GraphifyStatus> {
  const installHint = 'npm install --save-dev @sentropic/graphify@0.17.1';
  if (!graphifyAvailable()) {
    return { available: false, version: null, installHint, error: 'Graphify CLI not resolvable. Run: ' + installHint };
  }
  let version: string | null = null;
  try {
    const { stdout } = await runGraphify(['--version'], { timeout: 10000 });
    version = stdout.trim();
  } catch (err) {
    return { available: false, version: null, installHint, error: err instanceof Error ? err.message : String(err) };
  }
  const stats: Partial<Pick<GraphifyStatus, 'nodes' | 'edges' | 'communities'>> = {};
  let freshness: ReturnType<typeof readGraphifyFreshness> | null = null;
  if (nousRoot && projectSlug) {
    let slug: string;
    try {
      slug = normalizeProjectSlug(projectSlug);
    } catch {
      return { available: false, version: null, installHint, error: 'invalid project identity' };
    }
    const outDir = graphifyOutputDir(nousRoot, slug);
    const graphPath = join(outDir, 'graph.json');
    if (existsSync(graphPath)) {
      try {
        const raw = readFileSync(graphPath, 'utf8');
        const graph = JSON.parse(raw) as { nodes?: unknown[]; links?: unknown[] };
        if (Array.isArray(graph.nodes)) {
          stats.nodes = graph.nodes.length;
          // Same node-membership rule as the MCP status contract, so the pane and
          // the tool never disagree about how many communities exist.
          const distinct = new Set<number>();
          for (const entry of graph.nodes) {
            if (!entry || typeof entry !== 'object') continue;
            const id = viewCommunityId((entry as Record<string, unknown>).community);
            if (id !== undefined) distinct.add(id);
          }
          stats.communities = distinct.size;
        }
        if (Array.isArray(graph.links)) stats.edges = graph.links.length;
      } catch {
        // ignore stats failure
      }
    }
    freshness = readGraphifyFreshness(outDir);
  }
  return {
    available: true,
    version,
    installHint,
    ...stats,
    ...(freshness ? {
      freshness: freshness.freshness,
      builtAt: freshness.builtAt,
      ageHours: freshness.ageHours === null ? null : Math.round(freshness.ageHours * 10) / 10,
      lifecycleStale: freshness.lifecycleStale,
      lifecycleReason: freshness.lifecycleReason ?? null,
    } : {}),
  };
}

export async function runGraphifyQuery(
  nousRoot: string,
  projectSlug: string,
  question: string,
  timeoutMs = 30000,
): Promise<GraphifyQueryResult> {
  const graphPath = graphifyOutPath(nousRoot, projectSlug);
  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + projectSlug);
  }
  const { stdout } = await runGraphify(
    ['query', question, '--graph', graphPath, '--budget', '4000'],
    { timeout: timeoutMs },
  );
  return {
    question,
    answer: stdout.trim(),
    nodes: extractNodeLabels(stdout),
    graphPath,
  };
}

function extractNodeLabels(stdout: string): string[] {
  const lines = stdout.split('\n');
  const labels: string[] = [];
  for (const line of lines) {
    const m = line.match(/^NODE\s+(.+?)\s+\[/);
    if (m) labels.push(m[1].trim());
  }
  return labels;
}

export function graphifyEvidenceSnippet(nousRoot: string, projectSlug: string, question: string, limit = 20): string {
  if (!/(flow|architecture|call|route|dependency|module|service|component|graph|kode|code|arsitektur)/i.test(question)) return '';
  let slug: string;
  try {
    slug = normalizeProjectSlug(projectSlug);
  } catch {
    return '';
  }
  const graphPath = join(nousRoot, 'projects', slug, 'runtime', 'graphify', 'graph.json');
  if (!existsSync(graphPath)) return '';
  try {
    const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as { nodes?: Array<Record<string, unknown>>; links?: Array<Record<string, unknown>> };
    const terms = question.toLowerCase().split(/[^a-z0-9_./-]+/).filter((t) => t.length > 2);
    const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter((node) => {
      const haystack = Object.values(node).join(' ').toLowerCase();
      return terms.length === 0 || terms.some((term) => haystack.includes(term));
    }).slice(0, limit);
    if (!nodes.length) return '';
    const lines = nodes.map((node) => `- ${String(node.label || node.id || node.path || 'unknown')}`);
    return ['## Graphify Evidence', `Graph: ${graphPath}`, `Nodes: ${Array.isArray(graph.nodes) ? graph.nodes.length : 0}`, ...lines].join('\n');
  } catch {
    return '';
  }
}

export async function runGraphifyBuild(
  nousRoot: string,
  projectPath: string,
  projectSlug: string,
  timeoutMs = 600000,
  buildOpts?: { autoWriteGraphifyIgnore?: boolean; profileStack?: string | null; extraIgnore?: string[] },
): Promise<{ slug: string; nodes: number; edges: number; root: string; sourceRoot: string; runtimePath: string; graphifyIgnore: boolean; estimatedFiles: number; warning?: string; stack?: string; ignoreSource?: string; autoWritten?: boolean; extraIgnoreApplied?: number }> {
  // Validate first, before resolving a source path, touching staging/runtime, or
  // invoking Graphify. One normalized identity is reused for every path, helper,
  // and returned field so read and write boundaries cannot disagree.
  const slug = normalizeProjectSlug(projectSlug);
  const resolvedProjectPath = resolveWorkspacePath(nousRoot, projectPath);
  const runtimeGraphifyDir = join(projectRuntimeDir(nousRoot, slug), 'graphify');
  const stagingRoot = join(projectRuntimeDir(nousRoot, slug), 'graphify-staging');
  rmSync(stagingRoot, { recursive: true, force: true });
  copySourceSnapshot(resolvedProjectPath, stagingRoot);
  const preflight = requireGraphifyIgnore(resolvedProjectPath, {
    nousRoot,
    projectSlug: slug,
    profileStack: buildOpts?.profileStack ?? null,
    autoWrite: buildOpts?.autoWriteGraphifyIgnore === true,
  });
  const ignore = writeStagingGraphifyIgnore(nousRoot, resolvedProjectPath, stagingRoot, slug, buildOpts?.profileStack ?? null, buildOpts?.extraIgnore ?? []);
  const extraIgnoreApplied = ignore.extraIgnoreApplied;
  const outDir = join(stagingRoot, '.graphify');
  mkdirSync(outDir, { recursive: true });
  const { stdout } = await runGraphify(
    ['update', stagingRoot],
    { timeout: timeoutMs, cwd: stagingRoot, maxBuffer: 10 * 1024 * 1024 },
  );
  const nodesMatch = stdout.match(/(\d+)\s+nodes/);
  const edgesMatch = stdout.match(/(\d+)\s+edges/);
  // Fallback: nodes/edges may not be in stdout when graphify says "no topology changes".
  // In that case, read graph.json on disk if it exists.
  const graphPath = join(outDir, 'graph.json');
  let nodes = nodesMatch ? parseInt(nodesMatch[1], 10) : 0;
  let edges = edgesMatch ? parseInt(edgesMatch[1], 10) : 0;
  if ((!nodes || !edges) && existsSync(graphPath)) {
    try {
      const g = JSON.parse(readFileSync(graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[] };
      if (Array.isArray(g.nodes)) nodes = g.nodes.length;
      if (Array.isArray(g.links)) edges = g.links.length;
    } catch { /* ignore */ }
  }
  const stagingIgnoreExists = existsSync(join(stagingRoot, '.graphifyignore'));
  copyGraphifyArtifacts(outDir, runtimeGraphifyDir);
  rmSync(stagingRoot, { recursive: true, force: true });
  return {
    slug,
    nodes,
    edges,
    root: resolvedProjectPath,
    sourceRoot: resolvedProjectPath,
    runtimePath: runtimeGraphifyDir,
    graphifyIgnore: preflight.graphifyIgnore || stagingIgnoreExists,
    estimatedFiles: preflight.estimatedFiles,
    warning: preflight.warning,
    stack: preflight.resolution?.stack,
    ignoreSource: preflight.resolution?.source,
    autoWritten: preflight.autoWritten,
    extraIgnoreApplied,
  };
}

// Tier 2.4: idempotently merge profile.extraIgnore[] into <projectPath>/.graphifyignore.
// Patterns are appended under a clearly marked Nous block so user-authored rules are
// preserved; existing patterns inside the block are deduped on each run.
function copySourceSnapshot(source: string, dest: string): void {
  const excluded = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', '.graphify', 'graphify-out']);
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copySourceSnapshot(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

// Replaces only the artifacts this build produced. The destination is the lifecycle-owned
// projects/<slug>/runtime/graphify directory, which also holds bundles/<preparedFingerprint>/
// staged by the Graphify schedule worker, so cleaning it would let an ad-hoc build destroy a
// prepared bundle before publication. Never clean unknown worker-owned content here.
// ponytail: stale artifacts from a previous ad-hoc build are overwritten, not pruned; add
// manifest-tracked pruning only if a removed artifact name is ever observed to mislead readers.
function copyGraphifyArtifacts(fromDir: string, toDir: string): void {
  if (!existsSync(fromDir)) return;
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    const from = join(fromDir, entry.name);
    const to = join(toDir, entry.name);
    if (entry.isDirectory()) copyGraphifyArtifacts(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

export interface GraphifyNotesResult {
  projectSlug: string;
  notesDir: string;
  files: string[];
  counts: { modules: number; routes: number; components: number; services: number; callflows: number };
}

/** MCP contracts — structure scan/query only; never PASS proof; never write memory_*. */
export const GRAPHIFY_STATUS_CONTRACT = 'graphify_status/v1' as const;
export const GRAPHIFY_QUERY_CONTRACT = 'graphify_query/v1' as const;

export type GraphifyMcpFreshness = 'fresh' | 'stale_risk' | 'missing';

const GRAPHIFY_BUILD_NEXT_STEP =
  'No graph built yet. Run Dashboard → Build Graphify for this projectSlug, or POST /api/projects/build-graphify with { path, projectSlug }. Do not invent graph nodes or write graph output into memory_*.';

const DEFAULT_QUERY_LIMIT = 40;
const MAX_QUERY_LIMIT = 100;

function toMcpFreshness(f: 'fresh' | 'stale' | 'missing'): GraphifyMcpFreshness {
  if (f === 'stale') return 'stale_risk';
  return f;
}

function graphArtifactPaths(outDir: string): {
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

export type GraphifyStatusMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_STATUS_CONTRACT;
  projectSlug: string;
  exists: boolean;
  lastBuiltAt: string | null;
  ageHours: number | null;
  freshness: GraphifyMcpFreshness;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
  nodes: number | null;
  edges: number | null;
  /** Distinct usable producer communities, or null when no graph could be read. */
  communities: number | null;
  outDir: string;
  paths: {
    graphPath: string;
    reportPath: string;
    reportExists: boolean;
  };
  mayTreatAsPassProof: false;
  nextStep?: string;
  notes: string[];
};

/** Stable identifier reported instead of echoing a refused caller slug back. */
const GRAPHIFY_INVALID_PROJECT_SLUG = '(invalid)';
const GRAPHIFY_INVALID_PROJECT_NEXT_STEP =
  'projectSlug is not a usable project identity. Pass a registered slug of 1-80 chars [a-zA-Z0-9_-] starting with an alphanumeric character.';

/**
 * A refused project identity, shaped as a normal soft-fail.
 *
 * The refusal names no directory and no path: the caller's slug could not be
 * resolved to a project, so there IS no output location to report. Echoing the
 * rejected string back as `projectSlug` would suggest it had been accepted, so a
 * fixed sentinel is reported instead.
 */
function graphifyInvalidProjectStatus(): GraphifyStatusMcpResult {
  return {
    ok: true,
    contract: GRAPHIFY_STATUS_CONTRACT,
    projectSlug: GRAPHIFY_INVALID_PROJECT_SLUG,
    exists: false,
    lastBuiltAt: null,
    ageHours: null,
    freshness: 'missing',
    lifecycleStale: undefined,
    lifecycleReason: null,
    nodes: null,
    edges: null,
    communities: null,
    outDir: '',
    paths: { graphPath: '', reportPath: '', reportExists: false },
    mayTreatAsPassProof: false,
    nextStep: GRAPHIFY_INVALID_PROJECT_NEXT_STEP,
    notes: [
      'Invalid projectSlug — no project was inspected and no graph was read.',
      'Never treat as PASS / current-state proof. Never auto-retain into memory_*.',
    ],
  };
}

/** Read-only MCP status — no CLI required; soft-fail when graph missing. */
export function mcpGraphifyStatus(nousRoot: string, projectSlug: string): GraphifyStatusMcpResult {
  // Strict identity, matching graphifyViewDto: an unusable slug is REFUSED rather
  // than rewritten into a different project name the caller never asked for.
  let slug: string;
  try {
    slug = normalizeProjectSlug(projectSlug);
  } catch {
    return graphifyInvalidProjectStatus();
  }
  const outDir = graphifyOutputDir(nousRoot, slug);
  const paths = graphArtifactPaths(outDir);
  const freshnessRaw = readGraphifyFreshness(outDir);
  const freshness = toMcpFreshness(freshnessRaw.freshness);
  const notes: string[] = [
    'Graphify = code structure scan (FS sidecar). Layering: repo_* live > graphify_query structure > evidence_inspect > memory_*.',
    'Never treat as PASS / current-state proof. Never auto-retain into memory_*.',
  ];
  let nodes: number | null = null;
  let edges: number | null = null;
  let communities: number | null = null;
  if (paths.graphExists) {
    try {
      const graph = JSON.parse(readFileSync(paths.graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[] };
      if (Array.isArray(graph.nodes)) {
        nodes = graph.nodes.length;
        // Counted from node membership, never from `graph.community_labels`: a
        // label map can carry stale or orphan entries for communities no node is
        // in, which would report structure the producer did not actually find.
        const distinct = new Set<number>();
        for (const entry of graph.nodes) {
          if (!entry || typeof entry !== 'object') continue;
          const id = viewCommunityId((entry as Record<string, unknown>).community);
          if (id !== undefined) distinct.add(id);
        }
        communities = distinct.size;
      }
      if (Array.isArray(graph.links)) edges = graph.links.length;
    } catch {
      notes.push('graph.json present but unreadable JSON');
    }
  }
  if (!paths.graphExists) {
    notes.push(GRAPHIFY_BUILD_NEXT_STEP);
  } else if (freshness === 'stale_risk') {
    notes.push('Graph is stale_risk (age or lifecycle). Rebuild via Dashboard Build Graphify before relying on structure.');
  }
  return {
    ok: true,
    contract: GRAPHIFY_STATUS_CONTRACT,
    projectSlug: slug,
    exists: paths.graphExists,
    lastBuiltAt: freshnessRaw.builtAt,
    ageHours: freshnessRaw.ageHours === null ? null : Math.round(freshnessRaw.ageHours * 10) / 10,
    freshness,
    lifecycleStale: freshnessRaw.lifecycleStale,
    lifecycleReason: freshnessRaw.lifecycleReason ?? null,
    nodes,
    edges,
    communities,
    outDir,
    paths: {
      graphPath: paths.graphPath,
      reportPath: paths.reportPath,
      reportExists: paths.reportExists,
    },
    mayTreatAsPassProof: false,
    ...(paths.graphExists ? {} : { nextStep: GRAPHIFY_BUILD_NEXT_STEP }),
    notes,
  };
}

export type GraphifyQueryMcpInput = {
  projectSlug: string;
  path?: string;
  prefix?: string;
  keyword?: string;
  folder?: string;
  limit?: number;
};

export type GraphifyQueryNodeSummary = {
  id: string;
  label?: string;
  path?: string;
  kind?: string;
};

export type GraphifyQueryEdgeSummary = {
  source: string;
  target: string;
  label?: string;
};

export type GraphifyQueryMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_QUERY_CONTRACT;
  projectSlug: string;
  exists: boolean;
  freshness: GraphifyMcpFreshness;
  lastBuiltAt: string | null;
  graphPath: string | null;
  query: { path?: string; prefix?: string; keyword?: string; folder?: string; limit: number };
  matched: number;
  truncated: boolean;
  nodes: GraphifyQueryNodeSummary[];
  edges: GraphifyQueryEdgeSummary[];
  mayTreatAsPassProof: false;
  nextStep?: string;
  notes: string[];
};

function nodeStringField(node: Record<string, unknown>, key: string): string | undefined {
  const v = node[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function summarizeNode(node: Record<string, unknown>): GraphifyQueryNodeSummary {
  const id = nodeStringField(node, 'id') || nodeStringField(node, 'source_file') || nodeStringField(node, 'path') || nodeStringField(node, 'label') || 'unknown';
  const label = nodeStringField(node, 'label');
  // `source_file` is the 0.15 producer's file binding (GraphNode.source_file);
  // the remaining names are legacy 0.8.x graphs still on disk.
  const path = nodeStringField(node, 'source_file')
    || nodeStringField(node, 'path')
    || nodeStringField(node, 'file')
    || nodeStringField(node, 'source');
  // `node_type` is the specific ontology type and outranks `file_type`, which is
  // only a coarse corpus classification (code/document/paper/image).
  const kind = nodeStringField(node, 'node_type')
    || nodeStringField(node, 'file_type')
    || nodeStringField(node, 'kind')
    || nodeStringField(node, 'type')
    || nodeStringField(node, 'group');
  return {
    id,
    ...(label ? { label } : {}),
    ...(path ? { path } : {}),
    ...(kind ? { kind } : {}),
  };
}

function nodeHaystack(node: Record<string, unknown>): string {
  return Object.values(node)
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .join(' ')
    .toLowerCase();
}

function normalizePathish(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Deterministic graph.json query — soft-fail if missing; never invents nodes. */
export function mcpGraphifyQuery(nousRoot: string, input: GraphifyQueryMcpInput): GraphifyQueryMcpResult {
  // Same strict identity as the status contract: a slug that cannot be resolved
  // is refused, never normalized into a project the caller never named.
  let slug: string;
  try {
    slug = normalizeProjectSlug(input.projectSlug);
  } catch {
    slug = '';
  }
  const limitRaw = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : DEFAULT_QUERY_LIMIT;
  const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, limitRaw));
  const pathQ = typeof input.path === 'string' ? input.path.trim() : '';
  const prefixQ = typeof input.prefix === 'string' ? input.prefix.trim() : '';
  const keywordQ = typeof input.keyword === 'string' ? input.keyword.trim() : '';
  const folderQ = typeof input.folder === 'string' ? input.folder.trim() : '';
  const query = {
    ...(pathQ ? { path: pathQ } : {}),
    ...(prefixQ ? { prefix: prefixQ } : {}),
    ...(keywordQ ? { keyword: keywordQ } : {}),
    ...(folderQ ? { folder: folderQ } : {}),
    limit,
  };
  const notes: string[] = [
    'mayTreatAsPassProof=false — structure hint only; revalidate current-state with repo_*.',
    'Do not write this result into memory_* / promote_to_evidence.',
  ];
  const status = mcpGraphifyStatus(nousRoot, slug);
  if (!status.exists) {
    return {
      ok: true,
      contract: GRAPHIFY_QUERY_CONTRACT,
      // Mirrors the status contract: a refused identity reports the sentinel, so a
      // rejected slug is never echoed back as though it had been accepted.
      projectSlug: status.projectSlug,
      exists: false,
      freshness: 'missing',
      lastBuiltAt: null,
      graphPath: status.paths.graphPath,
      query,
      matched: 0,
      truncated: false,
      nodes: [],
      edges: [],
      mayTreatAsPassProof: false,
      // Preserve status refusal truth. Missing valid project gets build guidance;
      // invalid identity gets identity guidance, never a build instruction.
      nextStep: status.nextStep,
      notes: [...notes, ...status.notes],
    };
  }

  let rawNodes: Array<Record<string, unknown>> = [];
  let rawLinks: Array<Record<string, unknown>> = [];
  try {
    const graph = JSON.parse(readFileSync(status.paths.graphPath, 'utf8')) as {
      nodes?: Array<Record<string, unknown>>;
      links?: Array<Record<string, unknown>>;
    };
    rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    rawLinks = Array.isArray(graph.links) ? graph.links : [];
  } catch {
    return {
      ok: true,
      contract: GRAPHIFY_QUERY_CONTRACT,
      projectSlug: slug,
      exists: false,
      freshness: 'missing',
      lastBuiltAt: status.lastBuiltAt,
      graphPath: status.paths.graphPath,
      query,
      matched: 0,
      truncated: false,
      nodes: [],
      edges: [],
      mayTreatAsPassProof: false,
      nextStep: GRAPHIFY_BUILD_NEXT_STEP,
      notes: [...notes, 'graph.json unreadable — rebuild Graphify; do not invent nodes.'],
    };
  }

  const pathNorm = pathQ ? normalizePathish(pathQ) : '';
  const prefixNorm = prefixQ ? normalizePathish(prefixQ) : '';
  const folderNorm = folderQ ? normalizePathish(folderQ) : '';
  const keywordNorm = keywordQ.toLowerCase();

  const matchedNodes = rawNodes.filter((node) => {
    const summary = summarizeNode(node);
    const nodePath = summary.path ? normalizePathish(summary.path) : '';
    const idNorm = normalizePathish(summary.id);
    if (pathNorm && nodePath !== pathNorm && idNorm !== pathNorm) return false;
    if (prefixNorm && !(nodePath.startsWith(prefixNorm) || idNorm.startsWith(prefixNorm))) return false;
    if (folderNorm) {
      const under =
        nodePath === folderNorm ||
        nodePath.startsWith(folderNorm + '/') ||
        idNorm === folderNorm ||
        idNorm.startsWith(folderNorm + '/');
      if (!under) return false;
    }
    if (keywordNorm && !nodeHaystack(node).includes(keywordNorm)) return false;
    return true;
  });

  const truncated = matchedNodes.length > limit;
  const capped = matchedNodes.slice(0, limit).map(summarizeNode);
  const idSet = new Set(capped.map((n) => n.id));
  const edges: GraphifyQueryEdgeSummary[] = [];
  for (const link of rawLinks) {
    const source = typeof link.source === 'string' ? link.source : typeof link.from === 'string' ? link.from : '';
    const target = typeof link.target === 'string' ? link.target : typeof link.to === 'string' ? link.to : '';
    if (!source || !target) continue;
    if (!idSet.has(source) && !idSet.has(target)) continue;
    // `relation` is the 0.15 producer's typed edge (GraphEdge.relation); label/type
    // are legacy 0.8.x names.
    const label = typeof link.relation === 'string' ? link.relation
      : typeof link.label === 'string' ? link.label
      : typeof link.type === 'string' ? link.type
      : undefined;
    edges.push({ source, target, ...(label ? { label } : {}) });
    if (edges.length >= limit) break;
  }

  if (status.freshness === 'stale_risk') {
    notes.push('freshness=stale_risk — confirm critical paths with repo_read_file / repo_status.');
  }

  return {
    ok: true,
    contract: GRAPHIFY_QUERY_CONTRACT,
    projectSlug: slug,
    exists: true,
    freshness: status.freshness,
    lastBuiltAt: status.lastBuiltAt,
    graphPath: status.paths.graphPath,
    query,
    matched: matchedNodes.length,
    truncated,
    nodes: capped,
    edges,
    mayTreatAsPassProof: false,
    notes,
  };
}

/**
 * Read-only structural view over the published/resolved graph.json.
 *
 * Plain semantic DTO — deliberately NOT Cytoscape-specific, so the render layer
 * can change without a backend contract change. Only allowlisted scalar fields
 * survive; `kind` is Graphify structural vocabulary and never semantic authority,
 * so `mayTreatAsPassProof` is always false.
 */
export const GRAPHIFY_VIEW_MAX_NODES = 500;
export const GRAPHIFY_VIEW_MAX_EDGES = 1000;
/**
 * Cap on the emitted community list. Communities are far coarser than nodes, so
 * a much smaller bound still describes the graph; anything past it is reported
 * as `communities.truncated` rather than silently dropped.
 */
export const GRAPHIFY_VIEW_MAX_COMMUNITIES = 64;
export const GRAPHIFY_VIEW_MAX_GRAPH_BYTES = 16 * 1024 * 1024;
const VIEW_MAX_ID_CHARS = 240;
const VIEW_MAX_LABEL_CHARS = 200;
const VIEW_MAX_KIND_CHARS = 64;
const VIEW_MAX_PATH_CHARS = 240;
const VIEW_MAX_COMMUNITY_LABEL_CHARS = 120;

/**
 * `source_file` values the 0.15 adapters stamp as adapter provenance rather than
 * a repository path. `commitNode`/`branchNode` write the literal `git`, `prNode`
 * writes `gh`, and the conversations builder writes `conversations` — none of
 * which name a file. They clear the relative-path bounds, so without this filter
 * the pane would tell an operator a file called `git` exists. Matched only as a
 * whole value, so a real `src/git.ts` is untouched.
 */
const VIEW_PROVENANCE_SENTINEL_PATHS = new Set(['git', 'gh', 'conversations']);
const VIEW_STRUCTURAL_FALLBACK_KIND = 'node';
const VIEW_STRUCTURAL_FALLBACK_EDGE_KIND = 'edge';
const VIEW_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const VIEW_CONTROL_RE = /[\x00-\x1f\x7f]/;

export type GraphifyViewNode = {
  id: string;
  label: string;
  kind: string;
  path?: string;
  /**
   * The producer's community id (`GraphNode.community`), present only when the
   * producer stamped a usable one. Absent means "no community published" — it is
   * never defaulted to 0, which would invent a cluster the producer never found.
   */
  community?: number;
};
export type GraphifyViewEdge = { id: string; source: string; target: string; kind: string };

/**
 * One detected community, sized over the whole graph.
 *
 * `size` is producer truth — the members the parsed graph actually holds — while
 * `present` counts only the members that survived the node cap. They are reported
 * separately and deliberately never reconciled: collapsing them would let a
 * truncated payload read as the full community.
 */
export type GraphifyViewCommunity = {
  id: number;
  /** Producer label from `graph.community_labels`, or null when absent/unbounded. */
  label: string | null;
  /** Members in the whole graph, counted before truncation. */
  size: number;
  /** Members actually carried by this payload. `present <= size`. */
  present: number;
};

export type GraphifyViewCommunities = {
  /** Communities in the whole graph, counted before any cap. */
  total: number;
  /** Bounded list, largest first; `truncated` says how many are not listed. */
  items: GraphifyViewCommunity[];
  /** Communities the list cap left out. */
  truncated: number;
  /** Members dropped by the node cap, summed across every community. */
  omitted: number;
  /** False whenever any community member was omitted from the payload. */
  membershipComplete: boolean;
};

export type GraphifyView = {
  state: 'live' | 'empty' | 'stale';
  projectSlug: string;
  digest: string | null;
  builtAt: string | null;
  freshness: GraphifyMcpFreshness;
  nodes: GraphifyViewNode[];
  edges: GraphifyViewEdge[];
  truncated: { nodes: number; edges: number };
  /** Community truth computed over the parsed graph, before node/edge truncation. */
  communities: GraphifyViewCommunities;
  mayTreatAsPassProof: false;
};

/** Stable, non-leaking failure reasons; never include paths or raw bytes. */
export type GraphifyViewReason =
  | 'graphify_view_invalid_project'
  | 'graphify_view_graph_unreadable'
  | 'graphify_view_graph_too_large';

export type GraphifyViewResult =
  | { ok: true; view: GraphifyView }
  | { ok: false; reason: GraphifyViewReason };

/** Bounded scalar: rejects non-strings, control chars, and over-long values. */
function viewScalar(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || VIEW_CONTROL_RE.test(trimmed)) return undefined;
  return trimmed;
}

/** Relative, in-repo-looking paths only — no absolute, drive, or traversal paths. */
function viewPath(value: unknown): string | undefined {
  const raw = viewScalar(value, VIEW_MAX_PATH_CHARS);
  if (!raw) return undefined;
  if (raw.startsWith('/') || raw.includes('\\') || /^[A-Za-z]:/.test(raw)) return undefined;
  const path = raw.replace(/^\.\//, '');
  if (!path || path.split('/').some((part) => !part || part === '.' || part === '..')) return undefined;
  // Adapter provenance is not a file binding. Compared as a whole value, so a
  // real path that merely starts with the token (`src/git.ts`) still passes.
  if (VIEW_PROVENANCE_SENTINEL_PATHS.has(path)) return undefined;
  return path;
}

/**
 * A usable producer community id: a non-negative safe integer only.
 *
 * Anything else — a float, a negative, a numeric string — is refused rather than
 * coerced, because a laundered id would group unrelated nodes under a cluster the
 * producer never emitted.
 */
function viewCommunityId(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

/** Bounded community label, or null when the producer supplied none we can trust. */
function viewCommunityLabel(value: unknown): string | null {
  return viewScalar(value, VIEW_MAX_COMMUNITY_LABEL_CHARS) ?? null;
}

function viewId(value: unknown): string | undefined {
  const id = viewScalar(value, VIEW_MAX_ID_CHARS);
  if (!id || id.startsWith('/') || id.includes('\\') || /^[A-Za-z]:/.test(id)) return undefined;
  if (id.split('/').some((part) => !part || part === '.' || part === '..')) return undefined;
  return id;
}

export function graphifyViewDto(nousRoot: string, projectSlug: unknown): GraphifyViewResult {
  // Trusted scope only: the caller names a registered/bound project, never a path.
  const requestedSlug = typeof projectSlug === 'string' ? projectSlug.trim() : '';
  if (!VIEW_SLUG_RE.test(requestedSlug) || !isKnownProject(requestedSlug)) {
    return { ok: false, reason: 'graphify_view_invalid_project' };
  }
  const slug = resolveProjectAlias(requestedSlug) ?? requestedSlug;

  const outDir = graphifyOutputDir(nousRoot, slug);
  const graphPath = join(outDir, 'graph.json');
  const freshnessRaw = readGraphifyFreshness(outDir);

  if (!existsSync(graphPath)) {
    return {
      ok: true,
      view: {
        state: 'empty',
        projectSlug: slug,
        digest: null,
        builtAt: null,
        freshness: 'missing',
        nodes: [],
        edges: [],
        truncated: { nodes: 0, edges: 0 },
        communities: { total: 0, items: [], truncated: 0, omitted: 0, membershipComplete: true },
        mayTreatAsPassProof: false,
      },
    };
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(graphPath);
  } catch {
    return { ok: false, reason: 'graphify_view_graph_unreadable' };
  }
  if (bytes.byteLength > GRAPHIFY_VIEW_MAX_GRAPH_BYTES) {
    return { ok: false, reason: 'graphify_view_graph_too_large' };
  }

  let rawNodes: unknown;
  let rawLinks: unknown;
  let rawCommunityLabels: unknown;
  try {
    const parsed = JSON.parse(bytes.toString('utf8')) as {
      nodes?: unknown;
      links?: unknown;
      graph?: { community_labels?: unknown };
    };
    rawNodes = parsed?.nodes;
    rawLinks = parsed?.links ?? [];
    // Producer schema: labels live on the graph block, keyed by community id.
    rawCommunityLabels = parsed?.graph?.community_labels;
  } catch {
    return { ok: false, reason: 'graphify_view_graph_unreadable' };
  }
  // A malformed graph must never masquerade as an empty one.
  if (!Array.isArray(rawNodes) || !Array.isArray(rawLinks)) {
    return { ok: false, reason: 'graphify_view_graph_unreadable' };
  }

  const digest = createHash('sha256').update(bytes).digest('hex');

  const seenNodes = new Set<string>();
  const allNodes: GraphifyViewNode[] = [];
  for (const entry of rawNodes) {
    if (!entry || typeof entry !== 'object') continue;
    const node = entry as Record<string, unknown>;
    const id = viewScalar(node.id, VIEW_MAX_ID_CHARS) ?? viewPath(node.source_file) ?? viewPath(node.path);
    if (!id || seenNodes.has(id)) continue;
    seenNodes.add(id);
    allNodes.push({
      id,
      label: viewScalar(node.label, VIEW_MAX_LABEL_CHARS) ?? id.slice(0, VIEW_MAX_LABEL_CHARS),
      // Producer vocabulary first: `node_type` is the specific ontology type and
      // outranks `file_type`, the coarse corpus classification. `kind`/`type` are
      // legacy 0.8.x names kept so graphs already on disk still read.
      kind: viewScalar(node.node_type, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.file_type, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.kind, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.type, VIEW_MAX_KIND_CHARS)
        ?? VIEW_STRUCTURAL_FALLBACK_KIND,
      // `source_file` is the producer's file binding; it passes the same
      // relative-path bounds as the legacy `path`, so a rejected value stays absent.
      ...((p) => (p ? { path: p } : {}))(viewPath(node.source_file) ?? viewPath(node.path)),
      // Absent stays absent: an unusable community id must not become 0.
      ...((c) => (c === undefined ? {} : { community: c }))(viewCommunityId(node.community)),
    });
  }

  // Deterministic order and deterministic caps: sort before truncating.
  allNodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Community truth is tallied over every parsed node — BEFORE the cap below —
  // so a truncated payload cannot report the caps' shape as the graph's.
  const communitySizes = new Map<number, number>();
  for (const node of allNodes) {
    if (node.community === undefined) continue;
    communitySizes.set(node.community, (communitySizes.get(node.community) ?? 0) + 1);
  }

  const nodes = allNodes.slice(0, GRAPHIFY_VIEW_MAX_NODES);
  const keptIds = new Set(nodes.map((n) => n.id));

  // What the payload actually carries, counted separately and never reconciled
  // with `size` — the gap between them is the omission we must disclose.
  const communityPresent = new Map<number, number>();
  for (const node of nodes) {
    if (node.community === undefined) continue;
    communityPresent.set(node.community, (communityPresent.get(node.community) ?? 0) + 1);
  }

  const labelSource = rawCommunityLabels && typeof rawCommunityLabels === 'object'
    ? rawCommunityLabels as Record<string, unknown>
    : {};
  const allCommunities: GraphifyViewCommunity[] = [...communitySizes.entries()]
    .map(([id, size]) => ({
      id,
      label: viewCommunityLabel(labelSource[String(id)]),
      size,
      present: communityPresent.get(id) ?? 0,
    }))
    // Largest first so a capped list keeps the most structurally significant
    // communities; ties break by id so the selection is deterministic.
    .sort((a, b) => (b.size - a.size) || (a.id - b.id));

  const communityItems = allCommunities.slice(0, GRAPHIFY_VIEW_MAX_COMMUNITIES);
  // Listing order is by size, but reading order is by id: a stable, scannable list.
  communityItems.sort((a, b) => a.id - b.id);
  const communityOmitted = allCommunities.reduce((sum, c) => sum + (c.size - c.present), 0);

  const seenEdges = new Set<string>();
  const allEdges: GraphifyViewEdge[] = [];
  let edgesRemovedDueToTruncation = 0;
  for (const entry of rawLinks) {
    if (!entry || typeof entry !== 'object') continue;
    const link = entry as Record<string, unknown>;
    const source = viewId(link.source) ?? viewId(link.from);
    const target = viewId(link.target) ?? viewId(link.to);
    // Edges referencing omitted nodes are omitted — no dangling references.
    if (!source || !target || !keptIds.has(source) || !keptIds.has(target)) {
      edgesRemovedDueToTruncation += 1;
      continue;
    }
    // `relation` is the producer's typed edge (GraphEdge.relation). `confidence`
    // is deliberately NOT a fallback: it grades how the relation was derived
    // (EXTRACTED/INFERRED/AMBIGUOUS), so using it as a kind would present a
    // provenance grade as a structural relation.
    const kind = viewScalar(link.relation, VIEW_MAX_KIND_CHARS)
      ?? viewScalar(link.kind, VIEW_MAX_KIND_CHARS)
      ?? viewScalar(link.label, VIEW_MAX_KIND_CHARS)
      ?? viewScalar(link.type, VIEW_MAX_KIND_CHARS)
      ?? VIEW_STRUCTURAL_FALLBACK_EDGE_KIND;
    const id = createHash('sha256').update(JSON.stringify([source, target, kind])).digest('hex');
    if (seenEdges.has(id)) {
      edgesRemovedDueToTruncation += 1;
      continue;
    }
    seenEdges.add(id);
    allEdges.push({ id, source, target, kind });
  }

  allEdges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = allEdges.slice(0, GRAPHIFY_VIEW_MAX_EDGES);

  // Tally truncation: cap overflow SUMMED with edges dropped due to node omission/duplicates.
  // These sets are disjoint — cap overflow edges passed filtering and were valid; omitted/duplicate
  // edges failed filtering. The honest tally is their sum, not Math.max.
  const truncatedEdges = (allEdges.length - edges.length) + edgesRemovedDueToTruncation;

  const freshness = toMcpFreshness(freshnessRaw.freshness);
  return {
    ok: true,
    view: {
      state: freshness === 'stale_risk' ? 'stale' : 'live',
      projectSlug: slug,
      digest,
      builtAt: freshnessRaw.builtAt,
      freshness,
      nodes,
      edges,
      truncated: {
        nodes: allNodes.length - nodes.length,
        edges: truncatedEdges,
      },
      communities: {
        total: allCommunities.length,
        items: communityItems,
        truncated: allCommunities.length - communityItems.length,
        omitted: communityOmitted,
        // Any omitted member makes the payload's membership incomplete, whatever
        // the community list itself managed to report.
        membershipComplete: communityOmitted === 0,
      },
      mayTreatAsPassProof: false,
    },
  };
}

/**
 * Note filename bounds.
 *
 * A code-point cap alone is not a filesystem cap: ext4 and APFS bound a single
 * name at 255 *bytes*, and one astral code point costs four UTF-8 bytes, so 120
 * code points can reach 480 bytes and fail to write on Linux/macOS while
 * succeeding on Windows, which counts UTF-16 units. The stem is therefore bounded
 * by BOTH a code-point cap (keeping ordinary names readable) and a UTF-8 byte
 * ceiling that leaves room for the digest suffix and the `.md` extension.
 */
const NOTE_MAX_STEM_CHARS = 120;
const NOTE_DIGEST_CHARS = 12;
/** POSIX NAME_MAX for a single filename component, in bytes. */
const NOTE_NAME_MAX_BYTES = 255;
/** `.md`, plus `-` and the digest when a colliding stem has to carry one. */
const NOTE_EXTENSION_BYTES = 3;
const NOTE_DIGEST_SUFFIX_BYTES = NOTE_DIGEST_CHARS + 1;
/**
 * Byte ceiling for the label part of a stem. Every basename reserves room for the
 * digest suffix even when it does not carry one, so a name that later has to be
 * disambiguated never crosses NAME_MAX.
 */
const NOTE_MAX_STEM_BYTES =
  NOTE_NAME_MAX_BYTES - NOTE_EXTENSION_BYTES - NOTE_DIGEST_SUFFIX_BYTES;
/** Cap on any single generated Markdown field (label, property, relation). */
const NOTE_MAX_INLINE_CHARS = 200;
/** Cap on properties and related links listed in one note. */
const NOTE_MAX_PROPERTIES = 40;
const NOTE_MAX_RELATED = 100;
/** Cap on the GRAPH_REPORT.md excerpt embedded in the index. */
const NOTE_MAX_REPORT_LINES = 20;
const NOTE_MAX_REPORT_CHARS = 4000;

/**
 * Ownership marker. Every file this function writes carries one of these
 * provenance lines near the top, so a later run can prove a file on a target path
 * was generated here rather than assume it from the path's location. Only a file
 * carrying the marker may be replaced; anything else is unknown content.
 */
const NOTE_OWNERSHIP_MARKERS = [
  '_generated evidence — not canonical truth_',
  '_generated evidence-tier notes — not canonical truth_',
];
/** The marker sits in the opening lines; reading further would be unbounded. */
const NOTE_OWNERSHIP_SCAN_LINES = 5;
/** A generated note is small; anything large is not one of ours. */
const NOTE_OWNERSHIP_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Refuse any path component that is a link rather than a real directory or file.
 *
 * A symlink, junction, or other reparse point redirects a write outside
 * `graphify-notes/` entirely. `existsSync`/`statSync` follow links, so the
 * conflict check would see an ordinary file and the generator would write through
 * the link into content it was never allowed to touch. `lstat` describes the link
 * itself, so the check is made before any mutation and fails closed: an
 * unreadable component is refused too, never assumed safe.
 */
function noteAssertNotLink(slug: string, path: string, what: string): void {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // absent is safe
    throw new Error(
      'graphify notes for project ' + slug + ' cannot verify ' + what
      + ' is a real path; refusing to write.',
    );
  }
  if (stat.isSymbolicLink()) {
    throw new Error(
      'graphify notes for project ' + slug + ' found a link or reparse point at ' + what
      + '; refusing to write outside the notes directory.',
    );
  }
}

/**
 * True only when the file at `path` proves it was written by this generator.
 * Unreadable, oversized, or unmarked files are treated as unknown content and
 * therefore never replaced — the check fails closed in every ambiguous case.
 */
function noteIsGeneratorOwned(path: string): boolean {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > NOTE_OWNERSHIP_MAX_BYTES) return false;
    const head = readFileSync(path, 'utf8').split('\n', NOTE_OWNERSHIP_SCAN_LINES);
    return head.some((line) => NOTE_OWNERSHIP_MARKERS.includes(line.trim()));
  } catch {
    return false;
  }
}
const NOTE_UNSAFE_CHARS_RE = /[/\\:*?"<>|]/g;
// eslint-disable-next-line no-control-regex
const NOTE_CONTROL_CHARS_RE = new RegExp('[\\u0000-\\u001f\\u007f]', 'g');
/** Windows device names are unusable as files whatever extension follows them. */
const NOTE_RESERVED_STEMS = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** A classified node paired with the stable identity its note is addressed by. */
type GraphifyNoteNode = { id: string; entry: Record<string, string> };

/**
 * The identity a filesystem actually compares names by. Windows and macOS both
 * resolve `Foo.md` and `foo.md` to one file, and macOS treats canonically
 * equivalent Unicode spellings as the same name. A case- and form-sensitive
 * collision key reports "no collision" for exactly those pairs and the second
 * note silently overwrites the first, so collisions are detected on this key
 * while the note still displays its own safe stem.
 */
function noteCanonicalKey(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

/**
 * An unpaired surrogate: a high one with no low after it, or a low one with no
 * high before it. A correctly paired surrogate (any astral character, such as an
 * emoji) is well-formed and does not match.
 */
const NOTE_LONE_SURROGATE_RE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g;

/**
 * Truncate by code point, never by UTF-16 code unit.
 *
 * `String.prototype.slice` cuts code units, so a cap landing inside a surrogate
 * pair leaves a lone surrogate — an ill-formed name that no filesystem should be
 * asked to store and that two different emoji can both truncate into.
 */
function noteTruncate(value: string, max: number): string {
  const points = [...value];
  return points.length <= max ? value : points.slice(0, max).join('');
}

/**
 * Trim to a UTF-8 byte ceiling, cutting only at whole code-point boundaries.
 *
 * Bytes are what the filesystem measures, but a byte-sliced string can split a
 * multi-byte sequence and produce an ill-formed name, so code points are appended
 * whole and the first one that would cross the ceiling ends the stem.
 */
function noteTruncateBytes(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const point of value) {
    const size = encoder.encode(point).length;
    if (used + size > maxBytes) break;
    out += point;
    used += size;
  }
  return out;
}

/** Filesystem-safe, bounded label part of a note filename. */
function noteLabelBase(entry: Record<string, string>): string {
  const raw = entry.label || entry.id || entry.path || 'unnamed';
  const base = noteTruncateBytes(
    noteTruncate(
      raw
        // Normalized before truncating so the same label always yields the same
        // bytes whichever Unicode form the producer emitted.
        .normalize('NFC')
        .replace(NOTE_UNSAFE_CHARS_RE, '_')
        .replace(NOTE_CONTROL_CHARS_RE, '_'),
      NOTE_MAX_STEM_CHARS,
    ),
    NOTE_MAX_STEM_BYTES,
  )
    // Trailing dots and spaces are silently dropped by Windows, which would turn
    // two distinct stems into the same file on disk.
    .replace(/[. ]+$/, '');
  // A malformed pair can still arrive from the producer itself, so any unpaired
  // surrogate is replaced rather than assumed well-formed. (`String.toWellFormed`
  // would do this but needs an ES2024 lib target this project does not set.)
  return base.replace(NOTE_LONE_SURROGATE_RE, '_');
}

/**
 * Bounded digest over the node's stable identity. Order of traversal, position in
 * `graph.json`, and neighbouring nodes cannot change it, so the same graph always
 * yields the same filename no matter how the producer ordered its output.
 */
function noteIdentityDigest(nodeId: string): string {
  return createHash('sha256').update(nodeId, 'utf8').digest('hex').slice(0, NOTE_DIGEST_CHARS);
}

/** A base that cannot stand alone as a filename must always carry its digest. */
function noteBaseNeedsDigest(base: string): boolean {
  if (!base || base === '.' || base === '..') return true;
  return NOTE_RESERVED_STEMS.has(base.replace(/\..*$/, '').toLowerCase());
}

/**
 * Resolve one note filename stem per classified node.
 *
 * Sanitization (`/` and `\` both collapse to `_`) and the 120-char bound are both
 * lossy, so distinct nodes routinely arrive at the same base. Writing them to the
 * same path overwrites the earlier note: two classified nodes, one file, an index
 * whose links both address it, and counts claiming both were written.
 *
 * Every member of a colliding group takes the digest suffix — not just the later
 * arrivals — so the resolved name depends on node identity alone and not on the
 * order the group happened to be discovered in.
 */
function resolveNoteStems(
  slug: string,
  byType: Record<string, GraphifyNoteNode[]>,
): Map<string, { category: string; stem: string }> {
  const groupSize = new Map<string, number>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { entry } of entries) {
      const key = noteCanonicalKey(category + '/' + noteLabelBase(entry));
      groupSize.set(key, (groupSize.get(key) ?? 0) + 1);
    }
  }

  const stems = new Map<string, { category: string; stem: string }>();
  const takenPaths = new Set<string>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { id, entry } of entries) {
      const base = noteLabelBase(entry);
      const collides = (groupSize.get(noteCanonicalKey(category + '/' + base)) ?? 0) > 1;
      const stem = collides || noteBaseNeedsDigest(base)
        ? (noteTruncateBytes(
          noteTruncate(base, NOTE_MAX_STEM_CHARS - NOTE_DIGEST_CHARS - 1),
          NOTE_MAX_STEM_BYTES,
        ) || 'node').replace(/[. ]+$/, '')
          + '-' + noteIdentityDigest(id)
        : base;
      // Compared on the filesystem's own key, not the display spelling, so a
      // case- or form-equivalent survivor is caught rather than silently merged.
      const path = noteCanonicalKey(category + '/' + stem);
      // Distinct identities produce distinct digests, so a survivor here means a
      // label collided with an already-suffixed stem. Fail closed rather than
      // overwrite a note that a different node's index link already addresses.
      if (takenPaths.has(path)) {
        throw new Error(
          'graph.json for project ' + slug
          + ' produced a colliding note filename that node identity cannot separate; refusing to overwrite notes.',
        );
      }
      takenPaths.add(path);
      stems.set(id, { category, stem });
    }
  }
  return stems;
}

/**
 * Bounded inline text for every generated Markdown field.
 *
 * Notes are generated evidence, never a sink for raw producer strings. A label,
 * property, or relation carrying newlines and Markdown syntax would otherwise
 * forge headings, open injected sections, and emit wiki links the resolver never
 * produced — all inside a document an operator reads as Nous output.
 *
 * Line breaks collapse to spaces so a value can never escape its own bullet;
 * wiki/Markdown delimiters are neutralized deterministically; and the result is
 * capped so one oversized scalar cannot dominate the note.
 */
function noteInlineText(value: string, max: number = NOTE_MAX_INLINE_CHARS): string {
  const flattened = value
    .normalize('NFC')
    // Line and paragraph separators break Markdown blocks just like \n does.
    .replace(new RegExp('[\\r\\n\\u2028\\u2029]+', 'g'), ' ')
    .replace(NOTE_CONTROL_CHARS_RE, ' ')
    // Wiki-link and table delimiters. This neutralizes the constructs these notes
    // actually emit — `[[target|label]]` links and `|` cells — not Markdown at
    // large: emphasis, autolinks, and HTML are left to render as written.
    .replace(/[[\]|]/g, '_')
    // `#` is the generator's heading marker. Once newlines are flattened a value
    // sits on a line the generator opened, so a `#` it carries would still read
    // as part of that heading.
    .replace(/#/g, '＃')
    // Backticks would open a code span that swallows the rest of the line.
    .replace(/`/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (flattened.length <= max) return flattened;
  // Truncation is visible rather than silent: the reader can tell evidence was cut.
  return flattened.slice(0, Math.max(1, max - 1)) + '…';
}

/**
 * Leading `#`, `-`, `>` and friends turn a value into a heading, list item, or
 * quote when it starts a line. Property values are emitted mid-line, but a key is
 * not, so anything that could open a block is neutralized at the front.
 */
function noteInlineLeading(value: string, max: number = NOTE_MAX_INLINE_CHARS): string {
  return noteInlineText(value, max).replace(/^[#>\-+*=\d.)\s]+/, (m) => '_'.repeat(Math.min(m.length, 4)));
}

/**
 * Relation shown in a note's Related list. `relation` is the current (0.17)
 * producer's typed edge; `kind`/`label`/`type` are legacy 0.8.x names kept so
 * graphs already on disk still read. Bounded scalars only — an object or array
 * would otherwise reach the note as `[object Object]`.
 */
function noteRelationLabel(link: Record<string, unknown>): string {
  return viewScalar(link.relation, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.kind, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.label, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.type, VIEW_MAX_KIND_CHARS)
    ?? 'related';
}

/** Link endpoint as a comparable node identity; anything else is not an endpoint. */
function noteEndpoint(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Write seam. Production always writes real bytes; a test supplies its own
 * implementation to prove that a failure part way through the tree rolls back to
 * exactly the state it started in.
 */
export interface GraphifyNotesOptions {
  /**
   * `exclusive` is set for a target the preflight proved absent. The default
   * implementation then creates it with the `wx` flag, so if anything appeared on
   * that path between preflight and write the write fails instead of clobbering
   * it. A replaced generator-owned file is written without the flag.
   */
  writeFile?: (path: string, data: string, exclusive: boolean) => void;
}

export function generateGraphifyNotes(
  nousRoot: string,
  projectSlug: string,
  options: GraphifyNotesOptions = {},
): GraphifyNotesResult {
  const writeFile = options.writeFile
    ?? ((path: string, data: string, exclusive: boolean) =>
      writeFileSync(path, data, exclusive ? { encoding: 'utf8', flag: 'wx' } : { encoding: 'utf8' }));
  const slug = normalizeProjectSlug(projectSlug);
  const outDir = graphifyOutputDir(nousRoot, slug);
  const graphPath = join(outDir, 'graph.json');
  const reportPath = join(outDir, 'GRAPH_REPORT.md');
  const notesDir = join(nousRoot, 'projects', slug, 'graphify-notes');

  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + slug + '. Build Graphify first.');
  }

  let parsedGraph: unknown;
  try {
    parsedGraph = JSON.parse(readFileSync(graphPath, 'utf8'));
  } catch {
    throw new Error('graph.json for project ' + slug + ' is malformed JSON; refusing to generate notes.');
  }
  // A graph that is not an object — or whose `nodes`/`links` are present but not
  // arrays — is malformed. Without this the reads below yield `undefined`, a
  // malformed graph masquerades as an empty one, and a truthful-looking empty
  // notes tree gets published from unusable input.
  if (!parsedGraph || typeof parsedGraph !== 'object' || Array.isArray(parsedGraph)) {
    throw new Error('graph.json for project ' + slug + ' is malformed; refusing to generate notes.');
  }
  const graph = parsedGraph as {
    nodes?: Array<Record<string, unknown>>;
    links?: Array<Record<string, unknown>>;
  };
  for (const [field, value] of [['nodes', graph.nodes], ['links', graph.links]] as const) {
    if (value !== undefined && !Array.isArray(value)) {
      throw new Error(
        'graph.json for project ' + slug + ' has a malformed `' + field + '` collection;'
        + ' refusing to generate notes.',
      );
    }
  }
  const reportStr = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';

  // Nothing below touches the filesystem. Parsing, validation, filename
  // resolution and Markdown rendering all complete first, so a graph that is
  // refused leaves no directory, no partial tree, and no index behind — "fail
  // closed" means no visible effect, not a half-built one.
  const files: string[] = [];
  const counts = { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 };

  const byType: Record<string, GraphifyNoteNode[]> = {
    module: [], route: [], component: [], service: [], callflow: [], other: [],
  };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const links = Array.isArray(graph.links) ? graph.links : [];

  // A non-object entry would reach `Object.entries(null)` and surface a raw
  // TypeError naming an internal field. The graph is refused with a stable
  // bounded message instead, before any of it is trusted.
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error('graph.json for project ' + slug + ' has a malformed node entry; refusing to generate notes.');
    }
  }
  for (const link of links) {
    if (!link || typeof link !== 'object' || Array.isArray(link)) {
      throw new Error('graph.json for project ' + slug + ' has a malformed link entry; refusing to generate notes.');
    }
  }

  // Stable identity is what every note filename and every Related link is
  // addressed by. A repeated id makes two different nodes indistinguishable at
  // that address, so the count is taken over the whole graph before any note is
  // written rather than discovered halfway through the write.
  const identityCounts = new Map<string, number>();
  for (const node of nodes) {
    const id = nodeStringField(node, 'id');
    if (id) identityCounts.set(id, (identityCounts.get(id) ?? 0) + 1);
  }

  for (const node of nodes) {
    const entry: Record<string, string> = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') entry[k] = v;
    }
    // Same producer precedence the read boundary uses (summarizeNode /
    // graphifyViewDto): `node_type` is the specific ontology type and outranks
    // `file_type`, the coarse corpus classification; `kind`/`type`/`group` are
    // legacy 0.8.x names kept so graphs already on disk still classify. Without
    // the producer names, every current node falls into `other` and the notes
    // tree comes back empty with all-zero counts.
    const kind = (nodeStringField(node, 'node_type')
      || nodeStringField(node, 'file_type')
      || nodeStringField(node, 'kind')
      || nodeStringField(node, 'type')
      || nodeStringField(node, 'group')
      || 'other').toLowerCase();
    let category = 'other';
    if (kind.includes('module') || kind.includes('page')) category = 'module';
    else if (kind.includes('route') || kind.includes('endpoint') || kind.includes('api')) category = 'route';
    else if (kind.includes('component') || kind.includes('ui') || kind.includes('view')) category = 'component';
    else if (kind.includes('service') || kind.includes('provider') || kind.includes('middleware')) category = 'service';
    else if (kind.includes('callflow') || kind.includes('flow') || kind.includes('sequence')) category = 'callflow';

    const id = nodeStringField(node, 'id');
    if (category === 'other') {
      // No note is written for these, so an absent id costs nothing; they are
      // kept only so the graph summary still counts them.
      byType.other.push({ id: id ?? '', entry });
      continue;
    }
    // A note-bearing node without a usable identity has no address a filename or
    // a Related link could be derived from; inventing one (position, counter,
    // label alone) would be authority Nous does not have.
    if (!id) {
      throw new Error(
        'graph.json for project ' + slug
        + ' has a classified node without a stable id; refusing to invent a note identity.',
      );
    }
    if ((identityCounts.get(id) ?? 0) > 1) {
      throw new Error(
        'graph.json for project ' + slug
        + ' reuses one stable node id for several nodes; refusing to write ambiguous notes.',
      );
    }
    byType[category].push({ id, entry });
  }

  // Node properties by identity, so a note body can be rendered at write time
  // from its id alone rather than carried around already rendered.
  const entryById = new Map<string, Record<string, string>>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { id, entry } of entries) entryById.set(id, entry);
  }

  // One filename per classified node, derived from identity rather than from
  // arrival order, then a deterministic order so the same graph produces the same
  // index and the same `files` list however the producer ordered its nodes.
  const stems = resolveNoteStems(slug, byType);
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    entries.sort((a, b) => {
      const left = stems.get(a.id)?.stem ?? '';
      const right = stems.get(b.id)?.stem ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }

  // Singular node category → the plural key `counts` reports. Without this the
  // increment below targets a key that does not exist on `counts`, so every
  // reported count stays 0 no matter how many notes were actually written.
  const COUNT_KEY: Record<string, keyof typeof counts> = {
    module: 'modules',
    route: 'routes',
    component: 'components',
    service: 'services',
    callflow: 'callflows',
  };

  /**
   * The plan carries note identity only — never rendered bytes. Holding every
   * note body in memory would scale the whole notes tree into the heap at once
   * for a large graph; each body is rendered on demand as its file is written,
   * while validation and conflict preflight still complete before any mutation.
   */
  const planned: Array<{ relPath: string; nodeId: string; category: string; stem: string }> = [];

  function renderNote(nodeId: string): string {
      const entry = entryById.get(nodeId) as Record<string, string>;
      const displayLabel = entry.label || entry.id || entry.path || 'unnamed';
      // Every value below is producer-supplied, so every value below is escaped
      // and bounded. Only the `#`/`##` headers here belong to the generator.
      let md = `# ${noteInlineLeading(displayLabel)}\n\n`;
      md += `_generated evidence — not canonical truth_\n\n## Properties\n\n`;
      const properties = Object.entries(entry).slice(0, NOTE_MAX_PROPERTIES);
      for (const [k, v] of properties) {
        md += `- **${noteInlineText(k, 80)}**: ${noteInlineText(v)}\n`;
      }
      if (Object.keys(entry).length > properties.length) {
        md += `- _${Object.keys(entry).length - properties.length} further properties omitted (bounded evidence)_\n`;
      }
      const related = links.filter((l) => {
        const source = noteEndpoint(l.source);
        const target = noteEndpoint(l.target);
        return source === nodeId || target === nodeId;
      });
      const rendered: string[] = [];
      for (const l of related.slice(0, NOTE_MAX_RELATED)) {
        const other = noteEndpoint(l.source) === nodeId ? noteEndpoint(l.target) : noteEndpoint(l.source);
        const relation = noteInlineText(noteRelationLabel(l), VIEW_MAX_KIND_CHARS);
        // The other end must resolve through the same resolver that named its
        // note, or the link would address a file that does not exist. An
        // unclassified or unknown neighbour is reported as plain text instead of
        // a link that looks navigable and is not.
        const otherStem = other ? stems.get(other) : undefined;
        if (otherStem) {
          rendered.push(`- [[${otherStem.category}/${otherStem.stem}|${noteInlineText(other as string)}]] (${relation})`);
        } else if (other) {
          rendered.push(`- ${noteInlineText(other)} (${relation}) — no note (unclassified node)`);
        }
      }
      if (related.length > NOTE_MAX_RELATED) {
        rendered.push(`- _${related.length - NOTE_MAX_RELATED} further relations omitted (bounded evidence)_`);
      }
      if (rendered.length > 0) {
        md += `\n## Related\n\n${rendered.join('\n')}\n`;
      }
      return md;
  }

  function planNodeDir(category: string, entries: GraphifyNoteNode[]): void {
    for (const { id: nodeId } of entries) {
      const resolved = stems.get(nodeId);
      if (!resolved) continue;
      planned.push({ relPath: join(category, `${resolved.stem}.md`), nodeId, category, stem: resolved.stem });
      const countKey = COUNT_KEY[category];
      if (countKey) counts[countKey] += 1;
    }
  }

  let indexMd = `# ${slug} — Graphify Notes\n\n`;
  indexMd += `_generated evidence-tier notes — not canonical truth_\n\n`;
  indexMd += `## Graph Summary\n\n`;
  indexMd += `- **Nodes**: ${nodes.length}\n- **Edges**: ${links.length}\n\n`;

  if (reportStr) {
    // The report is producer output too. It is quoted line by line and bounded,
    // so its own headings cannot merge into the index's structure.
    const excerpt = reportStr
      .split('\n')
      .slice(0, NOTE_MAX_REPORT_LINES)
      .map((line) => `> ${noteInlineText(line, NOTE_MAX_INLINE_CHARS)}`)
      .join('\n')
      .slice(0, NOTE_MAX_REPORT_CHARS);
    indexMd += `## Graph Report\n\n${excerpt}\n\n`;
  }

  // `counts` is keyed in the plural, `byType` in the singular. Indexing one with
  // the other's key yields undefined and throws on iteration, so the pairing is
  // explicit rather than derived from a single list of names.
  const categories: Array<{ heading: string; nodeType: keyof typeof byType }> = [
    { heading: 'Modules', nodeType: 'module' },
    { heading: 'Routes', nodeType: 'route' },
    { heading: 'Components', nodeType: 'component' },
    { heading: 'Services', nodeType: 'service' },
    { heading: 'Callflows', nodeType: 'callflow' },
  ];
  // Notes are rendered before the index so the index can only name notes that
  // were actually planned.
  for (const [category, entries] of Object.entries(byType)) {
    if (category !== 'other') planNodeDir(category, entries);
  }

  for (const { heading, nodeType } of categories) {
    indexMd += `## ${heading}\n\n`;
    for (const { id, entry } of byType[nodeType]) {
      const resolved = stems.get(id);
      if (!resolved) continue;
      const lbl = entry.label || entry.id || 'unknown';
      // Links must address the file writeNodeDir actually creates: the singular
      // node category directory, and the resolver's stem rather than a second,
      // independently sanitized spelling of the label.
      indexMd += `- [[${resolved.category}/${resolved.stem}|${noteInlineText(lbl)}]]\n`;
    }
  }

  // Every planned target, index last.
  const targets = [...planned.map((p) => ({ dir: p.category, name: `${p.stem}.md` })),
    { dir: '', name: 'index.md' }];

  // Preflight: a planned path may be occupied only by a file this generator can
  // prove it wrote.
  //
  // Regeneration is the normal case, so refusing every occupied path would break
  // rebuilds. Ownership is proven in-band from the provenance line this function
  // stamps into every file it writes — never assumed from the path's location.
  // Anything else on a target path is content of unknown provenance: overwriting
  // it destroys it, and the rollback after a later failure would then delete the
  // original outright, so it is refused.
  //
  // The check enumerates real directory entries and compares on the same canonical
  // key the resolver names by. `existsSync` asks about one exact spelling, so on a
  // case-sensitive host it answers "absent" for `APP.md` when the target is
  // `app.md` — and then the write destroys `APP.md` on any case-insensitive host.
  // A differently-spelled owned file is also refused: replacing it would leave a
  // second file the index does not name.
  // Link check first: every component from the project root down to each target.
  // A link anywhere on the path redirects the write, so this precedes ownership.
  noteAssertNotLink(slug, notesDir, 'the notes directory');
  const replaceablePaths = new Set<string>();
  for (const dir of new Set(targets.map((t) => t.dir))) {
    const absDir = dir ? join(notesDir, dir) : notesDir;
    if (dir) noteAssertNotLink(slug, absDir, 'category directory ' + dir);
    for (const target of targets.filter((t) => t.dir === dir)) {
      noteAssertNotLink(slug, join(absDir, target.name), (dir ? dir + '/' : '') + target.name);
    }
    if (!existsSync(absDir)) continue;
    const existing = new Map<string, string>();
    for (const entry of readdirSync(absDir)) existing.set(noteCanonicalKey(entry), entry);
    for (const target of targets.filter((t) => t.dir === dir)) {
      const found = existing.get(noteCanonicalKey(target.name));
      if (found === undefined) continue;
      const foundPath = join(absDir, found);
      if (found === target.name && noteIsGeneratorOwned(foundPath)) {
        replaceablePaths.add(foundPath);
        continue;
      }
      throw new Error(
        'graphify notes for project ' + slug + ' conflict with existing content at '
        + (dir ? dir + '/' : '') + found
        + '; refusing to overwrite files this run cannot prove it generated.',
      );
    }
  }

  // Publication order is the whole point: the index advertises links, so it is
  // written last, once every note it names is already on disk. A failure part way
  // through leaves notes without an index (an incomplete tree an operator can
  // rebuild) rather than an index whose links all dangle.
  //
  // Only paths this call is proven to have created are tracked, so rollback can
  // never reach pre-existing content.
  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  try {
    for (const dir of ['', ...new Set(planned.map((p) => p.category))]) {
      const absDir = dir ? join(notesDir, dir) : notesDir;
      // Recorded as created only when it genuinely did not exist beforehand; a
      // directory that already held unknown content is never a rollback candidate.
      if (!existsSync(absDir)) {
        mkdirSync(absDir, { recursive: true });
        createdDirs.push(absDir);
      }
    }
    for (const { relPath, nodeId } of planned) {
      const filePath = join(notesDir, relPath);
      // A replaced file existed before this run, so removing it on rollback would
      // destroy a previous generation this run did not create.
      const isNew = !replaceablePaths.has(filePath);
      // Rendered here, one note at a time, so only a single body is ever live.
      writeFile(filePath, renderNote(nodeId), isNew);
      if (isNew) createdFiles.push(filePath);
      files.push(relPath);
    }
    const indexPath = join(notesDir, 'index.md');
    const indexIsNew = !replaceablePaths.has(indexPath);
    writeFile(indexPath, indexMd, indexIsNew);
    if (indexIsNew) createdFiles.push(indexPath);
  } catch (err) {
    // Exact paths this run created, never a directory sweep over unknown content.
    for (const filePath of createdFiles) {
      try { rmSync(filePath, { force: true }); } catch { /* cleanup is best-effort */ }
    }
    // Innermost first, and only while genuinely empty: a directory that picked up
    // content this run did not write is left in place. `rmSync` with
    // `recursive: false` always raises EISDIR on a directory, so removal uses
    // `rmdirSync`, which refuses a non-empty directory by design.
    for (const dir of [...createdDirs].reverse()) {
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
      } catch { /* cleanup is best-effort */ }
    }
    throw err;
  }
  files.unshift('index.md');

  return {
    projectSlug: slug,
    notesDir,
    files,
    counts,
  };
}
