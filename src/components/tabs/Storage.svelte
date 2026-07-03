<script lang="ts">
  import { get } from 'svelte/store';
  import { activeProject } from '$lib/stores';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import KpiCard from '../shared/KpiCard.svelte';

  interface AuditEvent {
    ts: string;
    source: string;
    eventType: string;
    severity: string;
    summary: string;
  }

  let control = $state<any>(null);
  let audit = $state<AuditEvent[]>([]);
  let health = $state<any>(null);
  let summary = $state<any>(null);
  let loading = $state(true);
  let error = $state<string>('');

  async function loadStorage() {
    loading = true;
    error = '';
    try {
      const slug = get(activeProject);
      const results = await Promise.allSettled([
        fetchWithAuth('/api/control-room/health'),
        fetchWithAuth(withProjectSlug('/api/audit/events?limit=50')),
        fetchWithAuth('/api/health'),
        fetchWithAuth(withProjectSlug('/api/storage/summary')),
      ]);

      const val = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? r.value : null;
      const auditData = val(results[1]);

      control = val(results[0]);
      audit = auditData?.events || [];
      health = val(results[2]);
      summary = val(results[3]);
    } catch (err: any) {
      error = err.message || 'Failed to load storage';
    } finally {
      loading = false;
    }
  }

  let local = $derived(control?.local || {});
  let dbCounts = $derived(summary?.db || {});
  let fileCounts = $derived(summary?.file || {});
  let events = $derived(audit?.slice(0, 10) || []);

  const storageTable = $derived([
    { source: 'llm_metrics (DB)', count: dbCounts.llmMetrics != null ? dbCounts.llmMetrics : '—' },
    { source: 'workspace_sessions (DB)', count: dbCounts.sessions != null ? dbCounts.sessions : '—' },
    { source: 'risk_heuristic_logs (DB)', count: dbCounts.riskLogs != null ? dbCounts.riskLogs : '—' },
    { source: 'feedback (DB)', count: dbCounts.feedback != null ? dbCounts.feedback : '—' },
    { source: 'alerts (DB)', count: dbCounts.alerts != null ? dbCounts.alerts : '—' },
    { source: `projects/${get(activeProject)}/runtime/audit/ledger.jsonl (canonical file)`, count: fileCounts.auditEvents != null ? fileCounts.auditEvents : '—' },
  ]);

  const installTable = $derived([
    { label: 'DB Configured', value: local.databaseConfigured },
    { label: 'Audit Directory', value: local.auditDirectory },
    { label: 'Backup Directory', value: local.backupDirectory },
    { label: 'n8n Workflow Directory', value: local.n8nWorkflowDirectory },
    { label: 'Backup Count', value: control?.backup?.count ?? 0 },
    { label: 'Safe Mode', value: control?.safe },
  ]);

  $effect(() => {
    loadStorage();
  });
</script>

<div class="space-y-6">
  {#if loading}
    <div class="skeleton h-8 w-full mb-4"></div>
    <div class="skeleton h-64 w-full"></div>
  {:else if error}
    <div class="alert alert-error">
      <span>Error: {error}</span>
    </div>
  {:else}
    <div class="stats shadow stats-vertical lg:stats-horizontal w-full mb-6">
      <KpiCard label="Audit Events" value={fileCounts.auditEvents != null ? fileCounts.auditEvents : '—'} color="#8b5cf6" />
      <KpiCard label="LLM Metrics" value={dbCounts.llmMetrics != null ? dbCounts.llmMetrics : '—'} color="#3b82f6" />
      <KpiCard label="Sessions" value={dbCounts.sessions != null ? dbCounts.sessions : '—'} color="#3b82f6" />
      <KpiCard label="Risk Logs" value={dbCounts.riskLogs != null ? dbCounts.riskLogs : '—'} color="#f59e0b" />
      <KpiCard label="Alerts" value={dbCounts.alerts != null ? dbCounts.alerts : '—'} color="#f59e0b" />
      <KpiCard label="Feedback" value={dbCounts.feedback != null ? dbCounts.feedback : '—'} color="#22c55e" />
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Project Runtime Storage — {get(activeProject)}</h2>
        <p class="text-sm opacity-70 mb-4">Canonical project-scoped runtime lives under <span class="font-mono">projects/{get(activeProject)}/runtime/*</span>. The root <span class="font-mono">audit/ledger.jsonl</span> is only a generated compatibility aggregate.</p>
        <div class="overflow-x-auto">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>Source</th>
                <th>Count</th>
              </tr>
            </thead>
            <tbody>
              {#each storageTable as row}
                <tr>
                  <td>{row.source}</td>
                  <td><span class="badge badge-primary">{row.count}</span></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Hermes Install (global, not per-project)</h2>
        <div class="overflow-x-auto">
          <table class="table table-sm">
            <tbody>
              {#each installTable as row}
                <tr>
                  <td class="font-semibold">{row.label}</td>
                  <td>
                    {#if typeof row.value === 'boolean'}
                      <span class="badge {row.value ? 'badge-success' : 'badge-error'}">
                        {row.value ? 'YES' : 'NO'}
                      </span>
                    {:else}
                      {row.value}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="text-xs opacity-50 mt-2">These flags describe the Hermes install itself. They do not change per project.</p>
      </div>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="card-title text-base">Database Tables (PostgreSQL)</h3>
          <ul class="list-disc list-inside text-sm space-y-1 mt-2">
            <li><b>projects</b> — slug, name, topics, metadata</li>
            <li><b>workspace_sessions</b> — session_token, project_id, repo_root, branch, event_source, expires_at</li>
            <li><b>llm_metrics</b> — role, model, latency, input_tokens, output_length, status</li>
            <li><b>audit_events</b> — source, event_type, severity, summary, project_slug</li>
            <li><b>risk_logs</b> — project_slug, risk_level, policy_gate, matched_domain, reason</li>
            <li><b>feedback</b> — session_id, question, answer, rating, feedback_type, project_slug</li>
            <li><b>knowledge</b> — question, answer, domain, confidence, trust_label, sources</li>
            <li><b>alerts</b> — severity, status, source, event_type, summary</li>
          </ul>
        </div>
      </div>
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="card-title text-base">File Storage (Local)</h3>
          <ul class="list-disc list-inside text-sm space-y-1 mt-2">
            <li><b>projects/&lt;slug&gt;/runtime/audit/ledger.jsonl</b> — canonical project audit ledger</li>
            <li><b>projects/&lt;slug&gt;/runtime/evidence/*</b> — project tool/composer evidence</li>
            <li><b>projects/&lt;slug&gt;/runtime/registry/*</b> — project runtime indexes</li>
            <li><b>audit/ledger.jsonl</b> — generated compatibility aggregate</li>
            <li><b>Hermes/*</b> — legacy/generated compatibility area until backup-gated cleanup</li>
          </ul>
        </div>
      </div>
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Kapan Data Baru Masuk Hermes v2</h2>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
          <div>
            <h4 class="font-semibold text-sm mb-1">4 Pintu Data:</h4>
            <ul class="list-disc list-inside text-sm space-y-1">
              <li><b>Chat</b> — pertanyaan dijawab, jawaban yang lolos critic masuk knowledge low-trust</li>
              <li><b>Audit event</b> — n8n/control-room kirim event, learning loop simpan feedback</li>
              <li><b>Import/Graphify</b> — project scan, graph, metadata masuk</li>
              <li><b>Promotion</b> — PM/code evidence menaikkan data jadi canonical/code</li>
            </ul>
          </div>
          <div>
            <h4 class="font-semibold text-sm mb-1">Trust Quick:</h4>
            <ul class="list-disc list-inside text-sm space-y-1">
              <li><b>llm_general</b> = history belajar, bukan kebenaran final</li>
              <li><b>metadata_index</b> = pointer/peta evidence</li>
              <li><b>curated/usable</b> = cukup kuat, tapi belum final</li>
              <li><b>canonical/code</b> = source of truth setelah PM approval</li>
            </ul>
          </div>
        </div>
      </div>
    </div>

    {#if events.length > 0}
      <div class="card bg-base-100 shadow mb-6">
        <div class="card-body">
          <h2 class="card-title">Recent Audit Events (10 terakhir)</h2>
          <div class="overflow-x-auto">
            <table class="table table-sm">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Source</th>
                  <th>Type</th>
                  <th>Severity</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {#each events as e}
                  <tr>
                    <td class="text-xs">{e.ts}</td>
                    <td>{e.source}</td>
                    <td>{e.eventType}</td>
                    <td>
                      <span class="badge {e.severity === 'error' ? 'badge-error' : e.severity === 'warn' ? 'badge-warning' : 'badge-success'}">
                        {e.severity}
                      </span>
                    </td>
                    <td class="text-xs truncate max-w-xs">{e.summary}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    {/if}

    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title">Storage Status</h2>
        <div class="space-y-2">
          <p><b>Database URL:</b>
            <span class="badge {local.databaseConfigured ? 'badge-success' : 'badge-error'}">
              {local.databaseConfigured ? 'Configured' : 'Not configured'}
            </span>
          </p>
          <p><b>Audit Directory:</b>
            <span class="badge {local.auditDirectory ? 'badge-success' : 'badge-error'}">
              {local.auditDirectory ? 'Exists' : 'Missing'}
            </span>
          </p>
          <p><b>Backup Directory:</b>
            <span class="badge {local.backupDirectory ? 'badge-success' : 'badge-error'}">
              {local.backupDirectory ? 'Exists' : 'Missing'}
            </span>
          </p>
          <p><b>Backups:</b>
            {#if control?.backup?.count}
              <span class="badge badge-success">{control.backup.count} file(s)</span>
            {:else}
              <span class="badge badge-warning">No backups</span>
            {/if}
          </p>
        </div>
      </div>
    </div>
  {/if}
</div>
