import { create } from 'zustand';

interface LayoutState {
  isCollapsed: boolean;
  toggleCollapsed: () => void;
  setCollapsed: (v: boolean) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  isCollapsed: false,
  toggleCollapsed: () => set((s) => ({ isCollapsed: !s.isCollapsed })),
  setCollapsed: (v) => set({ isCollapsed: v }),
}));
