<script lang="ts">
  import { derived } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeRoute } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import SmokeRuntimeProbe from './SmokeRuntimeProbe.svelte';
  import SmokeChecklist from './SmokeChecklist.svelte';
  import SmokeJudgeVerdict from './SmokeJudgeVerdict.svelte';

  // Legacy summary query (for runtime probe + judge)
  const smokeQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['smoke-summary', $p],
      queryFn: () => fetchWithAuth<SmokeSummaryResponse>(withProjectSlug('/api/smoke/summary')),
      enabled: !!$p
    }))
  );

  // V2 structured checklist query
  const checklistV2Query = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['smoke-checklist-v2', $p],
      queryFn: () => fetchWithAuth<SmokeChecklistV2>(withProjectSlug('/api/smoke/checklist/v2')),
      enabled: !!$p
    }))
  );

  let data = $derived($smokeQuery.data);
  let runtimeProbe = $derived(data?.runtimeProbe);
  let judge = $derived(data?.judge);
  let routeEntries = $derived(
    runtimeProbe?.data?.routes
      ? Object.entries(runtimeProbe.data.routes) as [string, SmokeRoute][]
      : ([] as [string, SmokeRoute][])
  );
  let passedCount = $derived(routeEntries.filter(([, r]) =>
    r.routeContentReady && (!r.apiErrors || r.apiErrors.length === 0) && (!r.pageErrors || r.pageErrors.length === 0) && !r.pickerStuck
  ).length);
  let failedCount = $derived(routeEntries.length - passedCount);

  let judgeVerdict = $derived.by(() => {
    if (!judge?.exists) return null;
    const d = judge.data;
    return d?.verdict || d?.judge?.verdict || 'unknown';
  });

  let judgeColor = $derived(judgeVerdict === 'PASS' ? 'badge-success' : judgeVerdict === 'FAIL' ? 'badge-error' : judgeVerdict === 'NEEDS_REVIEW' ? 'badge-warning' : 'badge-ghost');

  // V2 checklist state
  let checklist = $derived($checklistV2Query.data);
  let totalItems = $derived(checklist?.totalItems ?? 0);
  let checkedItems = $derived(checklist?.checkedItems ?? 0);
</script>

<div class="space-y-4">
  <!-- KPI Row -->
  <StatsRow items={[
    { label: 'Routes', value: $smokeQuery.isLoading ? '...' : `${passedCount} / ${failedCount}` },
    { label: 'Checklist', value: $checklistV2Query.isLoading ? '...' : `${checkedItems} / ${totalItems}` },
    { label: 'Sections', value: $checklistV2Query.isLoading ? '...' : (checklist?.sections ?? []).length },
    { label: 'Judge', value: $smokeQuery.isLoading ? '...' : (judgeVerdict ?? 'N/A') },
  ]} />

  {#if $smokeQuery.error}
    <div class="alert alert-error">
      <span>Error: {$smokeQuery.error.message}</span>
    </div>
  {:else}
    <!-- Runtime Probe Routes -->
    {#if routeEntries.length}
      <SmokeRuntimeProbe {routeEntries} {runtimeProbe} />
    {/if}

    <!-- Checklist loading -->
    {#if $checklistV2Query.isLoading}
      <div class="skeleton h-48 w-full"></div>
    {:else}
      <SmokeChecklist {checklist} {totalItems} {checkedItems} />
    {/if}

    <!-- Judge Verdict -->
    <SmokeJudgeVerdict {judge} {judgeVerdict} {judgeColor} />

    <!-- Source file info -->
    {#if checklist?.path}
      <div class="text-xs text-base-content/50 font-mono text-right">
        Source: {checklist.path}
        {#if checklist.mtime}
          <span class="ml-2">Last modified: {new Date(checklist.mtime).toLocaleString()}</span>
        {/if}
      </div>
    {/if}
  {/if}
</div>