import { useRef, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { unwrapMemoryPayload } from '@/lib/lifecycle';
import { useAuthStore } from '@/stores/authStore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { KpiCard } from '@/components/shared/KpiCard';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ZoomIn, ZoomOut, Maximize, Download } from 'lucide-react';

interface GraphNode {
  id: string;
  label?: string;
  type?: string;
  data?: Record<string, unknown>;
}
interface GraphEdge {
  source: string;
  target: string;
  label?: string;
  type?: string;
}
interface GraphData {
  nodes?: GraphNode[];
  edges?: GraphEdge[];
}

const NODE_COLORS: Record<string, string> = {
  knowledge: '#3b82f6',
  feedback: '#f59e0b',
  decision: '#10b981',
  evidence: '#8b5cf6',
  default: '#64748b',
};

export function MemoryGraphPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const cyRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cyInstanceRef = useRef<any>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);

  const graphQuery = useQuery({
    queryKey: ['memory-graph', activeProject],
    queryFn: () => fetchWithAuth<{ graph?: GraphData }>(withProjectSlug('/api/memory/graph')),
    enabled: !!activeProject,
    refetchInterval: 30000,
  });

  const statsQuery = useQuery({
    queryKey: ['memory-stats', activeProject],
    queryFn: () => fetchWithAuth<{ stats?: Record<string, unknown> }>(withProjectSlug('/api/memory')),
    enabled: !!activeProject,
  });

  const graph = (unwrapMemoryPayload(graphQuery.data, 'graph') || {}) as GraphData & { error?: string };
  const graphError = graphQuery.isError ? describeApiFailure(graphQuery.error) : graph.error;
  const rawNodes = graph.nodes || [];
  const rawEdges = graph.edges || [];

  const nodeTypes = Array.from(new Set(rawNodes.map((n) => n.type || 'default')));

  const filteredNodes = rawNodes.filter((n) => {
    if (typeFilter.size > 0 && !typeFilter.has(n.type || 'default')) return false;
    if (searchQuery && !(n.label || n.id).toLowerCase().includes(searchQuery.toLowerCase())) return false;
    return true;
  });
  const filteredNodeIds = new Set(filteredNodes.map((n) => n.id));
  const filteredEdges = rawEdges.filter((e) => filteredNodeIds.has(e.source) && filteredNodeIds.has(e.target));

  useEffect(() => {
    if (!cyRef.current || filteredNodes.length === 0) return;

    let cy: any = null;
    let cleanup = () => {};

    (async () => {
      const cytoscape = (await import('cytoscape')).default;
      try {
        const coseBilkent = (await import('cytoscape-cose-bilkent')).default;
        cytoscape.use(coseBilkent);
      } catch {}
      try {
        const dagre = (await import('cytoscape-dagre')).default;
        cytoscape.use(dagre);
      } catch {}

      cy = cytoscape({
        container: cyRef.current,
        elements: [
          ...filteredNodes.map((n) => ({
            data: {
              id: n.id,
              label: n.label || n.id,
              type: n.type || 'default',
            },
          })),
          ...filteredEdges.map((e) => ({
            data: {
              source: e.source,
              target: e.target,
              label: e.label || '',
            },
          })),
        ],
        style: [
          {
            selector: 'node',
            style: {
              'background-color': (ele: { data: (k: string) => string }) => NODE_COLORS[ele.data('type')] || NODE_COLORS.default,
              'label': 'data(label)',
              'text-valign': 'center',
              'text-wrap': 'wrap',
              'font-size': '10px',
              'width': '40px',
              'height': '40px',
              'color': '#fff',
              'text-outline-color': '#000',
              'text-outline-width': 2,
            },
          },
          {
            selector: 'edge',
            style: {
              'width': 1,
              'line-color': '#94a3b8',
              'target-arrow-color': '#94a3b8',
              'target-arrow-shape': 'triangle',
              'curve-style': 'bezier',
              'label': 'data(label)',
              'font-size': '8px',
              'color': '#64748b',
              'text-background-color': '#fff',
              'text-background-opacity': 0.8,
              'text-background-padding': '1px',
            },
          },
          {
            selector: ':selected',
            style: {
              'border-width': 3,
              'border-color': '#3b82f6',
            },
          },
        ],
        layout: {
          name: 'cose-bilkent',
          animate: true,
          animationDuration: 500,
          nodeRepulsion: 8000,
          idealEdgeLength: 100,
        } as any,
      });

      cyInstanceRef.current = cy;

      cy.on('tap', 'node', (evt: { target: { id: () => string; data: (k: string) => unknown } }) => {
        const id = evt.target.id();
        const node = rawNodes.find((n) => n.id === id);
        if (node) setSelectedNode(node);
      });

      cleanup = () => {
        cy?.destroy();
        cyInstanceRef.current = null;
      };
    })();

    return () => cleanup();
  }, [filteredNodes, filteredEdges, rawNodes]);

  const handleZoomIn = () => cyInstanceRef.current?.zoom(cyInstanceRef.current.zoom() * 1.2);
  const handleZoomOut = () => cyInstanceRef.current?.zoom(cyInstanceRef.current.zoom() / 1.2);
  const handleFit = () => cyInstanceRef.current?.fit(undefined, 50);
  const handleExport = () => {
    if (!cyInstanceRef.current) return;
    const data = JSON.stringify(graphQuery.data, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'memory-graph.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleTypeFilter = (type: string) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  if (graphQuery.isLoading || statsQuery.isLoading) {
    return <LoadingSkeleton type="card" count={2} />;
  }

  const projectionErrors = [
    graphError,
    statsQuery.isError ? describeApiFailure(statsQuery.error) : null,
  ].filter((message): message is string => Boolean(message));
  if (projectionErrors.length > 0) {
    return <p className="text-sm text-muted-foreground">Memory projection unavailable: {[...new Set(projectionErrors)].join(' · ')}</p>;
  }

  const stats = unwrapMemoryPayload(statsQuery.data, 'stats') || {};

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-4">
        <KpiCard label="Total Nodes" value={rawNodes.length} />
        <KpiCard label="Total Edges" value={rawEdges.length} />
        <KpiCard label="Knowledge Entries" value={String(stats.knowledgeCount ?? 0)} />
        <KpiCard label="Feedback Entries" value={String(stats.feedbackCount ?? 0)} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Graph Controls</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2 flex-wrap items-center">
            <div className="flex-1 min-w-48">
              <Input
                type="text"
                placeholder="Search nodes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full"
              />
            </div>
            <div className="flex gap-1">
              {nodeTypes.map((type) => (
                <Button
                  key={type}
                  size="sm"
                  variant={typeFilter.has(type) ? 'default' : 'outline'}
                  onClick={() => toggleTypeFilter(type)}
                >
                  <span
                    className="w-2 h-2 rounded-full inline-block mr-1"
                    style={{ backgroundColor: NODE_COLORS[type] || NODE_COLORS.default }}
                  />
                  {type}
                </Button>
              ))}
            </div>
            <Button size="sm" variant="outline" onClick={handleZoomIn}>
              <ZoomIn className="w-4 h-4" />
            </Button>
            <Button size="sm" variant="outline" onClick={handleZoomOut}>
              <ZoomOut className="w-4 h-4" />
            </Button>
            <Button size="sm" variant="outline" onClick={handleFit}>
              <Maximize className="w-4 h-4" />
            </Button>
            <Button size="sm" variant="outline" onClick={handleExport}>
              <Download className="w-4 h-4" />
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Knowledge Graph</CardTitle>
          </CardHeader>
          <CardContent>
            {rawNodes.length === 0 ? (
              <div className="border-2 border-dashed border-muted rounded-lg p-12 text-center min-h-96 flex items-center justify-center">
                <p className="text-sm text-muted-foreground">No graph data. Memory entries will appear here.</p>
              </div>
            ) : (
              <div ref={cyRef} className="border border-border rounded-lg bg-background" style={{ height: '500px' }} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Node Details</CardTitle>
          </CardHeader>
          <CardContent>
            {selectedNode ? (
              <div className="space-y-2 text-sm">
                <div>
                  <Label className="text-xs text-muted-foreground">ID</Label>
                  <p className="font-mono text-xs break-all">{selectedNode.id}</p>
                </div>
                {selectedNode.label && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Label</Label>
                    <p>{selectedNode.label}</p>
                  </div>
                )}
                {selectedNode.type && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Type</Label>
                    <Badge variant="secondary">{selectedNode.type}</Badge>
                  </div>
                )}
                {selectedNode.data && Object.keys(selectedNode.data).length > 0 && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Data</Label>
                    <pre className="text-xs bg-muted p-2 rounded overflow-auto max-h-40">
                      {JSON.stringify(selectedNode.data, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Click a node to inspect.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {Object.keys(stats).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Graph Statistics</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              {Object.entries(stats).map(([key, value]) => (
                <div key={key} className="p-3 bg-muted rounded">
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    {key.replace(/([A-Z])/g, ' $1').trim()}
                  </div>
                  <div className="font-mono font-bold mt-1">{String(value)}</div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
