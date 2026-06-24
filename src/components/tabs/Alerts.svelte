<script lang="ts">
  import { writable } from 'svelte/store';
  import { createQuery, createMutation } from '@tanstack/svelte-query';
  import { queryClient } from '$lib/queryClient';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { AlertsResponse, Alert } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import LoadingSkeleton from '../shared/LoadingSkeleton.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import Pagination from '../shared/Pagination.svelte';
  import ConfirmModal from '../shared/ConfirmModal.svelte';
  import { severityBadge, severityColor, statusBadge } from '$lib/utils/badges';
  import { formatTime } from '$lib/utils/format';

  let projectSlug = $state($activeProject);
  let statusFilter = $state<'open' | 'acknowledged' | 'resolved' | 'dismissed' | 'all'>('open');
  let severityFilter = $state<'critical' | 'high' | 'medium' | 'low' | 'all'>('all');
  let searchFilter = $state('');
  let page = $state(1);
  const limit = 15;

  let showConfirmModal = $state(false);

  $effect(() => {
    const unsub = activeProject.subscribe((slug) => {
      projectSlug = slug;
      page = 1;
    });
    return unsub;
  });

  function buildAlertsUrl(): string {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (severityFilter !== 'all') params.set('severity', severityFilter);
    params.set('limit', String(limit));
    params.set('page', String(page));
    return withProjectSlug('/api/alerts?' + params.toString(), projectSlug);
  }

  const alertsOptions = writable({
    queryKey: ['alerts', projectSlug, statusFilter, severityFilter, page],
    queryFn: () => fetchWithAuth<AlertsResponse>(buildAlertsUrl()),
    enabled: !!projectSlug,
    staleTime: 30000
  });

  $effect(() => {
    alertsOptions.set({
      queryKey: ['alerts', projectSlug, statusFilter, severityFilter, page],
      queryFn: () => fetchWithAuth<AlertsResponse>(buildAlertsUrl()),
      enabled: !!projectSlug,
      staleTime: 30000
    });
  });

  const alertsQuery = createQuery(alertsOptions);

  let alerts = $derived($alertsQuery.data?.alerts ?? []);

  let filteredAlerts = $derived(
    searchFilter
      ? alerts.filter(a =>
          a.summary.toLowerCase().includes(searchFilter.toLowerCase()) ||
          a.source.toLowerCase().includes(searchFilter.toLowerCase()) ||
          (a.event_type ?? '').toLowerCase().includes(searchFilter.toLowerCase())
        )
      : alerts
  );

  let kpis = $derived({
    open: alerts.filter(a => a.status === 'open').length,
    acknowledged: alerts.filter(a => a.status === 'acknowledged').length,
    critical: alerts.filter(a => a.severity === 'critical').length,
    high: alerts.filter(a => a.severity === 'high').length,
    total: alerts.length
  });

  const acknowledgeMutation = createMutation({
    mutationFn: (id: string) =>
      fetchWithAuth(`/api/alerts/${id}/acknowledge`, {
        method: 'POST',
        body: JSON.stringify({ acknowledgedBy: 'dashboard' })
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alerts'] });
    }
  });

  const acknowledgeAllMutation = createMutation({
    mutationFn: () =>
      fetchWithAuth(
        withProjectSlug('/api/alerts/acknowledge-all?status=open', projectSlug),
        { method: 'POST', body: JSON.stringify({ acknowledgedBy: 'dashboard-bulk' }) }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alerts'] });
      showConfirmModal = false;
    }
  });

  function goToPage(p: number) {
    page = Math.max(1, p);
  }
</script>

<div class="space-y-4">
  {#if $alertsQuery.isLoading}
    <LoadingSkeleton lines={2} />
  {:else if $alertsQuery.error}
    <ErrorAlert message={$alertsQuery.error.message} />
  {:else}
    <StatsRow items={[
      { label: 'Open', value: kpis.open },
      { label: 'Acknowledged', value: kpis.acknowledged },
      { label: 'Critical', value: kpis.critical },
      { label: 'High', value: kpis.high },
      { label: 'Total', value: kpis.total },
    ]} />

    <!-- Filters Row -->
    <div class="card bg-base-100 shadow">
      <div class="card-body p-4">
        <div class="flex flex-wrap gap-3 items-end">
          <div class="flex-1 min-w-48">
            <label class="label py-1"><span class="label-text text-xs">Search</span></label>
            <input
              type="text"
              placeholder="Search alerts..."
              class="input input-bordered input-sm w-full"
              bind:value={searchFilter}
            />
          </div>
          <div>
            <label class="label py-1"><span class="label-text text-xs">Status</span></label>
            <select class="select select-bordered select-sm" bind:value={statusFilter} onchange={() => goToPage(1)}>
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="resolved">Resolved</option>
              <option value="dismissed">Dismissed</option>
            </select>
          </div>
          <div>
            <label class="label py-1"><span class="label-text text-xs">Severity</span></label>
            <select class="select select-bordered select-sm" bind:value={severityFilter} onchange={() => goToPage(1)}>
              <option value="all">All</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
          <div>
            <label class="label py-1"><span class="label-text text-xs">&nbsp;</span></label>
            {#if statusFilter === 'open' && kpis.open > 0}
              <button
                class="btn btn-sm btn-warning"
                onclick={() => showConfirmModal = true}
                disabled={$acknowledgeAllMutation.isPending}
              >
                Acknowledge All ({kpis.open})
              </button>
            {:else}
              <div class="btn btn-sm btn-ghost opacity-50">No open alerts</div>
            {/if}
          </div>
        </div>
      </div>
    </div>

    <!-- Results -->
    {#if filteredAlerts.length === 0}
      <div class="alert">
        <span>No alerts match current filter</span>
      </div>
    {:else}
      <div class="space-y-2">
        {#each filteredAlerts as alert}
          <div class="card bg-base-100 shadow hover:shadow-md transition-shadow">
            <div class="card-body p-4">
              <div class="flex justify-between items-start gap-4">
                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap mb-1">
                    <span class="text-xs text-base-content/50">{formatTime(alert.created_at)}</span>
                    <span class={severityBadge(alert.severity)}>{alert.severity}</span>
                    <span class={statusBadge(alert.status)}>{alert.status}</span>
                  </div>
                  <h4 class="font-medium {severityColor(alert.severity)}">
                    {alert.source}{alert.event_type ? ` — ${alert.event_type}` : ''}
                  </h4>
                  <p class="text-sm mt-1">{alert.summary}</p>
                  {#if alert.detail}
                    <p class="text-xs text-base-content/60 mt-1">{alert.detail}</p>
                  {/if}
                  {#if alert.acknowledged_by}
                    <p class="text-xs text-success mt-2">Acknowledged by {alert.acknowledged_by}</p>
                  {/if}
                </div>
                <div class="flex-shrink-0">
                  {#if alert.status === 'open'}
                    <button
                      class="btn btn-sm btn-primary"
                      onclick={() => $acknowledgeMutation.mutate(alert.id)}
                      disabled={$acknowledgeMutation.isPending}
                    >
                      Ack
                    </button>
                  {/if}
                </div>
              </div>
            </div>
          </div>
        {/each}
      </div>

      <!-- Pagination -->
      <div class="card bg-base-100 shadow">
        <div class="card-body p-3">
          <div class="flex justify-between items-center">
            <span class="text-sm text-base-content/60">
              Showing {filteredAlerts.length} of {kpis.total} alerts
            </span>
            <Pagination {page} totalPages={Math.ceil(kpis.total / limit)} onchange={goToPage} />
          </div>
        </div>
      </div>
    {/if}
  {/if}
</div>

<ConfirmModal
  bind:open={showConfirmModal}
  title="Confirm Acknowledge All"
  message="Acknowledge all {kpis.open} open alerts? This action cannot be undone."
  confirmLabel={$acknowledgeAllMutation.isPending ? 'Processing...' : 'Acknowledge All'}
  onConfirm={() => $acknowledgeAllMutation.mutate()}
/>