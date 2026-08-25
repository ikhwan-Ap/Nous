// Pure view model for the Graphify operator pane.
// Graphify is a non-authoritative structure index: absent values stay absent,
// each feed carries its own runtime state, and nothing here proves acceptance.

import type { GraphifyStatus, ProjectListResponse } from '@/types';

// Routes answer 200 with a synthetic body plus `schemaReady: false` when the
// database is down. That body is not authority, so it must never read as live
// or as a valid empty result.
export function isSyntheticPayload(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { schemaReady?: unknown }).schemaReady === false;
}

export type RuntimeState = 'loading' | 'live' | 'empty' | 'unavailable' | 'stale' | 'error';

/** Rendered wherever the service reported no value. Never substituted with 0. */
export const DASH = '—';

export type QueryState<T> = { data?: T; loading?: boolean; error?: string };

/** Frozen backend DTO for GET /api/graphify/view. Rendering never exceeds it. */
export interface GraphifyViewNode {
  id: string;
  label: string;
  kind: string;
  path?: string;
}

export interface GraphifyViewEdge {
  id: string;
  source: string;
  target: string;
  kind: string;
}

export interface GraphifyViewDto {
  state: 'live' | 'empty' | 'stale';
  projectSlug: string;
  digest: string | null;
  builtAt: string | null;
  /** The view route's vocabulary (GraphifyMcpFreshness), not the status feed's. */
  freshness: 'fresh' | 'stale_risk' | 'missing';
  nodes: GraphifyViewNode[];
  edges: GraphifyViewEdge[];
  /** Omission counts, not flags: how many nodes/edges the service left out. 0 means none. */
  truncated: { nodes: number; edges: number };
  mayTreatAsPassProof: false;
}

/**
 * The status route reports fields the shared frontend type predates, and sends
 * `version: null` when the binary is absent. Widened locally rather than by
 * editing the shared contract.
 */
export type GraphifyStatusPayload = Omit<GraphifyStatus, 'version'> & {
  version?: string | null;
  freshness?: 'fresh' | 'stale' | 'missing';
  builtAt?: string | null;
  ageHours?: number | null;
  lifecycleStale?: boolean;
  lifecycleReason?: string | null;
};

export interface GraphifyInput {
  activeProject: string | null;
  projects: QueryState<ProjectListResponse>;
  status: QueryState<GraphifyStatusPayload>;
  view: QueryState<GraphifyViewDto>;
}

export interface GraphifyRow {
  label: string;
  value: string;
}

export interface GraphifyFeed {
  state: RuntimeState;
  detail: string;
}

export interface GraphifyModel {
  projects: GraphifyFeed & { slugs: string[] };
  status: GraphifyFeed & { rows: GraphifyRow[] };
  view: GraphifyFeed & {
    provenance: GraphifyRow[];
    truncatedNote: string | null;
  };
  kpis: Array<{ label: string; value: string; state: RuntimeState }>;
  mutationsEnabled: boolean;
}

/** A synthetic DB-unavailable body is not authority and must never read as data. */
function authoritative<T>(query: QueryState<T>): T | undefined {
  return isSyntheticPayload(query.data) ? undefined : query.data;
}

function feedState<T>(query: QueryState<T>, empty: (data: T) => boolean): RuntimeState {
  if (query.loading) return 'loading';
  if (query.error) return 'error';
  const data = authoritative(query);
  if (data === undefined) return 'unavailable';
  return empty(data) ? 'empty' : 'live';
}

/** Absent is unknown. Only a number the service actually sent is shown. */
const count = (value: number | undefined): string => (value === undefined ? DASH : String(value));

const text = (value: string | null | undefined): string => (value ? value : DASH);

/**
 * Operator copy for the view route's freshness values. The wire vocabulary is a
 * backend contract, not a label: `stale_risk` must never reach the pane raw.
 * The status feed has its own vocabulary and is not mapped here.
 */
const VIEW_FRESHNESS_LABEL: Record<GraphifyViewDto['freshness'], string> = {
  fresh: 'Fresh',
  stale_risk: 'Stale risk',
  missing: 'Missing',
};

const freshnessLabel = (value: GraphifyViewDto['freshness'] | undefined): string =>
  value === undefined ? DASH : (VIEW_FRESHNESS_LABEL[value] ?? DASH);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Discloses how much the service left out, using the counts it actually sent.
 * Zero omissions is a complete view, not truncation, so it produces no note; a
 * side that omitted nothing is not listed. Counts are never bucketed or rounded.
 */
function truncationNote(truncated: GraphifyViewDto['truncated'] | undefined): string | null {
  if (!truncated) return null;
  const omitted = [
    truncated.nodes > 0 ? plural(truncated.nodes, 'node') : null,
    truncated.edges > 0 ? plural(truncated.edges, 'edge') : null,
  ].filter((part): part is string => part !== null);
  return omitted.length === 0
    ? null
    : `Bounded view: ${omitted.join(' and ')} omitted by the service.`;
}

export function buildGraphifyModel(input: GraphifyInput): GraphifyModel {
  const projectList = authoritative(input.projects);
  const slugs = (projectList?.projects ?? projectList?.known ?? []).map((p) => p.slug);
  const projectsState = feedState(input.projects, () => slugs.length === 0);

  const status = authoritative(input.status);
  let statusState = feedState(input.status, (data) => !data.available);
  if (statusState === 'empty') statusState = 'unavailable'; // an unavailable binary is a capability gap
  if (statusState === 'live' && status) {
    if (status.freshness === 'stale' || status.lifecycleStale === true) statusState = 'stale';
    else if (status.freshness === 'missing' || status.nodes === 0) statusState = 'empty';
  }

  // A payload for a different project is stale context, never the active project's graph.
  const rawView = authoritative(input.view);
  const view = rawView && input.activeProject && rawView.projectSlug === input.activeProject ? rawView : undefined;
  let viewState: RuntimeState = input.view.loading
    ? 'loading'
    : input.view.error
      ? 'error'
      : view === undefined
        ? 'unavailable'
        : view.state === 'stale'
          ? 'stale'
          : view.nodes.length === 0
            ? 'empty'
            : 'live';

  const truncatedNote = truncationNote(view?.truncated);

  const statusRows: GraphifyRow[] = [
    { label: 'Version', value: text(status?.version) },
    { label: 'Nodes', value: count(status?.nodes) },
    { label: 'Edges', value: count(status?.edges) },
    { label: 'Communities', value: count(status?.communities) },
    { label: 'Built at', value: text(status?.builtAt) },
    { label: 'Age', value: status?.ageHours == null ? DASH : `${status.ageHours}h` },
    { label: 'Freshness', value: text(status?.freshness) },
  ];

  return {
    projects: {
      state: projectsState,
      slugs,
      detail:
        input.projects.error ??
        (projectsState === 'loading'
          ? 'Loading project registry…'
          : projectsState === 'unavailable'
            ? 'Project registry unavailable.'
            : projectsState === 'empty'
              ? 'No project is registered.'
              : `${slugs.length} registered`),
    },
    status: {
      state: statusState,
      rows: statusRows,
      detail:
        input.status.error ??
        (status?.error ??
          (statusState === 'loading'
            ? 'Loading Graphify status…'
            : statusState === 'unavailable'
              ? 'Graphify status unavailable.'
              : statusState === 'stale'
                ? (status?.lifecycleReason ?? 'Structure index is stale; rebuild before relying on it.')
                : statusState === 'empty'
                  ? 'No structure index has been built for this project.'
                  : 'Structure index is current.')),
    },
    view: {
      state: viewState,
      provenance: [
        { label: 'Digest', value: text(view?.digest) },
        { label: 'Built at', value: text(view?.builtAt) },
        { label: 'Freshness', value: freshnessLabel(view?.freshness) },
      ],
      truncatedNote,
      detail:
        input.view.error ??
        (viewState === 'loading'
          ? 'Loading graph view…'
          : viewState === 'unavailable'
            ? input.activeProject
              ? 'Graph view unavailable for the active project.'
              : 'No active project.'
            : viewState === 'empty'
              ? 'No published structure for this project.'
              : viewState === 'stale'
                ? 'Published structure is stale.'
                : `${view?.nodes.length ?? 0} nodes, ${view?.edges.length ?? 0} edges`),
    },
    kpis: [
      { label: 'Active project', value: text(input.activeProject), state: projectsState },
      { label: 'Version', value: text(status?.version), state: statusState },
      { label: 'Nodes', value: count(status?.nodes), state: statusState },
      { label: 'Edges', value: count(status?.edges), state: statusState },
      { label: 'Freshness', value: text(status?.freshness), state: statusState },
    ],
    // Switching projects is only safe while the registry is authoritative.
    mutationsEnabled: projectsState === 'live',
  };
}

/** Activation is a mutation: blocked without authority, on the active project, or mid-flight. */
export function activateDisabled(
  model: GraphifyModel,
  slug: string,
  activeProject: string | null,
  pending: boolean,
): boolean {
  return !model.mutationsEnabled || pending || slug === activeProject;
}

export interface GraphElement {
  data: Record<string, string | undefined>;
}

/**
 * Cytoscape elements, capped to the service payload. Returns nothing when the
 * payload does not belong to the active project, so a switch cannot leave the
 * previous project's graph on screen.
 */
export function graphElements(view: GraphifyViewDto | undefined, activeProject: string | null): GraphElement[] {
  if (!view || !activeProject || view.projectSlug !== activeProject) return [];
  return [
    ...view.nodes.map((n) => ({ data: { id: n.id, label: n.label, kind: n.kind, path: n.path } })),
    ...view.edges.map((e) => ({ data: { id: e.id, source: e.source, target: e.target, kind: e.kind } })),
  ];
}

/** Cytoscape node shapes, narrowed to the few this pane draws. */
export type KindShape = 'round-rectangle' | 'ellipse' | 'diamond' | 'hexagon';

export interface KindStyle {
  color: string;
  shape: KindShape;
}

// Deterministic palette: the same structural kind always draws the same way.
const KIND_STYLES: Record<string, KindStyle> = {
  module: { color: '#2563eb', shape: 'round-rectangle' },
  test: { color: '#16a34a', shape: 'ellipse' },
  config: { color: '#d97706', shape: 'diamond' },
  entry: { color: '#7c3aed', shape: 'hexagon' },
};

const FALLBACK_STYLE: KindStyle = { color: '#64748b', shape: 'round-rectangle' };

/** Stable style for a structural kind; unknown kinds share one neutral style. */
export function kindStyle(kind: string): KindStyle {
  return KIND_STYLES[kind] ?? FALLBACK_STYLE;
}

/** Node kinds present in the payload, with counts, for the legend. */
export function graphLegend(view: GraphifyViewDto): Array<{ kind: string; count: number; color: string; shape: string }> {
  const counts = new Map<string, number>();
  for (const node of view.nodes) counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => ({ kind, count, ...kindStyle(kind) }));
}

/** Text equivalent of the canvas: a canvas alone is not accessible. */
export function graphSummary(view: GraphifyViewDto): string {
  const kinds = graphLegend(view)
    .map((l) => `${l.count} ${l.kind}`)
    .join(', ');
  return `${plural(view.nodes.length, 'node')} and ${plural(view.edges.length, 'edge')}${kinds ? ` (${kinds})` : ''}.`;
}

/** A peer reached from a focused node, with the typed edge that reaches it. */
export interface NodeConnection {
  node: GraphifyViewNode;
  relation: string;
  /** 'out' when the focused node is the edge source, 'in' when it is the target. */
  direction: 'in' | 'out';
}

/**
 * Typed direct edges incident to a node, resolved against the rendered payload.
 * These are peers — related nodes, never children — so both directions count and
 * every edge is a peer relation. A node absent from the payload, or one no edge
 * touches, yields nothing rather than inventing a neighbour.
 */
export function nodeConnections(view: GraphifyViewDto, id: string): NodeConnection[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  if (!byId.has(id)) return [];
  const out: NodeConnection[] = [];
  for (const edge of view.edges) {
    const [self, other, direction] =
      edge.source === id ? [edge.source, edge.target, 'out' as const]
      : edge.target === id ? [edge.target, edge.source, 'in' as const]
      : [undefined, undefined, undefined];
    if (self === undefined) continue;
    const node = byId.get(other);
    if (node) out.push({ node, relation: edge.kind, direction });
  }
  return out;
}

/**
 * The frozen flat view DTO contains no hierarchy/child field. Consequently its
 * edges are all peer relations — including an edge whose producer happened to
 * label it "contains" — and Contents remains truthfully empty until the backend
 * publishes a distinct verified hierarchy contract.
 */
export function nodeContents(_view: GraphifyViewDto, _id: string): GraphifyViewNode[] {
  return [];
}

/** Undirected adjacency over the published edges. The DTO proves no direction of containment. */
function isAdjacent(view: GraphifyViewDto, a: string, b: string): boolean {
  return view.edges.some(
    (e) => (e.source === a && e.target === b) || (e.source === b && e.target === a),
  );
}

/**
 * The minimal current focus path, derived from the ids the operator focused.
 *
 * This is navigation state, not hierarchy: a crumb is a node that was walked
 * through along a published edge, never a parent of the next one. Three rules
 * keep it truthful and bounded:
 *  - revisiting a node on the trail truncates back to it instead of appending,
 *    so repeat taps cannot grow the breadcrumb without limit;
 *  - a jump to a node the current focus shares no edge with starts a fresh
 *    trail, because the flat DTO proves no path between them;
 *  - an id absent from the payload is dropped rather than rendered.
 */
export function graphFocusTrail(view: GraphifyViewDto, focusIds: readonly string[]): GraphifyViewNode[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const trail: string[] = [];
  for (const id of focusIds) {
    if (!byId.has(id)) continue;
    const seen = trail.indexOf(id);
    if (seen >= 0) {
      trail.length = seen + 1; // truncate back to the crumb, never duplicate it
    } else if (trail.length > 0 && isAdjacent(view, trail[trail.length - 1], id)) {
      trail.push(id);
    } else {
      trail.length = 0;
      trail.push(id);
    }
  }
  return trail.map((id) => byId.get(id)!);
}

/**
 * A focused node with the neighbourhood the payload induces around it.
 *
 * The centre is the selected node and the details target. It is deliberately
 * absent from `peers`: it is already the centre, so repeating it there would
 * present the selection as one of its own results. `subgraphIds` is what the
 * canvas highlights — the centre plus its peers — and does include the centre.
 */
export interface FocusNeighborhood {
  center: GraphifyViewNode;
  peers: NodeConnection[];
  subgraphIds: string[];
}

/**
 * The induced neighbourhood of a focused node, capped to the published payload.
 * Returns nothing for an id the payload does not contain rather than inventing
 * a centre. A self-loop cannot return the centre to its own peer list.
 */
export function focusNeighborhood(view: GraphifyViewDto, id: string): FocusNeighborhood | undefined {
  const center = view.nodes.find((n) => n.id === id);
  if (!center) return undefined;
  const peers = nodeConnections(view, id).filter((c) => c.node.id !== id);
  const subgraphIds = [center.id, ...new Set(peers.map((p) => p.node.id))];
  return { center, peers, subgraphIds };
}

/** What a tapped node is, drawn only from the bounded payload. */
export type NodeSelection = GraphifyViewNode;

/**
 * Resolves a tapped node id against the payload the pane already rendered.
 * Pure and non-mutating: the page turns this into an inspector selection, so
 * nothing is published from here.
 */
export function nodeSelection(view: GraphifyViewDto, id: string): NodeSelection | undefined {
  return view.nodes.find((n) => n.id === id);
}
