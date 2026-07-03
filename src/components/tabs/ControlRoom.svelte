<script lang="ts">
  import { onMount } from 'svelte';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { ControlRoomHealth, ProjectListResponse, SessionsResponse, TokenMetricsResponse, AuditEvent, RiskLog, LearningLoopStatus, GraphifyStatus, ControlRoomSession } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import Pagination from '../shared/Pagination.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import ImportProjectCard from '../control-room/ImportProjectCard.svelte';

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

  let projectSlug = $state($activeProject);
  let data = $state<ControlData | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let controlDiag = $state<string>('');
  let graphifyPath = $state('');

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
  const projectsList = $derived(data?.projects?.projects || data?.projects?.known || []);
  const sessionsList = $derived<ControlRoomSession[]>(
    (data?.sessions as any)?.sessions || []
  );

  function fmtMs(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  }
</script>

<div class="space-y-6">
  <!-- KPI Row -->
  <StatsRow items={[
    { label: 'Safe', value: loading ? '...' : (data?.health?.safe ? 'OK' : 'DEGRADED') },
    { label: 'Projects', value: projectsList.length },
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

  <!-- Import Project -->
  <ImportProjectCard projectsRoot={data?.projects?.projectsRoot || ''} onImportSuccess={async (slug) => {
    projectSlug = slug || projectSlug;
    await loadAllData();
  }} />

  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Runtime Boundary</h2>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
        <div class="rounded bg-base-200 p-3">
          <div class="font-semibold">Project-scoped canonical</div>
          <div class="font-mono text-xs mt-1">projects/{projectSlug}/runtime/*</div>
          <p class="text-xs opacity-70 mt-1">Audit ledger, evidence, registry, Graphify state for active project.</p>
        </div>
        <div class="rounded bg-base-200 p-3">
          <div class="font-semibold">Global compatibility</div>
          <div class="font-mono text-xs mt-1">audit/ledger.jsonl · Hermes/*</div>
          <p class="text-xs opacity-70 mt-1">Generated aggregate / legacy area. Cleanup waits for PM backup approval.</p>
        </div>
      </div>
    </div>
  </div>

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
        <h3 class="font-semibold text-sm mt-4 mb-2">Hermes Install (global, not project runtime)</h3>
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
      {#if projectsList.length}
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>Slug</th><th>Label</th><th>Root</th></tr></thead>
            <tbody>
              {#each projectsList as proj}
                <tr>
                  <td>{proj.slug}</td>
                  <td>{proj.slug === '_hermes' ? 'Hermes Root / Global' : (proj.label || proj.name || proj.slug)}</td>
                  <td><span class="badge badge-sm {proj.rootExists === false ? 'badge-warning' : 'badge-success'}">{proj.rootExists === false ? 'missing' : 'ok'}</span></td>
                </tr>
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
