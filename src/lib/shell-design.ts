import type { LucideIcon } from 'lucide-react';
import { Activity, Bell, FolderKanban, ListChecks, Network, Package } from 'lucide-react';
import type { Theme } from '@/config';

/** Icon strip for sections. Holds icons only, so it stays narrow. */
export const SHELL_RAIL_WIDTH = 52;
/** Work/session panel. The approved width, unchanged from the prior shell. */
export const SHELL_SESSIONS_WIDTH = 232;
/** Collapsed work panel: still a rail, so the way back stays on screen. */
export const SHELL_SESSIONS_COLLAPSED_WIDTH = 44;
/** Docked inspector. The approved width, unchanged. */
export const SHELL_INSPECTOR_WIDTH = 312;
/** Collapsed inspector: a reopen strip, never a disappearance. */
export const SHELL_INSPECTOR_COLLAPSED_WIDTH = 44;
export const SHELL_MIN_WIDTH = 640;
export const SHELL_COMPACT_WIDTH = 1024;

/** Single gutter shared by the rail, the work panel, and the canvas. */
export const SHELL_PANE_INSET = 16;

export function shouldShowNarrowViewportNotice(width: number): boolean {
  return width < SHELL_MIN_WIDTH;
}

/** Below this the work panel collapses into the rail; the canvas keeps the width. */
export function shouldCollapseSessions(width: number): boolean {
  return width < SHELL_COMPACT_WIDTH;
}

/** Shown wherever the UI would otherwise imply the frontend can dispatch work. */
export const HOST_DISPATCH_UNAVAILABLE = 'Host dispatch is not connected.';

/**
 * What the operator has asked of the side columns.
 * `focusMode` is deliberately separate from the two collapse flags: focus is a
 * temporary override, so leaving it must restore the arrangement the operator
 * chose rather than whatever focus wrote over it.
 */
export interface ShellPanelState {
  compact: boolean;
  focusMode: boolean;
  workCollapsed: boolean;
  inspectorCollapsed: boolean;
  /** False when the canvas projected no item, so no inspector is claimed. */
  inspectorAvailable: boolean;
}

export interface PanelDescription {
  visible: boolean;
  collapsed: boolean;
  /** 0 when the panel reserves no fixed column (compact strip, or absent). */
  width: number;
  /** Compact only: the work list rides above the canvas instead of beside it. */
  asStrip: boolean;
  toggleLabel: string;
}

export interface ShellPanelsDescription {
  work: PanelDescription;
  inspector: PanelDescription;
  focus: { active: boolean; toggleLabel: string };
}

/**
 * Resolves the two side columns for one render.
 *
 * Focus collapses both columns for its duration without mutating the
 * operator's own collapse flags, so exiting focus returns the shell to
 * exactly the arrangement it had. Compact viewports keep their existing
 * behaviour: the work list is a strip and the docked inspector is absent.
 */
export function describeShellPanels(state: ShellPanelState): ShellPanelsDescription {
  const workCollapsed = state.focusMode || state.workCollapsed;
  const inspectorCollapsed = state.focusMode || state.inspectorCollapsed;
  const inspectorVisible = !state.compact && state.inspectorAvailable;

  return {
    work: {
      visible: true,
      collapsed: workCollapsed,
      asStrip: state.compact,
      width: state.compact
        ? 0
        : workCollapsed
          ? SHELL_SESSIONS_COLLAPSED_WIDTH
          : SHELL_SESSIONS_WIDTH,
      toggleLabel: workCollapsed ? 'Expand work list' : 'Collapse work list',
    },
    inspector: {
      visible: inspectorVisible,
      collapsed: inspectorCollapsed,
      asStrip: false,
      width: !inspectorVisible
        ? 0
        : inspectorCollapsed
          ? SHELL_INSPECTOR_COLLAPSED_WIDTH
          : SHELL_INSPECTOR_WIDTH,
      toggleLabel: inspectorCollapsed ? 'Expand details' : 'Collapse details',
    },
    focus: {
      active: state.focusMode,
      toggleLabel: state.focusMode ? 'Exit focus' : 'Focus the canvas',
    },
  };
}

export interface RailSection {
  id: string;
  /** Spoken name. The rail shows an icon, so this is the accessible name. */
  label: string;
  icon: LucideIcon;
  path: string;
}

/**
 * Sections behind the icon rail, in the approved v15 order. Work is the
 * canvas; the rest are the retained secondary surfaces.
 *
 * The rail is the shell's only navigation — there is no header and no grouped
 * nav — so a rendered route missing from this list is reachable by deep link
 * alone. Health, alerts and checks were exactly that, which is why they are
 * here rather than left as orphans. Every path is route-backed: the rail
 * invents no destination.
 */
export const RAIL_SECTIONS: readonly RailSection[] = [
  { id: 'work', label: 'Work', icon: FolderKanban, path: '/' },
  { id: 'evidence', label: 'Evidence', icon: Package, path: '/evidence' },
  { id: 'structure', label: 'Structure', icon: Network, path: '/structure' },
  { id: 'health', label: 'Health', icon: Activity, path: '/health' },
  { id: 'alerts', label: 'Alerts', icon: Bell, path: '/alerts' },
  { id: 'checks', label: 'Checks', icon: ListChecks, path: '/checks' },
];

export interface ThemeToggleDescription {
  /** The theme the toggle would move to. */
  next: Theme;
  /** Names the destination, never the current state, so the action is unambiguous. */
  label: string;
}

/** The rail closes with the theme toggle (approved v15). */
export function describeThemeToggle(theme: Theme): ThemeToggleDescription {
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return { next, label: `Switch to ${next} theme` };
}

export interface RailSectionDescription {
  label: string;
  /** True only on this section's own route, so the rail cannot mislabel itself. */
  current: boolean;
}

/**
 * Marks a section current on its own route and on routes nested beneath it.
 *
 * The match is exact or on a whole path segment. A bare `startsWith` would
 * light up the Health icon on `/healthz` — a path the router sends to the 404
 * page — so the rail would claim a destination it never navigated to.
 */
export function describeRailSection(section: RailSection, pathname: string): RailSectionDescription {
  return {
    label: section.label,
    current: pathname === section.path
      // '/' already matched exactly above; without this guard its child test
      // would append a second slash and match every route in the shell.
      || (section.path !== '/' && pathname.startsWith(`${section.path}/`)),
  };
}

export interface WorkspaceRootState {
  activeProject: string | null;
  projects: readonly { slug: string; label?: string }[];
}

export interface WorkspaceRootDescription {
  available: boolean;
  label: string;
  /** Kept for the tooltip; the shell states identity, never a switcher. */
  detail: string;
}

/** Names the workspace from projected identity only. The window is the project. */
export function describeWorkspaceRoot({ activeProject, projects }: WorkspaceRootState): WorkspaceRootDescription {
  if (!activeProject) return { available: false, label: 'No project projected', detail: '' };
  const active = projects.find((project) => project.slug === activeProject);
  return {
    available: true,
    label: active?.label || activeProject,
    detail: '',
  };
}

/**
 * A read-only item a canvas projected into the shell.
 * `route` and `project` are the full identity of where it came from, and are
 * what make the selection safe to hold transiently: the panel renders it
 * only back on that same route of that same project.
 */
export interface InspectorSelection {
  route: string;
  /** The active project slug the item was selected under. */
  project: string;
  /** What the canvas calls this kind of item, e.g. 'Node' or 'Task'. */
  kind: string;
  id: string;
  rows: readonly { label: string; value: string }[];
}

/**
 * Most canvas-projected rows the docked inspector shows for one item.
 * Counts only the caller's `rows`; the shell's own Route row is added on top
 * of the cap, so the rendered list can be one longer.
 */
export const INSPECTOR_MAX_ROWS = 12;

/** Inspector tabs, offered only where the route actually projects that data. */
export type InspectorTabId = 'detail' | 'evidence';

export interface InspectorTab {
  id: InspectorTabId;
  label: string;
}

export interface InspectorDescription {
  /** 'item' only while a selection from this very route and project is held. */
  scope: 'canvas' | 'item';
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  /** Tabs with real data behind them. Never a tab that would open empty. */
  tabs: InspectorTab[];
  /** True when the canvas projected more rows than the panel will show. */
  truncated: boolean;
  /** Present exactly when truncated, so the panel can state what was dropped. */
  truncatedNotice?: string;
  readOnly: true;
  chat: { enabled: false; notice: string };
}

/** Canvases the shell knows, and what each one actually projects. */
const CANVAS_DETAIL: Record<string, { title: string; projects: string }> = {
  '/': {
    title: 'Work',
    projects: 'Queued work with its status and recorded activity.',
  },
  '/structure': {
    title: 'Structure',
    projects: 'Code-structure hints bound to the last published index. Never proof.',
  },
  '/evidence': {
    title: 'Evidence',
    projects: 'Stored evidence with content digests and lineage.',
  },
};

export function isKnownCanvasRoute(pathname: string): boolean {
  return pathname in CANVAS_DETAIL;
}

/**
 * Read-only panel describing the active canvas, or one item it selected.
 *
 * A selection is honoured only back on the route AND project that produced
 * it. Both halves are checked here, at render time, because clearing the
 * selection in an effect necessarily runs after paint — a project switch
 * would otherwise show one frame of the old project's item under the new
 * project's identity. An unresolved identity on either side fails closed to
 * canvas scope. Either scope stays read-only.
 */
export function describeInspector(
  pathname: string,
  selection: InspectorSelection | null = null,
  activeProject: string | null = null,
): InspectorDescription {
  const chat = { enabled: false, notice: HOST_DISPATCH_UNAVAILABLE } as const;
  const canvas = CANVAS_DETAIL[pathname];
  if (!canvas) {
    return {
      scope: 'canvas',
      title: 'Nothing to show',
      summary: 'This path matches no projected canvas.',
      details: [],
      tabs: [],
      truncated: false,
      readOnly: true,
      chat,
    };
  }

  const belongsHere = selection !== null
    && selection.route === pathname
    // Both identities must be resolved before either can be compared.
    && !!activeProject
    && !!selection.project
    && selection.project === activeProject;

  if (belongsHere) {
    const shown = selection.rows.slice(0, INSPECTOR_MAX_ROWS);
    const dropped = selection.rows.length - shown.length;
    // Evidence is a real per-task feed; it is offered only there.
    const tabs: InspectorTab[] = [{ id: 'detail', label: 'Detail' }];
    if (pathname === '/') tabs.push({ id: 'evidence', label: 'Evidence' });

    return {
      scope: 'item',
      title: selection.id,
      summary: `${selection.kind} · read-only`,
      details: shown,
      tabs,
      truncated: dropped > 0,
      ...(dropped > 0
        ? { truncatedNotice: `Showing ${shown.length} of ${selection.rows.length} details.` }
        : {}),
      readOnly: true,
      chat,
    };
  }

  return {
    scope: 'canvas',
    title: canvas.title,
    summary: canvas.projects,
    details: [],
    tabs: [],
    truncated: false,
    readOnly: true,
    chat,
  };
}
