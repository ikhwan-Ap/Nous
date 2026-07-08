// Auth Store — token + active project (Zustand + persist)
// Replaces Svelte's token/activeProject writable stores

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Project } from '@/types';

// Auto-load token dari env (VITE_API_TOKEN) jika ada
const ENV_TOKEN = import.meta.env.VITE_API_TOKEN || '';

interface AuthState {
  token: string;
  activeProject: string;
  projects: Project[];
  setToken: (token: string) => void;
  setActiveProject: (slug: string) => void;
  setProjects: (projects: Project[]) => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: ENV_TOKEN,
      activeProject: 'hermes',
      projects: [],
      setToken: (token) => set({ token }),
      setActiveProject: (slug) => set({ activeProject: slug }),
      setProjects: (projects) => set({ projects }),
      reset: () => set({ token: ENV_TOKEN, activeProject: 'hermes', projects: [] }),
    }),
    {
      name: 'hermes-auth',
      partialize: (state) => ({
        token: state.token,
        activeProject: state.activeProject,
      }),
    }
  )
);
