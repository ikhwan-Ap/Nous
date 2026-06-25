<script lang="ts">
  import { createQuery, createMutation } from '@tanstack/svelte-query';
  import { queryClient } from '$lib/queryClient';
  import { activeTab, toastMessage } from '$lib/stores';
  import { fetchWithAuth } from '$lib/api';
  import type {
    ExternalWorkerStatus,
    NineRouterProvidersResponse,
    NineRouterModelsResponse,
    NineRouterBulkAddResponse,
    NineRouterFetchModelsResponse,
    AdvisorJobsResponse,
  } from '$lib/types';
  import ComposerWiring from './ComposerWiring.svelte';

  let bulkText = $state('');
  let autoFetchModels = $state(true);
  let singleBaseUrl = $state('');
  let singleApiKey = $state('');
  let endpointModels = $state<NineRouterFetchModelsResponse | null>(null);
  let importProviderId = $state('');
  let importPrefix = $state('');
  let importModelsText = $state('');
  let importResult = $state<{ imported: number; skipped: number; totalRequested: number; nodesProcessed?: number } | null>(null);
  let testModel = $state('');
  let testBaseUrl = $state('');
  let testResult = $state<{ ok: boolean; latencyMs: number; error?: string; response?: string } | null>(null);
  let testAllRunning = $state(false);
  let testAllResults = $state<Map<string, { ok: boolean; latencyMs: number; error?: string }>>(new Map());
  let groupTestModel = $state<Record<string, string>>({});
  let advisorHistoryOpen = $state(false);
  const activeAdvisorJobStatuses = new Set(['pending', 'running']);

  function shouldFetchAdvisorJobs() {
    return $activeTab === 'workers' && advisorHistoryOpen;
  }

  const statusQuery = createQuery<ExternalWorkerStatus>({
    queryKey: ['external-workers', 'status'],
    queryFn: () => fetchWithAuth<ExternalWorkerStatus>('/api/external-workers/status')
  });

  const providersQuery = createQuery<NineRouterProvidersResponse>({
    queryKey: ['9router', 'providers'],
    queryFn: () => fetchWithAuth<NineRouterProvidersResponse>('/api/9router/providers')
  });

  const modelsQuery = createQuery<NineRouterModelsResponse>({
    queryKey: ['9router', 'models'],
    queryFn: () => fetchWithAuth<NineRouterModelsResponse>('/api/9router/models'),
  });

  const advisorJobsQuery = createQuery<AdvisorJobsResponse>({
    queryKey: ['advisor', 'jobs'],
    queryFn: () => fetchWithAuth<AdvisorJobsResponse>('/api/advisor/jobs'),
    enabled: shouldFetchAdvisorJobs(),
    refetchInterval: (query) => {
      if (!shouldFetchAdvisorJobs()) return false;
      const jobs = (query.state.data as AdvisorJobsResponse | undefined)?.jobs ?? [];
      return jobs.some((job) => activeAdvisorJobStatuses.has(job.status)) ? 5000 : false;
    },
  });

  function formatJobStatus(status: string) {
    const map: Record<string, string> = {
      pending: 'Pending', running: 'Running', completed: 'Completed',
      failed: 'Failed', cancelled: 'Cancelled',
    };
    return map[status] || status;
  }

  function getStatusBadgeColor(status: string): string {
    const map: Record<string, string> = {
      pending: 'badge-warning', running: 'badge-info', completed: 'badge-success',
      failed: 'badge-error', cancelled: 'badge-ghost',
    };
    return map[status] || 'badge-ghost';
  }

  function formatTime(iso: string | undefined) {
    if (!iso) return '-';
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  const bulkAddMutation = createMutation({
    mutationFn: (body: { entries: Array<{ name: string; baseUrl: string; apiKey: string; defaultModel: string; prefix?: string }>; autoFetchModels: boolean; confirmBulk?: boolean }) =>
      fetchWithAuth<NineRouterBulkAddResponse>('/api/9router/providers/bulk-add', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
      await queryClient.invalidateQueries({ queryKey: ['9router', 'models'] });
      toastMessage.set(`Bulk add done. Added ${data.added}, failed ${data.failed}`);
      if (data.added > 0) bulkText = '';
    },
    onError: (err: any) => { toastMessage.set(`Bulk add failed: ${err.message}`); }
  });

  const toggleMutation = createMutation({
    mutationFn: (body: { id: string; isActive: boolean; scope?: string }) =>
      fetchWithAuth<{ success: boolean; affected?: number }>('/api/9router/providers/toggle', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] }); }
  });

  const deleteMutation = createMutation({
    mutationFn: (body: { id: string }) =>
      fetchWithAuth<{ success: boolean }>('/api/9router/providers/delete', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
      await queryClient.invalidateQueries({ queryKey: ['9router', 'models'] });
    }
  });

  const fetchEndpointModelsMutation = createMutation({
    mutationFn: (body: { baseUrl: string; apiKey: string }) =>
      fetchWithAuth<NineRouterFetchModelsResponse>('/api/9router/providers/fetch-models', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: (data) => {
      endpointModels = data;
      toastMessage.set(`Fetched ${data.total} models from endpoint`);
    },
    onError: (err: any) => { toastMessage.set(`Fetch models failed: ${err.message}`); }
  });

  const importModelsMutation = createMutation({
    mutationFn: (body: { id?: string; baseUrl?: string; models?: string[]; prefix?: string; autoFetch?: boolean; scope?: string }) =>
      fetchWithAuth<{ imported: number; skipped: number; totalRequested: number; nodesProcessed?: number }>('/api/9router/providers/import-models', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async (data) => {
      importResult = data;
      await queryClient.invalidateQueries({ queryKey: ['9router', 'models'] });
      toastMessage.set(`Imported ${data.imported} models, skipped ${data.skipped}${data.nodesProcessed ? ` (${data.nodesProcessed} nodes)` : ''}`);
    },
    onError: (err: any) => { toastMessage.set(`Import models failed: ${err.message}`); }
  });

  function parseBulkInput(text: string) {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split('|').map((p) => p.trim());
        if (parts.length === 1 && parts[0].startsWith('sk-')) {
          return { name: '', baseUrl: '', apiKey: parts[0], defaultModel: '', prefix: '' };
        }
        if (parts.length === 3) {
          return { name: '', baseUrl: parts[0], apiKey: parts[1], defaultModel: parts[2], prefix: '' };
        }
        return {
          name: parts[0] || '', baseUrl: parts[1] || '', apiKey: parts[2] || '',
          defaultModel: parts[3] || '', prefix: parts[4] || ''
        };
      })
      .filter((entry) => entry.apiKey && entry.baseUrl && entry.defaultModel);
  }

  function runBulkAdd() {
    const entries = parseBulkInput(bulkText);
    if (!entries.length) { toastMessage.set('Invalid bulk input'); return; }
    if (entries.length > 100) { toastMessage.set('Max 100 entries per batch'); return; }
    $bulkAddMutation.mutate({ entries, autoFetchModels });
  }

  function toggleProvider(id: string, currentActive: number) {
    $toggleMutation.mutate({ id, isActive: currentActive !== 1, scope: 'key' });
  }

  function toggleGroup(nodeId: string, hasActiveKeys: boolean) {
    $toggleMutation.mutate({ id: nodeId, isActive: !hasActiveKeys, scope: 'group' });
  }

  function deleteProvider(id: string) {
    if (!confirm('Delete provider?')) return;
    $deleteMutation.mutate({ id });
  }

  function fetchEndpointModels() {
    if (!singleBaseUrl || !singleApiKey) { toastMessage.set('baseUrl + apiKey required'); return; }
    $fetchEndpointModelsMutation.mutate({ baseUrl: singleBaseUrl, apiKey: singleApiKey });
  }

  function runImportModels() {
    const models = importModelsText.split(/\r?\n/).map((m) => m.trim()).filter(Boolean);
    if (!importProviderId) { toastMessage.set('Select provider first'); return; }
    if (!models.length) { toastMessage.set('Paste models list first'); return; }
    $importModelsMutation.mutate({ id: importProviderId, models, prefix: importPrefix || undefined });
  }

  function autoImportModels(providerId: string, prefix: string) {
    $importModelsMutation.mutate({ id: providerId, autoFetch: true, prefix: prefix || undefined });
  }

  function autoImportModelsGroup(baseUrl: string) {
    $importModelsMutation.mutate({ baseUrl, autoFetch: true, scope: 'group' });
  }

  const testConnectionMutation = createMutation({
    mutationFn: (body: { baseUrl?: string; model: string; id?: string }) =>
      fetchWithAuth<{ ok: boolean; latencyMs: number; error?: string; response?: string }>('/api/9router/providers/test-connection', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async (data) => {
      testResult = data;
      await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
      toastMessage.set(data.ok ? `Test OK (${data.latencyMs}ms)` : `Test FAIL: ${data.error}`);
    },
    onError: (err: any) => { toastMessage.set(`Test failed: ${err.message}`); }
  });

  function runTestConnection(baseUrl: string, model: string) {
    testBaseUrl = baseUrl; testModel = model;
    $testConnectionMutation.mutate({ baseUrl, model });
  }

  function testKey(keyId: string, baseUrl: string, defaultModel: string) {
    testBaseUrl = baseUrl; testModel = defaultModel;
    $testConnectionMutation.mutate({ id: keyId, model: defaultModel });
  }

  async function testAllKeys(keys: Array<{ id: string }>, baseUrl: string, model: string) {
    if (!model) { toastMessage.set('Select model first'); return; }
    testAllRunning = true;
    testAllResults = new Map();
    for (const k of keys) {
      try {
        const res = await fetchWithAuth<{ ok: boolean; latencyMs: number; error?: string }>('/api/9router/providers/test-connection', {
          method: 'POST',
          body: JSON.stringify({ id: k.id, model })
        });
        testAllResults.set(k.id, { ok: res.ok, latencyMs: res.latencyMs, error: res.error });
        testAllResults = new Map(testAllResults);
      } catch (err: any) {
        testAllResults.set(k.id, { ok: false, latencyMs: 0, error: err.message });
        testAllResults = new Map(testAllResults);
      }
      await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
    }
    testAllRunning = false;
    toastMessage.set(`Tested ${keys.length} keys`);
  }
</script>

<div class="space-y-5">
  <div class="card bg-base-100 shadow-md">
    <div class="card-body p-4">
      <h2 class="card-title text-sm mb-3">Runtime Status</h2>
      <div class="grid grid-cols-2 md:grid-cols-5 gap-2">
        <div class="bg-base-200/50 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Router</div>
          <div class="text-base font-bold mt-0.5">
            {#if $modelsQuery.isLoading}
              <div class="skeleton h-5 w-16 inline-block"></div>
            {:else}
              <span class="{$modelsQuery.data?.online ? 'text-success' : 'text-error'}">
                {$modelsQuery.data?.online ? 'Online' : 'Offline'}
              </span>
            {/if}
          </div>
        </div>
        <div class="bg-base-200/50 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">OpenCode</div>
          <div class="text-base font-bold mt-0.5">
            {#if $statusQuery.isLoading}
              <div class="skeleton h-5 w-16 inline-block"></div>
            {:else if $statusQuery.data}
              <span class="{$statusQuery.data.cli?.opencode?.available ? 'text-success' : 'text-error'}">
                {$statusQuery.data.cli?.opencode?.available ? 'Found' : 'Missing'}
              </span>
            {:else}
              <span class="text-base-content/30">—</span>
            {/if}
          </div>
        </div>
        <div class="bg-base-200/50 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Claude Code</div>
          <div class="text-base font-bold mt-0.5">
            {#if $statusQuery.isLoading}
              <div class="skeleton h-5 w-16 inline-block"></div>
            {:else if $statusQuery.data}
              <span class="{$statusQuery.data.cli?.claudeCode?.available ? 'text-success' : 'text-error'}">
                {$statusQuery.data.cli?.claudeCode?.available ? 'Found' : 'Missing'}
              </span>
            {:else}
              <span class="text-base-content/30">—</span>
            {/if}
          </div>
        </div>
        <div class="bg-base-200/50 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Max Batches</div>
          <div class="text-base font-bold mt-0.5">{$statusQuery.data?.concurrency?.maxActiveBatches ?? '—'}</div>
        </div>
        <div class="bg-base-200/50 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Judge Slots</div>
          <div class="text-base font-bold mt-0.5">{$statusQuery.data?.parallel?.judgeSemaphore ?? '—'}</div>
        </div>
      </div>
      {#if $statusQuery.error}
        <div class="alert alert-error mt-2 text-sm">{$statusQuery.error.message}</div>
      {/if}
    </div>
  </div>

  <ComposerWiring />

  <div class="card bg-base-100 shadow-md">
    <div class="card-body p-5 gap-4">
      <div class="flex items-center justify-between">
        <h2 class="card-title text-sm">9router Providers</h2>
        <div class="flex gap-2 items-center text-xs">
          <span class="badge badge-sm {$providersQuery.data?.online ? 'badge-success' : 'badge-error'}">
            {$providersQuery.data?.online ? 'Online' : 'Offline'}
          </span>
          <span class="text-base-content/50">{#if $providersQuery.data}{$providersQuery.data.totalProviders} providers{/if}</span>
          <span class="text-success">{#if $providersQuery.data}{$providersQuery.data.activeKeys ?? '-'} active{/if}</span>
          <span class="text-error">{#if $providersQuery.data}{$providersQuery.data.inactiveKeys ?? '-'} off{/if}</span>
          {#if $modelsQuery.data}
            <span class="text-warning font-mono">{#if $modelsQuery.data}{$modelsQuery.data.total} models{/if}</span>
          {/if}
        </div>
      </div>

      {#if $providersQuery.isLoading}
        <div class="skeleton h-32 w-full"></div>
      {:else if $providersQuery.error}
        <div class="alert alert-error text-sm">{$providersQuery.error.message}</div>
      {:else if $providersQuery.data?.groups?.length}
        <div class="space-y-2">
          {#each $providersQuery.data.groups as group}
            <details class="collapse collapse-arrow {group.activeKeys === 0 ? 'bg-base-300/60 opacity-60' : 'bg-base-200/50'} rounded-lg">
              <summary class="collapse-title text-sm font-medium py-2 min-h-0">
                <div class="flex items-center gap-2">
                  <span class="badge badge-sm {group.activeKeys > 0 ? 'badge-primary' : 'badge-error'}">{group.prefix || '?'}</span>
                  <span class="font-semibold">{group.nodeName}</span>
                  <span class="text-xs text-base-content/40 truncate max-w-48">{group.baseUrl}</span>
                  <span class="badge badge-xs badge-ghost ml-auto">{group.activeKeys}/{group.totalKeys}</span>
                  {#if group.activeKeys === 0}
                    <span class="badge badge-xs badge-error">OFF</span>
                  {/if}
                </div>
              </summary>
              <div class="collapse-content pt-2 space-y-2">
                <div class="flex flex-wrap gap-2 items-end">
                  <select
                    class="select select-bordered select-xs w-48"
                    value={groupTestModel[group.nodeId] || group.defaultModel || ''}
                    onchange={(e) => { groupTestModel[group.nodeId] = (e.target as HTMLSelectElement).value; groupTestModel = {...groupTestModel}; }}
                  >
                    <option value="">-- model --</option>
                    {#if group.defaultModel}
                      <option value={group.defaultModel}>{group.defaultModel} (default)</option>
                    {/if}
                    {#if $modelsQuery.data?.models}
                      {#each $modelsQuery.data.models.filter(m => m.owned_by === group.prefix || m.id.startsWith(group.prefix + '/')) as m}
                        <option value={m.id}>{m.id}</option>
                      {/each}
                    {/if}
                  </select>
                  <button class="btn btn-xs btn-accent" onclick={() => { testBaseUrl = group.baseUrl; testAllKeys(group.keys, group.baseUrl, groupTestModel[group.nodeId] || group.defaultModel || ''); }} disabled={testAllRunning || !(groupTestModel[group.nodeId] || group.defaultModel)}>
                    {testAllRunning && testBaseUrl === group.baseUrl ? 'Testing…' : 'Test All'}
                  </button>
                  <button class="btn btn-xs btn-info" onclick={() => autoImportModelsGroup(group.baseUrl)} disabled={$importModelsMutation.isPending}>Import All</button>
                  <button class="btn btn-xs {group.activeKeys > 0 ? 'btn-warning' : 'btn-success'}" onclick={() => toggleGroup(group.nodeId, group.activeKeys > 0)} disabled={$toggleMutation.isPending}>
                    {group.activeKeys > 0 ? 'Disable All' : 'Enable All'}
                  </button>
                </div>
                <table class="table table-xs w-full">
                  <thead><tr><th>Name</th><th>Key</th><th>Status</th><th>Last Used</th><th>Error</th><th>Backoff</th><th>Actions</th></tr></thead>
                  <tbody>
                    {#each group.keys as k}
                      <tr class="{k.isActive ? '' : 'opacity-40'}">
                        <td class="font-mono text-xs">{k.name}</td>
                        <td class="font-mono text-xs">{k.apiKeyPreview}</td>
                        <td>
                          <span class="badge badge-xs {k.testStatus === 'active' ? 'badge-success' : k.testStatus === 'unavailable' ? 'badge-error' : 'badge-ghost'}">
                            {k.testStatus || 'untested'}
                          </span>
                        </td>
                        <td class="text-xs">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleTimeString() : '-'}</td>
                        <td class="text-xs max-w-32 truncate" title={k.lastError || ''}>
                          {#if k.errorCode}
                            <span class="text-error">{k.errorCode}</span>
                            {#if k.lastError}<span class="text-error/50 text-[10px] ml-1">{k.lastError.slice(0, 30)}</span>{/if}
                          {:else}-{/if}
                        </td>
                        <td class="text-xs">{k.backoffLevel ?? 0}</td>
                        <td class="flex gap-1">
                          <button class="btn btn-xs btn-accent" onclick={() => testKey(k.id, group.baseUrl, groupTestModel[group.nodeId] || group.defaultModel || '')} disabled={$testConnectionMutation.isPending || !(groupTestModel[group.nodeId] || group.defaultModel)}>
                            {#if testAllResults.has(k.id)}
                              {testAllResults.get(k.id)?.ok ? testAllResults.get(k.id)?.latencyMs + 'ms' : 'FAIL'}
                            {:else}Test{/if}
                          </button>
                          <button class="btn btn-xs {k.isActive ? 'btn-warning' : 'btn-success'}" onclick={() => toggleProvider(k.id, k.isActive)} disabled={$toggleMutation.isPending}>{k.isActive ? 'Off' : 'On'}</button>
                          <button class="btn btn-xs btn-error" onclick={() => deleteProvider(k.id)} disabled={$deleteMutation.isPending}>Del</button>
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </details>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-base-content/50">No providers in 9router DB.</p>
      {/if}
    </div>
  </div>

  <div class="card bg-base-100 shadow-md">
    <div class="card-body p-5 gap-4">
      <h2 class="card-title text-sm">Bulk Add Providers</h2>
      <p class="text-xs text-base-content/50">
        <code class="bg-base-200 px-1 rounded">baseUrl|apiKey|defaultModel</code> per line. Full: <code class="bg-base-200 px-1 rounded">name|baseUrl|apiKey|defaultModel|prefix</code>
      </p>
      <textarea bind:value={bulkText} class="textarea textarea-bordered w-full font-mono text-xs" rows="5" placeholder={"https://api.example.com/v1|sk-xxx|gpt-4.1\nhttps://api2.example.com/v1|sk-yyy|claude-sonnet-4"}></textarea>
      <div class="flex gap-3 items-center">
        <label class="label cursor-pointer gap-2">
          <input type="checkbox" bind:checked={autoFetchModels} class="checkbox checkbox-sm" />
          <span class="label-text text-xs">Auto-fetch models</span>
        </label>
        <button class="btn btn-primary btn-sm" onclick={runBulkAdd} disabled={$bulkAddMutation.isPending || !bulkText.trim()}>
          {$bulkAddMutation.isPending ? 'Adding…' : `Add (${parseBulkInput(bulkText).length})`}
        </button>
      </div>
      {#if $bulkAddMutation.data}
        <div class="text-xs space-x-2">
          <span class="text-success">Added: {$bulkAddMutation.data.added}</span>
          {#if $bulkAddMutation.data.failed > 0}<span class="text-error">Failed: {$bulkAddMutation.data.failed}</span>{/if}
          {#if $bulkAddMutation.data.modelsDiscovered}<span class="text-info">Models: {$bulkAddMutation.data.modelsDiscovered}</span>{/if}
        </div>
      {/if}
    </div>
  </div>

  <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
    <div class="card bg-base-100 shadow-md">
      <div class="card-body p-5 gap-3">
        <h2 class="card-title text-sm">Import Models (manual)</h2>
        <p class="text-xs text-base-content/50">Paste model list → import to 9router aliases.</p>
        <div class="grid grid-cols-3 gap-2">
          <select class="select select-bordered select-sm" bind:value={importProviderId}>
            <option value="">Provider</option>
            {#if $providersQuery.data?.groups}
              {#each $providersQuery.data.groups as g}
                <option value={g.keys[0]?.id || ''}>{g.nodeName} ({g.prefix || '-'})</option>
              {/each}
            {/if}
          </select>
          <input type="text" class="input input-bordered input-sm" bind:value={importPrefix} placeholder="Prefix (optional)" />
          <button class="btn btn-secondary btn-sm" onclick={runImportModels} disabled={$importModelsMutation.isPending || !importProviderId || !importModelsText.trim()}>
            {$importModelsMutation.isPending ? 'Importing…' : 'Import'}
          </button>
        </div>
        <textarea bind:value={importModelsText} class="textarea textarea-bordered w-full font-mono text-xs" rows="4" placeholder={"qwen3.7-max\nqwen3.7-plus\nglm-5.1"}></textarea>
        {#if importResult}
          <div class="text-xs space-x-2">
            <span class="text-success">Imported: {importResult.imported}</span>
            <span class="text-warning">Skipped: {importResult.skipped}</span>
            <span class="text-base-content/40">Total: {importResult.totalRequested}</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="card bg-base-100 shadow-md">
      <div class="card-body p-5 gap-3">
        <h2 class="card-title text-sm">Test / Fetch from Endpoint</h2>
        <div class="grid grid-cols-3 gap-2">
          <div>
            <label class="text-[10px] text-base-content/50 uppercase tracking-wide block mb-1">Base URL</label>
            <input type="text" class="input input-bordered input-sm" bind:value={singleBaseUrl} placeholder="https://api.example.com/v1" />
          </div>
          <div>
            <label class="text-[10px] text-base-content/50 uppercase tracking-wide block mb-1">API Key</label>
            <input type="password" class="input input-bordered input-sm" bind:value={singleApiKey} placeholder="sk-xxx" />
          </div>
          <div class="flex items-end">
            <button class="btn btn-accent btn-sm w-full" onclick={fetchEndpointModels} disabled={$fetchEndpointModelsMutation.isPending || !singleBaseUrl || !singleApiKey}>
              {$fetchEndpointModelsMutation.isPending ? 'Fetching…' : 'Fetch'}
            </button>
          </div>
        </div>
        {#if endpointModels}
          <div>
            <div class="flex justify-between items-center mb-1">
              <span class="text-xs font-semibold">{endpointModels.total} models</span>
              {#if endpointModels.error}<span class="text-error text-xs">{endpointModels.error}</span>{/if}
            </div>
            {#if endpointModels.models?.length}
              <div class="overflow-x-auto max-h-40 overflow-y-auto">
                <table class="table table-xs w-full">
                  <thead><tr><th>Model ID</th><th>Owner</th></tr></thead>
                  <tbody>
                    {#each endpointModels.models as m}
                      <tr><td class="font-mono text-xs">{m.id}</td><td class="text-xs">{m.owned_by}</td></tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>

  <details class="collapse collapse-arrow bg-base-100 shadow-md rounded-lg" bind:open={advisorHistoryOpen}>
    <summary class="collapse-title text-sm font-semibold py-3">Advisor Run History</summary>
    <div class="collapse-content space-y-2">
      <div class="flex justify-between items-center">
        <span class="text-xs text-base-content/50">{#if $advisorJobsQuery.data}{$advisorJobsQuery.data.count} jobs{/if}</span>
        <button class="btn btn-xs btn-ghost" onclick={() => queryClient.invalidateQueries({ queryKey: ['advisor', 'jobs'] })}>Refresh</button>
      </div>
      {#if $advisorJobsQuery.isLoading}
        <div class="skeleton h-32 w-full"></div>
      {:else if $advisorJobsQuery.error}
        <div class="alert alert-error text-sm">{$advisorJobsQuery.error.message}</div>
      {:else if $advisorJobsQuery.data?.jobs?.length}
        <div class="overflow-x-auto">
          <table class="table table-xs w-full">
            <thead><tr><th>ID</th><th>Status</th><th>Roles</th><th>Stages</th><th>PM</th><th>Exec</th><th>Created</th><th>Input</th></tr></thead>
            <tbody>
              {#each $advisorJobsQuery.data.jobs as job}
                <tr class="hover">
                  <td class="font-mono text-[10px] truncate max-w-16" title={job.id}>{job.id.slice(0, 8)}</td>
                  <td><span class="badge badge-xs {getStatusBadgeColor(job.status)}">{formatJobStatus(job.status)}</span></td>
                  <td class="text-[10px]">
                    {#if job.roles?.length}
                      {#each job.roles.slice(0, 3) as role}<span class="badge badge-xs badge-outline mr-0.5">{role}</span>{/each}
                      {#if job.roles.length > 3}<span class="text-base-content/40">+{job.roles.length - 3}</span>{/if}
                    {:else}-{/if}
                  </td>
                  <td class="text-center">{job.stageCount || 0}</td>
                  <td>{job.pmApproved ? '<span class="badge badge-xs badge-success">Approved</span>' : '<span class="badge badge-xs badge-ghost">No</span>'}</td>
                  <td class="text-[10px]">
                    {#if job.safeExecutor}<span class="badge badge-xs badge-info">Safe</span>{/if}
                    {#if job.applyPatches}<span class="badge badge-xs badge-warning">Patch</span>{/if}
                    {#if !job.safeExecutor && !job.applyPatches}<span class="text-base-content/30">-</span>{/if}
                  </td>
                  <td class="text-[10px]">{formatTime(job.createdAt)}</td>
                  <td class="text-[10px] truncate max-w-32" title={job.inputPreview}>{job.inputPreview || '-'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="text-sm text-base-content/40">No advisor jobs yet.</p>
      {/if}
    </div>
  </details>

  <details class="collapse collapse-arrow bg-base-100 shadow-md rounded-lg">
    <summary class="collapse-title text-sm font-semibold py-3">PM Control Panel</summary>
    <div class="collapse-content">
      <p class="text-xs text-base-content/50 mb-3">Execution mode advisory only. No autonomous execution.</p>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
        <div class="bg-base-200/50 rounded-lg p-3 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Execution Mode</div>
          <div class="text-sm font-bold mt-0.5">Advisory</div>
        </div>
        <div class="bg-base-200/50 rounded-lg p-3 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Patch</div>
          <div class="text-sm font-bold mt-0.5">
            {#if $statusQuery.data?.externalWorkers?.enabled}
              <span class="text-warning">Gated</span>
            {:else}
              <span class="text-base-content/30">Disabled</span>
            {/if}
          </div>
        </div>
        <div class="bg-base-200/50 rounded-lg p-3 text-center">
          <div class="text-[10px] text-base-content/50 uppercase tracking-wide">Safe Commands</div>
          <div class="text-sm font-bold mt-0.5">
            {#if $statusQuery.data?.externalWorkers?.enabled}
              <span class="text-info">Allowlist</span>
            {:else}
              <span class="text-base-content/30">Disabled</span>
            {/if}
          </div>
        </div>
      </div>
      {#if $statusQuery.data?.externalWorkers?.lanes}
        <div class="mt-3">
          <div class="flex flex-wrap gap-2">
            {#each Object.entries($statusQuery.data.externalWorkers.lanes) as [laneName, laneConfig]}
              <span class="badge badge-sm badge-outline"><span class="font-semibold">{laneName}</span> <span class="text-base-content/50">({laneConfig.cli})</span></span>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </details>
</div>
