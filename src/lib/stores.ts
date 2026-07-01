// Hermes Dashboard Svelte Stores
import { writable } from 'svelte/store';

export const activeProject = writable<string>(
  localStorage.getItem('hermesActiveProject') || 'my-monorepo'
);

activeProject.subscribe((slug) => {
  localStorage.setItem('hermesActiveProject', slug);
});

export const token = writable<string>(
  localStorage.getItem('hermesToken') || ''
);

token.subscribe((t) => {
  if (t) {
    localStorage.setItem('hermesToken', t);
  }
});

const VALID_TABS = ['analytics', 'llm', 'health', 'smoke', 'control', 'alerts', 'bridge', 'workers', 'graphify', 'scanners', 'storage', 'memory-graph', 'chat', 'artifacts'];

function getTabFromPath(): string {
  const path = window.location.pathname.replace(/^\/|\/$/g, '');
  return VALID_TABS.includes(path) ? path : 'analytics';
}

export const activeTab = writable<string>(getTabFromPath());

function navigateToTab(tab: string) {
  const url = tab === 'analytics' ? '/' : `/${tab}`;
  window.history.pushState({ tab }, '', url);
}

activeTab.subscribe((tab) => {
  const current = window.location.pathname.replace(/^\/|\/$/g, '');
  if (current !== tab) {
    navigateToTab(tab);
  }
});

export const autoRefresh = writable<boolean>(false);

export const toastMessage = writable<string>('');

// Theme store
function createThemeStore() {
  const key = 'hermesTheme';
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  const initial: 'light' | 'dark' = stored === 'dark' ? 'dark' : 'light';
  const { subscribe, set } = writable(initial);

  return {
    subscribe,
    set: (value: 'light' | 'dark') => {
      localStorage.setItem(key, value);
      document.documentElement.setAttribute('data-theme', value);
      set(value);
    },
    toggle: () => {
      const current = document.documentElement.getAttribute('data-theme') as 'light' | 'dark' || 'light';
      const next = current === 'light' ? 'dark' : 'light';
      localStorage.setItem(key, next);
      document.documentElement.setAttribute('data-theme', next);
      set(next);
    }
  };
}

export const theme = createThemeStore();
