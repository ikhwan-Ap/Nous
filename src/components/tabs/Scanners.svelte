<script lang="ts">
  import { derived, writable } from 'svelte/store';
  import { createQuery } from '@tanstack/svelte-query';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import { activeProject } from '$lib/stores';
  import type { ScannersResponse, ScannerReport, ScannerDetailResponse } from '$lib/types';
  import StatsRow from '../shared/StatsRow.svelte';
  import LoadingSkeleton from '../shared/LoadingSkeleton.svelte';
  import ErrorAlert from '../shared/ErrorAlert.svelte';
  import Pagination from '../shared/Pagination.svelte';
  import { severityBadge, severityColor } from '$lib/utils/badges';
  import { formatAge } from '$lib/utils/format';

  let selectedReport = $state<ScannerReport | null>(null);
  let currentPage = $state(1);
  let searchFilter = $state('');
  const pageSize = 20;

  const scannersQuery = createQuery(
    derived(activeProject, ($p) => ({
      queryKey: ['scanners', $p],
      queryFn: () => fetchWithAuth<ScannersResponse>(withProjectSlug('/api/scanners')),
      enabled: !!$p,
      staleTime: 60000,
      refetchInterval: 120000
    }))
  );

  let reports = $derived($scannersQuery.data?.reports ?? []);

  let filteredReports = $derived(
    searchFilter
      ? reports.filter(r =>
          (r.name ?? r.id).toLowerCase().includes(searchFilter.toLowerCase()) ||
          r.shape.toLowerCase().includes(searchFilter.toLowerCase())
        )
      : reports
  );

  let totals = $derived(reports.reduce((acc, r) => {
    acc.findings += r.totals.findings;
    acc.critical += r.totals.critical;
    acc.high += r.totals.high;
    acc.medium += r.totals.medium;
    acc.low += r.totals.low;
    acc.info += r.totals.info;
    return acc;
  }, { findings: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 }));

  const detailOptions = writable({
    queryKey: ['scanner-detail', $activeProject, selectedReport?.id, currentPage],
    queryFn: () => fetchWithAuth<ScannerDetailResponse>(
      withProjectSlug(`/api/scanners?id=${selectedReport!.id}&limit=${pageSize}&page=${currentPage}`)
    ),
    enabled: false
  });

  $effect(() => {
    if (selectedReport) {
      detailOptions.set({
        queryKey: ['scanner-detail', $activeProject, selectedReport.id, currentPage],
        queryFn: () => fetchWithAuth<ScannerDetailResponse>(
          withProjectSlug(`/api/scanners?id=${selectedReport!.id}&limit=${pageSize}&page=${currentPage}`)
        ),
        enabled: true
      });
    }
  });

  const detailQuery = createQuery(detailOptions);

  let findings = $derived($detailQuery.data?.findings ?? []);
  let totalFindings = $derived(selectedReport?.totals.findings ?? 0);
  let totalPages = $derived(Math.ceil(totalFindings / pageSize) || 1);

  function openReport(report: ScannerReport) {
    selectedReport = report;
    currentPage = 1;
  }

  function closeModal() {
    selectedReport = null;
    currentPage = 1;
  }

  function goToPage(page: number) {
    currentPage = Math.max(1, Math.min(page, totalPages));
  }
</script>

<div class="space-y-4">
  {#if $scannersQuery.isLoading}
    <LoadingSkeleton lines={2} />
  {:else if $scannersQuery.error}
    <ErrorAlert message={$scannersQuery.error.message} />
  {:else}
    <StatsRow items={[
      { label: 'Scanners', value: reports.length },
      { label: 'Total', value: totals.findings },
      { label: 'Critical', value: totals.critical || '-' },
      { label: 'High', value: totals.high || '-' },
      { label: 'Medium', value: totals.medium || '-' },
      { label: 'Low', value: totals.low || '-' },
      { label: 'Info', value: totals.info || '-' },
    ]} />

    <!-- Search -->
    <div class="flex gap-2 items-center">
      <input
        type="text"
        placeholder="Filter scanners..."
        class="input input-bordered input-sm flex-1 max-w-xs"
        bind:value={searchFilter}
      />
      <span class="text-sm text-base-content/50">
        {filteredReports.length} of {reports.length} scanners
      </span>
    </div>

    <!-- Reports Table -->
    {#if filteredReports.length === 0}
      <div class="alert">
        <span>No scanner reports found</span>
      </div>
    {:else}
      <div class="card bg-base-100 shadow">
        <div class="overflow-x-auto">
          <table class="table table-sm">
            <thead>
              <tr class="bg-base-300/50">
                <th class="w-1/4">Name</th>
                <th>Shape</th>
                <th>Age</th>
                <th>Severity</th>
                <th class="text-right">Findings</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {#each filteredReports as report}
                <tr class="hover:bg-base-300/30 cursor-pointer" onclick={() => openReport(report)}>
                  <td class="font-medium">{report.name ?? report.id}</td>
                  <td><span class="badge badge-sm badge-ghost">{report.shape}</span></td>
                  <td class="text-base-content/60 text-sm">{formatAge(report.ageHours)}</td>
                  <td>
                    <div class="flex gap-1 flex-wrap">
                      {#if report.totals.critical}
                        <span class="badge badge-sm badge-error">{report.totals.critical}C</span>
                      {/if}
                      {#if report.totals.high}
                        <span class="badge badge-sm badge-warning">{report.totals.high}H</span>
                      {/if}
                      {#if report.totals.medium}
                        <span class="badge badge-sm badge-outline">{report.totals.medium}M</span>
                      {/if}
                      {#if report.totals.low}
                        <span class="badge badge-sm badge-ghost badge-outline">{report.totals.low}L</span>
                      {/if}
                    </div>
                  </td>
                  <td class="text-right font-mono">{report.totals.findings}</td>
                  <td>
                    <button class="btn btn-xs btn-ghost">View</button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    {/if}
  {/if}
</div>

<!-- Detail Modal -->
{#if selectedReport}
  <div class="modal modal-open">
    <div class="modal-box max-w-6xl max-h-[90vh] overflow-hidden flex flex-col">
      <div class="card bg-base-100 shadow-sm mb-4">
        <div class="card-body p-4">
          <div class="flex justify-between items-start">
            <div>
              <h3 class="font-bold text-lg">{selectedReport.name ?? selectedReport.id}</h3>
              <p class="text-sm text-base-content/60">{selectedReport.shape} &bull; {formatAge(selectedReport.ageHours)}</p>
            </div>
            <button class="btn btn-sm btn-ghost btn-circle" onclick={closeModal}>
              <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path fill-rule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clip-rule="evenodd" />
              </svg>
            </button>
          </div>
          <div class="flex gap-4 text-sm mt-2">
            <span class="text-error font-medium">{selectedReport.totals.critical} Critical</span>
            <span class="text-warning font-medium">{selectedReport.totals.high} High</span>
            <span>{selectedReport.totals.medium} Medium</span>
            <span class="text-base-content/50">{selectedReport.totals.low} Low</span>
          </div>
        </div>
      </div>

      {#if $detailQuery.isLoading}
        <div class="skeleton h-64 w-full"></div>
      {:else if $detailQuery.error}
        <div class="alert alert-error">
          <span>Error loading findings: {$detailQuery.error.message}</span>
        </div>
      {:else if findings.length === 0}
        <div class="alert alert-success">
          <span>No findings in this report</span>
        </div>
      {:else}
        <div class="card bg-base-100 shadow flex-1 overflow-hidden">
          <div class="overflow-x-auto overflow-y-auto">
            <table class="table table-sm">
              <thead class="sticky top-0 bg-base-100 z-10">
                <tr class="bg-base-300/50">
                  <th class="w-24">Severity</th>
                  <th>Message</th>
                  <th class="w-1/4">File</th>
                  <th class="w-16">Line</th>
                </tr>
              </thead>
              <tbody>
                {#each findings as f}
                  <tr class="hover:bg-base-300/30">
                    <td><span class={severityBadge(f.severity)}>{f.severity}</span></td>
                    <td class={severityColor(f.severity)}>{f.message ?? f.category ?? '-'}</td>
                    <td class="font-mono text-xs truncate max-w-0" title={f.file ?? ''}>{f.file ?? '-'}</td>
                    <td class="text-base-content/60">{f.line ?? '-'}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>

        {#if totalPages > 1}
          <div class="flex justify-between items-center mt-4 pt-4 border-t border-base-300">
            <div class="text-sm text-base-content/60">
              Page {currentPage} of {totalPages} ({totalFindings} findings)
            </div>
            <Pagination page={currentPage} {totalPages} onchange={goToPage} />
          </div>
        {/if}
      {/if}

      <div class="modal-action mt-4">
        <button class="btn btn-sm" onclick={closeModal}>Close</button>
      </div>
    </div>
  </div>
{/if}
