// Cytoscape rendering of the bounded backend graph DTO.
// The canvas is decorative: the legend and summary beside it carry the same
// information as text, so the pane stays usable without reading pixels.

import { useEffect, useRef, useState } from 'react';
import cytoscape from 'cytoscape';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import {
  graphElements,
  graphLegend,
  graphSummary,
  kindStyle,
  nodeConnections,
  nodeContents,
  nodeSelection,
  type GraphifyViewDto,
  type GraphifyViewNode,
  type NodeSelection,
} from './graphify-model';

/** The focused node drives an exclusive detail surface below the canvas. */
type FocusMode = 'connections' | 'contents';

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
  const [focusedNode, setFocusedNode] = useState<GraphifyViewNode | null>(null);
  const [focusMode, setFocusMode] = useState<FocusMode>('connections');

  // Read through a ref so changing the callback never rebuilds or re-layouts the graph.
  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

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
      style: [
        {
          selector: 'node',
          style: {
            'background-color': (n: cytoscape.NodeSingular) => kindStyle(n.data('kind')).color,
            shape: (n: cytoscape.NodeSingular) => kindStyle(n.data('kind')).shape,
            label: 'data(label)',
            'font-size': 9,
            color: '#e2e8f0',
            'text-outline-width': 2,
            'text-outline-color': '#0f172a',
            width: 22,
            height: 22,
          },
        },
        {
          selector: 'node.focused',
          style: {
            'border-width': 3,
            'border-color': '#60a5fa',
          },
        },
        {
          selector: 'edge',
          style: {
            width: 1,
            'line-color': '#475569',
            'target-arrow-color': '#475569',
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
          },
        },
      ],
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
      if (selected) {
        // A canvas tap selects exactly one node. Its connections/contents below
        // are derived from this node only; no peer becomes an implicit child.
        setFocusedNode(selected);
        setFocusMode('connections');
        onSelectNodeRef.current?.(selected);
      }
    });

    cyRef.current = cy;

    // Tear down on project change and unmount so no previous graph survives.
    return () => {
      cyRef.current = null;
      cy.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view contents are summarized by projectSlug + digest
  }, [projectSlug, digest]);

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

  // The canvas reflects one focused node at most. This visual affordance does
  // not alter the DTO or infer any relationship beyond the published edges.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) return;
    cy.nodes().removeClass('focused');
    if (focusedNode) cy.getElementById(focusedNode.id).addClass('focused');
  }, [focusedNode]);

  // A changed publication cannot retain context from the former graph.
  useEffect(() => {
    setFocusedNode(null);
    setFocusMode('connections');
  }, [projectSlug, digest]);

  const selectFocusedNode = (node: GraphifyViewNode) => {
    setFocusedNode(node);
    setFocusMode('connections');
    onSelectNodeRef.current?.(node);
  };
  const connections = focusedNode ? nodeConnections(view, focusedNode.id) : [];
  const contents = focusedNode ? nodeContents(view, focusedNode.id) : [];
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
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: entry.color }}
              />
              {entry.kind} ({entry.count})
            </li>
          ))}
        </ul>
      )}

      {focusedNode && (
        <section aria-label={`Selected node: ${focusedNode.label}`} className="rounded-md border border-border bg-muted/20 p-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <nav aria-label="Node context" className="flex items-center gap-1 text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => setFocusedNode(null)}
                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MaterialSymbol name="hub" size={14} />
                  Structure
                </button>
                <span aria-hidden="true">/</span>
                <span className="truncate font-mono text-foreground">{focusedNode.label}</span>
              </nav>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-medium text-foreground">{focusedNode.label}</h3>
                <SolidBadge variant="neutral">{focusedNode.kind}</SolidBadge>
              </div>
              {focusedNode.path && <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{focusedNode.path}</p>}
            </div>
            <button
              type="button"
              onClick={() => setFocusedNode(null)}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <MaterialSymbol name="cancel" size={14} />
              Back to graph
            </button>
          </div>

          <div role="tablist" aria-label="Node relationship view" className="mt-3 flex gap-1 border-b border-border">
            {(['connections', 'contents'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={focusMode === mode}
                onClick={() => setFocusMode(mode)}
                className={`border-b-2 px-2.5 py-1.5 text-xs font-medium capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  focusMode === mode
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {focusMode === 'connections' ? (
            <div className="mt-3">
              <p className="text-xs text-muted-foreground">
                Typed direct edges only. Connected nodes are peers, never children.
              </p>
              {connections.length > 0 ? (
                <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-background">
                  {connections.map((connection) => (
                    <li key={`${connection.direction}:${connection.relation}:${connection.node.id}`}>
                      <button
                        type="button"
                        onClick={() => selectFocusedNode(connection.node)}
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
                        onClick={() => selectFocusedNode(node)}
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
