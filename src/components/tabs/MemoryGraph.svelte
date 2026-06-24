<script lang="ts">
  import { onDestroy } from 'svelte';
  import { derived } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import { activeProject } from '$lib/stores';
  import StatsRow from '../shared/StatsRow.svelte';
  import cytoscape from 'cytoscape';
  import dagre from 'cytoscape-dagre';
  import coseBilkent from 'cytoscape-cose-bilkent';

  cytoscape.use(dagre);
  cytoscape.use(coseBilkent);

  let cy = $state<cytoscape.Core | null>(null);
  let container = $state<HTMLDivElement | undefined>(undefined);
  let selectedNode = $state<any>(null);
  let showSidebar = $state(false);
  let isRendering = $state(false);
  let lastDataKey = '';
  let renderFrame: number | null = null;

  // Filters
  let nodeTypeFilters = $state<Record<string, boolean>>({});
  let edgeTypeFilters = $state<Record<string, boolean>>({});

  const statsQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['memory-stats', $p],
      queryFn: () => fetchWithAuth<any>(withProjectSlug('/api/memory')),
      enabled: !!$p,
      staleTime: 30000,
      refetchInterval: 120000
    }))
  );

  const graphQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['memory-graph', $p],
      queryFn: () => fetchWithAuth<any>(withProjectSlug('/api/memory/graph?limit=100')),
      enabled: !!$p,
      staleTime: 30000,
      refetchInterval: 60000
    }))
  );

  let stats = $derived($statsQuery.data?.stats ?? {});
  let graphData = $derived($graphQuery.data?.graph ?? { nodes: [], edges: [] });

  // Derive nodeTypes and edgeTypes from graph data
  let nodeTypes = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const n of graphData.nodes ?? []) {
      const t = n.kind ?? 'unknown';
      counts[t] = (counts[t] ?? 0) + 1;
    }
    return counts;
  });

  let edgeTypes = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const e of graphData.edges ?? []) {
      const t = e.label ?? 'unknown';
      counts[t] = (counts[t] ?? 0) + 1;
    }
    return counts;
  });

  // Initialise filters once when graph data arrives
  $effect(() => {
    const nKeys = Object.keys(nodeTypes);
    if (nKeys.length && Object.keys(nodeTypeFilters).length === 0) {
      nodeTypeFilters = Object.fromEntries(nKeys.map(k => [k, true]));
    }
    const eKeys = Object.keys(edgeTypes);
    if (eKeys.length && Object.keys(edgeTypeFilters).length === 0) {
      edgeTypeFilters = Object.fromEntries(eKeys.map(k => [k, true]));
    }
  });

  function initCytoscape(nodes: any[], edges: any[]) {
    const dataKey = JSON.stringify({ nodes: nodes.map(n => n.id).sort(), edges: edges.length });
    if (dataKey === lastDataKey && cy) {
      return;
    }
    lastDataKey = dataKey;

    if (cy) {
      try { cy.destroy(); } catch {}
      cy = null;
    }
    if (!container) return;

    isRendering = true;

    const instance = cytoscape({
      container,
      elements: [
        ...nodes.map(n => ({ data: { id: n.id, label: n.label, type: n.kind ?? 'unknown' } })),
        ...edges.map(e => ({ data: { source: e.source, target: e.target, type: e.label ?? 'unknown' } }))
      ],
      style: [
        {
          selector: 'node',
          style: {
            'background-color': '#3b82f6',
            'label': 'data(label)',
            'color': '#fff',
            'text-valign': 'center',
            'font-size': '10px'
          }
        },
        {
          selector: 'edge',
          style: {
            'width': 1,
            'line-color': '#64748b',
            'target-arrow-color': '#64748b',
            'target-arrow-shape': 'triangle'
          }
        }
      ],
      headless: true
    });

    instance.on('tap', 'node', (evt) => {
      selectedNode = evt.target.data();
      showSidebar = true;
    });

    cy = instance;

    if (renderFrame) cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(() => {
      if (!cy) return;
      const layout = cy.layout({ name: 'dagre', rankDir: 'TB', animate: false, nodeDimensionsIncludeLabels: true });
      layout.on('layoutstop', () => { isRendering = false; });
      layout.run();
      setTimeout(() => { isRendering = false; }, 3000);
    });
  }

  function applyFilters() {
    if (!cy) return;

    const visibleNodeTypes = Object.keys(nodeTypeFilters).filter(k => nodeTypeFilters[k]);
    const visibleEdgeTypes = Object.keys(edgeTypeFilters).filter(k => edgeTypeFilters[k]);

    cy.nodes().forEach(n => {
      const t = n.data('type');
      n.style('display', visibleNodeTypes.includes(t) ? 'element' : 'none');
    });

    cy.edges().forEach(e => {
      const t = e.data('type');
      e.style('display', visibleEdgeTypes.includes(t) ? 'element' : 'none');
    });
  }

  function zoomIn() { cy?.zoom((cy.zoom() ?? 1) * 1.2); }
  function zoomOut() { cy?.zoom((cy.zoom() ?? 1) / 1.2); }
  function fit() { cy?.fit(); }
  function runLayout(name: 'dagre' | 'cose') {
    if (!cy) return;
    cy.layout({ name: name === 'dagre' ? 'dagre' : 'cose-bilkent', rankDir: 'TB' }).run();
  }

  $effect(() => {
    if (graphData.nodes?.length && container) {
      initCytoscape(graphData.nodes, graphData.edges);
    }
  });

  $effect(() => {
    if (cy && (Object.keys(nodeTypeFilters).length || Object.keys(edgeTypeFilters).length)) {
      applyFilters();
    }
  });

  onDestroy(() => {
    if (cy) {
      try { cy.destroy(); } catch {}
    }
  });
</script>

<div class="space-y-6">
  {#if $statsQuery.isLoading || $graphQuery.isLoading}
    <div class="skeleton h-8 w-full mb-4"></div>
    <div class="skeleton h-96 w-full"></div>
  {:else if $statsQuery.error || $graphQuery.error}
    <div class="alert alert-error">
      <span>Error loading memory data</span>
    </div>
  {:else}
    <StatsRow items={[
      { label: 'Knowledge', value: stats.totalKnowledge ?? 0 },
      { label: 'Active', value: stats.activeKnowledge ?? 0 },
      { label: 'Nodes', value: graphData.nodes?.length ?? 0 },
      { label: 'Edges', value: graphData.edges?.length ?? 0 },
      { label: 'Node Types', value: Object.keys(nodeTypes).length },
      { label: 'Edge Types', value: Object.keys(edgeTypes).length },
    ]} />

    <div class="flex gap-4">
      <!-- Graph -->
      <div class="flex-1">
        <div class="card bg-base-200 shadow mb-4">
          <div class="card-body p-2">
            <div class="flex gap-2 mb-2">
              <div class="btn-group">
                <button class="btn btn-sm" onclick={zoomIn}>+</button>
                <button class="btn btn-sm" onclick={zoomOut}>-</button>
                <button class="btn btn-sm" onclick={fit}>Fit</button>
              </div>
              <div class="btn-group">
                <button class="btn btn-sm" onclick={() => runLayout('dagre')}>Dagre</button>
                <button class="btn btn-sm" onclick={() => runLayout('cose')}>Cose</button>
              </div>
              {#if isRendering}
                <span class="text-xs text-info loading loading-spinner loading-xs"></span>
                <span class="text-xs text-base-content/50">Rendering...</span>
              {/if}
            </div>
            <div bind:this={container} class="w-full h-[600px] bg-base-100 rounded"></div>
          </div>
        </div>
      </div>

      <!-- Sidebar / Filters -->
      <div class="w-72">
        <div class="card bg-base-200 shadow">
          <div class="card-body">
            <h4 class="font-semibold mb-2">Filters</h4>

            <div class="mb-4">
              <div class="font-medium text-sm mb-1">Node Types</div>
              {#each Object.keys(nodeTypes) as type}
                <label class="flex items-center gap-2 text-sm">
                  <input type="checkbox" class="checkbox checkbox-sm" bind:checked={nodeTypeFilters[type]} onchange={applyFilters} />
                  {type} <span class="text-xs text-base-content/50">({nodeTypes[type]})</span>
                </label>
              {/each}
            </div>

            <div>
              <div class="font-medium text-sm mb-1">Edge Types</div>
              {#each Object.keys(edgeTypes) as type}
                <label class="flex items-center gap-2 text-sm">
                  <input type="checkbox" class="checkbox checkbox-sm" bind:checked={edgeTypeFilters[type]} onchange={applyFilters} />
                  {type} <span class="text-xs text-base-content/50">({edgeTypes[type]})</span>
                </label>
              {/each}
            </div>
          </div>
        </div>

        {#if showSidebar && selectedNode}
          <div class="card bg-base-200 shadow mt-4">
            <div class="card-body">
              <h4 class="font-semibold">Node Details</h4>
              <div class="text-sm"><span class="font-medium">ID:</span> {selectedNode.id}</div>
              <div class="text-sm"><span class="font-medium">Label:</span> {selectedNode.label}</div>
              <div class="text-sm"><span class="font-medium">Type:</span> {selectedNode.type}</div>
              <button class="btn btn-xs mt-2" onclick={() => showSidebar = false}>Close</button>
            </div>
          </div>
        {/if}
      </div>
    </div>
  {/if}
</div>
