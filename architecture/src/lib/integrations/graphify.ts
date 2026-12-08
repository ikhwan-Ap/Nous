import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import {
  graphifyAvailable,
  graphifyOutPath,
  graphifyOutputDir,
  readGraphifyFreshness as readGraphifyFreshnessImpl,
  resolveWorkspacePath as resolveWorkspacePathImpl,
  runGraphify,
} from './graphify-artifacts.js';
import { viewCommunityId } from './graphify-view.js';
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

export { resolveRegisteredProjectRoot, graphifyOutputDir } from './graphify-artifacts.js';
export type { GraphifyMcpFreshness } from './graphify-artifacts.js';

export {
  GRAPHIFY_VIEW_MAX_COMMUNITIES,
  GRAPHIFY_VIEW_MAX_EDGES,
  GRAPHIFY_VIEW_MAX_GRAPH_BYTES,
  GRAPHIFY_VIEW_MAX_NODES,
  graphifyViewDto,
} from './graphify-view.js';
export type {
  GraphifyView,
  GraphifyViewCommunities,
  GraphifyViewCommunity,
  GraphifyViewEdge,
  GraphifyViewNode,
  GraphifyViewReason,
  GraphifyViewResult,
} from './graphify-view.js';

export {
  GRAPHIFY_QUERY_CONTRACT,
  GRAPHIFY_STATUS_CONTRACT,
  mcpGraphifyQuery,
  mcpGraphifyStatus,
} from './graphify-mcp.js';
export type {
  GraphifyQueryEdgeSummary,
  GraphifyQueryMcpInput,
  GraphifyQueryMcpResult,
  GraphifyQueryNodeSummary,
  GraphifyStatusMcpResult,
} from './graphify-mcp.js';

export { generateGraphifyNotes } from './graphify-notes.js';
export type { GraphifyNotesOptions, GraphifyNotesResult } from './graphify-notes.js';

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

export interface GraphifyQueryResult {
  question: string;
  answer: string;
  nodes: string[];
  graphPath: string;
}

export async function checkGraphifyStatus(nousRoot?: string, projectSlug?: string): Promise<GraphifyStatus> {
  const installHint = 'npm install --save-dev @sentropic/engram@0.29.1';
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
  let freshness: ReturnType<typeof readGraphifyFreshnessImpl> | null = null;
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
    freshness = readGraphifyFreshnessImpl(outDir);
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
  const resolvedProjectPath = resolveWorkspacePathImpl(nousRoot, projectPath);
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
  const outDir = join(stagingRoot, '.engram');
  mkdirSync(outDir, { recursive: true });
  const { stdout } = await runGraphify(
    ['update', stagingRoot, '--no-description', '--no-label'],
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
  const excluded = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', '.graphify', '.engram', 'graphify-out']);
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
