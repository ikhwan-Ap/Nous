<script lang="ts">
  import { onMount } from 'svelte';
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import { activeTab, activeProject, token, toastMessage, theme, autoRefresh } from '$lib/stores';
  import type { Project } from '$lib/types';
  import { fetchWithAuth } from '$lib/api';
  import { queryClient } from '$lib/queryClient';

  // Tab components
  import Analytics from './components/tabs/Analytics.svelte';
  import LlmMetrics from './components/tabs/LlmMetrics.svelte';
  import Health from './components/tabs/Health.svelte';
  import Smoke from './components/tabs/Smoke.svelte';
  import ControlRoom from './components/tabs/ControlRoom.svelte';
  import Alerts from './components/tabs/Alerts.svelte';
  import Bridge from './components/tabs/Bridge.svelte';
  import Storage from './components/tabs/Storage.svelte';
  import Workers from './components/tabs/Workers.svelte';
  import Graphify from './components/tabs/Graphify.svelte';
  import Scanners from './components/tabs/Scanners.svelte';
  import MemoryGraph from './components/tabs/MemoryGraph.svelte';
  import Chat from './components/tabs/Chat.svelte';
  import Artifacts from './components/tabs/Artifacts.svelte';

  // Shared components
  import ProjectSwitcher from './components/shared/ProjectSwitcher.svelte';
  import Toast from './components/shared/Toast.svelte';

  let projects: Project[] = [];
  let topStatus = 'loading...';
  let tokenInput = '';
  let showTokenInput = false;

  const tabs = [
    { id: 'analytics', label: 'Analytics' },
    { id: 'llm', label: 'LLM Metrics' },
    { id: 'health', label: 'Health' },
    { id: 'smoke', label: 'Smoke' },
    { id: 'control', label: 'Control Room' },
    { id: 'alerts', label: 'Alerts' },
    { id: 'bridge', label: 'Nous⇄Hermes' },
    { id: 'workers', label: 'Workers' },
    { id: 'graphify', label: 'Graphify' },
    { id: 'scanners', label: 'Scanners' },
    { id: 'storage', label: 'DB Storage' },
    { id: 'memory-graph', label: 'Memory Graph' },
    { id: 'chat', label: 'Chat' },
    { id: 'artifacts', label: 'Artifacts' },
  ];

  async function loadProjects() {
    try {
      const data = await fetchWithAuth<{ projects?: Array<Project & { name?: string }>; activeProject?: string }>('/api/projects');
      projects = (data.projects || []).map((project) => ({
        ...project,
        label: project.slug === '_hermes' ? 'Hermes Root / Global' : (project.label || project.name || project.slug),
      }));
      if (!projects.length && data.activeProject) {
        projects = [{ slug: data.activeProject, label: data.activeProject }];
      }
      const selectable = projects.filter((project) => project.rootExists !== false);
      if (selectable.length && !selectable.some((project) => project.slug === $activeProject)) {
        activeProject.set(data.activeProject && selectable.some((project) => project.slug === data.activeProject) ? data.activeProject : selectable[0].slug);
      }
    } catch (err) {
      console.error('Failed to load projects:', err);
    }
  }

  function handleProjectChange(slug: string) {
    if (slug && slug !== $activeProject) {
      activeProject.set(slug);
      location.reload();
    }
  }

  function switchTab(name: string) {
    activeTab.set(name);
  }

  function refresh() {
    const t = $token;
    if (!t) {
      topStatus = 'enter token to load';
      return;
    }
    topStatus = 'loading…';
    loadProjects();
    queryClient.invalidateQueries();
    topStatus = 'updated ' + new Date().toLocaleTimeString();
  }

  function saveToken() {
    if (tokenInput.trim()) {
      token.set(tokenInput.trim());
      localStorage.setItem('hermesToken', tokenInput.trim());
      showTokenInput = false;
      loadProjects();
    }
  }

  function resetToken() {
    localStorage.removeItem('hermesToken');
    token.set('');
    tokenInput = '';
    location.reload();
  }

  function exportJson() {
    const cache = queryClient.getQueryCache();
    const queries = cache.getAll();
    const payload: Record<string, any> = { exportedAt: new Date().toISOString() };
    queries.forEach(q => {
      if (q.state.data) {
        payload[q.queryKey.join('/')] = q.state.data;
      }
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hermes-dashboard-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toastMessage.set('Exported');
  }

  function toggleAuto(e: Event) {
    const checked = (e.target as HTMLInputElement).checked;
    autoRefresh.set(checked);
    queryClient.setDefaultOptions({
      queries: {
        refetchInterval: checked ? 10000 : false,
      },
    });
  }

  onMount(() => {
    const savedTheme = localStorage.getItem('hermesTheme') as 'light' | 'dark';
    if (savedTheme) {
      document.documentElement.setAttribute('data-theme', savedTheme);
      theme.set(savedTheme);
    }

    const savedToken = localStorage.getItem('hermesToken');
    if (savedToken) {
      token.set(savedToken);
      tokenInput = savedToken;
      loadProjects();
    } else {
      topStatus = 'enter token to load';
      showTokenInput = true;
    }

    const onPopState = () => {
      const path = window.location.pathname.replace(/^\/|\/$/g, '');
      const valid = ['analytics','llm','health','smoke','control','alerts','bridge','workers','graphify','scanners','storage','memory-graph','chat','artifacts'];
      const tab = valid.includes(path) ? path : 'analytics';
      if (tab !== $activeTab) {
        activeTab.set(tab);
      }
    };
    const onProjectsChanged = () => {
      loadProjects();
      queryClient.invalidateQueries();
      topStatus = 'updated ' + new Date().toLocaleTimeString();
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hermes:projects-changed', onProjectsChanged);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hermes:projects-changed', onProjectsChanged);
    };
  });
</script>

<QueryClientProvider client={queryClient}>
  <!-- Header -->
  <header class="navbar bg-base-100 border-b border-base-300 sticky top-0 z-50">
    <div class="flex-1 flex items-center gap-3 min-w-0">
      <a href="/" class="btn btn-ghost text-xl font-bold shrink-0" onclick={() => { activeTab.set('analytics'); }}>Hermes Dashboard</a>
      <span class="text-sm text-base-content/50 truncate hidden sm:inline">{topStatus}</span>
    </div>

    <div class="flex-none gap-2 flex items-center">
      {#if showTokenInput || !$token}
        <div class="join">
          <input
            type="password"
            bind:value={tokenInput}
            placeholder="Enter auth token..."
            class="input input-sm input-bordered join-item w-48"
            onkeydown={(e) => e.key === 'Enter' && saveToken()}
          />
          <button class="btn btn-sm btn-primary join-item" onclick={saveToken}>Set</button>
        </div>
      {:else}
        <ProjectSwitcher
          {projects}
          current={$activeProject}
          onchange={handleProjectChange}
        />
        <button class="btn btn-sm btn-ghost" onclick={refresh} title="Refresh">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
        </button>
        <button class="btn btn-sm btn-ghost" onclick={resetToken} title="Reset Key">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" /></svg>
        </button>
        <button class="btn btn-sm btn-ghost" onclick={exportJson} title="Export">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
        </button>
        <label class="label cursor-pointer gap-2 hidden md:flex">
          <span class="label-text text-xs">10s auto</span>
          <input type="checkbox" class="toggle toggle-sm" checked={$autoRefresh} onchange={toggleAuto} />
        </label>
      {/if}

      <!-- Theme Toggle -->
      <button
        class="btn btn-sm btn-ghost btn-circle"
        onclick={() => theme.toggle()}
        title="Toggle theme"
      >
        {#if $theme === 'dark'}
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" /></svg>
        {:else}
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" /></svg>
        {/if}
      </button>
    </div>
  </header>

  <!-- Tab Navigation -->
  <nav class="bg-base-100 border-b border-base-300 px-2 sm:px-4">
    <div class="tabs overflow-x-auto scrollbar-hide">
      {#each tabs as tab}
        <button
          class="tab"
          class:tab-active={$activeTab === tab.id}
          onclick={() => switchTab(tab.id)}
          title={tab.label}
        >
          <span class="truncate">{tab.label}</span>
        </button>
      {/each}
    </div>
  </nav>

  <!-- Main Content -->
  <main class="flex-1 bg-base-200 p-4 sm:p-6 overflow-auto">
    <div class="max-w-7xl mx-auto animate-fade-in">
      {#if !$token && !showTokenInput}
        <div class="alert alert-warning max-w-lg mx-auto mt-10">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
          <span>No authentication token set. Click <strong>Key</strong> button or enter token above.</span>
        </div>
      {:else if $activeTab === 'analytics'}
        <Analytics />
      {:else if $activeTab === 'llm'}
        <LlmMetrics />
      {:else if $activeTab === 'health'}
        <Health />
      {:else if $activeTab === 'smoke'}
        <Smoke />
      {:else if $activeTab === 'control'}
        <ControlRoom />
      {:else if $activeTab === 'alerts'}
        <Alerts />
      {:else if $activeTab === 'bridge'}
        <Bridge />
      {:else if $activeTab === 'storage'}
        <Storage />
      {:else if $activeTab === 'workers'}
        <Workers />
      {:else if $activeTab === 'graphify'}
        <Graphify />
      {:else if $activeTab === 'scanners'}
        <Scanners />
      {:else if $activeTab === 'memory-graph'}
        <MemoryGraph />
      {:else if $activeTab === 'chat'}
        <Chat />
      {:else if $activeTab === 'artifacts'}
        <Artifacts />
      {:else}
        <div class="alert alert-info">
          <span>Tab "{$activeTab}" not yet implemented in Svelte migration.</span>
        </div>
      {/if}
    </div>
  </main>

  <Toast />
</QueryClientProvider>
