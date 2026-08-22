import { getPageMeta } from '@/config';

export const SHELL_SIDEBAR_EXPANDED = 232;
export const SHELL_SIDEBAR_COLLAPSED = 60;
export const SHELL_HEADER_HEIGHT = 52;
export const SHELL_MIN_WIDTH = 640;
export const SHELL_COMPACT_WIDTH = 1024;

/** Single gutter shared by the header, the sidebar rail, and the work pane. */
export const SHELL_PANE_INSET = 16;

export function shouldShowNarrowViewportNotice(width: number): boolean {
  return width < SHELL_MIN_WIDTH;
}

export function shouldCollapseSidebar(width: number): boolean {
  return width < SHELL_COMPACT_WIDTH;
}

/**
 * Routes whose page component renders its own <h1>.
 * Kept honest by a drift guard in shell-design.test.ts that reads the pages.
 */
export const ROUTES_WITH_PAGE_HEADING: ReadonlySet<string> = new Set([
  '/',
  '/tasks',
  '/control-room',
]);

/**
 * Heading tag for the route title in the header.
 * A page that owns an <h1> gets it; the header then steps down to <h2> so
 * each route exposes exactly one document heading. Unmatched paths render
 * NotFound, which owns an <h1>, so they step down too.
 */
export function headerHeadingLevel(pathname: string): 'h1' | 'h2' {
  if (ROUTES_WITH_PAGE_HEADING.has(pathname)) return 'h2';
  // Known route without its own heading: the header supplies the h1.
  if (KNOWN_HEADER_HEADING_ROUTES.has(pathname)) return 'h1';
  // Nested path under a page-heading route (e.g. /tasks/123) or a 404.
  return 'h2';
}

/** Routes that rely on the header for their document heading. */
const KNOWN_HEADER_HEADING_ROUTES: ReadonlySet<string> = new Set([
  '/chat',
  '/health',
  '/alerts',
  '/storage',
  '/graphify',
  '/artifacts',
  '/smoke',
]);

/** Shown wherever the UI would otherwise imply the frontend can dispatch work. */
export const HOST_DISPATCH_UNAVAILABLE = 'Host dispatch is not connected.';

export interface WorkspaceRootState {
  activeProject: string | null;
  projects: readonly { slug: string; label?: string }[];
}

export interface WorkspaceRootDescription {
  available: boolean;
  label: string;
  /** Switchable-project count, or '' when the service projected no list. */
  detail: string;
}

/** Names the workspace tree root from projected identity only. */
export function describeWorkspaceRoot({ activeProject, projects }: WorkspaceRootState): WorkspaceRootDescription {
  if (!activeProject) return { available: false, label: 'No project projected', detail: '' };
  const active = projects.find((project) => project.slug === activeProject);
  return {
    available: true,
    label: active?.label || activeProject,
    detail: projects.length ? `${projects.length} project${projects.length === 1 ? '' : 's'}` : '',
  };
}

export interface HeaderTool {
  id: 'inspector' | 'diff';
  label: string;
  available: boolean;
  /** Present exactly when the tool is unavailable, so the UI can say why. */
  unavailableReason?: string;
}

/** Canvases with canvas-level detail worth showing beside the work pane. */
const ROUTES_WITH_CANVAS_DETAIL: ReadonlySet<string> = new Set([
  '/chat',
  '/tasks',
  '/graphify',
  '/artifacts',
]);

export function isKnownCanvasRoute(pathname: string): boolean {
  return getPageMeta(pathname).title !== 'Nous';
}

/** Contextual header actions for the active canvas. Actions only — never routes. */
export function describeHeaderTools(pathname: string): HeaderTool[] {
  if (!isKnownCanvasRoute(pathname)) return [];
  const inspectable = ROUTES_WITH_CANVAS_DETAIL.has(pathname);

  return [
    {
      id: 'inspector',
      label: 'Canvas details',
      available: inspectable,
      ...(inspectable ? {} : { unavailableReason: 'This canvas has no extra detail to show.' }),
    },
    {
      id: 'diff',
      label: 'Diff',
      available: false,
      unavailableReason: 'No diff projection exists yet.',
    },
  ];
}

/**
 * Whether the inspector is actually on screen.
 * Compact widths have no room to dock, and a canvas without projected
 * context must not hold an empty panel open across navigation.
 */
export function shouldDockInspector(
  { open, available, compact }: { open: boolean; available: boolean; compact: boolean },
): boolean {
  return open && available && !compact;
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
 * of the cap, so the rendered list can be one longer. Sized for the compact
 * panel: beyond this the caller's rows are capped and the overflow is
 * disclosed rather than silently clipped.
 */
export const INSPECTOR_MAX_ROWS = 12;

export interface InspectorDescription {
  /** 'item' only while a selection from this very route and project is held. */
  scope: 'canvas' | 'item';
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  /** True when the canvas projected more rows than the panel will show. */
  truncated: boolean;
  /** Present exactly when truncated, so the panel can state what was dropped. */
  truncatedNotice?: string;
  readOnly: true;
  chat: { enabled: false; notice: string };
}

/** What each canvas actually projects, beyond the header's own title/subtitle. */
const CANVAS_DETAIL: Record<string, string> = {
  '/chat': 'Delegated browser tasks and their projected status. Direct browser control stays closed.',
  '/tasks': 'Queued browser tasks with their lifecycle status and evidence pointers.',
  '/graphify': 'Structural node and path hints bound to the last published digest.',
  '/artifacts': 'Evidence artifacts with content digests and lifecycle lineage.',
};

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
  const meta = getPageMeta(pathname);
  if (!isKnownCanvasRoute(pathname)) {
    return {
      scope: 'canvas',
      title: 'No context projected',
      summary: 'This path matches no projected canvas.',
      details: [],
      truncated: false,
      readOnly: true,
      chat,
    };
  }

  const details = [{ label: 'Route', value: pathname }];
  const belongsHere = selection !== null
    && selection.route === pathname
    // Both identities must be resolved before either can be compared.
    && !!activeProject
    && !!selection.project
    && selection.project === activeProject;

  if (belongsHere) {
    const shown = selection.rows.slice(0, INSPECTOR_MAX_ROWS);
    const dropped = selection.rows.length - shown.length;

    return {
      scope: 'item',
      title: `${selection.kind} — ${selection.id}`,
      summary: `Read-only detail for one selected item on ${meta.title}.`,
      details: [...details, ...shown],
      truncated: dropped > 0,
      ...(dropped > 0
        ? {
          truncatedNotice:
              `Showing ${shown.length} of ${selection.rows.length} projected rows.`,
        }
        : {}),
      readOnly: true,
      chat,
    };
  }

  const projects = CANVAS_DETAIL[pathname];
  if (projects) details.push({ label: 'Projects', value: projects });

  return {
    scope: 'canvas',
    title: `${meta.title} — canvas details`,
    summary: 'Read-only detail for the whole canvas. No item is selected.',
    details,
    truncated: false,
    readOnly: true,
    chat,
  };
}

export interface NavItemState {
  label: string;
  collapsed: boolean;
  /** Pending-work count, or null when the item carries no badge. */
  badge: number | null;
}

export interface NavItemDescription {
  showsInlineLabel: boolean;
  showsCountBadge: boolean;
  showsBadgeDot: boolean;
  /** Set only when the visible content is not a sufficient accessible name. */
  ariaLabel: string | undefined;
}

/**
 * Decides what a single nav item renders and how it is announced.
 * Collapsed rail has no room for text, so the label moves to aria-label;
 * a count that cannot be shown still surfaces as a dot plus the spoken count.
 */
export function describeNavItem({ label, collapsed, badge }: NavItemState): NavItemDescription {
  const pending = badge != null && badge > 0;
  const spoken = pending ? `${label}, ${badge} pending` : label;

  return {
    showsInlineLabel: !collapsed,
    showsCountBadge: pending && !collapsed,
    showsBadgeDot: pending && collapsed,
    // Expanded items without a badge already read correctly from their text.
    ariaLabel: collapsed || pending ? spoken : undefined,
  };
}
