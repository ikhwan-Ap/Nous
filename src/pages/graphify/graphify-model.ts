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
  /** Producer community id, only when the backend published a sound one. */
  community?: number;
}

/** One bounded community summary, computed by the backend before node truncation. */
export interface GraphifyViewCommunity {
  id: number;
  /** Producer label after the backend's scalar bounds, or null when absent/refused. */
  label: string | null;
  /** Members in the whole parsed graph. */
  size: number;
  /** Members this capped DTO actually carries. */
  present: number;
}

/**
 * Digest-covered community metadata. `size` is full graph truth; `present` is
 * what the payload holds. Consumers must compare both before presenting a member
 * list as complete rather than treating the capped nodes as the whole community.
 */
export interface GraphifyViewCommunities {
  total: number;
  items: GraphifyViewCommunity[];
  truncated: number;
  omitted: number;
  membershipComplete: boolean;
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
  /** Community truth and explicit membership omissions from the same digest-covered DTO. */
  communities: GraphifyViewCommunities;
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

/**
 * Requesting a rebuild is a mutation, and it is blocked for the same reason
 * activation is: without a live registry the slug on screen is not a proven
 * registered project, so asking to rebuild "it" names nothing trustworthy.
 *
 * `pending` matters more here than for most buttons. The durable request's
 * identity includes the instant it was made, so two clicks are two distinct
 * asks, not one retried — the second is recorded, not deduped. Blocking
 * mid-flight keeps an impatient double-click from minting a second event.
 */
export function rebuildDisabled(
  model: GraphifyModel,
  activeProject: string | null,
  pending: boolean,
): boolean {
  return !model.mutationsEnabled || pending || !activeProject;
}

/** The 202 body: an ACCEPTED ASK, never a finished build. */
export interface RebuildAccepted {
  status: 'requested' | 'deduped';
  projectSlug: string;
  eventId: string;
}

export interface RebuildRequestState {
  pending: boolean;
  error: string | undefined;
  accepted: RebuildAccepted | null;
}

export interface RebuildRequestMessage {
  text: string;
  tone: 'pending' | 'error' | 'accepted';
}

/**
 * Say exactly what the server said, and nothing more.
 *
 * The endpoint answers 202: the ask is durable, and at the instant the response
 * is written the graph has NOT changed. Preparation happens later in the
 * schedule lane and publication later still in the publication lane, which is
 * the only writer. So this surface may report that a request was recorded, and
 * may never report that a rebuild completed, that the graph was built, or how
 * many nodes or edges resulted — none of which it can know. A later read of
 * `/api/graphify/view`, not this message, is what makes a new graph visible.
 *
 * That read is not automatic, and the wording must not imply it is: these
 * queries set no `refetchInterval`, the client disables
 * `refetchOnWindowFocus`, and nothing invalidates them when a publication
 * lands. Promising a refresh the page does not implement would be the same
 * class of lie as claiming the build finished, so the operator is told to
 * reload instead.
 *
 * `deduped` is reported distinctly rather than smoothed into `requested`: it
 * means an identical envelope already existed, so no second event was written,
 * and claiming a fresh ask would misstate durable state.
 */
export function rebuildRequestMessage(state: RebuildRequestState): RebuildRequestMessage | null {
  if (state.pending) return { text: 'Requesting rebuild…', tone: 'pending' };
  if (state.error) return { text: `Rebuild request failed: ${state.error}`, tone: 'error' };
  if (!state.accepted) return null;
  const scope = state.accepted.projectSlug;
  return {
    text: state.accepted.status === 'deduped'
      ? `Rebuild already requested for ${scope}; this exact request was recorded once. The publication lane runs it.`
      : `Rebuild requested for ${scope}. The publication lane runs it; reload this view later to see a new index.`,
    tone: 'accepted',
  };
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

/**
 * The design-system tokens this pane is allowed to paint with.
 *
 * These are the names `src/index.css` defines in `:root` and `.dark`, which
 * `theme-mockup-parity.test.ts` proves equal to the approved mockup's own
 * `--fg` / `--bg` / `--line` / `--blue` …. Naming the token rather than a
 * literal is the whole point: the canvas cannot hold a colour the theme does
 * not currently have.
 */
export type ThemeToken =
  | 'background'
  | 'foreground'
  | 'border'
  | 'primary'
  | 'muted-foreground'
  | 'accent-foreground'
  | 'destructive';

export interface KindStyle {
  /** A design-system token name, never a literal colour. */
  token: ThemeToken;
  shape: KindShape;
}

/**
 * Deterministic palette: the same structural kind always draws the same way,
 * and always in the CURRENT theme.
 *
 * The mockup paints its own graph entirely from tokens — `fill:var(--panel)`,
 * `stroke:var(--line)`, `fill:var(--blue)` for the focused node — so the kinds
 * are mapped onto the app's equivalents rather than onto ten hex literals that
 * survive a theme switch unchanged. The kinds differ by SHAPE, which is what
 * the legend and the canvas agree on in either theme; the two that carry their
 * own semantics (the entry point, and configuration) take the accent and the
 * semantic red the theme already defines.
 */
const KIND_STYLES: Record<string, KindStyle> = {
  module: { token: 'primary', shape: 'round-rectangle' },
  test: { token: 'accent-foreground', shape: 'ellipse' },
  config: { token: 'destructive', shape: 'diamond' },
  entry: { token: 'foreground', shape: 'hexagon' },
};

const FALLBACK_STYLE: KindStyle = { token: 'muted-foreground', shape: 'round-rectangle' };

/** Stable style for a structural kind; unknown kinds share one neutral style. */
export function kindStyle(kind: string): KindStyle {
  return KIND_STYLES[kind] ?? FALLBACK_STYLE;
}

/**
 * A token name as a CSS value the browser can resolve.
 *
 * The tokens are bare `H S% L%` triples consumed as `hsl(var(--token))`, so
 * this is the one place that spelling is written. Anything painted into a DOM
 * style can use this directly; Cytoscape cannot, because it takes concrete
 * colour strings, so `GraphView` resolves the computed value instead.
 */
export function themeTokenValue(token: ThemeToken): string {
  return `hsl(var(--${token}))`;
}

/** Node kinds present in the payload, with counts, for the legend. */
export function graphLegend(view: GraphifyViewDto): Array<{ kind: string; count: number; token: ThemeToken; shape: string }> {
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
 * Returns a community's members only when the bounded DTO itself proves that all
 * of them are present. This is deliberately stricter than filtering node ids:
 * `membershipComplete` rejects any graph-wide membership omission, and the local
 * `size === present === rendered.length` check makes a malformed/inconsistent DTO
 * fail closed rather than presenting a partial cluster as Contents.
 *
 * The backend has already capped the community list, so we only accept a listed
 * community. An id in a node alone is not a separate authority channel.
 */
export function communityMembers(view: GraphifyViewDto, communityId: number): GraphifyViewNode[] {
  const summary = view.communities.items.find((community) => community.id === communityId);
  if (!summary || !view.communities.membershipComplete) return [];
  if (summary.size !== summary.present || summary.size < 1) return [];
  const members = view.nodes
    .filter((node) => node.community === communityId)
    .sort((a, b) => a.id.localeCompare(b.id));
  return members.length === summary.size ? members : [];
}

/**
 * Contents is verified community membership, not an interpretation of a flat
 * graph edge. A `contains` relation alone still proves nothing about hierarchy.
 * The centre is already the selected node, so it is omitted from its own list.
 */
export function nodeContents(view: GraphifyViewDto, id: string): GraphifyViewNode[] {
  const node = view.nodes.find((candidate) => candidate.id === id);
  if (!node || node.community === undefined) return [];
  return communityMembers(view, node.community).filter((member) => member.id !== id);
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
 * A focus transition's disclosed relation. Canvas and connection transitions are
 * edges; a community Contents row is a different, verified relation and must say
 * so rather than laundering it through the adjacency-only trail helper.
 */
export type GraphFocusNavigation =
  | 'edge'
  | { kind: 'community-member'; communityId: number };

/**
 * One retained crumb: the node id plus the relation that reached it.
 *
 * The relation must be stored, not inferred. A bare id list loses the difference
 * between an edge walk and a verified community-member transition, so the only
 * way to re-reduce it is the adjacency rule — which erases the member exception
 * on the next render. Carrying `via` keeps the stored trail self-describing.
 */
export interface FocusCrumb {
  id: string;
  via: GraphFocusNavigation;
}

/**
 * Whether a crumb's declared relation is still provable against THIS payload.
 *
 * Re-checked on every reduction rather than trusted from state: a republished
 * DTO can withdraw the membership that made a transition legal, and a stale
 * claim must fail closed to the adjacency rule instead of persisting.
 */
function retains(view: GraphifyViewDto, previousId: string, crumb: FocusCrumb): boolean {
  if (crumb.via === 'edge') return isAdjacent(view, previousId, crumb.id);
  return communityMembers(view, crumb.via.communityId).some((node) => node.id === crumb.id);
}

/**
 * The canonical reduction over relation-carrying crumbs. Same three rules as
 * `graphFocusTrail` — revisit truncates, unprovable transition restarts, absent
 * id is dropped — except that a crumb whose stored relation the payload still
 * verifies is retained without requiring an edge. Idempotent, so re-running it
 * every render cannot erode a trail that is already minimal.
 */
function reduceCrumbs(view: GraphifyViewDto, crumbs: readonly FocusCrumb[]): FocusCrumb[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const trail: FocusCrumb[] = [];
  for (const crumb of crumbs) {
    if (!byId.has(crumb.id)) continue;
    const seen = trail.findIndex((entry) => entry.id === crumb.id);
    if (seen >= 0) {
      trail.length = seen + 1; // truncate back to the crumb, never duplicate it
    } else if (trail.length > 0 && retains(view, trail[trail.length - 1].id, crumb)) {
      trail.push(crumb);
    } else {
      trail.length = 0;
      trail.push(crumb);
    }
  }
  return trail;
}

/**
 * The rendered breadcrumb, reduced from stored crumbs. This is what the view
 * calls on every render: it honours a verified member transition instead of
 * re-deriving adjacency for it, while still dropping any crumb the current
 * payload can no longer prove.
 */
export function graphFocusTrailFromCrumbs(
  view: GraphifyViewDto,
  crumbs: readonly FocusCrumb[],
): GraphifyViewNode[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  return reduceCrumbs(view, crumbs).map((crumb) => byId.get(crumb.id)!);
}

/**
 * Record a focus transition as reduced crumbs. The relation is stored alongside
 * the id so the render-time reduction can reach the same conclusion this
 * transition did. An unverifiable membership claim, or a target absent from the
 * payload, leaves the current valid trail intact rather than jumping somewhere
 * the payload cannot justify.
 */
export function graphFocusNavigationCrumbs(
  view: GraphifyViewDto,
  crumbs: readonly FocusCrumb[],
  targetId: string,
  navigation: GraphFocusNavigation,
): FocusCrumb[] {
  const current = reduceCrumbs(view, crumbs);
  if (!view.nodes.some((node) => node.id === targetId)) return current;
  if (navigation !== 'edge'
    && !communityMembers(view, navigation.communityId).some((node) => node.id === targetId)) {
    return current;
  }
  return reduceCrumbs(view, [...current, { id: targetId, via: navigation }]);
}

/**
 * Reduce a focus transition while retaining a current breadcrumb for verified
 * community membership. Ordinary non-adjacent navigation delegates unchanged to
 * `graphFocusTrail` and starts fresh; only a target returned by `communityMembers`
 * can use the exceptional member relation. An invalid request leaves the current
 * valid trail intact, which is safer than silently jumping to an unrelated node.
 *
 * Retained for callers that hold bare ids. A component that renders the trail
 * must store `FocusCrumb`s and use `graphFocusTrailFromCrumbs`, because the
 * relation this returns cannot be recovered from the ids alone.
 */
export function graphFocusNavigationTrail(
  view: GraphifyViewDto,
  focusIds: readonly string[],
  targetId: string,
  navigation: GraphFocusNavigation,
): GraphifyViewNode[] {
  const target = view.nodes.find((node) => node.id === targetId);
  if (!target) return graphFocusTrail(view, focusIds);

  if (navigation !== 'edge') {
    const members = communityMembers(view, navigation.communityId);
    if (members.some((node) => node.id === targetId)) {
      // Revisit keeps the existing no-duplicate invariant; a new verified member
      // is appended without pretending the preceding crumb has an edge to it.
      // Do NOT pass that appended id list back through graphFocusTrail: its
      // adjacency reducer would correctly reset a non-edge transition, defeating
      // this explicit verified-membership exception.
      const current = graphFocusTrail(view, focusIds);
      const seen = current.findIndex((node) => node.id === targetId);
      return seen >= 0 ? current.slice(0, seen + 1) : [...current, target];
    }
    return graphFocusTrail(view, focusIds);
  }

  return graphFocusTrail(view, [...focusIds, targetId]);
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
