<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { activeTab, toastMessage } from '$lib/stores';
  import { fetchWithAuth } from '$lib/api';
  import type {
    ExternalWorkerStatus,
    NineRouterModelsResponse,
    AdvisorJobsResponse,
  } from '$lib/types';
  import ComposerWiring from './ComposerWiring.svelte';

  let advisorHistoryOpen = $state(false);
  const activeAdvisorJobStatuses = new Set(['pending', 'running']);

  function shouldFetchAdvisorJobs() {
    return $activeTab === 'workers' && advisorHistoryOpen;
  }

  const statusQuery = createQuery<ExternalWorkerStatus>({
    queryKey: ['external-workers', 'status'],
    queryFn: () => fetchWithAuth<ExternalWorkerStatus>('/api/external-workers/status')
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
</script>

<div class="space-y-5">
  <div class="card bg-white shadow-md">
    <div class="card-body p-4">
      <h2 class="card-title text-sm mb-3">Runtime Status</h2>
      <div class="grid grid-cols-2 md:grid-cols-5 gap-2">
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Router</div>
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
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">OpenCode</div>
          <div class="text-base font-bold mt-0.5">
            {#if $statusQuery.isLoading}
              <div class="skeleton h-5 w-16 inline-block"></div>
            {:else if $statusQuery.data}
              <span class="{$statusQuery.data.cli?.opencode?.available ? 'text-success' : 'text-error'}">
                {$statusQuery.data.cli?.opencode?.available ? 'Found' : 'Missing'}
              </span>
            {:else}
              <span class="text-gray-300">—</span>
            {/if}
          </div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Claude Code</div>
          <div class="text-base font-bold mt-0.5">
            {#if $statusQuery.isLoading}
              <div class="skeleton h-5 w-16 inline-block"></div>
            {:else if $statusQuery.data}
              <span class="{$statusQuery.data.cli?.claudeCode?.available ? 'text-success' : 'text-error'}">
                {$statusQuery.data.cli?.claudeCode?.available ? 'Found' : 'Missing'}
              </span>
            {:else}
              <span class="text-gray-300">—</span>
            {/if}
          </div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Max Batches</div>
          <div class="text-base font-bold mt-0.5">{$statusQuery.data?.concurrency?.maxActiveBatches ?? '—'}</div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Judge Slots</div>
          <div class="text-base font-bold mt-0.5">{$statusQuery.data?.parallel?.judgeSemaphore ?? '—'}</div>
        </div>
      </div>
      {#if $statusQuery.error}
        <div class="alert alert-error mt-2 text-sm">{$statusQuery.error.message}</div>
      {/if}
    </div>
  </div>

  <ComposerWiring />

  <details class="collapse collapse-arrow bg-white shadow-md rounded-lg" bind:open={advisorHistoryOpen}>
    <summary class="collapse-title text-sm font-semibold py-3">Advisor Run History</summary>
    <div class="collapse-content space-y-2">
      <div class="flex justify-between items-center">
        <span class="text-xs text-gray-500">{#if $advisorJobsQuery.data}{$advisorJobsQuery.data.count} jobs{/if}</span>
        <button class="btn btn-xs btn-ghost" onclick={() => advisorJobsQuery.refetch()}>Refresh</button>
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
                      {#if job.roles.length > 3}<span class="text-gray-400">+{job.roles.length - 3}</span>{/if}
                    {:else}-{/if}
                  </td>
                  <td class="text-center">{job.stageCount || 0}</td>
                  <td>
                    {#if job.pmApproved}
                      <span class="badge badge-xs badge-success">Approved</span>
                    {:else}
                      <span class="badge badge-xs badge-ghost">No</span>
                    {/if}
                  </td>
                  <td class="text-[10px]">
                    {#if job.safeExecutor}<span class="badge badge-xs badge-info">Safe</span>{/if}
                    {#if job.applyPatches}<span class="badge badge-xs badge-warning">Patch</span>{/if}
                    {#if !job.safeExecutor && !job.applyPatches}<span class="text-gray-300">-</span>{/if}
                  </td>
                  <td class="text-[10px]">{formatTime(job.createdAt)}</td>
                  <td class="text-[10px] truncate max-w-32" title={job.inputPreview}>{job.inputPreview || '-'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="text-sm text-gray-400">No advisor jobs yet.</p>
      {/if}
    </div>
  </details>

  <details class="collapse collapse-arrow bg-white shadow-md rounded-lg">
    <summary class="collapse-title text-sm font-semibold py-3">PM Control Panel</summary>
    <div class="collapse-content">
      <p class="text-xs text-gray-500 mb-3">Execution mode advisory only. No autonomous execution.</p>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
        <div class="bg-gray-50 border border-gray-100 rounded-lg p-3 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Execution Mode</div>
          <div class="text-sm font-bold mt-0.5">Advisory</div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg p-3 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Patch</div>
          <div class="text-sm font-bold mt-0.5">
            {#if $statusQuery.data?.externalWorkers?.enabled}
              <span class="text-warning">Gated</span>
            {:else}
              <span class="text-gray-300">Disabled</span>
            {/if}
          </div>
        </div>
        <div class="bg-gray-50 border border-gray-100 rounded-lg p-3 text-center">
          <div class="text-[10px] text-gray-500 uppercase tracking-wide">Safe Commands</div>
          <div class="text-sm font-bold mt-0.5">
            {#if $statusQuery.data?.externalWorkers?.enabled}
              <span class="text-info">Allowlist</span>
            {:else}
              <span class="text-gray-300">Disabled</span>
            {/if}
          </div>
        </div>
      </div>
      {#if $statusQuery.data?.externalWorkers?.lanes}
        <div class="mt-3">
          <div class="flex flex-wrap gap-2">
            {#each Object.entries($statusQuery.data.externalWorkers.lanes) as [laneName, laneConfig]}
              <span class="badge badge-sm badge-outline"><span class="font-semibold">{laneName}</span> <span class="text-gray-500">({laneConfig.cli})</span></span>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </details>
</div>
