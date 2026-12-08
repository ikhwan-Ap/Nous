import type { LucideIcon } from 'lucide-react';
import { Activity, Bell, FolderKanban, ListChecks, Network, Package } from 'lucide-react';
import type { Theme } from '@/config';

/** Icon strip for sections. Holds icons only, so it stays narrow. */
export const SHELL_RAIL_WIDTH = 52;
/** Work/session panel. The approved width, unchanged from the prior shell. */
export const SHELL_SESSIONS_WIDTH = 232;
/** Collapsed work panel: still a rail, so the way back stays on screen. */
export const SHELL_SESSIONS_COLLAPSED_WIDTH = 44;
/**
 * Details surface. This is the approved mockup's `--details` token — 320, not
 * the 312 the shell carried before this slice. `shell-panels.test.ts` reads
 * the mockup file directly rather than restating this number, so the two
 * cannot drift apart again.
 */
export const SHELL_INSPECTOR_WIDTH = 320;
/** Collapsed inspector: a reopen strip, never a disappearance. */
export const SHELL_INSPECTOR_COLLAPSED_WIDTH = 44;
export const SHELL_MIN_WIDTH = 640;
/**
 * Below this width the work column collapses to a strip. This is the
 * approved mockup's own `@media(max-width:900px)` breakpoint — 900, not the
 * 1024 the shell carried before this slice.
 */
export const SHELL_COMPACT_WIDTH = 900;

/** Single gutter shared by the rail, the work panel, and the canvas. */
export const SHELL_PANE_INSET = 16;

/**
 * Stage header height, and therefore the top edge of the Details overlay.
 *
 * The mockup declares `.stage-head{height:44px}` and anchors Details at
 * `top:44px`, so the identity row stays visible while details are open. One
 * constant owns both, because a header and an overlay that disagree leave a
 * seam the operator can see.
 */
export const SHELL_STAGE_HEADER_HEIGHT = 44;

export function shouldShowNarrowViewportNotice(width: number): boolean {
  return width < SHELL_MIN_WIDTH;
}

/** Below this the work panel collapses into the rail; the canvas keeps the width. */
export function shouldCollapseSessions(width: number): boolean {
  // `<=`, not `<`: the mockup expresses this as `@media(max-width:900px)`, and
  // a CSS max-width query is inclusive. At exactly 900 the approved design is
  // already a strip, so `<` would leave the app a pixel wider than its design.
  return width <= SHELL_COMPACT_WIDTH;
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
  /** 0 when the panel reserves no fixed column (absent). */
  width: number;
  /**
   * Retained as a historical field: the work list used to ride above the
   * canvas at compact widths. The approved mockup narrows the same column
   * instead, so this is always false and no caller branches on it.
   */
  asStrip: boolean;
  toggleLabel: string;
  /**
   * Whether the operator can change this panel's width at all.
   *
   * False where the viewport decides it: at compact the design pins the work
   * column to its rail, so a toggle there could not act. Drawing one anyway
   * would offer a control that never does anything — the same dead-control
   * pattern the stage header had removed.
   */
  toggleable: boolean;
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
  // Compact is part of this flag, not a parallel one: the mockup's compact
  // state IS the rail (`@media(max-width:900px){.work-list{width:44px}}`).
  // Keeping it separate let the width say "railed" while the toggle still
  // offered to collapse an already-collapsed column.
  const workCollapsed = state.focusMode || state.workCollapsed || state.compact;
  const inspectorCollapsed = state.focusMode || state.inspectorCollapsed;
  const inspectorVisible = !state.compact && state.inspectorAvailable;

  return {
    work: {
      // Focus is the canvas alone. The mockup states this as
      // `.app[data-focus=on] .work-list{display:none}` — the column goes away
      // rather than narrowing, which is why focus needs its own reachable exit
      // in the stage header.
      visible: !state.focusMode,
      // Compact is a NARROWER COLUMN, not a different layout. The mockup says
      // `@media(max-width:900px){.work-list{width:44px}.work-copy
      // {display:none}}` — the same rail the manual collapse produces. The
      // shell used to restyle it as a full-width strip above the canvas, which
      // took height at exactly the width where height is scarcest and moved
      // the only route to other work away from where it sits at every other
      // width.
      collapsed: workCollapsed,
      asStrip: false,
      width: workCollapsed
        ? SHELL_SESSIONS_COLLAPSED_WIDTH
        : SHELL_SESSIONS_WIDTH,
      toggleLabel: workCollapsed ? 'Expand work list' : 'Collapse work list',
      // Focus and compact are both decided elsewhere — by the mode and by the
      // viewport — so neither leaves the operator a width to choose.
      toggleable: !state.compact && !state.focusMode,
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
      toggleable: inspectorVisible && !state.focusMode,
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
 * Sections behind the icon rail, in the approved order. Work is the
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

/** The rail closes with the theme toggle. */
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
  /**
   * Evidence the canvas already holds for this item, carried with the
   * selection rather than re-fetched.
   *
   * The panel used to hand `selection.id` to a browser-task evidence route. For
   * lifecycle work that id is an EVENT id, so the request asked the wrong owner
   * about the wrong identity. The same read that produced this selection
   * already carries its bounded pointers, so they travel with it.
   */
  evidence?: readonly {
    uri: string;
    trust: string;
    freshness: string;
  }[];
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
  /** The selection's own evidence pointers, when it carried any. */
  evidence: readonly { uri: string; trust: string; freshness: string }[];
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

/**
 * What the stage header names on each section.
 *
 * The approved mockup carries ONE `.stage-head` above every surface and names
 * each section in it:
 *
 *   {evidence:'Evidence ledger', graphify:'Project structure',
 *    health:'Runtime health', alerts:'Attention queue',
 *    checks:'Acceptance checks'}
 *
 * Those are the design's own words, kept verbatim. Work is absent on purpose:
 * there the header names the WORK that is open, which the canvas supplies,
 * because "Work" alone left the operator unable to tell which piece of work
 * was on screen.
 */
const STAGE_SECTION_TITLE: Record<string, string> = {
  '/evidence': 'Evidence ledger',
  '/structure': 'Project structure',
  '/health': 'Runtime health',
  '/alerts': 'Attention queue',
  '/checks': 'Acceptance checks',
};

export interface StageIdentity {
  /** The project the section belongs to, or null when identity is unresolved. */
  crumb: string | null;
  title: string;
  /**
   * The mockup's status slot. On a non-Work section it states the project and
   * that this is its current view — never a count this shell has not read.
   */
  status: string | null;
}

/**
 * The stage header's identity for a route the canvas does not describe itself.
 *
 * Returns null on Work: that header is owned by the canvas, which knows which
 * work is open. Returning a generic "Work" here would overwrite it.
 */
export function describeStageIdentity(
  pathname: string,
  workspaceLabel: string | null,
): StageIdentity | null {
  const title = STAGE_SECTION_TITLE[pathname];
  if (!title) return null;
  const crumb = workspaceLabel && workspaceLabel.trim() ? workspaceLabel.trim() : null;
  return { crumb, title, status: crumb ? `${crumb} · current` : null };
}

export function isKnownCanvasRoute(pathname: string): boolean {
  return pathname in CANVAS_DETAIL;
}

/**
 * Whether Details can actually open here.
 *
 * Two conditions, and both are the shell's own: the route must be a canvas the
 * shell can describe, and the viewport must have room to dock the panel beside
 * the canvas — `describeShellPanels` withholds the inspector entirely at
 * compact widths.
 *
 * Asking only the first question is what let the stage header draw a Details
 * control at compact widths that was clickable and opened nothing. A control
 * must not be offered where it cannot act.
 */
export function canOpenDetails(pathname: string, compact: boolean): boolean {
  return isKnownCanvasRoute(pathname) && !compact;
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
      evidence: [],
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
    const evidence = selection.evidence ?? [];
    // A tab is offered only where there is real data behind it. Evidence used
    // to be offered on the Work route unconditionally and then fetched from a
    // route that did not own this identity; now it is offered exactly when the
    // selection actually carried pointers.
    const tabs: InspectorTab[] = [{ id: 'detail', label: 'Detail' }];
    if (evidence.length > 0) tabs.push({ id: 'evidence', label: 'Evidence' });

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
      evidence,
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
    evidence: [],
    readOnly: true,
    chat,
  };
}
