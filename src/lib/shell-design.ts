import type { LucideIcon } from 'lucide-react';
import { FolderKanban, Network, Package } from 'lucide-react';

/** Icon strip for sections. Holds icons only, so it stays narrow. */
export const SHELL_RAIL_WIDTH = 52;
/** Work/session panel. The approved width, unchanged from the prior shell. */
export const SHELL_SESSIONS_WIDTH = 232;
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

export interface RailSection {
  id: string;
  /** Spoken name. The rail shows an icon, so this is the accessible name. */
  label: string;
  icon: LucideIcon;
  path: string;
}

/**
 * Sections behind the icon rail. Work is the canvas; the rest are the
 * retained secondary surfaces, kept deep-linkable but out of the main flow.
 * Every path is route-backed — the rail invents no destination.
 */
export const RAIL_SECTIONS: readonly RailSection[] = [
  { id: 'work', label: 'Work', icon: FolderKanban, path: '/' },
  { id: 'evidence', label: 'Evidence', icon: Package, path: '/evidence' },
  { id: 'structure', label: 'Structure', icon: Network, path: '/structure' },
];

export interface RailSectionDescription {
  label: string;
  /** True only on this section's own route, so the rail cannot mislabel itself. */
  current: boolean;
}

export function describeRailSection(section: RailSection, pathname: string): RailSectionDescription {
  return {
    label: section.label,
    current: section.path === '/' ? pathname === '/' : pathname.startsWith(section.path),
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
