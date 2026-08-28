import { readFileSync } from 'fs';
import { graphifyOutputDir, toMcpFreshness, readGraphifyFreshness, graphArtifactPaths } from './graphify-artifacts.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { viewCommunityId } from './graphify-view.js';

// --- Contracts & limits -------------------------------------------------------

export const GRAPHIFY_STATUS_CONTRACT = 'graphify_status/v1' as const;
export const GRAPHIFY_QUERY_CONTRACT = 'graphify_query/v1' as const;

const DEFAULT_QUERY_LIMIT = 40;
const MAX_QUERY_LIMIT = 100;
const GRAPHIFY_BUILD_NEXT_STEP =
  'No graph built yet. Run Dashboard → Build Graphify for this projectSlug, or POST /api/projects/build-graphify with { path, projectSlug }. Do not invent graph nodes or write graph output into memory_*.';
const GRAPHIFY_REBUILD_NEXT_STEP =
  'graph.json exists but is unreadable. Rebuild Graphify for this projectSlug before relying on structure; do not invent graph nodes or write graph output into memory_*.';

/** Stable sentinel for a refused identity */
const GRAPHIFY_INVALID_PROJECT_SLUG = '(invalid)';
const GRAPHIFY_INVALID_PROJECT_NEXT_STEP =
  'projectSlug is not a usable project identity. Pass a registered slug of 1-80 chars [a-zA-Z0-9_-] starting with an alphanumeric character.';

// --- Bounded string helpers (shared) ------------------------------------------

function nodeStringField(node: Record<string, unknown>, key: string): string | undefined {
  const v = node[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

// --- Status contract + refusal semantics --------------------------------------

export type GraphifyStatusMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_STATUS_CONTRACT;
  projectSlug: string;
  exists: boolean;
  lastBuiltAt: string | null;
  ageHours: number | null;
  freshness: import('./graphify-artifacts.js').GraphifyMcpFreshness;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
  nodes: number | null;
  edges: number | null;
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

/** MCP status — structure scan/query only; never PASS proof; never write memory_*. */
export function mcpGraphifyStatus(nousRoot: string, projectSlug: string): GraphifyStatusMcpResult {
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
  let graphUnreadable = false;
  if (paths.graphExists) {
    try {
      const graph = JSON.parse(readFileSync(paths.graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[] };
      if (Array.isArray(graph.nodes)) {
        nodes = graph.nodes.length;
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
      // Freshness remains the mtime/lifecycle contract consumed by resume.
      // Readability is disclosed independently so corruption does not silently
      // change capsule dependency semantics.
      graphUnreadable = true;
      notes.push('graph.json present but unreadable JSON');
    }
  }
  if (!paths.graphExists) {
    notes.push(GRAPHIFY_BUILD_NEXT_STEP);
  } else if (graphUnreadable) {
    notes.push(GRAPHIFY_REBUILD_NEXT_STEP);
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
    paths,
    mayTreatAsPassProof: false,
    ...(graphUnreadable
      ? { nextStep: GRAPHIFY_REBUILD_NEXT_STEP }
      : paths.graphExists
        ? {}
        : { nextStep: GRAPHIFY_BUILD_NEXT_STEP }),
    notes,
  };
}

// --- Query contract + soft-fail shape -----------------------------------------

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

export type GraphifyQueryMcpInput = {
  projectSlug: string;
  path?: string;
  prefix?: string;
  keyword?: string;
  folder?: string;
  limit?: number;
};

export type GraphifyQueryMcpResult = {
  ok: true;
  contract: typeof GRAPHIFY_QUERY_CONTRACT;
  projectSlug: string;
  exists: boolean;
  freshness: import('./graphify-artifacts.js').GraphifyMcpFreshness;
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

function summarizeNode(node: Record<string, unknown>): GraphifyQueryNodeSummary {
  const id = nodeStringField(node, 'id') || nodeStringField(node, 'source_file') || nodeStringField(node, 'path') || nodeStringField(node, 'label') || 'unknown';
  const label = nodeStringField(node, 'label');
  const path = nodeStringField(node, 'source_file')
    || nodeStringField(node, 'path')
    || nodeStringField(node, 'file')
    || nodeStringField(node, 'source');
  // `node_type` is the specific ontology type and outranks `file_type`, the coarse corpus classification.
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
    'mayTreatAsPassProof=false — structure hint only; revalidate current-state with repo_read_file / repo_status.',
    'Do not write this result into memory_* / promote_to_evidence.',
  ];
  const status = mcpGraphifyStatus(nousRoot, slug);
  if (!status.exists) {
    return {
      ok: true,
      contract: GRAPHIFY_QUERY_CONTRACT,
      // Mirrors the status contract: a refused identity reports the sentinel, so a rejected slug is never echoed back as though it had been accepted.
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
      // Preserve status refusal truth. Missing valid project gets build guidance; invalid identity gets identity guidance, never a build instruction.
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
      exists: true,
      // Preserve the status surface's mtime/lifecycle freshness contract; the
      // explicit unreadable note and empty structural payload fail closed.
      freshness: status.freshness,
      lastBuiltAt: status.lastBuiltAt,
      graphPath: status.paths.graphPath,
      query,
      matched: 0,
      truncated: false,
      nodes: [],
      edges: [],
      mayTreatAsPassProof: false,
      nextStep: GRAPHIFY_REBUILD_NEXT_STEP,
      notes: [...notes, 'graph.json exists but is unreadable — rebuild Graphify; do not invent nodes.'],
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

  const nodesTruncated = matchedNodes.length > limit;
  const capped = matchedNodes.slice(0, limit).map(summarizeNode);
  const idSet = new Set(capped.map((n) => n.id));
  const edges: GraphifyQueryEdgeSummary[] = [];
  let matchedEdges = 0;
  for (const link of rawLinks) {
    if (!link || typeof link !== 'object') continue;
    const source = typeof link.source === 'string' ? link.source : typeof link.from === 'string' ? link.from : '';
    const target = typeof link.target === 'string' ? link.target : typeof link.to === 'string' ? link.to : '';
    if (!source || !target) continue;
    if (!idSet.has(source) && !idSet.has(target)) continue;
    matchedEdges += 1;
    if (edges.length >= limit) continue;
    // `relation` is the 0.15 producer's typed edge (GraphEdge.relation); label/type are legacy 0.8.x names.
    const label = typeof link.relation === 'string' ? link.relation
      : typeof link.label === 'string' ? link.label
      : typeof link.type === 'string' ? link.type
      : undefined;
    edges.push({ source, target, ...(label ? { label } : {}) });
  }
  const edgesTruncated = matchedEdges > limit;
  const truncated = nodesTruncated || edgesTruncated;
  if (nodesTruncated) notes.push(`node results truncated at query limit ${limit}.`);
  if (edgesTruncated) notes.push(`${matchedEdges} edge results truncated at query limit ${limit}.`);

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
