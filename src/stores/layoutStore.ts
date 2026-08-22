import { create } from 'zustand';

interface LayoutState {
  isCollapsed: boolean;
  /** Transient: the inspector reopens closed after a reload, by design. */
  inspectorOpen: boolean;
  toggleCollapsed: () => void;
  setCollapsed: (v: boolean) => void;
  toggleInspector: () => void;
  setInspectorOpen: (v: boolean) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  isCollapsed: false,
  inspectorOpen: false,
  toggleCollapsed: () => set((s) => ({ isCollapsed: !s.isCollapsed })),
  setCollapsed: (v) => set({ isCollapsed: v }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setInspectorOpen: (v) => set({ inspectorOpen: v }),
}));
