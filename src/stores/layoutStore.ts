import { create } from 'zustand';
import type { InspectorSelection } from '@/lib/shell-design';

interface LayoutState {
  isCollapsed: boolean;
  /** Transient: the inspector reopens closed after a reload, by design. */
  inspectorOpen: boolean;
  /** Transient too, and carries its own route so it can never be misread. */
  selection: InspectorSelection | null;
  toggleCollapsed: () => void;
  setCollapsed: (v: boolean) => void;
  toggleInspector: () => void;
  setInspectorOpen: (v: boolean) => void;
  /** Selects, or clears with null — the shell needs no second setter. */
  setSelection: (v: InspectorSelection | null) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  isCollapsed: false,
  inspectorOpen: false,
  selection: null,
  setSelection: (selection) => set({ selection }),
  toggleCollapsed: () => set((s) => ({ isCollapsed: !s.isCollapsed })),
  setCollapsed: (v) => set({ isCollapsed: v }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setInspectorOpen: (v) => set({ inspectorOpen: v }),
}));
