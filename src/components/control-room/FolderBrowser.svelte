<script lang="ts">
  import { fetchWithAuth } from '$lib/api';

  interface BrowseResult {
    current: string;
    parent: string | null;
    entries: string[];
    workspaceRoot: string;
  }

  let {
    show,
    selectedPath,
    onClose,
    onSelect,
  }: {
    show: boolean;
    selectedPath: string;
    onClose: () => void;
    onSelect: (path: string, slug: string, name: string) => void;
  } = $props();

  let loading = $state(false);
  let current = $state('.');
  let entries = $state<string[]>([]);
  let parent = $state<string | null>(null);
  let selected = $state('');
  let error = $state<string | null>(null);

  $effect(() => {
    if (show) {
      selected = selectedPath || '.';
      browseTo('.');
    }
  });

  async function browseTo(path: string) {
    loading = true;
    error = null;
    try {
      const result = await fetchWithAuth<BrowseResult>(`/api/browse-dirs?path=${encodeURIComponent(path)}`);
      current = result.current;
      entries = result.entries;
      parent = result.parent;
      selected = result.current;
    } catch (e: any) {
      error = e.message;
    } finally {
      loading = false;
    }
  }

  function selectFolder(name: string) {
    const newPath = current === '.' ? name : `${current}/${name}`;
    browseTo(newPath);
  }

  function goParent() {
    if (parent) browseTo(parent);
  }

  function confirmSelection() {
    const parts = selected.split(/[\\/]/);
    const folderName = parts[parts.length - 1] || '';
    const slug = folderName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    onSelect(selected, slug, folderName);
  }
</script>

{#if show}
  <dialog class="modal modal-open">
    <div class="modal-box max-w-lg">
      <h3 class="font-bold text-lg mb-1">Browse Folders</h3>
      <p class="text-xs text-base-content/60 mb-4">Select a project folder to import.</p>

      <div class="breadcrumbs text-sm mb-3">
        <ul>
          <li>
            <button class="link link-primary" onclick={() => browseTo('.')}>
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" /></svg>
              projects root
            </button>
          </li>
          {#each current.split('/').filter(Boolean) as segment, i}
            {@const pathToSegment = current.split('/').slice(0, i + 1).join('/')}
            <li><button class="link" onclick={() => browseTo(pathToSegment)}>{segment}</button></li>
          {/each}
        </ul>
      </div>

      {#if error}
        <div class="alert alert-error text-xs mb-2">{error}</div>
      {/if}

      {#if loading}
        <div class="flex justify-center py-8">
          <span class="loading loading-spinner loading-md"></span>
        </div>
      {:else}
        <div class="border border-base-300 rounded-lg max-h-64 overflow-y-auto">
          {#if parent !== null}
            <button
              class="flex items-center gap-2 w-full px-3 py-2 hover:bg-base-200 transition-colors border-b border-base-300"
              onclick={goParent}
            >
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-base-content/40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 10l7-7m0 0l7 7m-7-7v18" /></svg>
              <span class="text-sm">..</span>
            </button>
          {/if}

          {#if entries.length === 0}
            <p class="text-sm text-base-content/60 p-4 text-center">No subdirectories</p>
          {:else}
            {#each entries as entry}
              {@const fullPath = current === '.' ? entry : `${current}/${entry}`}
              {@const isSelected = selected === fullPath}
              <button
                class="flex items-center gap-2 w-full px-3 py-2 hover:bg-base-200 transition-colors {isSelected ? 'bg-primary/10 border-l-2 border-primary' : ''}"
                onclick={() => selectFolder(entry)}
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-warning" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
                <span class="text-sm {isSelected ? 'font-semibold' : ''}">{entry}</span>
              </button>
            {/each}
          {/if}
        </div>

        <div class="mt-3 text-sm">
          <span class="text-base-content/60">Selected:</span>
          <span class="font-mono ml-1 {selected ? 'text-primary' : 'text-base-content/40'}">
            {selected || '(none)'}
          </span>
        </div>
      {/if}

      <div class="modal-action">
        <button class="btn btn-ghost" onclick={onClose}>Cancel</button>
        <button class="btn btn-primary" onclick={confirmSelection} disabled={!selected}>Select Folder</button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop">
      <button onclick={onClose}>close</button>
    </form>
  </dialog>
{/if}