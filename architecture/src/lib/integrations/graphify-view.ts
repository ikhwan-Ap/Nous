import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { graphifyOutputDir, toMcpFreshness, readGraphifyFreshness } from './graphify-artifacts.js';
import { isKnownProject, resolveProjectAlias } from '../core/domain.js';

/**
 * Cap on emitted community list. Communities are far coarser than nodes, so a much smaller bound still describes the graph; anything past it is reported as `communities.truncated` rather than silently dropped.
 */
export const GRAPHIFY_VIEW_MAX_NODES = 500;
export const GRAPHIFY_VIEW_MAX_EDGES = 1000;
export const GRAPHIFY_VIEW_MAX_COMMUNITIES = 64;
export const GRAPHIFY_VIEW_MAX_GRAPH_BYTES = 16 * 1024 * 1024;
const VIEW_MAX_ID_CHARS = 240;
const VIEW_MAX_LABEL_CHARS = 200;
const VIEW_MAX_KIND_CHARS = 64;
const VIEW_MAX_PATH_CHARS = 240;
const VIEW_MAX_COMMUNITY_LABEL_CHARS = 120;

/**
 * `source_file` values the 0.15 adapters stamp as adapter provenance rather than a repository path. `commitNode`/`branchNode` write the literal `git`, `prNode` writes `gh`, and the conversations builder writes `conversations` — none of which name a file. They clear the relative-path bounds, so without this filter the pane would tell an operator a file called `git` exists. Matched only as a whole value, so a real `src/git.ts` is untouched.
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
   * The producer's community id (`GraphNode.community`), present only when the producer stamped a usable one. Absent means "no community published" — it is never defaulted to 0, which would invent a cluster the producer never found.
   */
  community?: number;
};

export type GraphifyViewEdge = { id: string; source: string; target: string; kind: string };

/**
 * One detected community, sized over the whole graph.
 *
 * `size` is producer truth — the members the parsed graph actually holds — while `present` counts only the members that survived the node cap. They are reported separately and deliberately never reconciled: collapsing them would let a truncated payload read as the full community.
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
  freshness: import('./graphify-artifacts.js').GraphifyMcpFreshness;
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

/**
 * Bounded scalar: rejects non-strings, control chars, and over-long values.
 */
export function viewScalar(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || VIEW_CONTROL_RE.test(trimmed)) return undefined;
  return trimmed;
}

/** Relative, in-repo-looking paths only — no absolute, drive, or traversal paths. */
export function viewPath(value: unknown): string | undefined {
  const raw = viewScalar(value, VIEW_MAX_PATH_CHARS);
  if (!raw) return undefined;
  if (raw.startsWith('/') || raw.includes('\\') || /^[A-Za-z]:/.test(raw)) return undefined;
  const path = raw.replace(/^\.\//, '');
  if (!path || path.split('/').some((part) => !part || part === '.' || part === '..')) return undefined;
  // Adapter provenance is not a file binding. Compared as a whole value, so a real path that merely starts with the token (`src/git.ts`) still passes.
  if (VIEW_PROVENANCE_SENTINEL_PATHS.has(path)) return undefined;
  return path;
}

/**
 * A usable producer community id: a non-negative safe integer only.
 *
 * Anything else — a float, a negative, a numeric string — is refused rather than coerced, because a laundered id would group unrelated nodes under a cluster the producer never emitted.
 */
export function viewCommunityId(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

/** Bounded community label, or null when the producer supplied none we can trust. */
export function viewCommunityLabel(value: unknown): string | null {
  return viewScalar(value, VIEW_MAX_COMMUNITY_LABEL_CHARS) ?? null;
}

function viewId(value: unknown): string | undefined {
  const id = viewScalar(value, VIEW_MAX_ID_CHARS);
  if (!id || id.startsWith('/') || id.includes('\\') || /^[A-Za-z]:/.test(id)) return undefined;
  if (id.split('/').some((part) => !part || part === '.' || part === '..')) return undefined;
  return id;
}

/**
 * Read-only structural view over the published/resolved graph.json.
 *
 * Plain semantic DTO — deliberately NOT Cytoscape-specific, so the render layer can change without a backend contract change. Only allowlisted scalar fields survive; `kind` is Graphify structural vocabulary and never semantic authority, so `mayTreatAsPassProof` is always false.
 */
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
      // Producer vocabulary first: `node_type` is the specific ontology type and outranks `file_type`, the coarse corpus classification. `kind`/`type` are legacy 0.8.x names kept so graphs already on disk still read.
      kind: viewScalar(node.node_type, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.file_type, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.kind, VIEW_MAX_KIND_CHARS)
        ?? viewScalar(node.type, VIEW_MAX_KIND_CHARS)
        ?? VIEW_STRUCTURAL_FALLBACK_KIND,
      // `source_file` is the producer's file binding; it passes the same relative-path bounds as the legacy `path`, so a rejected value stays absent.
      ...((p) => (p ? { path: p } : {}))(viewPath(node.source_file) ?? viewPath(node.path)),
      // Absent stays absent: an unusable community id must not become 0.
      ...((c) => (c === undefined ? {} : { community: c }))(viewCommunityId(node.community)),
    });
  }

  // Deterministic order and deterministic caps: sort before truncating.
  allNodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Community truth is tallied over every parsed node — BEFORE the cap below — so a truncated payload cannot report the caps' shape as the graph's.
  const communitySizes = new Map<number, number>();
  for (const node of allNodes) {
    if (node.community === undefined) continue;
    communitySizes.set(node.community, (communitySizes.get(node.community) ?? 0) + 1);
  }

  const nodes = allNodes.slice(0, GRAPHIFY_VIEW_MAX_NODES);
  const keptIds = new Set(nodes.map((n) => n.id));

  // What the payload actually carries, counted separately and never reconciled with `size` — the gap between them is the omission we must disclose.
  const communityPresent = new Map<number, number>();
  for (const node of nodes) {
    if (node.community === undefined) continue;
    communityPresent.set(node.community, (communityPresent.get(node.community) ?? 0) + 1);
  }

  const labelSource = rawCommunityLabels && typeof rawCommunityLabels === 'object'
    ? rawCommunityLabels as Record<string, unknown>
    : {};
  const communityOmitted = [...communitySizes.entries()]
    .reduce((sum, [id, size]) => sum + (size - (communityPresent.get(id) ?? 0)), 0);
  const allCommunities: GraphifyViewCommunity[] = [...communitySizes.entries()]
    .map(([id, size]) => ({
      id,
      label: viewCommunityLabel(labelSource[String(id)]),
      size,
      present: communityPresent.get(id) ?? 0,
    }))
    // Largest first so a capped list keeps the most structurally significant communities; ties break by id so the selection is deterministic.
    .sort((a, b) => (b.size - a.size) || (a.id - b.id))
    // Listing order is by size, but reading order is by id: a stable, scannable list.
    .slice(0, GRAPHIFY_VIEW_MAX_COMMUNITIES)
    .sort((a, b) => a.id - b.id);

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
    // `relation` is the producer's typed edge (GraphEdge.relation). `confidence` is deliberately NOT a fallback: it grades how the relation was derived (EXTRACTED/INFERRED/AMBIGUOUS), so using it as a kind would present a provenance grade as a structural relation.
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

  // Tally truncation: cap overflow SUMMED with edges dropped due to node omission/duplicates. These sets are disjoint — cap overflow edges passed filtering and were valid; omitted/duplicate edges failed filtering. The honest tally is their sum, not Math.max.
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
        total: [...communitySizes.entries()].length,
        items: allCommunities,
        truncated: Math.max(0, [...communitySizes.entries()].length - allCommunities.length),
        omitted: communityOmitted,
        // Any omitted member makes the payload's membership incomplete, whatever the community list itself managed to report.
        membershipComplete: communityOmitted === 0,
      },
      mayTreatAsPassProof: false,
    },
  };
}

