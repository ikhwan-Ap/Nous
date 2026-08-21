// Project context only. Browser credentials are never stored here.

import { create } from 'zustand';
import type { Project } from '@/types';

export type WorkspaceBootstrapStatus = 'idle' | 'loading' | 'ready' | 'error';

interface AuthState {
  activeProject: string | null;
  projects: Project[];
  bootstrapStatus: WorkspaceBootstrapStatus;
  setActiveProject: (slug: string) => void;
  setProjects: (projects: Project[]) => void;
  setBootstrapStatus: (bootstrapStatus: WorkspaceBootstrapStatus) => void;
  setWorkspaceIdentity: (identity: { activeProject: string; projects: Project[] }) => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>()((set) => ({
  activeProject: null,
  projects: [],
  bootstrapStatus: 'idle',
  setActiveProject: (activeProject) => set({ activeProject }),
  setProjects: (projects) => set({ projects }),
  setBootstrapStatus: (bootstrapStatus) => set({ bootstrapStatus }),
  setWorkspaceIdentity: ({ activeProject, projects }) => set({
    activeProject,
    projects,
    bootstrapStatus: 'ready',
  }),
  reset: () => set({ activeProject: null, projects: [], bootstrapStatus: 'idle' }),
}));

export type AuthStoreState = AuthState;
