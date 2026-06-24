<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { derived } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import { activeProject } from '$lib/stores';
  import type { AnalyticsResponse } from '$lib/types';
  import Chart from 'chart.js/auto';
  import StatsRow from '../shared/StatsRow.svelte';
  import LoadingSkeleton from '../shared/LoadingSkeleton.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import DataCard from '../shared/DataCard.svelte';

  // Canvas refs (Svelte 5: must declare reactive state for bind:this to trigger updates)
  let topicCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let confBarCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let confDoughnutCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let sourceCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let trustCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let riskBarCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let riskDoughnutCanvas = $state<HTMLCanvasElement | undefined>(undefined);

  const chartInstances: Chart[] = [];

  const BAR_COLORS = [
    '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6',
    '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#6366f1'
  ];

  const CONF_COLOR_MAP: Record<string, string> = {
    '0-40': '#ef4444',
    '41-60': '#f59e0b',
    '61-80': '#38bdf8',
    '81-100': '#22c55e'
  };

  const RISK_COLOR_MAP: Record<string, string> = {
    low: '#22c55e',
    medium: '#f59e0b',
    high: '#f97316',
    critical: '#ef4444'
  };

  function destroyCharts() {
    while (chartInstances.length) {
      const c = chartInstances.pop();
      try { c?.destroy(); } catch {}
    }
  }

  function getBarColors(count: number) {
    return Array.from({ length: count }, (_, i) => BAR_COLORS[i % BAR_COLORS.length]);
  }

  function getConfColors(buckets: { bucket: string }[]) {
    return buckets.map(b => CONF_COLOR_MAP[b.bucket] || '#64748b');
  }

  function getRiskColors(risks: { risk: string }[]) {
    return risks.map(r => RISK_COLOR_MAP[String(r.risk || 'unknown').toLowerCase()] || '#64748b');
  }

  function buildBar(canvas: HTMLCanvasElement | undefined, labels: string[], data: number[], label: string, colors: string[] | undefined = undefined) {
    if (!canvas) return;
    const chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label,
          data,
          backgroundColor: colors || getBarColors(data.length),
          borderRadius: 4,
          borderSkipped: false
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { color: '#888' } },
          y: { grid: { color: 'rgba(128,128,128,0.1)' }, ticks: { color: '#888' } }
        }
      }
    });
    chartInstances.push(chart);
  }

  function buildDoughnut(canvas: HTMLCanvasElement | undefined, labels: string[], data: number[], colors: string[]) {
    if (!canvas) return;
    const chart = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data,
          backgroundColor: colors,
          borderWidth: 2,
          borderColor: 'transparent',
          hoverOffset: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '60%',
        plugins: {
          legend: {
            position: 'bottom',
            labels: { padding: 12, usePointStyle: true, color: '#888', font: { size: 11, weight: '600' } }
          },
          tooltip: {
            backgroundColor: 'rgba(17, 24, 39, 0.9)',
            padding: 10,
            titleFont: { size: 12, weight: '600' },
            bodyFont: { size: 12 },
            cornerRadius: 8
          }
        },
        animation: { animateRotate: true, duration: 600 }
      }
    });
    chartInstances.push(chart);
  }

  const analyticsQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['analytics', $p],
      queryFn: () => fetchWithAuth<AnalyticsResponse>(withProjectSlug('/api/analytics')),
      enabled: !!$p
    }))
  );

  let data = $derived($analyticsQuery.data?.analytics ?? null);
  let generatedAt = $derived(data?.generatedAt ? new Date(data.generatedAt).toLocaleString() : '');

  $effect(() => {
    if (!data) return;
    // re-run only when data shape changes
    const d = data;
    (async () => {
      await tick();
      destroyCharts();
      if (d.coverageByTopic?.length) {
        buildBar(topicCanvas, d.coverageByTopic.map(t => t.topic), d.coverageByTopic.map(t => t.count), 'Coverage');
      }
      if (d.confidenceBuckets?.length) {
        const colors = getConfColors(d.confidenceBuckets);
        buildBar(confBarCanvas, d.confidenceBuckets.map(b => b.bucket), d.confidenceBuckets.map(b => b.count), 'Count', colors);
        buildDoughnut(confDoughnutCanvas, d.confidenceBuckets.map(b => b.bucket), d.confidenceBuckets.map(b => b.count), colors);
      }
      if (d.sourceMix?.length) {
        buildBar(sourceCanvas, d.sourceMix.map(s => s.sourceType), d.sourceMix.map(s => s.count), 'Sources');
      }
      if (d.trustLabelMix?.length) {
        buildBar(trustCanvas, d.trustLabelMix.map(t => t.trustLabel), d.trustLabelMix.map(t => t.count), 'Trust Labels');
      }
      if (d.riskMix?.length) {
        const colors = getRiskColors(d.riskMix);
        buildBar(riskBarCanvas, d.riskMix.map(r => r.risk), d.riskMix.map(r => r.count), 'Risk', colors);
        buildDoughnut(riskDoughnutCanvas, d.riskMix.map(r => r.risk), d.riskMix.map(r => r.count), colors);
      }
    })();
  });

  onDestroy(destroyCharts);
</script>

<div class="space-y-4">
  {#if $analyticsQuery.isLoading}
    <StatsRow items={[
      { label: 'Loading...', value: '...' },
    ]} />
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      {#each Array(4) as _}
        <div class="card bg-base-100 shadow">
          <div class="card-body"><div class="skeleton h-48 w-full"></div></div>
        </div>
      {/each}
    </div>
  {:else if $analyticsQuery.error}
    <ErrorAlert message={$analyticsQuery.error.message} />
  {:else if data}
    <!-- KPIs -->
    <StatsRow items={[
      { label: 'Active', value: data.totals.active },
      { label: 'Total', value: data.totals.total },
      { label: 'Superseded', value: data.totals.superseded ?? 0 },
      { label: 'Rejected', value: data.totals.rejected ?? 0 },
      { label: 'Reused', value: data.reuse.reusedRows },
      { label: 'Total Reuse', value: data.reuse.totalReuse },
      { label: 'LLM %', value: data.llmGeneralRatio },
      { label: 'Challenges', value: data.challenges.total },
      { label: 'Chal. Superseded', value: data.challenges.superseded ?? 0 },
    ]} />

    <!-- Charts -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="font-semibold text-sm mb-2">Coverage by Topic</h3>
          <div class="relative h-52 overflow-hidden">
            <canvas bind:this={topicCanvas}></canvas>
          </div>
        </div>
      </div>

      <div class="card bg-base-100 shadow">
        <div class="card-body flex flex-col">
          <h3 class="font-semibold text-sm mb-2">Confidence Distribution</h3>
          <div class="flex-1 flex gap-2 min-h-0 overflow-hidden" style="height: 208px;">
            <div class="relative flex-1 min-w-0 min-h-0 overflow-hidden">
              <canvas bind:this={confDoughnutCanvas}></canvas>
            </div>
            <div class="relative flex-1 min-w-0 min-h-0 overflow-hidden">
              <canvas bind:this={confBarCanvas}></canvas>
            </div>
          </div>
        </div>
      </div>

      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="font-semibold text-sm mb-2">Source Mix</h3>
          <div class="relative h-52 overflow-hidden">
            <canvas bind:this={sourceCanvas}></canvas>
          </div>
        </div>
      </div>

      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <h3 class="font-semibold text-sm mb-2">Trust Label Mix</h3>
          <div class="relative h-52 overflow-hidden">
            <canvas bind:this={trustCanvas}></canvas>
          </div>
        </div>
      </div>

      <div class="card bg-base-100 shadow md:col-span-2">
        <div class="card-body flex flex-col">
          <h3 class="font-semibold text-sm mb-2">Risk Mix</h3>
          <div class="flex-1 flex gap-4 min-h-0 overflow-hidden" style="height: 208px;">
            <div class="relative flex-1 min-w-0 min-h-0 overflow-hidden">
              <canvas bind:this={riskDoughnutCanvas}></canvas>
            </div>
            <div class="relative flex-1 min-w-0 min-h-0 overflow-hidden">
              <canvas bind:this={riskBarCanvas}></canvas>
            </div>
          </div>
        </div>
      </div>
    </div>

    <DataCard title="Top Reused Queries">
        <div class="overflow-x-auto">
          <table class="table table-sm w-full">
            <thead><tr><th>Topic</th><th>Reuse</th><th>Confidence</th><th>Trust</th><th>Question</th></tr></thead>
            <tbody>
              {#each data.topReused as row}
                <tr>
                  <td>{row.topic}</td>
                  <td>{row.reusedCount}</td>
                  <td>{row.confidence.toFixed(2)}</td>
                  <td>{row.trustLabel ?? '-'}</td>
                  <td class="max-w-xs truncate">{row.question}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="text-xs text-base-content/50 mt-2">Generated: {generatedAt}</div>
    </DataCard>
  {:else}
    <div class="alert alert-info">No analytics data</div>
  {/if}
</div>
