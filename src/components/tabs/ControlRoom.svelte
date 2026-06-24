<script lang="ts">
  import { onMount } from 'svelte';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { ControlRoomHealth, ProjectListResponse, SessionsResponse, TokenMetricsResponse, AuditEvent, RiskLog, LearningLoopStatus, GraphifyStatus, ControlRoomSession } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import Pagination from '../shared/Pagination.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';

  interface ControlData {
    health: ControlRoomHealth | null;
    projects: ProjectListResponse | null;
    sessions: SessionsResponse | null;
    metrics: TokenMetricsResponse | null;
    audit: { events: AuditEvent[] } | null;
    risk: { logs: RiskLog[] } | null;
    learning: LearningLoopStatus | null;
    graphify: GraphifyStatus | null;
    errors?: { index: number; message: string }[];
  }

  // Folder browser types
  interface BrowseResult {
    current: string;
    parent: string | null;
    entries: string[];
    workspaceRoot: string;
  }

  let projectSlug = $state($activeProject);
  let data = $state<ControlData | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let controlDiag = $state<string>('');

  // Import form state
  let importSlug = $state('');
  let importPath = $state('');
  let importName = $state('');
  let graphifyPath = $state('');

  // Folder browser state
  let showBrowser = $state(false);
  let browserLoading = $state(false);
  let browserCurrent = $state('.');
  let browserEntries = $state<string[]>([]);
  let browserParent = $state<string | null>(null);
  let browserSelectedPath = $state('');
  let browserError = $state<string | null>(null);

  // Preview state
  let previewData = $state<any>(null);
  let previewLoading = $state(false);
  let importLoading = $state(false);
  let importSuccess = $state(false);

  // Pagination
  let auditPage = $state(1);
  let riskPage = $state(1);
  const PAGE_SIZE = 10;

  $effect(() => {
    const unsub = activeProject.subscribe((slug) => {
      projectSlug = slug;
      if (slug) loadAllData();
    });
    return unsub;
  });

  async function loadAllData() {
    if (!projectSlug) return;
    loading = true;
    error = null;

    try {
      const results = await Promise.allSettled([
        fetchWithAuth<ControlRoomHealth>('/api/health'),
        fetchWithAuth<ProjectListResponse>('/api/projects'),
        fetchWithAuth<SessionsResponse>(withProjectSlug('/api/sessions', projectSlug)),
        fetchWithAuth<TokenMetricsResponse>(withProjectSlug('/api/metrics/tokens?days=1', projectSlug)),
        fetchWithAuth<{ events: AuditEvent[] }>(withProjectSlug('/api/audit/events?limit=50', projectSlug)),
        fetchWithAuth<{ logs: RiskLog[] }>(withProjectSlug('/api/risk/logs?limit=50', projectSlug)),
        fetchWithAuth<LearningLoopStatus>(withProjectSlug('/api/control-room/learning-loop', projectSlug)),
        fetchWithAuth<GraphifyStatus>(withProjectSlug('/api/graphify/status', projectSlug))
      ]);

      data = {
        health: results[0].status === 'fulfilled' ? results[0].value : null,
        projects: results[1].status === 'fulfilled' ? results[1].value : null,
        sessions: results[2].status === 'fulfilled' ? results[2].value : null,
        metrics: results[3].status === 'fulfilled' ? results[3].value : null,
        audit: results[4].status === 'fulfilled' ? results[4].value : null,
        risk: results[5].status === 'fulfilled' ? results[5].value : null,
        learning: results[6].status === 'fulfilled' ? results[6].value : null,
        graphify: results[7].status === 'fulfilled' ? results[7].value : null
      };

      const names = ['health','projects','sessions','metrics','audit','risks','learning','graphify'];
      const errors = results
        .map((r, i) => r.status === 'rejected' ? `${names[i]}: ${r.reason?.message || String(r.reason)}` : null)
        .filter(Boolean);
      controlDiag = errors.join('\n');
    } catch (e: any) {
      error = e.message;
    } finally {
      loading = false;
    }
  }

  // Folder browser functions
  async function openBrowser() {
    showBrowser = true;
    await browseTo('.');
  }

  function closeBrowser() {
    showBrowser = false;
    browserError = null;
  }

  async function browseTo(path: string) {
    browserLoading = true;
    browserError = null;
    try {
      const result = await fetchWithAuth<BrowseResult>(`/api/browse-dirs?path=${encodeURIComponent(path)}`);
      browserCurrent = result.current;
      browserEntries = result.entries;
      browserParent = result.parent;
      browserSelectedPath = result.current;
    } catch (e: any) {
      browserError = e.message;
    } finally {
      browserLoading = false;
    }
  }

  function selectFolder(name: string) {
    const newPath = browserCurrent === '.' ? name : `${browserCurrent}/${name}`;
    browseTo(newPath);
  }

  function goParent() {
    if (browserParent) browseTo(browserParent);
  }

  function confirmSelection() {
    importPath = browserSelectedPath;
    // Auto-fill slug from folder name
    const parts = browserSelectedPath.split('/');
    const folderName = parts[parts.length - 1] || '';
    if (!importSlug) {
      importSlug = folderName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    }
    if (!importName) {
      importName = folderName;
    }
    showBrowser = false;
  }

  async function previewImport() {
    if (!importPath) return;
    previewLoading = true;
    previewData = null;
    error = null;
    try {
      const result = await fetchWithAuth<any>('/api/projects/preview-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined })
      });
      previewData = result;
      // Auto-fill from preview
      if (result.slug && !importSlug) importSlug = result.slug;
      if (result.name && !importName) importName = result.name;
    } catch (e: any) {
      error = e.message;
    } finally {
      previewLoading = false;
    }
  }

  async function importProjectPath() {
    if (!importPath) return;
    importLoading = true;
    importSuccess = false;
    error = null;
    try {
      await fetchWithAuth('/api/projects/import-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined })
      });
      importSuccess = true;
      importSlug = '';
      importPath = '';
      importName = '';
      previewData = null;
      await loadAllData();
    } catch (e: any) {
      error = e.message;
    } finally {
      importLoading = false;
    }
  }

  async function importProject() {
    if (!importSlug || !importPath) return;
    try {
      await fetchWithAuth('/api/projects/import', {
        method: 'POST',
        body: JSON.stringify({ slug: importSlug, path: importPath })
      });
      importSlug = '';
      importPath = '';
      await loadAllData();
    } catch (e: any) {
      error = e.message;
    }
  }

  async function buildGraphify() {
    if (!graphifyPath) return;
    try {
      await fetchWithAuth('/api/projects/build-graphify', {
        method: 'POST',
        body: JSON.stringify({ path: graphifyPath, projectSlug })
      });
      graphifyPath = '';
      await loadAllData();
    } catch (e: any) {
      error = e.message;
    }
  }

  onMount(() => {
    if (projectSlug) loadAllData();
  });

  const auditItems = $derived(data?.audit?.events?.slice((auditPage - 1) * PAGE_SIZE, auditPage * PAGE_SIZE) || []);
  const riskItems = $derived(data?.risk?.logs?.slice((riskPage - 1) * PAGE_SIZE, riskPage * PAGE_SIZE) || []);
  const totalAuditPages = $derived(Math.ceil((data?.audit?.events?.length || 0) / PAGE_SIZE));
  const totalRiskPages = $derived(Math.ceil((data?.risk?.logs?.length || 0) / PAGE_SIZE));
  const sessionsList = $derived<ControlRoomSession[]>(
    (data?.sessions as any)?.sessions || []
  );
</script>

<div class="space-y-6">
  <!-- KPI Row -->
  <StatsRow items={[
    { label: 'Safe', value: loading ? '...' : (data?.health?.safe ? 'OK' : 'DEGRADED') },
    { label: 'Projects', value: data?.projects?.known?.length || 0 },
    { label: 'Sessions', value: sessionsList.length },
    { label: 'Token Calls', value: data?.metrics?.summary?.totalCalls ?? 0 },
    { label: 'Avg Latency', value: data?.metrics?.summary?.avgLatency ? Math.round(data.metrics.summary.avgLatency) + 'ms' : '0ms' },
    { label: 'Audit Events', value: data?.audit?.events?.length || 0 },
    { label: 'Learning', value: loading ? '...' : (data?.learning?.status ?? '-') },
    { label: 'Risk Logs', value: data?.risk?.logs?.length || 0 },
  ]} />

  {#if error}
    <ErrorAlert message={error} />
  {/if}

  {#if controlDiag}
    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title text-sm">Control Room Diagnostics</h2>
        <pre class="text-xs bg-base-200 p-3 rounded overflow-auto whitespace-pre-wrap">{controlDiag}</pre>
      </div>
    </div>
  {/if}

  <!-- Import Project Card (with Folder Browser) -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Import Project from Path</h2>
      <p class="text-xs text-base-content/60 mb-2">Browse and select a project folder to import into Hermes.</p>

      <div class="grid grid-cols-1 gap-4">
        <!-- Path field with Browse button -->
        <div class="form-control">
          <label class="label" for="ctrl-import-path"><span class="label-text">Project Path</span></label>
          <div class="join">
            <input
              id="ctrl-import-path"
              type="text"
              class="input input-bordered join-item flex-1"
              bind:value={importPath}
              placeholder="e.g. my-monorepo or D:/path/to/project"
            />
            <button class="btn btn-outline join-item" onclick={openBrowser}>
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
              Browse
            </button>
          </div>
        </div>

        <!-- Slug & Name (auto-filled from browse/preview) -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="form-control">
            <label class="label" for="ctrl-import-slug"><span class="label-text">Slug</span> <span class="label-text-alt text-base-content/40">auto-detected</span></label>
            <input id="ctrl-import-slug" type="text" class="input input-bordered" bind:value={importSlug} placeholder="my-project" />
          </div>
          <div class="form-control">
            <label class="label" for="ctrl-import-name"><span class="label-text">Name</span> <span class="label-text-alt text-base-content/40">auto-detected</span></label>
            <input id="ctrl-import-name" type="text" class="input input-bordered" bind:value={importName} placeholder="My Project" />
          </div>
        </div>

        <!-- Action buttons -->
        <div class="flex gap-2">
          <button class="btn btn-outline" onclick={previewImport} disabled={!importPath || previewLoading}>
            {#if previewLoading}
              <span class="loading loading-spinner loading-sm"></span>
            {:else}
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
            {/if}
            Preview
          </button>
          <button class="btn btn-primary" onclick={importProjectPath} disabled={!importPath || importLoading}>
            {#if importLoading}
              <span class="loading loading-spinner loading-sm"></span>
            {:else}
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
            {/if}
            Import
          </button>
        </div>
      </div>

      <!-- Import success message -->
      {#if importSuccess}
        <div class="alert alert-success mt-3">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          <span>Project imported successfully!</span>
        </div>
      {/if}

      <!-- Preview result -->
      {#if previewData}
        <div class="mt-3 p-3 bg-base-200 rounded-lg">
          <h3 class="font-semibold text-sm mb-2">Preview</h3>
          <div class="grid grid-cols-2 gap-2 text-sm">
            <div><span class="text-base-content/60">Slug:</span> <span class="font-mono">{previewData.slug}</span></div>
            <div><span class="text-base-content/60">Name:</span> {previewData.name}</div>
            <div><span class="text-base-content/60">Stack:</span> <span class="badge badge-sm">{previewData.stack?.stack || 'unknown'}</span></div>
            <div><span class="text-base-content/60">Root:</span> <span class="font-mono text-xs">{previewData.root}</span></div>
          </div>
          {#if previewData.stack?.languages?.length}
            <div class="mt-2">
              <span class="text-xs text-base-content/60">Languages:</span>
              {#each previewData.stack.languages as lang}
                <span class="badge badge-xs badge-ghost ml-1">{lang}</span>
              {/each}
            </div>
          {/if}
          {#if previewData.stack?.frameworks?.length}
            <div class="mt-1">
              <span class="text-xs text-base-content/60">Frameworks:</span>
              {#each previewData.stack.frameworks as fw}
                <span class="badge badge-xs badge-ghost ml-1">{fw}</span>
              {/each}
            </div>
          {/if}
          {#if previewData.topics?.length}
            <div class="mt-2">
              <span class="text-xs text-base-content/60">Topics ({previewData.topics.length}):</span>
              {#each previewData.topics as topic}
                <span class="badge badge-xs badge-primary ml-1">{topic.topic}</span>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  <!-- Folder Browser Modal -->
  {#if showBrowser}
    <dialog class="modal modal-open">
      <div class="modal-box max-w-lg">
        <h3 class="font-bold text-lg mb-1">Browse Folders</h3>
        <p class="text-xs text-base-content/60 mb-4">Select a project folder to import.</p>

        <!-- Breadcrumb -->
        <div class="breadcrumbs text-sm mb-3">
          <ul>
            <li>
              <button class="link link-primary" onclick={() => browseTo('.')}>
                <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" /></svg>
                workspace
              </button>
            </li>
            {#each browserCurrent.split('/').filter(Boolean) as segment, i}
              {@const pathToSegment = browserCurrent.split('/').slice(0, i + 1).join('/')}
              <li><button class="link" onclick={() => browseTo(pathToSegment)}>{segment}</button></li>
            {/each}
          </ul>
        </div>

        {#if browserError}
          <div class="alert alert-error text-xs mb-2">{browserError}</div>
        {/if}

        {#if browserLoading}
          <div class="flex justify-center py-8">
            <span class="loading loading-spinner loading-md"></span>
          </div>
        {:else}
          <div class="border border-base-300 rounded-lg max-h-64 overflow-y-auto">
            <!-- Parent directory -->
            {#if browserParent !== null}
              <button
                class="flex items-center gap-2 w-full px-3 py-2 hover:bg-base-200 transition-colors border-b border-base-300"
                onclick={goParent}
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-base-content/40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 10l7-7m0 0l7 7m-7-7v18" /></svg>
                <span class="text-sm">..</span>
              </button>
            {/if}

            <!-- Directory entries -->
            {#if browserEntries.length === 0}
              <p class="text-sm text-base-content/60 p-4 text-center">No subdirectories</p>
            {:else}
              {#each browserEntries as entry}
                {@const fullPath = browserCurrent === '.' ? entry : `${browserCurrent}/${entry}`}
                {@const isSelected = browserSelectedPath === fullPath}
                <button
                  class="flex items-center gap-2 w-full px-3 py-2 hover:bg-base-200 transition-colors {isSelected ? 'bg-primary/10 border-l-2 border-primary' : ''}"
                  onclick={() => selectFolder(entry)}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-warning" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
                  <span class="text-sm {isSelected ? 'font-semibold' : ''}">{entry}</span>
                </button>
              {/each}
            {/if}
          </div>

          <!-- Selected path display -->
          <div class="mt-3 text-sm">
            <span class="text-base-content/60">Selected:</span>
            <span class="font-mono ml-1 {browserSelectedPath ? 'text-primary' : 'text-base-content/40'}">
              {browserSelectedPath || '(none)'}
            </span>
          </div>
        {/if}

        <div class="modal-action">
          <button class="btn btn-ghost" onclick={closeBrowser}>Cancel</button>
          <button class="btn btn-primary" onclick={confirmSelection} disabled={!browserSelectedPath}>Select Folder</button>
        </div>
      </div>
      <form method="dialog" class="modal-backdrop">
        <button onclick={closeBrowser}>close</button>
      </form>
    </dialog>
  {/if}

  <!-- Graphify Evidence Graph -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Graphify Evidence Graph</h2>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
        <div class="card bg-base-200">
          <div class="card-body">
            <div class="text-sm font-semibold">Status</div>
            {#if data?.graphify}
              <span class="badge {data.graphify.available ? 'badge-success' : 'badge-ghost'}">{data.graphify.available ? 'Available' : 'Not Built'}</span>
            {:else}
              <span class="badge badge-ghost">-</span>
            {/if}
          </div>
        </div>
        <div class="card bg-base-200">
          <div class="card-body">
            <div class="text-sm font-semibold">Overview</div>
            <div class="text-xs text-base-content/60">{data?.graphify?.nodes ?? 0} nodes, {data?.graphify?.edges ?? 0} edges</div>
          </div>
        </div>
      </div>
      <div class="flex gap-2">
        <input type="text" class="input input-bordered flex-1" bind:value={graphifyPath} placeholder="Enter path for graphify" />
        <button class="btn btn-primary" onclick={buildGraphify} disabled={!graphifyPath}>Build</button>
      </div>
    </div>
  </div>

  <!-- Learning Loop -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Learning Loop</h2>
      {#if data?.learning}
        {@const l = data.learning}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <tbody>
              <tr><td>Status</td><td><span class="badge {l.status === 'synced' ? 'badge-success' : l.status === 'degraded' ? 'badge-warning' : 'badge-ghost'}">{l.status ?? '—'}</span></td></tr>
              <tr><td>Enabled</td><td>{l.enabled ? 'yes' : 'no'}</td></tr>
              <tr><td>Audit Events (24h)</td><td class="font-mono">{l.auditEventsLast24h ?? '—'}</td></tr>
              <tr><td>Feedback Inserted (24h)</td><td class="font-mono">{l.feedbackInsertedLast24h ?? '—'}</td></tr>
              <tr><td>Knowledge Inserted (24h)</td><td class="font-mono">{l.knowledgeInsertedLast24h ?? '—'}</td></tr>
            </tbody>
          </table>
        </div>
        {#if l.status === 'db_disconnected'}
          <p class="text-xs text-warning mt-2">DB tidak terhubung — event hanya tercatat ke file ledger. Cek HERMES_DATABASE_URL.</p>
        {:else if l.status === 'degraded'}
          <p class="text-xs text-warning mt-2">Sebagian event audit belum masuk memory. Cek log ingest.</p>
        {:else if l.status === 'disabled'}
          <p class="text-xs text-base-content/60 mt-2">Loop dimatikan via HERMES_LEARNING_LOOP_ENABLED=false.</p>
        {/if}
      {:else}
        <p class="text-sm text-base-content/60">No learning loop data</p>
      {/if}
    </div>
  </div>

  <!-- Local Health -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Local Health</h2>
      {#if data?.health}
        {@const h = data.health}
        {@const local = h.local || {}}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <tbody>
              <tr><td>Status</td><td><span class="badge {h.status === 'ok' ? 'badge-success' : 'badge-warning'}">{h.status ?? '—'}</span></td></tr>
              <tr><td>Active Project</td><td>{projectSlug}</td></tr>
            </tbody>
          </table>
        </div>
        <h3 class="font-semibold text-sm mt-4 mb-2">Hermes Install (global)</h3>
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <tbody>
              <tr><td>Database Configured</td><td><span class="badge {local.databaseConfigured ? 'badge-success' : 'badge-error'}">{local.databaseConfigured ? 'yes' : 'no'}</span></td></tr>
              <tr><td>Audit Directory</td><td><span class="badge {local.auditDirectory ? 'badge-success' : 'badge-error'}">{local.auditDirectory ? 'yes' : 'no'}</span></td></tr>
              <tr><td>Backup Directory</td><td><span class="badge {local.backupDirectory ? 'badge-success' : 'badge-error'}">{local.backupDirectory ? 'yes' : 'no'}</span></td></tr>
              <tr><td>n8n Workflow Directory</td><td><span class="badge {local.n8nWorkflowDirectory ? 'badge-success' : 'badge-error'}">{local.n8nWorkflowDirectory ? 'yes' : 'no'}</span></td></tr>
              <tr><td>Backup Count</td><td class="font-mono">{h.backup?.count ?? '—'}</td></tr>
              <tr><td>Backup Newest</td><td class="text-xs">{h.backup?.newest ?? '—'}</td></tr>
              <tr><td>Backup Age (h)</td><td class="font-mono">{h.backup?.newestAgeHours != null ? Math.round(h.backup.newestAgeHours) : '—'}</td></tr>
            </tbody>
          </table>
        </div>
      {:else}
        <p class="text-sm text-base-content/60">No health data</p>
      {/if}
    </div>
  </div>

  <!-- Project List -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Projects</h2>
      {#if data?.projects?.known?.length}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>Slug</th><th>Label</th></tr></thead>
            <tbody>
              {#each data.projects.known as proj}
                <tr><td>{proj.slug}</td><td>{proj.label || proj.slug}</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="text-sm text-base-content/60">No projects</p>
      {/if}
    </div>
  </div>

  <!-- Sessions Table -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Sessions</h2>
      {#if sessionsList.length}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>ID</th><th>Project</th><th>Created</th></tr></thead>
            <tbody>
              {#each sessionsList as session}
                <tr>
                  <td class="font-mono text-xs">{session.id}</td>
                  <td>{session.projectSlug}</td>
                  <td>{new Date(session.created_at).toLocaleString()}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="text-sm text-base-content/60">No sessions</p>
      {/if}
    </div>
  </div>

  <!-- Token Metrics -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Token Metrics</h2>
      {#if data?.metrics?.summary}
        {@const s = data.metrics.summary}
        {@const safety = data.metrics.safety || {}}
        <div class="overflow-x-auto mb-4">
          <table class="table table-sm w-full">
            <tbody>
              <tr><td>Total Calls</td><td class="font-mono">{s.totalCalls ?? 0}</td></tr>
              <tr><td>Total Input</td><td class="font-mono">{s.totalInput ?? 0}</td></tr>
              <tr><td>Total Output</td><td class="font-mono">{s.totalOutput ?? 0}</td></tr>
              <tr><td>Avg Latency</td><td class="font-mono">{fmtMs(s.avgLatency ?? 0)}</td></tr>
              <tr><td>Executor Calls</td><td class="font-mono">{safety.executorCalls ?? 0}</td></tr>
              <tr><td>Errors</td><td class="font-mono">{safety.errors ?? 0}</td></tr>
              <tr><td>Timeouts</td><td class="font-mono">{safety.timeouts ?? 0}</td></tr>
            </tbody>
          </table>
        </div>
        {#if s.byRole && Object.keys(s.byRole).length > 0}
          <h3 class="font-semibold text-sm mb-2">By Role</h3>
          <div class="overflow-x-auto">
            <table class="table table-sm w-full">
              <thead><tr><th>Role</th><th>Calls</th><th>Input</th><th>Output</th></tr></thead>
              <tbody>
                {#each Object.entries(s.byRole) as [role, m]}
                  <tr>
                    <td><span class="badge badge-ghost">{role}</span></td>
                    <td>{m.count ?? 0}</td>
                    <td>{m.input ?? 0}</td>
                    <td>{m.output ?? 0}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {:else}
        <p class="text-sm text-base-content/60">Metrics unavailable</p>
      {/if}
    </div>
  </div>

  <!-- Audit Ledger -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Audit Ledger (last {PAGE_SIZE})</h2>
      {#if auditItems.length}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>Time</th><th>Source</th><th>Type</th><th>Severity</th><th>Summary</th></tr></thead>
            <tbody>
              {#each auditItems as event}
                <tr>
                  <td class="text-xs whitespace-nowrap">{event.ts || (event.at ? new Date(event.at).toLocaleString() : '-')}</td>
                  <td class="text-xs">{event.source ?? '-'}</td>
                  <td class="text-xs">{event.eventType ?? event.event ?? '-'}</td>
                  <td>
                    <span class="badge badge-sm {event.severity === 'critical' ? 'badge-error' : event.severity === 'high' ? 'badge-warning' : event.severity === 'medium' ? 'badge-warning' : 'badge-ghost'}">
                      {(event.severity ?? 'low').toUpperCase()}
                    </span>
                  </td>
                  <td class="text-sm max-w-xs truncate">{event.summary ?? '-'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <Pagination page={auditPage} totalPages={totalAuditPages} onchange={(p) => auditPage = p} />
      {:else}
        <p class="text-sm text-base-content/60">No audit events</p>
      {/if}
    </div>
  </div>

  <!-- Risk Logs -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Risk Logs (last {PAGE_SIZE})</h2>
      {#if riskItems.length}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>Project</th><th>Risk</th><th>Gate</th><th>Domain</th><th>Path</th><th>Reason</th></tr></thead>
            <tbody>
              {#each riskItems as log}
                <tr>
                  <td class="text-xs">{log.projectSlug ?? '-'}</td>
                  <td>
                    <span class="badge badge-sm {log.riskLevel === 'critical' ? 'badge-error' : log.riskLevel === 'high' ? 'badge-warning' : log.level === 'error' ? 'badge-error' : 'badge-warning'}">
                      {(log.riskLevel ?? log.level ?? 'low').toUpperCase()}
                    </span>
                  </td>
                  <td class="text-xs">{log.policyGate ?? '-'}</td>
                  <td class="text-xs">{log.matchedDomain ?? '-'}</td>
                  <td class="text-xs font-mono max-w-xs truncate">{log.path ?? '-'}</td>
                  <td class="text-sm">{log.reason ?? log.message ?? '-'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <Pagination page={riskPage} totalPages={totalRiskPages} onchange={(p) => riskPage = p} />
      {:else}
        <p class="text-sm text-base-content/60">No risk logs</p>
      {/if}
    </div>
  </div>
</div>
