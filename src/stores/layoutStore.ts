import { create } from 'zustand';
import type { InspectorSelection } from '@/lib/shell-design';

interface LayoutState {
  /** Transient: the work panel reopens expanded after a reload, by design. */
  workCollapsed: boolean;
  /** Transient too — the docked inspector starts expanded when an item opens. */
  inspectorCollapsed: boolean;
  /**
   * Whether the Details surface is open at all, which is a different question
   * from whether it is collapsed.
   *
   * The approved mockup carries this as `data-details="open"|"closed"` and
   * starts closed: Details is something the operator asks for, not a column
   * that appears because an item happens to be selected. Focus closes it and
   * changing route closes it, exactly as the mockup's own script does.
   */
  detailsOpen: boolean;
  /**
   * Temporary canvas focus. Held apart from the two collapse flags so that
   * leaving focus restores the operator's own arrangement instead of
   * whatever focus would otherwise have written over it.
   */
  focusMode: boolean;
  /** Transient too, and carries its own route so it can never be misread. */
  selection: InspectorSelection | null;
  /**
   * Which work row is open in the shell's work column.
   *
   * Held here rather than in the Work page because the column is shell chrome:
   * the approved mockup keeps it beside every section, so the operator's choice
   * has to outlive a route change. Deliberately NOT cleared alongside
   * `selection` — that one is route-scoped by contract; this is shell state.
   */
  selectedWorkId: string | null;
  setSelectedWorkId: (v: string | null) => void;
  toggleWorkCollapsed: () => void;
  toggleInspectorCollapsed: () => void;
  toggleDetails: () => void;
  setDetailsOpen: (v: boolean) => void;
  toggleFocus: () => void;
  setFocusMode: (v: boolean) => void;
  /** Selects, or clears with null — the shell needs no second setter. */
  setSelection: (v: InspectorSelection | null) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  workCollapsed: false,
  inspectorCollapsed: false,
  detailsOpen: false,
  focusMode: false,
  selection: null,
  selectedWorkId: null,
  setSelection: (selection) => set({ selection }),
  setSelectedWorkId: (selectedWorkId) => set({ selectedWorkId }),
  toggleWorkCollapsed: () => set((s) => ({ workCollapsed: !s.workCollapsed })),
  toggleInspectorCollapsed: () => set((s) => ({ inspectorCollapsed: !s.inspectorCollapsed })),
  // Opening Details also un-collapses it: otherwise asking for Details would
  // produce a bare reopen strip, which reads as the control having failed.
  toggleDetails: () => set((s) => (s.detailsOpen
    ? { detailsOpen: false }
    : { detailsOpen: true, inspectorCollapsed: false })),
  setDetailsOpen: (detailsOpen) => set({ detailsOpen }),
  // Focus is the canvas alone, so it takes the Details surface with it. The
  // mockup's own focus handler calls closeDetails for the same reason.
  toggleFocus: () => set((s) => (s.focusMode
    ? { focusMode: false }
    : { focusMode: true, detailsOpen: false })),
  setFocusMode: (focusMode) => set({ focusMode }),
}));
