import { create } from 'zustand';
import type { InspectorSelection } from '@/lib/shell-design';

interface LayoutState {
  /** Transient: the work panel reopens expanded after a reload, by design. */
  workCollapsed: boolean;
  /** Transient too — the docked inspector starts expanded when an item opens. */
  inspectorCollapsed: boolean;
  /**
   * Temporary canvas focus. Held apart from the two collapse flags so that
   * leaving focus restores the operator's own arrangement instead of
   * whatever focus would otherwise have written over it.
   */
  focusMode: boolean;
  /** Transient too, and carries its own route so it can never be misread. */
  selection: InspectorSelection | null;
  toggleWorkCollapsed: () => void;
  toggleInspectorCollapsed: () => void;
  toggleFocus: () => void;
  setFocusMode: (v: boolean) => void;
  /** Selects, or clears with null — the shell needs no second setter. */
  setSelection: (v: InspectorSelection | null) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  workCollapsed: false,
  inspectorCollapsed: false,
  focusMode: false,
  selection: null,
  setSelection: (selection) => set({ selection }),
  toggleWorkCollapsed: () => set((s) => ({ workCollapsed: !s.workCollapsed })),
  toggleInspectorCollapsed: () => set((s) => ({ inspectorCollapsed: !s.inspectorCollapsed })),
  toggleFocus: () => set((s) => ({ focusMode: !s.focusMode })),
  setFocusMode: (focusMode) => set({ focusMode }),
}));
