<script lang="ts">
  import { createQuery, createMutation } from '@tanstack/svelte-query';
  import { queryClient } from '$lib/queryClient';
  import { toastMessage } from '$lib/stores';
  import { fetchWithAuth } from '$lib/api';
  import type {
    NineRouterProvidersResponse,
    NineRouterModelsResponse,
    NineRouterBulkAddResponse,
    NineRouterFetchModelsResponse,
    NineRouterModelSmokeResponse,
  } from '$lib/types';

  let bulkText = $state('');
  let autoFetchModels = $state(true);
  let singleBaseUrl = $state('');
  let singleApiKey = $state('');
  let endpointModels = $state<NineRouterFetchModelsResponse | null>(null);
  let importProviderId = $state('');
  let importPrefix = $state('');
  let importModelsText = $state('');
  let importResult = $state<{ imported: number; skipped: number; totalRequested: number; nodesProcessed?: number } | null>(null);
  let testAllRunning = $state(false);
  let testAllResults = $state<Map<string, { ok: boolean; latencyMs: number; error?: string }>>(new Map());
  let groupTestModel = $state<Record<string, string>>({});
  let smokeModelsText = $state([
    'al/deepseek-v4-flash',
    'al/deepseek-v4-pro',
    'al/qwen-flash',
    'al/qwen3.6-flash',
    'al/qwen3-coder-flash',
    'al/kimi-k2.7-code',
    'al/glm-5.1',
    'al/glm-5.2',
    'al/qwen-plus',
    'al/qwen3.7-plus',
  ].join('\n'));
  let smokeAttempts = $state(5);
  let smokeTimeoutMs = $state(10000);
  let smokeDelayMs = $state(750);

  const providersQuery = createQuery<NineRouterProvidersResponse>({
    queryKey: ['9router', 'providers'],
    queryFn: () => fetchWithAuth<NineRouterProvidersResponse>('/api/9router/providers')
  });

  const modelsQuery = createQuery<NineRouterModelsResponse>({
    queryKey: ['9router', 'models'],
    queryFn: () => fetchWithAuth<NineRouterModelsResponse>('/api/9router/models'),
  });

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

  const testConnectionMutation = createMutation({
    mutationFn: (body: { baseUrl?: string; model: string; id?: string }) =>
      fetchWithAuth<{ ok: boolean; latencyMs: number; error?: string; response?: string }>('/api/9router/providers/test-connection', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: ['9router', 'providers'] });
      toastMessage.set(data.ok ? `Test OK (${data.latencyMs}ms)` : `Test FAIL: ${data.error}`);
    },
    onError: (err: any) => { toastMessage.set(`Test failed: ${err.message}`); }
  });

  const smokeModelsMutation = createMutation({
    mutationFn: (body: { models: string[]; attemptsPerModel: number; timeoutMs: number; delayMs: number; concurrency: number }) =>
      fetchWithAuth<NineRouterModelSmokeResponse>('/api/9router/models/smoke', {
        method: 'POST',
        body: JSON.stringify(body)
      }),
    onSuccess: (data) => {
      toastMessage.set(`Smoke done: ${data.modelsTested} models × ${data.attemptsPerModel} via 9router`);
    },
    onError: (err: any) => { toastMessage.set(`Smoke failed: ${err.message}`); }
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

  function testKey(keyId: string, baseUrl: string, defaultModel: string) {
    $testConnectionMutation.mutate({ id: keyId, model: defaultModel });
  }

  function runSafeModelSmoke() {
    const models = smokeModelsText.split(/\r?\n/).map((m) => m.trim()).filter(Boolean).slice(0, 20);
    if (!models.length) { toastMessage.set('Paste at least one model'); return; }
    $smokeModelsMutation.mutate({
      models,
      attemptsPerModel: smokeAttempts,
      timeoutMs: smokeTimeoutMs,
      delayMs: smokeDelayMs,
      concurrency: 1,
    });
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
  <div class="card bg-white shadow-md">
    <div class="card-body p-5 gap-4">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <h2 class="card-title text-sm">9router Providers</h2>
        <div class="flex gap-2 items-center text-xs flex-wrap">
          <span class="badge badge-sm {$providersQuery.data?.online ? 'badge-success' : 'badge-error'}">
            {$providersQuery.data?.online ? 'Online' : 'Offline'}
          </span>
          <span class="text-gray-500">{#if $providersQuery.data}{$providersQuery.data.totalProviders} providers{/if}</span>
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
            <details class="collapse collapse-arrow {group.activeKeys === 0 ? 'bg-gray-100 opacity-60' : 'bg-gray-50'} rounded-lg">
              <summary class="collapse-title text-sm font-medium py-2 min-h-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="badge badge-sm {group.activeKeys > 0 ? 'badge-primary' : 'badge-error'}">{group.prefix || '?'}</span>
                  <span class="font-semibold">{group.nodeName}</span>
                  <span class="text-xs text-gray-400 truncate max-w-48">{group.baseUrl}</span>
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
                  <button class="btn btn-xs btn-accent" onclick={() => testAllKeys(group.keys, group.baseUrl, groupTestModel[group.nodeId] || group.defaultModel || '')} disabled={testAllRunning || !(groupTestModel[group.nodeId] || group.defaultModel)}>
                    {testAllRunning ? 'Testing…' : 'Test All'}
                  </button>
                  <button class="btn btn-xs btn-info" onclick={() => autoImportModelsGroup(group.baseUrl)} disabled={$importModelsMutation.isPending}>Import All</button>
                  <button class="btn btn-xs {group.activeKeys > 0 ? 'btn-warning' : 'btn-success'}" onclick={() => toggleGroup(group.nodeId, group.activeKeys > 0)} disabled={$toggleMutation.isPending}>
                    {group.activeKeys > 0 ? 'Disable All' : 'Enable All'}
                  </button>
                </div>
                <div class="overflow-x-auto">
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
              </div>
            </details>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-gray-500">No providers in 9router DB.</p>
      {/if}
    </div>
  </div>

  <div class="card bg-white shadow-md">
    <div class="card-body p-5 gap-4">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 class="card-title text-sm">OpenAI-Compatible Model Smoke</h2>
          <p class="text-xs text-gray-500">Via local 9router gateway, uses assigned proxy/key rotation. Safe staged test.</p>
        </div>
        <button class="btn btn-sm btn-primary" onclick={runSafeModelSmoke} disabled={$smokeModelsMutation.isPending || !smokeModelsText.trim()}>
          {$smokeModelsMutation.isPending ? 'Testing…' : 'Run Safe Smoke'}
        </button>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div class="md:col-span-2">
          <label for="workers-smoke-models" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Models (max 20)</label>
          <textarea id="workers-smoke-models" bind:value={smokeModelsText} class="textarea textarea-bordered w-full font-mono text-xs" rows="5"></textarea>
        </div>
        <div>
          <label for="workers-smoke-attempts" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Attempts/model</label>
          <input id="workers-smoke-attempts" type="number" min="1" max="5" bind:value={smokeAttempts} class="input input-bordered input-sm w-full" />
          <label for="workers-smoke-timeout" class="text-[10px] text-gray-500 uppercase tracking-wide block mt-3 mb-1">Timeout ms</label>
          <input id="workers-smoke-timeout" type="number" min="3000" max="30000" step="500" bind:value={smokeTimeoutMs} class="input input-bordered input-sm w-full" />
        </div>
        <div>
          <label for="workers-smoke-delay" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Delay ms</label>
          <input id="workers-smoke-delay" type="number" min="250" max="5000" step="250" bind:value={smokeDelayMs} class="input input-bordered input-sm w-full" />
          <div class="mt-3 text-xs text-gray-500">
            Concurrency fixed at <code>1</code> to avoid freezing 9router.
          </div>
        </div>
      </div>
      {#if $smokeModelsMutation.data}
        <div class="overflow-x-auto max-h-80 overflow-y-auto">
          <table class="table table-xs w-full">
            <thead><tr><th>Rank</th><th>Model</th><th>OK</th><th>Rate</th><th>P50</th><th>Timeout</th><th>Errors</th></tr></thead>
            <tbody>
              {#each $smokeModelsMutation.data.results as r, i}
                <tr>
                  <td>{i + 1}</td>
                  <td class="font-mono text-xs">{r.model}</td>
                  <td>{r.ok}/{r.total}</td>
                  <td><span class="badge badge-xs {r.okRate === 100 ? 'badge-success' : r.okRate > 0 ? 'badge-warning' : 'badge-error'}">{r.okRate}%</span></td>
                  <td>{r.p50Ms ? `${r.p50Ms}ms` : '-'}</td>
                  <td>{r.timeout}</td>
                  <td class="font-mono text-[10px] max-w-64 truncate" title={r.sampleError || ''}>{JSON.stringify(r.errors)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  </div>

  <div class="card bg-white shadow-md">
    <div class="card-body p-5 gap-4">
      <h2 class="card-title text-sm">Bulk Add Providers</h2>
      <p class="text-xs text-gray-500">
        <code class="bg-gray-100 px-1 rounded">baseUrl|apiKey|defaultModel</code> per line. Full: <code class="bg-gray-100 px-1 rounded">name|baseUrl|apiKey|defaultModel|prefix</code>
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
    <div class="card bg-white shadow-md">
      <div class="card-body p-5 gap-3">
        <h2 class="card-title text-sm">Import Models (manual)</h2>
        <p class="text-xs text-gray-500">Paste model list → import to 9router aliases.</p>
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
            <span class="text-gray-400">Total: {importResult.totalRequested}</span>
          </div>
        {/if}
      </div>
    </div>

    <div class="card bg-white shadow-md">
      <div class="card-body p-5 gap-3">
        <h2 class="card-title text-sm">Test / Fetch from Endpoint</h2>
        <div class="grid grid-cols-3 gap-2">
          <div>
            <label for="workers-endpoint-base-url" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">Base URL</label>
            <input id="workers-endpoint-base-url" type="text" class="input input-bordered input-sm" bind:value={singleBaseUrl} placeholder="https://api.example.com/v1" />
          </div>
          <div>
            <label for="workers-endpoint-api-key" class="text-[10px] text-gray-500 uppercase tracking-wide block mb-1">API Key</label>
            <input id="workers-endpoint-api-key" type="password" class="input input-bordered input-sm" bind:value={singleApiKey} placeholder="sk-xxx" />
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
</div>
