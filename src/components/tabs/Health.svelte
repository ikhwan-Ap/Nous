<script lang="ts">
  import { derived } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { HealthResponse, N8nStatus, GatesResponse } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import LoadingSkeleton from '../shared/LoadingSkeleton.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import { getLevelBadge } from '$lib/utils/badges';

  const healthQuery = createQuery({
    queryKey: ['health'],
    queryFn: () => fetchWithAuth<HealthResponse>('/api/health')
  });

  const n8nQuery = createQuery({
    queryKey: ['n8n-status'],
    queryFn: () => fetchWithAuth<N8nStatus>('/api/n8n/status')
  });

  const gatesQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['gates', $p],
      queryFn: () => fetchWithAuth<GatesResponse>(withProjectSlug('/api/governance/gates')),
      enabled: !!$p
    }))
  );

</script>

<div class="space-y-6">
  <!-- KPI Row -->
  <StatsRow items={[
    { label: 'Status', value: $healthQuery.isLoading ? '...' : ($healthQuery.data?.status ?? 'Err') },
    { label: 'Runtime', value: $healthQuery.isLoading ? '...' : ($healthQuery.data?.runtime ?? 'Err') },
    { label: 'Mode', value: $healthQuery.isLoading ? '...' : ($healthQuery.data?.mode ?? 'Err') },
    { label: 'Autonomous', value: $healthQuery.isLoading ? '...' : ($healthQuery.data?.autonomousExecution ? 'ON' : 'OFF') },
    { label: 'LLM', value: $healthQuery.isLoading ? '...' : ($healthQuery.data?.llm ? 'On' : 'Off') },
    { label: 'Project', value: $activeProject },
  ]} />

  <!-- Gate Status -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Gate Status</h2>
      {#if $gatesQuery.isLoading}
        <div class="skeleton h-40 w-full"></div>
      {:else if $gatesQuery.error}
        <div class="alert alert-error">
          <span>Error loading gates: {$gatesQuery.error.message}</span>
        </div>
      {:else if $gatesQuery.data}
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <!-- Global Gates -->
          <div>
            <h3 class="font-semibold mb-3">Global</h3>
            {#if $gatesQuery.data.global?.length > 0}
              <div class="overflow-x-auto">
                <table class="table table-sm w-full">
                  <thead><tr><th>Gate</th><th>Status</th><th>Level</th></tr></thead>
                  <tbody>
                    {#each $gatesQuery.data.global as gate}
                      <tr>
                        <td>{gate.name}</td>
                        <td><span class="badge badge-ghost">{gate.status}</span></td>
                        <td><span class="badge {getLevelBadge(gate.level)}">{gate.level}</span></td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {:else}
              <p class="text-sm text-base-content/60">No global gates configured</p>
            {/if}
          </div>
          <!-- Project Gates -->
          <div>
            <h3 class="font-semibold mb-3">Project: {$activeProject}</h3>
            {#if $gatesQuery.data.project?.length > 0}
              <div class="overflow-x-auto">
                <table class="table table-sm w-full">
                  <thead><tr><th>Gate</th><th>Status</th><th>Level</th></tr></thead>
                  <tbody>
                    {#each $gatesQuery.data.project as gate}
                      <tr>
                        <td>{gate.name}</td>
                        <td><span class="badge badge-ghost">{gate.status}</span></td>
                        <td><span class="badge {getLevelBadge(gate.level)}">{gate.level}</span></td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {:else}
              <p class="text-sm text-base-content/60">No gates configured for this project</p>
            {/if}
          </div>
        </div>
      {:else}
        <p class="text-sm text-base-content/60">No gate data</p>
      {/if}
    </div>
  </div>

  <!-- Active Assistant Layers -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <h2 class="card-title">Active Assistant Layers</h2>
      {#if $healthQuery.isLoading}
        <div class="skeleton h-24 w-full"></div>
      {:else if $healthQuery.data?.assistantLayers?.length}
        <div class="flex flex-wrap gap-2">
          {#each $healthQuery.data.assistantLayers as layer}
            <span class="badge badge-ghost">{layer}</span>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-base-content/60">No assistant layers active</p>
      {/if}
    </div>
  </div>

  <!-- Server Note -->
  {#if $healthQuery.data?.note}
    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title">Server Note</h2>
        <p class="text-sm">{$healthQuery.data.note}</p>
      </div>
    </div>
  {/if}

  <!-- n8n Workflows -->
  <div class="card bg-base-100 shadow">
    <div class="card-body">
      <div class="flex items-center justify-between mb-4">
        <h2 class="card-title">n8n Workflows</h2>
        {#if $n8nQuery.data}
          <span class="badge {$n8nQuery.data.n8nOnline ? 'badge-success' : 'badge-error'}">{$n8nQuery.data.n8nOnline ? 'n8n online' : 'n8n offline'}</span>
        {/if}
      </div>

      {#if $n8nQuery.isLoading}
        <div class="skeleton h-32 w-full"></div>
      {:else if $n8nQuery.error}
        <div class="alert alert-error">
          <span>Error: {$n8nQuery.error.message}</span>
        </div>
      {:else if $n8nQuery.data}
        <div class="overflow-x-auto mb-6">
          <table class="table table-sm w-full">
            <thead><tr><th>Metric</th><th>Value</th></tr></thead>
            <tbody>
              <tr><td>Online</td><td><span class="badge {$n8nQuery.data.n8nOnline ? 'badge-success' : 'badge-error'}">{$n8nQuery.data.n8nOnline ? 'Yes' : 'No'}</span></td></tr>
              <tr><td>API Key Configured</td><td><span class="badge {$n8nQuery.data.apiKeyConfigured ? 'badge-success' : 'badge-error'}">{$n8nQuery.data.apiKeyConfigured ? 'Yes' : 'No'}</span></td></tr>
              <tr><td>Total Workflows</td><td>{$n8nQuery.data.totalWorkflows ?? '-'}</td></tr>
              <tr><td>Active</td><td>{$n8nQuery.data.activeWorkflows ?? '-'}</td></tr>
              <tr><td>Inactive</td><td>{$n8nQuery.data.inactiveWorkflows ?? '-'}</td></tr>
              <tr><td>Missing Expected</td><td>{$n8nQuery.data.missingWorkflows?.length ?? 0}</td></tr>
              <tr><td>Checked At</td><td class="text-xs">{$n8nQuery.data.checkedAt ?? '-'}</td></tr>
            </tbody>
          </table>
        </div>
        {#if $n8nQuery.data.workflows && $n8nQuery.data.workflows.length > 0}
          <h3 class="font-semibold mb-3">Workflows</h3>
          <div class="overflow-x-auto">
            <table class="table table-sm w-full">
              <thead><tr><th>Name</th><th>Status</th></tr></thead>
              <tbody>
                {#each $n8nQuery.data.workflows as wf}
                  <tr>
                    <td>{wf.name}</td>
                    <td><span class="badge {wf.active ? 'badge-success' : 'badge-ghost'}">{wf.active ? 'Active' : 'Inactive'}</span></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p class="text-sm text-base-content/60">No workflows found</p>
        {/if}
      {:else}
        <p class="text-sm text-base-content/60">Click reload to fetch n8n status</p>
      {/if}
    </div>
  </div>
</div>
