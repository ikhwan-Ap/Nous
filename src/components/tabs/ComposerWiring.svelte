<script lang="ts">
  import { createQuery, createMutation } from '@tanstack/svelte-query';
  import { queryClient } from '$lib/queryClient';
  import { toastMessage } from '$lib/stores';
  import { fetchWithAuth } from '$lib/api';
  import type {
    ExternalWorkerStatus,
    ExternalWorkerPreviewResponse,
    ExternalWorkerRoleRouting,
    ModelDiscoveryResponse,
    ModelAvailability,
    WiringUpdateResponse,
    NineRouterModelsResponse,
  } from '$lib/types';

  const AVAILABILITY_COLORS: Record<ModelAvailability, string> = {
    available: 'badge-success',
    missing: 'badge-error',
    alias_or_combo: 'badge-info',
    unknown: 'badge-warning',
  };
  const AVAILABILITY_LABELS: Record<ModelAvailability, string> = {
    available: 'Live',
    missing: 'Missing',
    alias_or_combo: 'Alias',
    unknown: 'Unknown',
  };

  const ROLE_ICONS: Record<string, string> = {
    architect: 'AR', planner: 'PL', executor: 'EX', reviewer: 'RV',
    audit: 'AU', qa: 'QA', composer: 'CP', general: 'GN',
  };
  const ROLE_COLORS: Record<string, string> = {
    architect: 'border-primary/40 bg-primary/5',
    planner: 'border-info/40 bg-info/5',
    executor: 'border-success/40 bg-success/5',
    reviewer: 'border-warning/40 bg-warning/5',
    audit: 'border-error/40 bg-error/5',
    qa: 'border-accent/40 bg-accent/5',
    composer: 'border-secondary/40 bg-secondary/5',
    general: 'border-base-300',
  };
  const ROLE_DESC: Record<string, string> = {
    architect: 'Structural decisions, system design, escalation target',
    planner: 'Phase plans, task breakdown, evidence drafts',
    executor: 'Scoped code changes, advisory handoff',
    reviewer: 'Quality review, risk assessment, conflict detection',
    audit: 'Compliance/risk, RBAC boundary, reconciliation',
    qa: 'Test coverage, regression risk, quality gate',
    composer: 'Multi-role orchestration, judge pool',
    general: 'Light tasks, quick answers, RAG fallback',
  };
  const EDITABLE_ROLES = ['architect', 'planner', 'executor', 'reviewer', 'audit', 'qa', 'composer', 'general'];

  function openCodeModel(role: string, model: string): string {
    if (model.startsWith('9router/') || model.includes('/')) return model;
    return `9router/${model}`;
  }

  interface ManualWiring {
    id: string;
    role: string;
    tool: 'opencode' | 'claude-code';
    model: string;
    batches: number;
    note: string;
  }

  let previewRole = $state('planner');
  let previewTools = $state<Array<'opencode' | 'claude-code'>>(['opencode', 'claude-code']);
  let previewBatches = $state(3);
  let previewTask = $state('');
  let previewData = $state<ExternalWorkerPreviewResponse | null>(null);
  let manualWirings = $state<ManualWiring[]>([]);
  let manualRole = $state('executor');
  let manualTool = $state<'opencode' | 'claude-code'>('opencode');
  let manualModel = $state('');
  let manualBatches = $state(1);
  let manualNote = $state('');

  let expandedRoles = $state<Record<string, boolean>>({});
  let editingModel: Record<string, string> = $state({});
  let editingPool: Record<string, string[]> = $state({});
  let poolAddInput: Record<string, string> = $state({});
  let savingRoles = $state<Record<string, boolean>>({});

  let previewOpen = $state(false);
  let manualOpen = $state(false);

  const statusQuery = createQuery<ExternalWorkerStatus>({
    queryKey: ['external-workers', 'status'],
    queryFn: () => fetchWithAuth<ExternalWorkerStatus>('/api/external-workers/status'),
    refetchInterval: 30000,
  });

  const modelsQuery = createQuery<NineRouterModelsResponse>({
    queryKey: ['9router', 'models'],
    queryFn: () => fetchWithAuth<NineRouterModelsResponse>('/api/9router/models'),
    refetchInterval: 60000,
  });

  const discoveryQuery = createQuery<ModelDiscoveryResponse>({
    queryKey: ['external-workers', 'models', 'all'],
    queryFn: () => fetchWithAuth<ModelDiscoveryResponse>('/api/external-workers/models?role=executor&roles=all'),
    refetchInterval: 60000,
  });

  const wiringUpdateMutation = createMutation({
    mutationFn: (body: { role: string; primaryModel?: string; parallelModels?: string[] }) =>
      fetchWithAuth<WiringUpdateResponse>('/api/external-workers/wiring-update', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: async (data) => {
      savingRoles[data.role] = false;
      await queryClient.invalidateQueries({ queryKey: ['external-workers', 'status'] });
      await queryClient.invalidateQueries({ queryKey: ['external-workers', 'models'] });
      toastMessage.set(`Saved: ${data.role} → ${data.primaryModel || '(cleared)'}`);
    },
    onError: (err: any) => {
      toastMessage.set(`Save failed: ${err.message}`);
    },
  });

  function availabilityFor(model: string, role: string): ModelAvailability | null {
    const data = $discoveryQuery.data;
    if (!data?.snapshots) return null;
    const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [data.snapshots];
    const snap = snapshots.find((s: any) => s.role === role);
    if (!snap) return null;
    const entry = snap.lineup.find((l: any) => l.model === model);
    return entry?.availability ?? null;
  }

  const previewMutation = createMutation({
    mutationFn: (body: { role: string; task?: string; tools?: Array<'opencode' | 'claude-code'>; maxBatches: number }) =>
      fetchWithAuth<ExternalWorkerPreviewResponse>('/api/external-workers/preview', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      previewData = data;
      toastMessage.set(`Preview: ${data.batches.length} batch(es) planned`);
    },
    onError: (err: any) => toastMessage.set(`Preview failed: ${err.message}`),
  });

  function runPreview() {
    $previewMutation.mutate({
      role: previewRole,
      task: previewTask.trim() || undefined,
      tools: previewTools,
      maxBatches: previewBatches,
    });
  }

  function clearPreview() {
    previewData = null;
  }

  function addManual() {
    if (!manualModel.trim()) {
      toastMessage.set('Model ID required');
      return;
    }
    manualWirings = [
      ...manualWirings,
      {
        id: `manual-${Date.now()}`,
        role: manualRole,
        tool: manualTool,
        model: manualModel.trim(),
        batches: manualBatches,
        note: manualNote.trim(),
      },
    ];
    manualModel = '';
    manualNote = '';
  }

  function removeManual(id: string) {
    manualWirings = manualWirings.filter((w) => w.id !== id);
  }

  function toggleTool(tool: 'opencode' | 'claude-code') {
    if (previewTools.includes(tool)) {
      if (previewTools.length > 1) previewTools = previewTools.filter((t) => t !== tool);
    } else {
      previewTools = [...previewTools, tool];
    }
  }

  function getEditModel(role: string, fallback: string | null): string {
    return editingModel[role] ?? fallback ?? '';
  }

  function getEditPool(role: string, fallback: string[]): string[] {
    return editingPool[role] ?? fallback;
  }

  function toggleRoleExpanded(role: string) {
    expandedRoles = { ...expandedRoles, [role]: !expandedRoles[role] };
  }

  function saveWiring(role: string) {
    savingRoles[role] = true;
    $wiringUpdateMutation.mutate({
      role,
      primaryModel: editingModel[role] || undefined,
      parallelModels: editingPool[role] || [],
    });
  }

  function addModelToPool(role: string) {
    const model = (poolAddInput[role] || '').trim();
    if (!model) return;
    if (editingPool[role]?.includes(model)) {
      toastMessage.set('Model already in pool');
      return;
    }
    editingPool[role] = [...(editingPool[role] || []), model];
    poolAddInput[role] = '';
  }

  function removeModelFromPool(role: string, model: string) {
    editingPool[role] = (editingPool[role] || []).filter((m) => m !== model);
  }

  function hasChanges(role: string, currentModel: string | null, currentPool: string[]): boolean {
    const editModel = editingModel[role] || '';
    const currentM = currentModel || '';
    if (editModel !== currentM) return true;
    const editPool = editingPool[role] || [];
    if (editPool.length !== currentPool.length) return true;
    return editPool.some((m, i) => m !== currentPool[i]);
  }

  let roleRouting = $derived(($statusQuery?.data?.roleRouting ?? []) as ExternalWorkerRoleRouting[]);
  let concurrency = $derived($statusQuery?.data?.concurrency);
  let parallelConfig = $derived($statusQuery?.data?.parallel);
  let allModels = $derived(($modelsQuery?.data?.models || []).map((m: any) => m.id).sort());

  $effect(() => {
    let modelChanged = false;
    let poolChanged = false;
    const newEditingModel = { ...editingModel };
    const newEditingPool = { ...editingPool };
    for (const r of roleRouting) {
      if (!(r.role in newEditingModel)) {
        newEditingModel[r.role] = r.model || '';
        modelChanged = true;
      }
      if (!(r.role in newEditingPool) || ((newEditingPool[r.role] || []).length === 0 && (r.parallelModels || []).length > 0)) {
        newEditingPool[r.role] = [...r.parallelModels];
        poolChanged = true;
      }
    }
    if (modelChanged) editingModel = newEditingModel;
    if (poolChanged) editingPool = newEditingPool;
  });
</script>

<div class="card bg-white shadow-md">
  <div class="card-body p-5 gap-5">
    <div class="flex items-start justify-between gap-3 flex-wrap">
      <div class="min-w-0 flex-1">
        <h2 class="card-title text-base gap-2">
          <span class="text-lg truncate">Composer & Parallel Wiring</span>
        </h2>
        <p class="text-xs text-gray-500 mt-0.5">
          Edit role-model mapping and parallel pools from
          <code class="bg-gray-100 px-1.5 py-0.5 rounded text-[10px]">config/hermes-llm.json</code>
        </p>
      </div>
      {#if $statusQuery.data}
        <div class="flex items-center gap-2 shrink-0">
          <span class="badge badge-sm {$statusQuery.data.configFound ? 'badge-success' : 'badge-error'}">
            {$statusQuery.data.configFound ? 'Config OK' : 'Missing'}
          </span>
          {#if $statusQuery.data.generatedAt}
            <span class="text-[10px] text-gray-400">
              {new Date($statusQuery.data.generatedAt).toLocaleTimeString()}
            </span>
          {/if}
        </div>
      {/if}
    </div>

    {#if $statusQuery.isLoading}
      <div class="skeleton h-40 w-full"></div>
    {:else if $statusQuery.error}
      <div class="alert alert-error text-sm">
        {$statusQuery.error.message}
      </div>
    {:else}
      <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Max Batches</div>
          <div class="text-xl font-bold mt-0.5">{concurrency?.maxActiveBatches ?? parallelConfig?.maxActiveBatches ?? '—'}</div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Active</div>
          <div class="text-xl font-bold mt-0.5">{concurrency?.activeBatches ?? '—'}</div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Queue</div>
          <div class="text-xl font-bold mt-0.5">{concurrency?.queueDepth ?? '—'}</div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Judge Slots</div>
          <div class="text-xl font-bold mt-0.5">{$statusQuery.data?.judgeSemaphore ?? parallelConfig?.judgeSemaphore ?? '—'}</div>
        </div>
      </div>

      {#if roleRouting.length > 0}
        <div class="divider text-xs text-gray-400 my-2">Role Wiring</div>
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {#each roleRouting as routing}
            {#if EDITABLE_ROLES.includes(routing.role)}
              {@const isExpanded = expandedRoles[routing.role] || false}
              {@const currentModel = editingModel[routing.role] ?? routing.model ?? ''}
              {@const editPool = getEditPool(routing.role, routing.parallelModels)}
              <div class="rounded-lg border p-3.5 {ROLE_COLORS[routing.role] || 'border-base-300'} transition-all">
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="badge badge-sm font-bold">{ROLE_ICONS[routing.role] || 'GN'}</span>
                    <span class="font-semibold text-sm capitalize">{routing.role}</span>
                    <span class="badge badge-xs badge-ghost">{routing.batches.length}b</span>
                  </div>
                  <button
                    class="btn btn-ghost btn-xs btn-circle"
                    onclick={() => toggleRoleExpanded(routing.role)}
                    aria-label="Toggle details"
                  >
                    {isExpanded ? '−' : '+'}
                  </button>
                </div>

                {#if routing.model}
                  <div class="text-[10px] font-mono text-primary truncate mb-1" title={routing.model}>
                    ▸ {routing.model}
                  </div>
                {/if}

                <p class="text-[10px] text-gray-500 mb-3 leading-snug">{ROLE_DESC[routing.role] || ''}</p>

                <div class="space-y-2.5">
                  <div>
                    <label class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1" for={`composer-primary-${routing.role}`}>Primary Model</label>
                    <select
                      id={`composer-primary-${routing.role}`}
                      class="select select-bordered select-xs w-full font-mono"
                      value={currentModel}
                      onchange={(e) => { editingModel[routing.role] = (e.target as HTMLSelectElement).value; editingModel = {...editingModel}; }}
                    >
                      <option value="">(none)</option>
                      {#if routing.model && !allModels.includes(routing.model)}
                        <option value={routing.model}>{routing.model} (config)</option>
                      {/if}
                      {#each allModels as model}
                        <option value={model} selected={model === currentModel}>{model}</option>
                      {/each}
                    </select>
                  </div>

                  <!-- Parallel Pool (always visible) -->
                  <div>
                    <div class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">
                      Parallel Pool ({(editingPool[routing.role] || []).length} models)
                    </div>
                    <div class="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      {#each (editingPool[routing.role] || []) as model}
                        {@const avail = availabilityFor(model, routing.role)}
                        {@const isCurrent = model === routing.model}
                        <span class="badge badge-xs gap-1 font-mono {isCurrent ? 'badge-primary' : avail ? AVAILABILITY_COLORS[avail] : 'badge-outline'}">
                          {model}
                          {#if isExpanded}
                            <button
                              class="btn btn-ghost btn-xs btn-circle p-0 ml-0.5"
                              onclick={() => removeModelFromPool(routing.role, model)}
                              aria-label="Remove {model}"
                            >
                              ×
                            </button>
                          {/if}
                        </span>
                      {/each}
                    </div>
                  </div>

                  {#if isExpanded}
                    <!-- Add to pool (edit mode only) -->
                    <div class="flex gap-1">
                      <select
                        class="select select-bordered select-xs flex-1 font-mono"
                        onchange={(e) => {
                          const val = (e.target as HTMLSelectElement).value;
                          if (val && !(editingPool[routing.role] || []).includes(val)) {
                            editingPool[routing.role] = [...(editingPool[routing.role] || []), val];
                          }
                          (e.target as HTMLSelectElement).value = '';
                        }}
                      >
                        <option value="">+ Add from 9router…</option>
                        {#each allModels.filter(m => !(editingPool[routing.role] || []).includes(m)) as model}
                          <option value={model}>{model}</option>
                        {/each}
                      </select>
                    </div>
                  {/if}
                </div>

                <div class="mt-3 flex items-center gap-2">
                  <button
                    class="btn btn-primary btn-xs flex-1"
                    onclick={() => saveWiring(routing.role)}
                    disabled={savingRoles[routing.role] || !hasChanges(routing.role, routing.model, routing.parallelModels)}
                  >
                    {savingRoles[routing.role] ? 'Saving…' : 'Save'}
                  </button>
                  {#if !isExpanded}
                    <span class="text-[10px] text-gray-400">
                      {(editingPool[routing.role] || []).length} in pool
                    </span>
                  {/if}
                </div>
              </div>
            {/if}
          {/each}
        </div>
      {/if}

      <div class="divider text-xs text-gray-400 my-3"></div>

      <details bind:open={previewOpen} class="collapse collapse-arrow bg-gray-50">
        <summary class="collapse-title text-sm font-semibold py-3">Preview Batch Plan</summary>
        <div class="collapse-content space-y-3">
          <div class="grid grid-cols-2 md:grid-cols-12 gap-2">
            <div class="md:col-span-3">
              <label for="composer-preview-role" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Role</label>
              <select id="composer-preview-role" bind:value={previewRole} class="select select-bordered select-sm w-full">
                {#each EDITABLE_ROLES as r}
                  <option value={r}>{r}</option>
                {/each}
              </select>
            </div>
            <div class="md:col-span-2">
              <label for="composer-preview-batches" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Max Batches</label>
              <input id="composer-preview-batches" type="number" bind:value={previewBatches} min="1" max="10" class="input input-bordered input-sm w-full" />
            </div>
            <div class="md:col-span-4">
              <div class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Tools</div>
              <div class="flex gap-3 pt-0.5">
                <label class="cursor-pointer flex items-center gap-1.5 text-xs">
                  <input type="checkbox" class="checkbox checkbox-sm" checked={previewTools.includes('opencode')} onchange={() => toggleTool('opencode')} />
                  opencode
                </label>
                <label class="cursor-pointer flex items-center gap-1.5 text-xs">
                  <input type="checkbox" class="checkbox checkbox-sm" checked={previewTools.includes('claude-code')} onchange={() => toggleTool('claude-code')} />
                  claude-code
                </label>
              </div>
            </div>
            <div class="md:col-span-3 flex items-end">
              <button class="btn btn-primary btn-sm w-full" onclick={runPreview} disabled={$previewMutation.isPending}>
                {$previewMutation.isPending ? 'Planning…' : 'Preview'}
              </button>
            </div>
          </div>
          <textarea
            bind:value={previewTask}
            class="textarea textarea-bordered textarea-sm w-full text-xs font-mono"
            rows="2"
            placeholder="Optional task description (improves lane inference)"
          ></textarea>
          {#if previewData}
            <div class="bg-white rounded-lg p-3 border border-gray-200">
              <div class="flex justify-between items-center mb-2">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-sm">Planned: {previewData.batches.length} batch(es)</span>
                  {#if previewData.inferredLane}
                    <span class="badge badge-sm badge-info">Lane: {previewData.inferredLane}</span>
                  {/if}
                  {#if previewData.inferredCraftRole}
                    <span class="badge badge-sm badge-accent">Craft: {previewData.inferredCraftRole}</span>
                  {/if}
                </div>
                <button class="btn btn-xs btn-ghost" onclick={clearPreview}>Clear</button>
              </div>
              <div class="overflow-x-auto">
                <table class="table table-sm w-full">
                  <thead>
                    <tr><th>#</th><th>Role</th><th>Tool</th><th>Model</th><th>Source</th></tr>
                  </thead>
                  <tbody>
                    {#each previewData.batches as batch, i}
                      <tr>
                        <td class="font-mono text-xs">{batch.batchIndex ?? i + 1}</td>
                        <td><span class="badge badge-sm badge-outline capitalize">{batch.role}</span></td>
                        <td><span class="badge badge-sm {batch.tool === 'opencode' ? 'badge-primary' : 'badge-secondary'}">{batch.tool || 'opencode'}</span></td>
                        <td class="font-mono text-xs truncate max-w-[200px]" title={batch.model || ''}>{batch.model || '—'}</td>
                        <td><span class="badge badge-xs {batch.source === 'primary' ? 'badge-success' : 'badge-ghost'}">{batch.source || 'primary'}</span></td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </div>
          {/if}
        </div>
      </details>

      <details bind:open={manualOpen} class="collapse collapse-arrow bg-gray-50">
        <summary class="collapse-title text-sm font-semibold py-3">Manual Wiring (in-memory)</summary>
        <div class="collapse-content space-y-3">
          <p class="text-xs text-gray-500">Add custom role/tool/model wiring. Not saved to config.</p>
          <div class="grid grid-cols-2 md:grid-cols-12 gap-2">
            <div class="md:col-span-2">
              <label for="composer-manual-role" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Role</label>
              <select id="composer-manual-role" bind:value={manualRole} class="select select-bordered select-xs w-full">
                {#each EDITABLE_ROLES as r}
                  <option value={r}>{r}</option>
                {/each}
              </select>
            </div>
            <div class="md:col-span-2">
              <label for="composer-manual-tool" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Tool</label>
              <select id="composer-manual-tool" bind:value={manualTool} class="select select-bordered select-xs w-full">
                <option value="opencode">opencode</option>
                <option value="claude-code">claude-code</option>
              </select>
            </div>
            <div class="md:col-span-3">
              <label for="composer-manual-model" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Model</label>
              <input id="composer-manual-model" type="text" bind:value={manualModel} placeholder="cx/gpt-5.5" class="input input-bordered input-xs w-full font-mono" />
            </div>
            <div class="md:col-span-1">
              <label for="composer-manual-batches" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Batches</label>
              <input id="composer-manual-batches" type="number" bind:value={manualBatches} min="1" max="10" class="input input-bordered input-xs w-full" />
            </div>
            <div class="md:col-span-3">
              <label for="composer-manual-note" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Note</label>
              <input id="composer-manual-note" type="text" bind:value={manualNote} placeholder="Description" class="input input-bordered input-xs w-full" />
            </div>
            <div class="md:col-span-1 flex items-end">
              <button class="btn btn-secondary btn-xs w-full" onclick={addManual}>Add</button>
            </div>
          </div>
          {#if manualWirings.length > 0}
            <table class="table table-sm w-full">
              <thead><tr><th>Role</th><th>Tool</th><th>Model</th><th>B</th><th>Note</th><th></th></tr></thead>
              <tbody>
                {#each manualWirings as wiring}
                  <tr>
                    <td><span class="badge badge-sm badge-outline capitalize">{wiring.role}</span></td>
                    <td><span class="badge badge-sm {wiring.tool === 'opencode' ? 'badge-primary' : 'badge-secondary'}">{wiring.tool}</span></td>
                    <td class="font-mono text-xs">{wiring.model}</td>
                    <td class="text-center">{wiring.batches}</td>
                    <td class="text-xs text-gray-500">{wiring.note || '—'}</td>
                    <td>
                      <button class="btn btn-xs btn-error btn-outline btn-circle" onclick={() => removeManual(wiring.id)}>×</button>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <p class="text-xs text-gray-400 italic">No manual wiring yet.</p>
          {/if}
        </div>
      </details>
    {/if}
  </div>
</div>
