<script lang="ts">
  import { derived } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { queryClient } from '$lib/queryClient';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import { activeProject } from '$lib/stores';
  import type { LlmMetricsResponse } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import LoadingSkeleton from '../shared/LoadingSkeleton.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import Pagination from '../shared/Pagination.svelte';
  import { fmtMs } from '$lib/utils/format';

  let page = $state(1);
  const limit = 10;

  const metricsQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['llm-metrics', $p, page],
      queryFn: () => fetchWithAuth<LlmMetricsResponse>(withProjectSlug(`/api/llm-metrics?page=${page}&limit=${limit}`)),
      enabled: !!$p
    }))
  );

  let data = $derived($metricsQuery.data);
  let generatedAt = $derived(data?.generatedAt ? new Date(data.generatedAt).toLocaleString() : '');
  let byRoleEntries = $derived(data ? Object.entries(data.byRole) : []);

  function statusBadge(status: string) {
    if (status === 'ok') return 'badge-success';
    if (status === 'error' || status === 'timeout' || status === 'no_provider') return 'badge-error';
    return 'badge-warning';
  }
</script>

<div class="space-y-6">
  {#if $metricsQuery.isLoading}
    <LoadingSkeleton lines={2} />
  {:else if $metricsQuery.error}
    <ErrorAlert message={$metricsQuery.error.message} />
  {:else if data}
    <StatsRow items={[
      { label: 'Total', value: data.total },
      { label: 'OK', value: data.byStatus.ok ?? 0 },
      { label: 'Errors', value: (data.byStatus.error ?? 0) + (data.byStatus.timeout ?? 0) + (data.byStatus.no_provider ?? 0) },
      { label: 'No Config', value: data.byStatus.no_config ?? 0 },
      { label: 'Esc Hops', value: data.escalationHopsAvg.toFixed(1) },
    ]} />

    <!-- By Role -->
    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title text-sm">By Role</h2>
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead>
              <tr><th>Role</th><th>Calls</th><th>Avg Latency</th><th>Avg Input Tok</th><th>Avg Out Len</th><th>Error %</th></tr>
            </thead>
            <tbody>
              {#each byRoleEntries as [role, m]}
                <tr>
                  <td><span class="badge badge-ghost">{role}</span></td>
                  <td>{m.count}</td>
                  <td>{fmtMs(m.avgLatencyMs)}</td>
                  <td>{Math.round(m.avgInputTokensEst)}</td>
                  <td>{m.avgOutputLength}</td>
                  <td><span class="badge {m.errorRate > 10 ? 'badge-error' : 'badge-success'}">{m.errorRate.toFixed(1)}%</span></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Recent Calls -->
    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title text-sm">Recent Calls</h2>
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead>
              <tr><th>Time</th><th>Role</th><th>Model</th><th>Provider</th><th>Latency</th><th>In Tok</th><th>Out Len</th><th>Hops</th><th>Status</th></tr>
            </thead>
            <tbody>
              {#each data.recent as call}
                <tr>
                  <td class="text-xs whitespace-nowrap">{new Date(call.at).toLocaleTimeString()}</td>
                  <td><span class="badge badge-ghost">{call.role}</span></td>
                  <td>{call.model}</td>
                  <td>{call.provider ?? '-'}</td>
                  <td>{fmtMs(call.latencyMs)}</td>
                  <td>{Math.round(call.inputTokensEst ?? 0)}</td>
                  <td>{call.outputLength}</td>
                  <td>{call.escalationHops}</td>
                  <td><span class="badge {statusBadge(call.status)}">{call.status}</span></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <Pagination {page} totalPages={data.recent.length < limit ? page : page + 1} onchange={(p) => page = p} />

    <div class="text-xs text-base-content/50">Generated: {generatedAt}</div>
  {:else}
    <div class="alert alert-info">No LLM calls yet</div>
  {/if}
</div>
