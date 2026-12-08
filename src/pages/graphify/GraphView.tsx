// Cytoscape rendering of the bounded backend graph DTO.
// The canvas is decorative: the legend and summary beside it carry the same
// information as text, so the pane stays usable without reading pixels.

import { useCallback, useEffect, useRef, useState } from 'react';
import cytoscape from 'cytoscape';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import { useAppStore } from '@/stores/appStore';
import {
  communityMembers,
  focusNeighborhood,
  graphElements,
  graphFocusNavigationCrumbs,
  graphFocusTrailFromCrumbs,
  graphLegend,
  graphSummary,
  kindStyle,
  nodeContents,
  nodeSelection,
  themeTokenValue,
  type FocusCrumb,
  type GraphifyViewDto,
  type GraphifyViewNode,
  type NodeSelection,
  type ThemeToken,
} from './graphify-model';

/**
 * The colour a design-system token currently resolves to, as a concrete string.
 *
 * Cytoscape draws to a canvas and takes literal colours: it cannot consume
 * `var(--foreground)`, and it holds whatever value it was given until it is
 * restyled. So the token is resolved HERE, against the live document, and the
 * graph is restyled whenever the theme changes — the operator switches theme
 * with the graph on screen, and a canvas that only followed on a remount would
 * keep painting the previous palette.
 *
 * Resolved through a throwaway element rather than by reading the custom
 * property text, because the tokens are bare `H S% L%` triples: the browser is
 * the thing that knows how to turn one into a colour, and asking it means the
 * canvas and the DOM cannot disagree about what a token means.
 */
function resolveToken(token: ThemeToken): string {
  if (typeof document === 'undefined') return 'transparent';
  const probe = document.createElement('span');
  probe.style.display = 'none';
  probe.style.color = themeTokenValue(token);
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  // An unresolvable token must not silently paint black over the canvas.
  return resolved || 'transparent';
}

/**
 * The whole canvas stylesheet, in the theme that is current right now.
 *
 * Every colour is a token the app's own theme layer defines, mapped the way the
 * approved mockup maps its graph: ink for labels, ground behind them, the
 * hairline for edges, the accent for the focused node.
 */
function graphStylesheet(): cytoscape.StylesheetJsonBlock[] {
  const ink = resolveToken('foreground');
  const ground = resolveToken('background');
  const hairline = resolveToken('border');
  const accent = resolveToken('primary');
  return [
    {
      selector: 'node',
      style: {
        'background-color': (n: cytoscape.NodeSingular) => resolveToken(kindStyle(n.data('kind')).token),
        shape: (n: cytoscape.NodeSingular) => kindStyle(n.data('kind')).shape,
        label: 'data(label)',
        'font-size': 9,
        color: ink,
        'text-outline-width': 2,
        'text-outline-color': ground,
        width: 22,
        height: 22,
      },
    },
    {
      selector: 'node.focused',
      style: {
        'border-width': 3,
        'border-color': accent,
      },
    },
    {
      // Outside the focused neighbourhood: still drawn, never hidden, so the
      // canvas keeps showing the whole published payload.
      selector: '.faded',
      style: { opacity: 0.22 },
    },
    {
      selector: 'edge',
      style: {
        width: 1,
        'line-color': hairline,
        'target-arrow-color': hairline,
        'target-arrow-shape': 'triangle',
        'curve-style': 'bezier',
      },
    },
  ] as cytoscape.StylesheetJsonBlock[];
}

/** The focused node drives an exclusive detail surface below the canvas. */
type FocusMode = 'connections' | 'contents';

/** Explicit labels: the accessible name must not depend on a CSS transform. */
const FOCUS_MODE_LABEL: Record<FocusMode, string> = {
  connections: 'Connections',
  contents: 'Contents',
};

export function GraphView({
  view,
  projectSlug,
  expanded = false,
  onSelectNode,
}: {
  view: GraphifyViewDto;
  projectSlug: string;
  /** Focus mode: the graph takes the height the reclaimed columns gave back. */
  expanded?: boolean;
  /**
   * Optional: notified when a node is tapped. The page wires this to the
   * shell inspector; the pane still renders read-only without a consumer.
   */
  onSelectNode?: (node: NodeSelection) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  // The REDUCED focus trail, not click history. Every entry point writes through
  // the model, so what is retained is bounded by the graph itself: fifty taps on
  // one node remain one crumb, and the array can never exceed the node count.
  // Each crumb carries the relation that reached it: the render-time reduction
  // below cannot re-derive a verified community transition from an id alone, and
  // would otherwise normalize it away as a non-adjacent jump.
  const [focusCrumbs, setFocusCrumbs] = useState<FocusCrumb[]>([]);
  const [focusMode, setFocusMode] = useState<FocusMode>('connections');
  // Community selection is a bounded navigation surface over the digest-covered
  // DTO. It never replaces or clears node crumbs: choosing a cluster is not an
  // edge and must not rewrite the operator's existing node journey.
  const [communityId, setCommunityId] = useState<number | null>(null);

  // Read through a ref so changing the callback never rebuilds or re-layouts the graph.
  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  // Re-reduced on render as well: a republished payload can invalidate crumbs
  // that were legal when they were stored, and this is idempotent on a trail
  // that is already minimal. Each crumb's stored relation is re-verified against
  // the current payload, so a withdrawn membership fails closed to adjacency
  // rather than surviving as a stale claim.
  const trail = graphFocusTrailFromCrumbs(view, focusCrumbs);
  const focusedNode = trail.length > 0 ? trail[trail.length - 1] : null;
  // The focused node is the centre and the details target, so it is deliberately
  // not repeated among its own peers.
  const neighborhood = focusedNode ? focusNeighborhood(view, focusedNode.id) : undefined;
  const connections = neighborhood?.peers ?? [];
  const contents = focusedNode ? nodeContents(view, focusedNode.id) : [];
  const selectedCommunity = communityId === null
    ? undefined
    : view.communities.items.find((community) => community.id === communityId);
  // `communityMembers` fails closed for a partial or inconsistent payload, so
  // this list is suitable for Contents. It is never reconstructed from raw nodes.
  const selectedCommunityMembers = selectedCommunity
    ? communityMembers(view, selectedCommunity.id)
    : [];

  /**
   * The single focus transition: canvas tap, peer row, and breadcrumb crumb all
   * arrive here. The model reduces before the value is stored, so state is the
   * trail rather than a log that grows with every click. Ids are kept as an
   * array throughout — never joined into a delimited string, because a backend
   * id is opaque and may itself contain the delimiter.
   */
  const focusNode = (node: GraphifyViewNode) => {
    setFocusCrumbs((crumbs) => graphFocusNavigationCrumbs(view, crumbs, node.id, 'edge'));
    setFocusMode('connections');
    onSelectNodeRef.current?.(node);
  };

  /**
   * A cluster member row declares verified membership, not edge adjacency. Its
   * dedicated transition retains the current breadcrumb even when the selected
   * member has no edge to the preceding crumb; canvas/connection navigation still
   * flows through `focusNode` and keeps the stricter adjacency-only rule.
   */
  const focusCommunityMember = (node: GraphifyViewNode, selectedId: number) => {
    setFocusCrumbs((crumbs) => graphFocusNavigationCrumbs(
      view,
      crumbs,
      node.id,
      { kind: 'community-member', communityId: selectedId },
    ));
    setFocusMode('connections');
    onSelectNodeRef.current?.(node);
  };
  // The canvas handler is bound once per graph build, so it reaches the current
  // helper through a ref instead of capturing a stale closure.
  const focusNodeRef = useRef(focusNode);
  focusNodeRef.current = focusNode;

  // Rebuild only when the active project or the published digest changes, so a
  // background revalidation returning the same structure does not tear the graph
  // down and re-layout. The digest is the service's content hash for the view.
  const digest = view.digest;
  useEffect(() => {
    const elements = graphElements(view, projectSlug);
    if (!container.current || elements.length === 0) return;

    const cy = cytoscape({
      container: container.current,
      elements,
      // Resolved from the theme that is current at build time; the effect below
      // re-resolves and reapplies it whenever the theme changes underneath.
      style: graphStylesheet(),
      // Built-in layout only: no plugin registration, no extra dependency.
      layout: { name: 'cose', animate: false },
      // Structure is read-only, so the graph is pan/zoom but never editable.
      autoungrabify: true,
      userPanningEnabled: true,
    });
    cy.fit(undefined, 20);

    // Selection is derived from the rendered payload and handed out unchanged;
    // the graph itself stays read-only whether or not a consumer is listening.
    cy.on('tap', 'node', (event) => {
      const selected = nodeSelection(view, String(event.target.id()));
      // A canvas tap selects exactly one node. Its connections/contents below
      // are derived from this node only; no peer becomes an implicit child.
      // Routed through the one helper, so the canvas cannot bypass the
      // reduction that keeps the retained trail bounded.
      if (selected) focusNodeRef.current(selected);
    });

    cyRef.current = cy;

    // Tear down on project change and unmount so no previous graph survives.
    return () => {
      cyRef.current = null;
      cy.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view contents are summarized by projectSlug + digest
  }, [projectSlug, digest]);

  // Re-paint the live graph when the theme changes.
  //
  // The canvas holds concrete colours, so switching light/dark leaves it
  // painted the way it was — which in dark mode is a canvas that disagrees with
  // everything around it. This restyles the EXISTING instance rather than
  // rebuilding it: the operator switches theme with the graph on screen, and a
  // remount would throw away their layout, pan, zoom and focus to change a
  // colour. Element classes are untouched by a stylesheet swap, so the focused
  // node stays focused and the faded ones stay faded.
  const theme = useAppStore((s) => s.theme);
  const restyleGraph = useCallback(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) return;
    cy.style(graphStylesheet());
  }, []);
  useEffect(() => {
    // `theme` is the store's value; the tokens it selects are only live once
    // the class it drives is on the document, and that is applied by its own
    // effect. A frame later reads the palette that is actually in force.
    const id = window.requestAnimationFrame(restyleGraph);
    return () => window.cancelAnimationFrame(id);
  }, [theme, digest, projectSlug, restyleGraph]);

  // Focus changes the container's height, and Cytoscape only reads that on
  // demand — without this the graph stays laid out for the old box.
  useEffect(() => {
    const id = window.setTimeout(() => {
      // Re-read at fire time rather than capturing: a project or digest change
      // inside this window destroys the instance this effect started with, and
      // this is a separate effect so its cleanup is not ordered against the
      // rebuild's. The ref holds whatever graph is current, or null.
      const cy = cyRef.current;
      if (!cy || cy.destroyed()) return;
      cy.resize();
      cy.fit(undefined, 20);
    }, 220); // after the panel transition, so the box is its final size
    return () => window.clearTimeout(id);
  }, [expanded]);

  // The canvas reflects one focused node at most, and dims whatever the induced
  // neighbourhood does not contain. This is a visual affordance only: it alters
  // no DTO value and infers no relationship beyond the published edges.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) return;
    cy.elements().removeClass('focused faded');
    if (!focusedNode || !neighborhood) return;
    // The id array is used as-is. Ids are opaque backend values, so any
    // delimiter could appear inside one and tear it into phantom fragments.
    const inHood = new Set(neighborhood.subgraphIds);
    cy.nodes().forEach((n) => {
      if (!inHood.has(n.id())) n.addClass('faded');
    });
    cy.edges().forEach((e) => {
      // An edge belongs to the neighbourhood only when it is actually incident
      // to the centre; a peer-to-peer edge is not part of this focus.
      const incident = e.source().id() === focusedNode.id || e.target().id() === focusedNode.id;
      if (!incident) e.addClass('faded');
    });
    cy.getElementById(focusedNode.id).addClass('focused');
    // Keyed on stable scalars: the neighbourhood is a pure function of the
    // focused id and the published digest, so these two settle it without
    // depending on an object rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- neighbourhood is derived from focusedNode.id + digest
  }, [focusedNode?.id, digest]);

  // A changed publication cannot retain context from the former graph.
  useEffect(() => {
    setFocusCrumbs([]);
    setFocusMode('connections');
    setCommunityId(null);
  }, [projectSlug, digest]);

  /** Reset graph is the one way back to the whole structure. */
  const resetGraph = () => {
    setFocusCrumbs([]);
    setFocusMode('connections');
    setCommunityId(null);
  };
  const legend = graphLegend(view);
  const summary = graphSummary(view);

  return (
    <div className="space-y-3">
      <div
        ref={container}
        role="img"
        aria-label={`Structure graph for ${projectSlug}: ${summary}`}
        className={`w-full rounded-md border border-border bg-muted/30 transition-[height] duration-200 ${
          expanded ? 'h-[calc(100dvh-260px)] min-h-[320px]' : 'h-[320px]'
        }`}
      />
      <p className="text-sm text-muted-foreground">{summary}</p>
      {legend.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {legend.map((entry) => (
            <li key={entry.kind} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {/* The same token the canvas paints that kind with. This one CAN
                  hold the `var()` form, because it is a DOM style and the
                  browser resolves it per theme on its own. */}
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: themeTokenValue(entry.token) }}
              />
              {entry.kind} ({entry.count})
            </li>
          ))}
        </ul>
      )}

      {view.communities.items.length > 0 && (
        <section aria-label="Graph communities" className="rounded-md border border-border bg-muted/20 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-medium text-foreground">Communities</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {view.communities.total} detected. Membership is shown only when the bounded payload verifies every member.
              </p>
            </div>
            {(view.communities.truncated > 0 || view.communities.omitted > 0) && (
              <p className="text-xs text-muted-foreground">
                {view.communities.truncated > 0 && `${view.communities.truncated} community summaries omitted`}
                {view.communities.truncated > 0 && view.communities.omitted > 0 && '; '}
                {view.communities.omitted > 0 && `${view.communities.omitted} member${view.communities.omitted === 1 ? '' : 's'} omitted`}
              </p>
            )}
          </div>
          <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-background">
            {view.communities.items.map((community) => {
              const selected = selectedCommunity?.id === community.id;
              const complete = view.communities.membershipComplete
                && community.size === community.present
                && selectedCommunityMembers.length === community.size;
              const label = community.label ?? `Community ${community.id}`;
              return (
                <li key={community.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCommunityId(selected ? null : community.id)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{label}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {community.present}/{community.size} members
                    </span>
                  </button>
                  {selected && (
                    <div className="border-t border-border px-3 py-2">
                      {complete ? (
                        <>
                          <p className="text-xs text-muted-foreground">
                            Verified membership. Select a member to inspect its direct node neighbourhood.
                          </p>
                          <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-muted/20">
                            {selectedCommunityMembers.map((member) => (
                              <li key={member.id}>
                                <button
                                  type="button"
                                  onClick={() => focusCommunityMember(member, community.id)}
                                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                >
                                  <MaterialSymbol name="hub" size={14} className="text-muted-foreground" />
                                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{member.label}</span>
                                  <SolidBadge variant="neutral">{member.kind}</SolidBadge>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Membership is incomplete in this bounded payload; Contents are intentionally unavailable.
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {focusedNode && (
        <section aria-label={`Selected node: ${focusedNode.label}`} className="rounded-md border border-border bg-muted/20 p-3">
          {/* One row: the trail on the left, Reset graph on the right. Reset is
              the single way back to the whole structure — there is no second,
              redundant arrow control beside it. */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <nav
                aria-label="Graph focus breadcrumb"
                className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground"
              >
                <button
                  type="button"
                  onClick={resetGraph}
                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MaterialSymbol name="hub" size={14} />
                  Structure
                </button>
                {trail.map((crumb, index) => {
                  const current = index === trail.length - 1;
                  return (
                    <span key={crumb.id} className="flex min-w-0 items-center gap-1">
                      <span aria-hidden="true">/</span>
                      {current ? (
                        <span aria-current="true" className="truncate font-mono text-foreground">
                          {crumb.label}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => focusNode(crumb)}
                          className="truncate rounded px-1 py-0.5 font-mono hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {crumb.label}
                        </button>
                      )}
                    </span>
                  );
                })}
              </nav>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-medium text-foreground">{focusedNode.label}</h3>
                <SolidBadge variant="neutral">{focusedNode.kind}</SolidBadge>
              </div>
              {focusedNode.path && <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{focusedNode.path}</p>}
            </div>
            <button
              type="button"
              onClick={resetGraph}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Reset graph
            </button>
          </div>

          {/* Plain toggle buttons, not tabs. role=tab would oblige us to own a
              tabpanel, wire aria-controls, and implement roving arrow-key
              focus; a partial tab pattern misleads assistive tech, so the
              honest idiom is a pressed button group — as on the other
              operator surfaces. */}
          <div
            role="group"
            aria-label="Node relationship view"
            className="mt-3 flex gap-1 border-b border-border"
          >
            {(['connections', 'contents'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={focusMode === mode}
                onClick={() => setFocusMode(mode)}
                className={`border-b-2 px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  focusMode === mode
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {FOCUS_MODE_LABEL[mode]}
              </button>
            ))}
          </div>

          {focusMode === 'connections' ? (
            <div className="mt-3">
              <p className="text-xs text-muted-foreground">
                Typed direct edges only. Connected nodes are peers, never children.{' '}
                <span className="font-mono">{focusedNode.label}</span> is the selected centre, so it
                is not listed among its own connections.
              </p>
              {connections.length > 0 ? (
                <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-background">
                  {connections.map((connection) => (
                    <li key={`${connection.direction}:${connection.relation}:${connection.node.id}`}>
                      <button
                        type="button"
                        onClick={() => focusNode(connection.node)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{connection.node.label}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {connection.direction === 'out' ? '→' : '←'} {connection.relation}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No direct connections projected.</p>
              )}
            </div>
          ) : (
            <div className="mt-3">
              {contents.length > 0 ? (
                <ul className="divide-y divide-border rounded-md border border-border bg-background">
                  {contents.map((node) => (
                    <li key={node.id}>
                      <button
                        type="button"
                        onClick={() => focusNode(node)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <MaterialSymbol name="inventory_2" size={14} className="text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{node.label}</span>
                        <SolidBadge variant="neutral">{node.kind}</SolidBadge>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="rounded-md border border-dashed border-border bg-background px-3 py-4">
                  <p className="text-sm font-medium text-foreground">No deeper structure projected</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    The current Graphify DTO provides no verified child hierarchy for{' '}
                    <span className="font-mono">{focusedNode.label}</span>. Same-level connections are intentionally excluded.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
