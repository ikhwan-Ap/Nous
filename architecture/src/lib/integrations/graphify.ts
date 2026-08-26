import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { promisify } from 'util';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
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

export function generateGraphifyNotes(
  nousRoot: string,
  projectSlug: string,
): GraphifyNotesResult {
  const slug = normalizeProjectSlug(projectSlug);
  const outDir = graphifyOutputDir(nousRoot, slug);
  const graphPath = join(outDir, 'graph.json');
  const reportPath = join(outDir, 'GRAPH_REPORT.md');
  const notesDir = join(nousRoot, 'projects', slug, 'graphify-notes');

  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + slug + '. Build Graphify first.');
  }

  const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as {
    nodes?: Array<Record<string, unknown>>;
    links?: Array<Record<string, unknown>>;
  };
  const reportStr = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';

  mkdirSync(notesDir, { recursive: true });
  const files: string[] = [];
  const counts = { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 };

  const byType: Record<string, Array<Record<string, string>>> = {
    module: [], route: [], component: [], service: [], callflow: [], other: [],
  };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];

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
    if (kind.includes('module') || kind.includes('page')) byType.module.push(entry);
    else if (kind.includes('route') || kind.includes('endpoint') || kind.includes('api')) byType.route.push(entry);
    else if (kind.includes('component') || kind.includes('ui') || kind.includes('view')) byType.component.push(entry);
    else if (kind.includes('service') || kind.includes('provider') || kind.includes('middleware')) byType.service.push(entry);
    else if (kind.includes('callflow') || kind.includes('flow') || kind.includes('sequence')) byType.callflow.push(entry);
    else byType.other.push(entry);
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

  function writeNodeDir(category: string, entries: Array<Record<string, string>>): void {
    const dir = join(notesDir, category);
    mkdirSync(dir, { recursive: true });
    for (const entry of entries) {
      const label = (entry.label || entry.id || entry.path || 'unnamed').replace(/[/\\:*?"<>|]/g, '_').slice(0, 120);
      const displayLabel = entry.label || entry.id || entry.path || 'unnamed';
      let md = `# ${displayLabel}\n\n`;
      md += `_generated evidence — not canonical truth_\n\n## Properties\n\n`;
      for (const [k, v] of Object.entries(entry)) {
        md += `- **${k}**: ${v}\n`;
      }
      const nodeId = entry.id || '';
      if (nodeId && Array.isArray(graph.links)) {
        const related = graph.links.filter((l) => (l.source === nodeId || l.target === nodeId));
        if (related.length > 0) {
          md += `\n## Related\n\n`;
          for (const l of related) {
            const other = (l.source === nodeId ? l.target : l.source) as string | undefined;
            const otherLabel = other || 'unknown';
            md += `- [[${otherLabel.replace(/[/\\:*?"<>|]/g, '_').slice(0, 120)}]] (${l.label || 'related'})\n`;
          }
        }
      }
      const filePath = join(dir, `${label}.md`);
      if (!existsSync(dirname(filePath))) mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, md, 'utf8');
      files.push(relative(notesDir, filePath));
      const countKey = COUNT_KEY[category];
      if (countKey) counts[countKey] += 1;
    }
  }

  let indexMd = `# ${slug} — Graphify Notes\n\n`;
  indexMd += `_generated evidence-tier notes — not canonical truth_\n\n`;
  indexMd += `## Graph Summary\n\n`;
  indexMd += `- **Nodes**: ${nodes.length}\n- **Edges**: ${Array.isArray(graph.links) ? graph.links.length : 0}\n\n`;

  if (reportStr) {
    const lines = reportStr.split('\n');
    const firstParagraphs = lines.slice(0, 20).join('\n');
    indexMd += `## Graph Report\n\n${firstParagraphs}\n\n`;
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
  for (const { heading, nodeType } of categories) {
    indexMd += `## ${heading}\n\n`;
    for (const entry of byType[nodeType]) {
      const lbl = entry.label || entry.id || 'unknown';
      const safeLabel = lbl.replace(/[/\\:*?"<>|]/g, '_').slice(0, 120);
      // Links must address the directory writeNodeDir actually creates, which is
      // named for the singular node category, not the plural heading.
      indexMd += `- [[${nodeType}/${safeLabel}|${lbl}]]\n`;
    }
  }

  writeFileSync(join(notesDir, 'index.md'), indexMd, 'utf8');
  files.unshift('index.md');

  for (const [category, entries] of Object.entries(byType)) {
    if (category !== 'other') writeNodeDir(category, entries);
  }

  return {
    projectSlug: slug,
    notesDir,
    files,
    counts,
  };
}
