<script lang="ts">
  import { get } from 'svelte/store';
  import { activeProject } from '$lib/stores';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import KpiCard from '../shared/KpiCard.svelte';
  import MermaidDiagram from '../shared/MermaidDiagram.svelte';

  interface Session {
    sessionToken: string;
    activeProject: string;
    eventSource: string;
    expiresAt: string;
  }

  let health = $state<any>(null);
  let llm = $state<any>(null);
  let sessions = $state<Session[]>([]);
  let metrics = $state<any>(null);
  let learning = $state<any>(null);
  let analytics = $state<any>(null);
  let loading = $state(true);
  let error = $state<string>('');

  async function loadBridge() {
    loading = true;
    error = '';
    try {
      const slug = get(activeProject);
      const results = await Promise.allSettled([
        fetchWithAuth('/api/health'),
        fetchWithAuth(withProjectSlug('/api/llm-metrics')),
        fetchWithAuth(withProjectSlug('/api/sessions')),
        fetchWithAuth(`/api/metrics/tokens?projectSlug=${encodeURIComponent(slug)}&days=1`),
        fetchWithAuth(withProjectSlug('/api/audit/events?limit=20')),
        fetchWithAuth(`/api/control-room/learning-loop?projectSlug=${encodeURIComponent(slug)}`),
        fetchWithAuth(withProjectSlug('/api/analytics')),
      ]);

      const val = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? r.value : null;
      const sessData = val(results[2]);

      health = val(results[0]);
      llm = val(results[1]);
      sessions = sessData?.sessions || [];
      metrics = val(results[3]);
      learning = val(results[5]);
      analytics = val(results[6]);
    } catch (err: any) {
      error = err.message || 'Failed to load bridge';
    } finally {
      loading = false;
    }
  }

  let composerLive = $derived(health?.status === 'ok' && health?.llm === true);
  let runtimeUsed = $derived((llm?.total || 0) > 0 || (metrics?.summary?.totalCalls || 0) > 0);
  let knowledge24h = $derived(learning?.knowledgeInsertedLast24h ?? 0);
  let feedback24h = $derived(learning?.feedbackInsertedLast24h ?? 0);
  let learningLive = $derived(learning?.status === 'synced');

  let trustRows = $derived(analytics?.analytics?.trustLabelMix || []);
  let canonicalCount = $derived(
    trustRows.reduce((sum: number, row: any) => {
      const label = String(row.trustLabel || '').toLowerCase();
      return sum + ((label === 'canonical' || label === 'code') ? Number(row.count || 0) : 0);
    }, 0)
  );
  let sourceTruthReady = $derived(canonicalCount > 0);

  const verdicts = $derived([
    { label: 'Apakah Hermes v2 jalan?', value: composerLive ? 'YA' : 'TIDAK / belum kebaca', ok: composerLive, warn: false, note: composerLive ? 'Endpoint /api/health OK dan LLM aktif.' : 'Cek server :8731, token, atau HERMES_DATABASE_URL.' },
    { label: 'Apakah flow composer terpakai?', value: runtimeUsed ? 'YA, ada call' : 'BELUM ADA BUKTI LIVE', ok: runtimeUsed, warn: !runtimeUsed, note: runtimeUsed ? 'Ada LLM/token metrics dari Hermes v2.' : 'Belum ada call tercatat sejak server hidup atau metrics kosong.' },
    { label: 'Apakah data baru masuk memory?', value: (knowledge24h || feedback24h) ? 'YA' : 'BELUM 24 JAM INI', ok: Boolean(knowledge24h || feedback24h), warn: !(knowledge24h || feedback24h), note: `Knowledge=${knowledge24h}, feedback=${feedback24h} dalam 24 jam.` },
    { label: 'Apakah jadi source of truth?', value: sourceTruthReady ? `ADA ${canonicalCount} ROW` : 'BELUM OTOMATIS', ok: sourceTruthReady, warn: !sourceTruthReady, note: sourceTruthReady ? 'Sudah ada canonical/code di analytics.' : 'Perlu promotion gate: PM approval untuk canonical, repo/test evidence untuk code.' },
  ]);

  const bridgeChart = `flowchart LR
    U["User / PM"] --> N["Nous Gateway"]
    U --> D["Dashboard Chat"]
    U --> A["n8n / OpenAI Client"]
    N -->|MCP tools if needed| M["Hermes MCP"]
    N -->|flexible direct LLM path| R["9router / Planner"]
    D -->|/v1/chat/completions| H["Hermes v2 Composer"]
    A -->|/v1 or /api/audit/events| H
    M --> E["Evidence Search"]
    H --> E
    E --> C["Context Pack: repo + docs + memory + graph"]
    C --> L["Internal LLM"]
    L --> G["Critic + Guard"]
    G --> O["Answer"]
    G -->|if safe| K["assistant_knowledge low-trust"]
    A -->|audit event| F["assistant_feedback"]
    F --> P["Learning Loop"]
    P -->|safe only| K
    K -->|later retrieval| C
    PM["PM Approval / Code Evidence"] --> X["Promotion Gate"]
    X --> S["canonical / code source of truth"]
    S --> C

    classDef live fill:#0f2d1b,stroke:#22c55e,color:#e4ecf7
    classDef warn fill:#33250b,stroke:#f59e0b,color:#e4ecf7
    classDef todo fill:#20183a,stroke:#818cf8,color:#e4ecf7
    class H,E,C,L,G,O,K,F,P live
    class R,N,M warn
    class X,S,PM todo`;

  $effect(() => {
    loadBridge();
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
      <KpiCard label="Composer Server" value={composerLive ? 'JALAN' : 'CEK'} color={composerLive ? '#22c55e' : '#ef4444'} />
      <KpiCard label="Composer Calls" value={llm?.total || 0} color={runtimeUsed ? '#22c55e' : '#f59e0b'} />
      <KpiCard label="Learning Loop" value={(learning?.status || 'unknown').toUpperCase()} color={learningLive ? '#22c55e' : '#f59e0b'} />
      <KpiCard label="Knowledge 24h" value={knowledge24h} color={knowledge24h ? '#22c55e' : '#6b7280'} />
      <KpiCard label="Feedback 24h" value={feedback24h} color={feedback24h ? '#22c55e' : '#6b7280'} />
      <KpiCard label="Canonical/Code" value={canonicalCount} color={sourceTruthReady ? '#22c55e' : '#8b5cf6'} />
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <h2 class="card-title">Verdict Live</h2>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          {#each verdicts as v}
            <div class="border rounded-lg p-4 {v.ok ? 'border-success bg-success/5' : v.warn ? 'border-warning bg-warning/5' : 'border-error bg-error/5'}">
              <div class="font-bold text-sm">{v.label}</div>
              <div class="text-lg font-bold mt-1">{v.value}</div>
              <p class="text-xs opacity-70 mt-2">{v.note}</p>
            </div>
          {/each}
        </div>
      </div>
    </div>

    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <div class="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 mb-2">
          <div>
            <h2 class="card-title">Flow Nous &hArr; Hermes v2</h2>
            <p class="text-xs opacity-70 mt-1">Diagram = arsitektur target. Verdict di atas = bukti live dari endpoint.</p>
          </div>
          <div class="flex flex-wrap gap-2 text-xs">
            <span class="badge badge-success badge-sm">LIVE runtime</span>
            <span class="badge badge-warning badge-sm">WARN / external</span>
            <span class="badge badge-accent badge-sm">TODO source-of-truth</span>
          </div>
        </div>

        <MermaidDiagram chart={bridgeChart} title="Flow Nous Hermes v2" class="min-h-[540px]" />
      </div>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="card-title text-base">Kapan Hermes dapat data?</h3>
          <ul class="list-disc list-inside text-sm space-y-1 mt-2">
            <li><b>Saat menjawab via composer</b>: search repo/docs/memory dipakai real-time</li>
            <li><b>Saat jawaban lolos critic</b>: masuk assistant_knowledge low-trust</li>
            <li><b>Saat n8n/audit event masuk</b>: feedback + metadata disimpan learning loop</li>
            <li><b>Saat import/Graphify</b>: project map/evidence pointer diperbarui</li>
          </ul>
        </div>
      </div>
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="card-title text-base">Kapan perlu inject lagi?</h3>
          <ul class="list-disc list-inside text-sm space-y-1 mt-2">
            <li>Kalau file baru belum pernah ditanya/search/import</li>
            <li>Kalau evidence cuma ada di disk tapi belum masuk Graphify/metadata</li>
            <li>Kalau jawaban masih llm_general/metadata_index dan perlu jadi pegangan</li>
            <li>Kalau mau jadi final: promote ke canonical/code</li>
          </ul>
        </div>
      </div>
    </div>

    {#if sessions.length > 0}
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h2 class="card-title">Session Aktif</h2>
          <div class="overflow-x-auto">
            <table class="table table-sm">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Project</th>
                  <th>Source</th>
                  <th>Expires</th>
                </tr>
              </thead>
              <tbody>
                {#each sessions.slice(0, 8) as s}
                  <tr>
                    <td><code class="badge badge-ghost text-xs">{s.sessionToken.slice(0, 16)}...</code></td>
                    <td>{s.activeProject}</td>
                    <td>{s.eventSource}</td>
                    <td class="text-xs">{s.expiresAt}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    {/if}
  {/if}
</div>
