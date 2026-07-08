import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Theme } from '@/config';

interface AppState {
  theme: Theme;
  autoRefresh: boolean;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setAutoRefresh: (enabled: boolean) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      theme: 'light',
      autoRefresh: true,
      toggleTheme: () =>
        set((state) => ({
          theme: state.theme === 'dark' ? 'light' : 'dark',
        })),
      setTheme: (theme) => set({ theme }),
      setAutoRefresh: (enabled) => set({ autoRefresh: enabled }),
    }),
    {
      name: 'hermes-app',
      partialize: (state) => ({
        theme: state.theme,
        autoRefresh: state.autoRefresh,
      }),
    }
  )
);
