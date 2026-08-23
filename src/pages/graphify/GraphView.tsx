// Cytoscape rendering of the bounded backend graph DTO.
// The canvas is decorative: the legend and summary beside it carry the same
// information as text, so the pane stays usable without reading pixels.

import { useEffect, useRef } from 'react';
import cytoscape from 'cytoscape';
import {
  graphElements,
  graphLegend,
  graphSummary,
  kindStyle,
  nodeSelection,
  type GraphifyViewDto,
  type NodeSelection,
} from './graphify-model';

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
      if (selected) onSelectNodeRef.current?.(selected);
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
    </div>
  );
}
