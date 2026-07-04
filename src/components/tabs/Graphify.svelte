<script lang="ts">
  import { get } from 'svelte/store';
  import { activeProject, toastMessage } from '$lib/stores';
  import { fetchWithAuth, authHeaders } from '$lib/api';
  import KpiCard from '../shared/KpiCard.svelte';

  interface GraphifyStatus {
    available: boolean;
    version?: string;
    nodes?: number;
    edges?: number;
    communities?: number;
    treeHtml?: boolean;
    error?: string;
    freshness?: string;
    builtAt?: string | null;
    ageHours?: number | null;
    lifecycleStale?: boolean;
    lifecycleReason?: string | null;
  }

  interface OverviewItem {
    slug: string;
    status: GraphifyStatus;
  }

  let overview = $state<OverviewItem[]>([]);
  let loading = $state(true);
  let error = $state('');
  let queryText = $state('');
  let queryResult = $state('');
  let queryLoading = $state(false);
  let showBuildModal = $state(false);
  let buildLoading = $state(false);
  let buildPath = $state('');
  let buildAndImport = $state(false);

  async function loadOverview() {
    loading = true;
    error = '';
    try {
      const projectsData = await fetchWithAuth<{ projects: Array<{ slug: string }> }>('/api/projects');
      const projects = projectsData?.projects || [];
      const slugs = projects.map(p => p.slug);
      if (!slugs.length) slugs.push(get(activeProject));

      const statuses = await Promise.allSettled(
        slugs.map(s => fetchWithAuth<GraphifyStatus>(
          `/api/graphify/status?projectSlug=${encodeURIComponent(s)}`
        ))
      );

      overview = slugs.map((s, i) => ({
        slug: s,
        status: statuses[i].status === 'fulfilled'
          ? statuses[i].value
          : { available: false, error: 'no response' }
      }));
    } catch (err: any) {
      error = err.message || 'Failed to load';
    } finally {
      loading = false;
    }
  }

  let activeStatus = $derived(
    overview.find(o => o.slug === get(activeProject))?.status || null
  );

  function getPill(s: GraphifyStatus): { cls: string; text: string; note: string } {
    if (!s.available) return { cls: 'badge-error', text: 'NO BIN', note: s.error || 'Graphify binary not detected.' };
    if ((s.nodes || 0) > 0) return { cls: 'badge-success', text: 'GRAPH', note: `${s.nodes} nodes · ${s.edges} edges` };
    return { cls: 'badge-warning', text: 'EMPTY', note: 'Graphify ready, graph belum di-build.' };
  }

  async function executeQuery() {
    if (!queryText.trim()) return;
    queryLoading = true;
    queryResult = '';
    try {
      const slug = get(activeProject);
      const result = await fetchWithAuth<any>('/api/graphify/query', {
        method: 'POST',
        body: JSON.stringify({ projectSlug: slug, question: queryText })
      });
      queryResult = JSON.stringify(result, null, 2);
      toastMessage.set(`Query: ${result.nodes?.length || 0} nodes`);
    } catch (err: any) {
      queryResult = `Error: ${err.message}`;
      toastMessage.set(`Query failed: ${err.message}`);
    } finally {
      queryLoading = false;
    }
  }

  function openTree(s: string) {
    window.open(`/api/graphify/tree?projectSlug=${encodeURIComponent(s)}`, '_blank');
  }

  async function viewReport(s: string) {
    if (!s) return;
    try {
      const res = await fetch(`/api/graphify/report?projectSlug=${encodeURIComponent(s)}`, {
        headers: authHeaders()
      });
      if (!res.ok) { toastMessage.set('Report not found — build first'); return; }
      const text = await res.text();
      const win = window.open('', '_blank');
      if (win) { win.document.title = `Graphify Report — ${s}`; win.document.body.innerText = text; }
    } catch (err: any) {
      toastMessage.set(`Report failed: ${err.message}`);
    }
  }

  async function confirmBuild() {
    buildLoading = true;
    try {
      const slug = get(activeProject);
      const result = await fetchWithAuth<any>('/api/projects/build-graphify', {
        method: 'POST',
        body: JSON.stringify({ projectSlug: slug, path: buildPath.trim() || undefined, importProject: buildAndImport })
      });
      toastMessage.set(`${result.imported ? 'Imported + built' : 'Built'}: ${result.nodes} nodes, ${result.edges} edges`);
      showBuildModal = false;
      buildPath = '';
      buildAndImport = false;
      loadOverview();
    } catch (err: any) {
      toastMessage.set(`Build failed: ${err.message}`);
    } finally {
      buildLoading = false;
    }
  }

  function activateProject(slug: string) {
    activeProject.set(slug);
    toastMessage.set(`Activated ${slug}`);
  }

  loadOverview();
</script>

<div class="space-y-6">
  {#if loading}
    <div class="skeleton h-8 w-full mb-4"></div>
    <div class="skeleton h-64 w-full"></div>
  {:else if error}
    <div class="alert alert-error"><span>Error: {error}</span></div>
  {:else if !activeStatus || !activeStatus.available}
    <div class="stats shadow stats-vertical lg:stats-horizontal w-full mb-6">
      <KpiCard label="Graphify" value="Unavailable" color="#ef4444" />
      <KpiCard label="Active project" value={get(activeProject) || '—'} color="#6b7280" />
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Graphify belum siap</h2>
        <p class="text-sm opacity-70 mb-2">Graphify adalah engine evidence graph (code map) opsional. Hermes tetap berjalan tanpa ini.</p>
        {#if activeStatus?.error}
          <pre class="text-xs bg-base-200 p-2 rounded">{activeStatus.error}</pre>
        {/if}
        <div class="bg-base-200 p-3 rounded mt-2 text-sm font-mono">uv tool install graphifyy[mcp]</div>
        <p class="text-sm opacity-70 mt-2">Setelah install, klik <strong>Build Graphify</strong> untuk membuat graph dari project.</p>
        <button class="btn btn-warning mt-4" onclick={() => showBuildModal = true}>Build Graphify</button>
      </div>
    </div>
  {:else}
    <div class="stats shadow stats-vertical lg:stats-horizontal w-full mb-6">
      <KpiCard label="Active project" value={get(activeProject) || '—'} color="#3b82f6" />
      <KpiCard label="Version" value={activeStatus.version || '—'} color="#8b5cf6" />
      <KpiCard label="Nodes" value={activeStatus.nodes ?? 0} color="#3b82f6" />
      <KpiCard label="Edges" value={activeStatus.edges ?? 0} color="#22c55e" />
      <KpiCard label="Communities" value={activeStatus.communities ?? 0} color="#f59e0b" />
      <KpiCard label="Tree HTML" value={activeStatus.treeHtml ? 'YES' : 'NO'} color={activeStatus.treeHtml ? '#22c55e' : '#6b7280'} />
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Status — {get(activeProject)}</h2>
        <table class="table table-sm">
          <tbody>
            <tr><td class="font-semibold">Version</td><td>{activeStatus.version || '—'}</td></tr>
            <tr><td class="font-semibold">Graph Nodes</td><td>{activeStatus.nodes ?? '—'}</td></tr>
            <tr><td class="font-semibold">Graph Edges</td><td>{activeStatus.edges ?? '—'}</td></tr>
            <tr><td class="font-semibold">Communities</td><td>{activeStatus.communities ?? '—'}</td></tr>
            {#if activeStatus.builtAt}
              <tr><td class="font-semibold">Built At</td><td>{activeStatus.builtAt}</td></tr>
              <tr><td class="font-semibold">Age</td><td>{activeStatus.ageHours != null ? `${activeStatus.ageHours}h` : '—'}</td></tr>
              <tr>
                <td class="font-semibold">Freshness</td>
                <td><span class="badge {activeStatus.freshness === 'fresh' ? 'badge-success' : activeStatus.freshness === 'stale' ? 'badge-warning' : 'badge-error'}">{activeStatus.freshness || '—'}</span></td>
              </tr>
            {/if}
          </tbody>
        </table>

        {#if (activeStatus.nodes || 0) > 0}
          <div class="flex gap-2 mt-4">
            <button class="btn btn-primary" onclick={() => { queryText = prompt('Tanya Graphify:') || ''; if (queryText) executeQuery(); }}>Query Graph</button>
            <button class="btn btn-secondary" onclick={() => openTree(get(activeProject))}>Open Graph Tree</button>
            <button class="btn btn-secondary" onclick={() => viewReport(get(activeProject))}>View Report</button>
          </div>
        {:else}
          <p class="text-sm opacity-70 mt-4">Graphify terinstall tapi graph belum dibuat. Klik <strong>Build Graphify</strong> untuk membuat graph.</p>
          <button class="btn btn-warning mt-2" onclick={() => showBuildModal = true}>Build Graphify</button>
        {/if}
      </div>
    </div>

    {#if queryResult}
      <div class="card bg-base-100 shadow mb-6">
        <div class="card-body">
          <h2 class="card-title">Graph Query Result</h2>
          <pre class="text-sm bg-base-200 p-4 rounded overflow-auto max-h-64">{queryResult}</pre>
        </div>
      </div>
    {/if}
  {/if}

  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">All Projects</h2>
      {#if overview.length > 0}
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {#each overview as item}
            {@const pill = getPill(item.status)}
            <div class="card bg-base-200 shadow-sm {item.slug === get(activeProject) ? 'ring-2 ring-primary' : ''}">
              <div class="card-body p-4">
                <div class="flex items-center gap-2 mb-2">
                  <span class="font-semibold">{item.slug}</span>
                  <span class="badge {pill.cls}">{pill.text}</span>
                </div>
                <p class="text-xs opacity-70">{pill.note}</p>
                <div class="flex gap-1 mt-3">
                  {#if item.status.available && (item.status.nodes || 0) > 0}
                    <button class="btn btn-xs btn-secondary" onclick={() => openTree(item.slug)}>Tree</button>
                    <button class="btn btn-xs btn-secondary" onclick={() => viewReport(item.slug)}>Report</button>
                  {/if}
                  <button class="btn btn-xs btn-primary" onclick={() => activateProject(item.slug)}>Activate</button>
                </div>
              </div>
            </div>
          {/each}
        </div>
      {:else}
        <p class="text-sm opacity-50">Belum ada project terdaftar di registry.</p>
      {/if}
    </div>
  </div>

  {#if showBuildModal}
    <div class="modal modal-open">
      <div class="modal-box">
        <h3 class="font-bold text-lg">Build Graphify</h3>
        <p class="py-4">Build graph untuk project <strong>{get(activeProject)}</strong>? Source root dibaca read-only; output ditulis ke Hermes runtime <span class="font-mono">projects/&lt;slug&gt;/runtime/graphify</span>. Bisa 2-10 menit.</p>
        <label class="form-control mb-3">
          <span class="label-text">Project path override</span>
          <input class="input input-bordered" bind:value={buildPath} placeholder="Kosongkan untuk registered root" />
        </label>
        <label class="label justify-start gap-3 cursor-pointer">
          <input type="checkbox" class="checkbox" bind:checked={buildAndImport} />
          <span class="label-text">Import/update project registry after build</span>
        </label>
        <div class="modal-action">
          <button class="btn" onclick={() => showBuildModal = false}>Cancel</button>
          <button class="btn btn-warning" onclick={confirmBuild} disabled={buildLoading}>
            {buildLoading ? 'Building...' : 'Build'}
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>
