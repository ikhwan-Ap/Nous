<script lang="ts">
  import { createMutation, useQueryClient } from '@tanstack/svelte-query';
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth, withProjectSlug } from '$lib/api';
  import type { SmokeChecklistV2, SmokeSection } from '$lib/types';

  let { checklist, totalItems, checkedItems }: {
    checklist: SmokeChecklistV2 | undefined;
    totalItems: number;
    checkedItems: number;
  } = $props();

  const queryClient = useQueryClient();

  let sections = $derived(checklist?.sections ?? []);

  // UI state
  let filter: 'all' | 'pending' | 'done' = $state('all');
  let expandedSections = $state<Set<string>>(new Set());
  let editingNotes = $state<Set<string>>(new Set());
  let notesDrafts = $state<Record<string, { result: string; screenshot: string }>>({});
  let signoffDrafts = $state<Record<string, Record<string, string>>>({});

  // Filtered sections
  let filteredSections = $derived.by(() => {
    if (filter === 'all') return sections;
    return sections.map(s => ({
      ...s,
      groups: s.groups.map(g => ({
        ...g,
        items: g.items.filter(item => filter === 'done' ? item.checked : !item.checked)
      })).filter(g => g.items.length > 0)
    })).filter(s => s.groups.length > 0);
  });

  function toggleSection(id: string) {
    const next = new Set(expandedSections);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    expandedSections = next;
  }

  function expandAll() {
    expandedSections = new Set(sections.map(s => s.id));
  }

  function collapseAll() {
    expandedSections = new Set();
  }

  // Toggle mutation
  const toggleMutation = createMutation({
    mutationFn: async (params: { sectionId: string; groupLabel: string; itemIndex: number; checked: boolean }) => {
      return fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/toggle', {
        method: 'POST',
        body: JSON.stringify({
          projectSlug: $activeProject,
          sectionId: params.sectionId,
          groupLabel: params.groupLabel,
          itemIndex: params.itemIndex,
          checked: params.checked
        })
      });
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['smoke-checklist-v2', $activeProject], data);
    }
  });

  // Notes mutation
  const notesMutation = createMutation({
    mutationFn: async (params: { sectionId: string; result?: string; screenshot?: string }) => {
      return fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/notes', {
        method: 'POST',
        body: JSON.stringify({
          projectSlug: $activeProject,
          sectionId: params.sectionId,
          result: params.result,
          screenshot: params.screenshot
        })
      });
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['smoke-checklist-v2', $activeProject], data);
    }
  });

  // Signoff mutation
  const signoffMutation = createMutation({
    mutationFn: async (params: { sectionId: string; signoff: Record<string, string> }) => {
      return fetchWithAuth<SmokeChecklistV2>('/api/smoke/checklist/signoff', {
        method: 'POST',
        body: JSON.stringify({
          projectSlug: $activeProject,
          sectionId: params.sectionId,
          ...params.signoff
        })
      });
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['smoke-checklist-v2', $activeProject], data);
    }
  });

  function handleToggle(sectionId: string, groupLabel: string, itemIndex: number, currentChecked: boolean) {
    $toggleMutation.mutate({
      sectionId,
      groupLabel,
      itemIndex,
      checked: !currentChecked
    });
  }

  function startEditNotes(section: SmokeSection) {
    editingNotes = new Set([...editingNotes, section.id]);
    notesDrafts[section.id] = {
      result: section.notes?.result || '',
      screenshot: section.notes?.screenshot || ''
    };
  }

  function saveNotes(sectionId: string) {
    const draft = notesDrafts[sectionId];
    if (draft) {
      $notesMutation.mutate({ sectionId, result: draft.result, screenshot: draft.screenshot });
    }
    const next = new Set(editingNotes);
    next.delete(sectionId);
    editingNotes = next;
  }

  function cancelEditNotes(sectionId: string) {
    const next = new Set(editingNotes);
    next.delete(sectionId);
    editingNotes = next;
  }

  function handleSignoffChange(sectionId: string, field: string, value: string) {
    if (!signoffDrafts[sectionId]) signoffDrafts[sectionId] = {};
    signoffDrafts[sectionId][field] = value;
    $signoffMutation.mutate({ sectionId, signoff: { [field]: value } });
  }

  function sectionProgress(section: SmokeSection): { checked: number; total: number } {
    let checked = 0;
    let total = 0;
    for (const g of section.groups) {
      if (g.label === 'PM sign-off') continue;
      total += g.items.length;
      checked += g.items.filter(i => i.checked).length;
    }
    return { checked, total };
  }

  function getSectionIcon(id: string): string {
    if (id === 'env') return '⚙️';
    if (id === 'final') return '✅';
    return '🧪';
  }

  function getGroupIcon(label: string): string {
    if (label === 'Steps') return '📋';
    if (label === 'PASS') return '✅';
    if (label.includes('Safe')) return '🛡️';
    if (label.includes('Optional')) return '⚠️';
    if (label.includes('Observe')) return '👀';
    if (label.includes('Light')) return '💡';
    if (label.includes('Full')) return '🔍';
    return '📝';
  }
</script>

<!-- Checklist Controls -->
<div class="card bg-base-100 shadow">
  <div class="card-body p-4">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="card-title text-sm">Smoke Checklist</h2>
      <div class="flex-1"></div>

      <!-- Filter buttons -->
      <div class="join">
        <button class="btn btn-sm join-item {filter === 'all' ? 'btn-active' : ''}" onclick={() => filter = 'all'}>All</button>
        <button class="btn btn-sm join-item {filter === 'pending' ? 'btn-active' : ''}" onclick={() => filter = 'pending'}>Pending</button>
        <button class="btn btn-sm join-item {filter === 'done' ? 'btn-active' : ''}" onclick={() => filter = 'done'}>Done</button>
      </div>

      <!-- Expand/Collapse -->
      <button class="btn btn-sm btn-ghost" onclick={expandAll}>Expand All</button>
      <button class="btn btn-sm btn-ghost" onclick={collapseAll}>Collapse All</button>
    </div>

    <!-- Global progress bar -->
    {#if totalItems > 0}
      <div class="mt-2">
        <div class="flex justify-between text-xs mb-1">
          <span>{checkedItems} / {totalItems} items</span>
          <span>{Math.round((checkedItems / totalItems) * 100)}%</span>
        </div>
        <progress class="progress progress-success w-full" value={checkedItems} max={totalItems}></progress>
      </div>
    {/if}
  </div>
</div>

<!-- Sections -->
{#if filteredSections.length === 0}
  <div class="alert alert-info">
    {#if filter === 'done'}
      No completed items yet.
    {:else if filter === 'pending'}
      All items are done!
    {:else}
      No checklist items found.
    {/if}
  </div>
{:else}
  {#each filteredSections as section}
    {@const progress = sectionProgress(section)}
    {@const isExpanded = expandedSections.has(section.id)}
    {@const pct = progress.total > 0 ? Math.round((progress.checked / progress.total) * 100) : 0}

    <div class="card bg-base-100 shadow">
      <!-- Section Header (clickable) -->
      <button
        class="card-body p-4 cursor-pointer hover:bg-base-200/50 transition-colors"
        onclick={() => toggleSection(section.id)}
      >
        <div class="flex items-center gap-3 w-full">
          <span class="text-lg">{getSectionIcon(section.id)}</span>
          <div class="flex-1 text-left">
            <h3 class="font-semibold text-sm">{section.title}</h3>
            {#if section.goal}
              <p class="text-xs text-base-content/60 mt-0.5">{section.goal}</p>
            {/if}
          </div>
          <div class="flex items-center gap-3">
            <!-- Mini progress -->
            <div class="text-right">
              <span class="text-sm font-mono {pct === 100 ? 'text-success' : ''}">{progress.checked}/{progress.total}</span>
              {#if progress.total > 0}
                <div class="w-20 mt-1">
                  <progress class="progress {pct === 100 ? 'progress-success' : 'progress-primary'} w-full h-1.5" value={progress.checked} max={progress.total}></progress>
                </div>
              {/if}
            </div>
            <!-- Chevron -->
            <svg
              class="w-4 h-4 transition-transform {isExpanded ? 'rotate-180' : ''}"
              fill="none" viewBox="0 0 24 24" stroke="currentColor"
            >
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </div>
      </button>

      <!-- Section Body (expandable) -->
      {#if isExpanded}
        <div class="px-4 pb-4 space-y-3">
          {#each section.groups as group}
            {#if group.label === 'PM sign-off'}
              <!-- PM Sign-off section -->
              <div class="border border-primary/30 rounded-lg p-3 bg-primary/5">
                <h4 class="text-sm font-semibold text-primary mb-2">PM Sign-off</h4>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div class="form-control">
                    <label class="label py-0" for="signoff-date-{section.id}">
                      <span class="label-text text-xs">Date</span>
                    </label>
                    <input
                      id="signoff-date-{section.id}"
                      type="date"
                      class="input input-sm input-bordered"
                      value={signoffDrafts[section.id]?.date ?? section.signoff?.date ?? ''}
                      onchange={(e) => handleSignoffChange(section.id, 'date', (e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="form-control">
                    <label class="label py-0" for="signoff-tester-{section.id}">
                      <span class="label-text text-xs">Tester</span>
                    </label>
                    <input
                      id="signoff-tester-{section.id}"
                      type="text"
                      class="input input-sm input-bordered"
                      placeholder="Name"
                      value={signoffDrafts[section.id]?.tester ?? section.signoff?.tester ?? ''}
                      onchange={(e) => handleSignoffChange(section.id, 'tester', (e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="form-control">
                    <label class="label py-0" for="signoff-verdict-{section.id}">
                      <span class="label-text text-xs">Verdict</span>
                    </label>
                    <select
                      id="signoff-verdict-{section.id}"
                      class="select select-sm select-bordered"
                      value={signoffDrafts[section.id]?.verdict ?? section.signoff?.verdict ?? ''}
                      onchange={(e) => handleSignoffChange(section.id, 'verdict', (e.target as HTMLSelectElement).value)}
                    >
                      <option value="">-</option>
                      <option value="PASS">PASS</option>
                      <option value="NEEDS_FIX">NEEDS_FIX</option>
                      <option value="BLOCKED">BLOCKED</option>
                    </select>
                  </div>
                </div>
              </div>
            {:else}
              <!-- Normal checklist group -->
              <div>
                <h4 class="text-xs font-semibold text-base-content/70 uppercase tracking-wide mb-1.5 flex items-center gap-1">
                  <span>{getGroupIcon(group.label)}</span>
                  <span>{group.label}</span>
                  <span class="badge badge-xs badge-ghost ml-1">{group.items.filter(i => i.checked).length}/{group.items.length}</span>
                </h4>
                <div class="space-y-1">
                  {#each group.items as item, idx}
                    {@const globalIdx = idx}
                    <label class="flex items-start gap-2 p-2 border border-base-300 rounded-lg bg-base-200/30 hover:bg-base-200/60 transition-colors cursor-pointer">
                      <input
                        type="checkbox"
                        class="checkbox checkbox-sm checkbox-success mt-0.5"
                        checked={item.checked}
                        onchange={() => handleToggle(section.id, group.label, globalIdx, item.checked)}
                        disabled={$toggleMutation.isPending}
                      />
                      <span class="text-sm {item.checked ? 'line-through text-base-content/50' : ''}">{item.label}</span>
                    </label>
                  {/each}
                </div>
              </div>
            {/if}
          {/each}

          <!-- Notes Section -->
          <div class="border-t border-base-300 pt-3">
            {#if editingNotes.has(section.id)}
              <div class="space-y-2">
                <h4 class="text-xs font-semibold text-base-content/70 uppercase tracking-wide">Notes</h4>
                <div class="form-control">
                  <label class="label py-0" for="notes-result-{section.id}">
                    <span class="label-text text-xs">Result</span>
                  </label>
                  <textarea
                    id="notes-result-{section.id}"
                    class="textarea textarea-sm textarea-bordered"
                    placeholder="Test result..."
                    value={notesDrafts[section.id]?.result ?? ''}
                    oninput={(e) => {
                      if (!notesDrafts[section.id]) notesDrafts[section.id] = { result: '', screenshot: '' };
                      notesDrafts[section.id].result = (e.target as HTMLTextAreaElement).value;
                    }}
                  ></textarea>
                </div>
                <div class="form-control">
                  <label class="label py-0" for="notes-screenshot-{section.id}">
                    <span class="label-text text-xs">Screenshot / Log</span>
                  </label>
                  <textarea
                    id="notes-screenshot-{section.id}"
                    class="textarea textarea-sm textarea-bordered"
                    placeholder="Screenshot path or log note..."
                    value={notesDrafts[section.id]?.screenshot ?? ''}
                    oninput={(e) => {
                      if (!notesDrafts[section.id]) notesDrafts[section.id] = { result: '', screenshot: '' };
                      notesDrafts[section.id].screenshot = (e.target as HTMLTextAreaElement).value;
                    }}
                  ></textarea>
                </div>
                <div class="flex gap-2">
                  <button class="btn btn-sm btn-primary" onclick={() => saveNotes(section.id)} disabled={$notesMutation.isPending}>Save</button>
                  <button class="btn btn-sm btn-ghost" onclick={() => cancelEditNotes(section.id)}>Cancel</button>
                </div>
              </div>
            {:else}
              <div class="flex items-start justify-between">
                <div class="text-xs text-base-content/60 space-y-0.5">
                  {#if section.notes?.result}
                    <p><span class="font-semibold">Result:</span> {section.notes.result}</p>
                  {/if}
                  {#if section.notes?.screenshot}
                    <p><span class="font-semibold">Screenshot:</span> {section.notes.screenshot}</p>
                  {/if}
                  {#if !section.notes?.result && !section.notes?.screenshot}
                    <p class="italic">No notes yet</p>
                  {/if}
                </div>
                <button class="btn btn-xs btn-ghost" onclick={() => startEditNotes(section)}>Edit Notes</button>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/each}
{/if}