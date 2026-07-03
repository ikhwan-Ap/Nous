<script lang="ts">
  import { get } from 'svelte/store';
  import { activeProject } from '$lib/stores';
  import { withProjectSlug, fetchWithAuth } from '$lib/api';
  import type { ArtifactListItem, ArtifactDetail } from '$lib/types';
  import KpiCard from '../shared/KpiCard.svelte';

  let artifacts = $state<ArtifactListItem[]>([]);
  let detail = $state<ArtifactDetail | null>(null);
  let loading = $state(true);
  let detailLoading = $state(false);
  let error = $state('');
  let promoteError = $state('');
  let filterType = $state('');
  let filterState = $state('');
  let showDetail = $state(false);

  const typeOptions = ['', 'executor_pool', 'worker_evidence', 'advisor', 'patch_backup'];
  const stateOptions = ['', 'generated', 'verified', 'active', 'promoted', 'archived', 'expired'];

  async function loadArtifacts() {
    loading = true;
    error = '';
    try {
      const params = new URLSearchParams();
      if (filterType) params.set('type', filterType);
      if (filterState) params.set('state', filterState);
      const qs = params.toString() ? `&${params}` : '';
      const data = await fetchWithAuth<{ artifacts: ArtifactListItem[]; count: number }>(
        withProjectSlug(`/api/artifacts?limit=100${qs}`)
      );
      artifacts = data.artifacts || [];
    } catch (err: any) {
      error = err.message || 'Failed to load artifacts';
    } finally {
      loading = false;
    }
  }

  async function openDetail(id: string) {
    detailLoading = true;
    showDetail = true;
    promoteError = '';
    try {
      detail = await fetchWithAuth<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(id)}`);
    } catch (err: any) {
      error = err.message || 'Failed to load artifact detail';
      showDetail = false;
    } finally {
      detailLoading = false;
    }
  }

  async function promoteArtifact(id: string) {
    promoteError = '';
    try {
      const res = await fetchWithAuth<{ ok: boolean; knowledgeId?: string; reason?: string }>(
        `/api/artifacts/${encodeURIComponent(id)}/promote`,
        { method: 'POST' }
      );
      if (res.ok) {
        detail = { ...detail!, lifecycleState: 'promoted' };
        await loadArtifacts();
      } else {
        promoteError = res.reason || 'Promotion failed';
      }
    } catch (err: any) {
      promoteError = err.message || 'Promotion failed';
    }
  }

  function closeDetail() {
    showDetail = false;
    detail = null;
    promoteError = '';
  }

  function stateBadgeClass(state: string): string {
    switch (state) {
      case 'generated': return 'badge-info';
      case 'verified': return 'badge-success';
      case 'active': return 'badge-success';
      case 'promoted': return 'badge-primary';
      case 'archived': return 'badge-ghost';
      case 'expired': return 'badge-error';
      default: return 'badge-neutral';
    }
  }

  function formatBytes(bytes: number | null): string {
    if (bytes == null) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function retentionLabel(until: string | null): string {
    if (!until) return '∞';
    const d = new Date(until);
    const now = new Date();
    const diff = d.getTime() - now.getTime();
    if (diff < 0) return 'EXPIRED';
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    return `${days}d left`;
  }

  $effect(() => {
    loadArtifacts();
  });
</script>

<div class="space-y-6">
  {#if loading}
    <div class="skeleton h-8 w-full mb-4"></div>
    <div class="skeleton h-64 w-full"></div>
  {:else if error && !artifacts.length}
    <div class="alert alert-error">
      <span>Error: {error}</span>
    </div>
  {:else}
    <!-- KPI Row -->
    <div class="stats shadow stats-vertical lg:stats-horizontal w-full mb-6">
      <KpiCard label="Total Artifacts" value={artifacts.length} color="#8b5cf6" />
      <KpiCard label="Generated" value={artifacts.filter(a => a.lifecycleState === 'generated').length} color="#3b82f6" />
      <KpiCard label="Promoted" value={artifacts.filter(a => a.lifecycleState === 'promoted').length} color="#22c55e" />
      <KpiCard label="Expired" value={artifacts.filter(a => a.lifecycleState === 'expired').length} color="#ef4444" />
    </div>

    <!-- Filters -->
    <div class="card bg-base-100 shadow mb-6">
      <div class="card-body">
        <div class="flex flex-wrap gap-3 items-end">
          <div class="form-control">
            <label class="label label-text text-xs" for="artifact-type">Type</label>
            <select id="artifact-type" class="select select-sm select-bordered" bind:value={filterType} onchange={loadArtifacts}>
              {#each typeOptions as t}
                <option value={t}>{t || 'All types'}</option>
              {/each}
            </select>
          </div>
          <div class="form-control">
            <label class="label label-text text-xs" for="artifact-state">State</label>
            <select id="artifact-state" class="select select-sm select-bordered" bind:value={filterState} onchange={loadArtifacts}>
              {#each stateOptions as s}
                <option value={s}>{s || 'All states'}</option>
              {/each}
            </select>
          </div>
          <button class="btn btn-sm btn-ghost" onclick={loadArtifacts}>Reload</button>
          <span class="text-xs opacity-50">Project: {get(activeProject) || 'all'}</span>
        </div>
      </div>
    </div>

    <!-- Table -->
    <div class="card bg-base-100 shadow">
      <div class="card-body">
        <h2 class="card-title">Artifact Registry</h2>
        <p class="text-sm opacity-70 mb-4">Lifecycle: generated → verified → active → promoted → archived. Expired artifacts auto-cleaned by retention cron.</p>
        <div class="overflow-x-auto">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>ID</th>
                <th>Type</th>
                <th>State</th>
                <th>Job</th>
                <th>Size</th>
                <th>Retention</th>
                <th>Created</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {#each artifacts as art}
                <tr class="hover">
                  <td class="font-mono text-xs">{art.id.slice(0, 12)}…</td>
                  <td><span class="badge badge-outline badge-sm">{art.artifactType}</span></td>
                  <td><span class="badge badge-sm {stateBadgeClass(art.lifecycleState)}">{art.lifecycleState}</span></td>
                  <td class="text-xs">{art.jobId ? art.jobId.slice(0, 8) + '…' : '—'}</td>
                  <td class="text-xs">{formatBytes(art.sizeBytes)}</td>
                  <td class="text-xs">{retentionLabel(art.retentionUntil)}</td>
                  <td class="text-xs">{new Date(art.createdAt).toLocaleDateString()}</td>
                  <td>
                    <button class="btn btn-xs btn-ghost" onclick={() => openDetail(art.id)}>View</button>
                  </td>
                </tr>
              {:else}
                <tr>
                  <td colspan="8" class="text-center opacity-50">No artifacts found</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/if}
</div>

<!-- Detail Modal -->
{#if showDetail}
  <dialog class="modal modal-open">
    <div class="modal-box w-11/12 max-w-4xl">
      {#if detailLoading}
        <div class="skeleton h-64 w-full"></div>
      {:else if detail}
        <h3 class="font-bold text-lg mb-4">Artifact {detail.id}</h3>

        <div class="grid grid-cols-2 gap-4 mb-4">
          <div>
            <p class="text-xs opacity-50">Type</p>
            <p class="badge badge-outline">{detail.artifactType}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">State</p>
            <p class="badge {stateBadgeClass(detail.lifecycleState)}">{detail.lifecycleState}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Project</p>
            <p>{detail.projectSlug || '—'}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Job</p>
            <p class="font-mono text-xs">{detail.jobId || '—'} ({detail.jobType || '?'})</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Size</p>
            <p>{formatBytes(detail.sizeBytes)}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Digest</p>
            <p class="font-mono text-xs truncate">{detail.digest || '—'}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Path</p>
            <p class="font-mono text-xs truncate">{detail.path || '—'}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Retention</p>
            <p>{retentionLabel(detail.retentionUntil)} <span class="text-xs opacity-50">{detail.retentionUntil || ''}</span></p>
          </div>
          <div>
            <p class="text-xs opacity-50">Source</p>
            <p class="text-xs">{detail.sourceBranch || '—'} @ {detail.sourceCommit?.slice(0, 8) || '—'}</p>
          </div>
          <div>
            <p class="text-xs opacity-50">Generated By</p>
            <p>{detail.generatedBy || '—'}</p>
          </div>
        </div>

        {#if detail.url}
          <div class="mb-4">
            <p class="text-xs opacity-50">URL</p>
            <a href={detail.url} class="link link-primary text-sm">{detail.url}</a>
          </div>
        {/if}

        {#if Object.keys(detail.metadata || {}).length > 0}
          <div class="mb-4">
            <p class="text-xs opacity-50 mb-1">Metadata</p>
            <pre class="bg-base-200 p-2 rounded text-xs overflow-auto max-h-40">{JSON.stringify(detail.metadata, null, 2)}</pre>
          </div>
        {/if}

        <!-- Promote button -->
        {#if detail.lifecycleState !== 'promoted' && detail.lifecycleState !== 'expired'}
          <div class="mb-4">
            {#if promoteError}
              <div class="alert alert-error alert-sm mb-2">
                <span>{promoteError}</span>
              </div>
            {/if}
            <button class="btn btn-sm btn-primary" onclick={() => promoteArtifact(detail.id)}>
              Promote to Knowledge
            </button>
            <span class="text-xs opacity-50 ml-2">→ assistant_knowledge</span>
          </div>
        {/if}

        <!-- Events Timeline -->
        {#if detail.events?.length}
          <div class="mb-4">
            <h4 class="font-semibold text-sm mb-2">Lifecycle Events</h4>
            <div class="timeline timeline-vertical">
              {#each detail.events as evt}
                <li>
                  <div class="timeline-start text-xs">{new Date(evt.createdAt).toLocaleString()}</div>
                  <div class="timeline-middle">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="w-5 h-5">
                      <circle cx="10" cy="10" r="6" />
                    </svg>
                  </div>
                  <div class="timeline-end timeline-box">
                    <span class="badge badge-sm badge-outline">{evt.eventType}</span>
                    {#if evt.fromState || evt.toState}
                      <span class="text-xs ml-1">{evt.fromState || '?'} → {evt.toState || '?'}</span>
                    {/if}
                    {#if evt.reason}
                      <p class="text-xs mt-1">{evt.reason}</p>
                    {/if}
                  </div>
                  <hr />
                </li>
              {/each}
            </div>
          </div>
        {/if}
      {/if}

      <div class="modal-action">
        <button class="btn" onclick={closeDetail}>Close</button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop" onsubmit={closeDetail}>
      <button>close</button>
    </form>
  </dialog>
{/if}