<script lang="ts">
  import { activeProject } from '$lib/stores';
  import { fetchWithAuth } from '$lib/api';
  import FolderBrowser from './FolderBrowser.svelte';

  let { onImportSuccess, projectsRoot = '' }: { onImportSuccess: (slug: string) => void | Promise<void>; projectsRoot?: string } = $props();

  let importSlug = $state('');
  let importPath = $state('');
  let importName = $state('');
  let showBrowser = $state(false);
  let previewData = $state<any>(null);
  let previewLoading = $state(false);
  let importLoading = $state(false);
  let importSuccess = $state(false);
  let error = $state<string | null>(null);

  function openBrowser() {
    showBrowser = true;
  }

  function closeBrowser() {
    showBrowser = false;
  }

  function handleFolderSelect(path: string, slug: string, name: string) {
    importPath = path;
    if (!importSlug) importSlug = slug;
    if (!importName) importName = name;
    showBrowser = false;
  }

  async function previewImport() {
    if (!importPath) return;
    previewLoading = true;
    previewData = null;
    error = null;
    try {
      const result = await fetchWithAuth<any>('/api/projects/preview-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined })
      });
      previewData = result;
      if (result.slug && !importSlug) importSlug = result.slug;
      if (result.name && !importName) importName = result.name;
    } catch (e: any) {
      error = e.message;
    } finally {
      previewLoading = false;
    }
  }

  async function importProjectPath() {
    if (!importPath) return;
    importLoading = true;
    importSuccess = false;
    error = null;
    try {
      const result = await fetchWithAuth<{ slug?: string }>('/api/projects/import-path', {
        method: 'POST',
        body: JSON.stringify({ path: importPath, slug: importSlug || undefined, name: importName || undefined })
      });
      const slug = result.slug || importSlug;
      if (slug) activeProject.set(slug);
      window.dispatchEvent(new CustomEvent('hermes:projects-changed', { detail: { slug } }));
      importSuccess = true;
      importSlug = '';
      importPath = '';
      importName = '';
      previewData = null;
      await onImportSuccess(slug);
    } catch (e: any) {
      error = e.message;
    } finally {
      importLoading = false;
    }
  }
</script>

<div class="card bg-base-100 shadow">
  <div class="card-body">
    <h2 class="card-title">Import Project from Path</h2>
    <p class="text-xs text-base-content/60 mb-2">Relative paths resolve from <span class="font-mono">{projectsRoot || 'projects root'}</span>. Absolute paths may point to any readable external source root. Hermes writes runtime artifacts only under <span class="font-mono">projects/&lt;slug&gt;/runtime</span>.</p>

    <div class="grid grid-cols-1 gap-4">
      <div class="form-control">
        <label class="label" for="ctrl-import-path"><span class="label-text">Project Path</span></label>
        <div class="join">
          <input
            id="ctrl-import-path"
            type="text"
            class="input input-bordered join-item flex-1"
            bind:value={importPath}
            placeholder="e.g. my-monorepo or D:/path/to/project"
          />
          <button class="btn btn-outline join-item" onclick={openBrowser}>
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" /></svg>
            Browse
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="form-control">
          <label class="label" for="ctrl-import-slug"><span class="label-text">Slug</span> <span class="label-text-alt text-base-content/40">auto-detected</span></label>
          <input id="ctrl-import-slug" type="text" class="input input-bordered" bind:value={importSlug} placeholder="my-project" />
        </div>
        <div class="form-control">
          <label class="label" for="ctrl-import-name"><span class="label-text">Name</span> <span class="label-text-alt text-base-content/40">auto-detected</span></label>
          <input id="ctrl-import-name" type="text" class="input input-bordered" bind:value={importName} placeholder="My Project" />
        </div>
      </div>

      <div class="flex gap-2">
        <button class="btn btn-outline" onclick={previewImport} disabled={!importPath || previewLoading}>
          {#if previewLoading}
            <span class="loading loading-spinner loading-sm"></span>
          {:else}
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
          {/if}
          Preview
        </button>
        <button class="btn btn-primary" onclick={importProjectPath} disabled={!importPath || importLoading}>
          {#if importLoading}
            <span class="loading loading-spinner loading-sm"></span>
          {:else}
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
          {/if}
          Import
        </button>
      </div>
    </div>

    {#if importSuccess}
      <div class="alert alert-success mt-3">
        <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        <span>Project imported successfully!</span>
      </div>
    {/if}

    {#if previewData}
      <div class="mt-3 p-3 bg-base-200 rounded-lg">
        <h3 class="font-semibold text-sm mb-2">Preview</h3>
        <div class="grid grid-cols-2 gap-2 text-sm">
          <div><span class="text-base-content/60">Slug:</span> <span class="font-mono">{previewData.slug}</span></div>
          <div><span class="text-base-content/60">Name:</span> {previewData.name}</div>
          <div><span class="text-base-content/60">Stack:</span> <span class="badge badge-sm">{previewData.stack?.stack || 'unknown'}</span></div>
          <div><span class="text-base-content/60">Root:</span> <span class="font-mono text-xs">{previewData.root}</span></div>
        </div>
        {#if previewData.stack?.languages?.length}
          <div class="mt-2">
            <span class="text-xs text-base-content/60">Languages:</span>
            {#each previewData.stack.languages as lang}
              <span class="badge badge-xs badge-ghost ml-1">{lang}</span>
            {/each}
          </div>
        {/if}
        {#if previewData.stack?.frameworks?.length}
          <div class="mt-1">
            <span class="text-xs text-base-content/60">Frameworks:</span>
            {#each previewData.stack.frameworks as fw}
              <span class="badge badge-xs badge-ghost ml-1">{fw}</span>
            {/each}
          </div>
        {/if}
        {#if previewData.topics?.length}
          <div class="mt-2">
            <span class="text-xs text-base-content/60">Topics ({previewData.topics.length}):</span>
            {#each previewData.topics as topic}
              <span class="badge badge-xs badge-primary ml-1">{topic.topic}</span>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<FolderBrowser show={showBrowser} selectedPath={importPath} onClose={closeBrowser} onSelect={handleFolderSelect} />