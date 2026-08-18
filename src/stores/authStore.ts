// Project context only. Browser credentials are never stored here.

import { create } from 'zustand';
import type { Project } from '@/types';

interface AuthState {
  activeProject: string;
  projects: Project[];
  setActiveProject: (slug: string) => void;
  setProjects: (projects: Project[]) => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>()((set) => ({
  activeProject: 'nous',
  projects: [],
  setActiveProject: (activeProject) => set({ activeProject }),
  setProjects: (projects) => set({ projects }),
  reset: () => set({ activeProject: 'nous', projects: [] }),
}));
