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

/** Canvases whose page already projects per-item context worth inspecting. */
const ROUTES_WITH_INSPECTABLE_CONTEXT: ReadonlySet<string> = new Set([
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
  const inspectable = ROUTES_WITH_INSPECTABLE_CONTEXT.has(pathname);

  return [
    {
      id: 'inspector',
      label: 'Context inspector',
      available: inspectable,
      ...(inspectable ? {} : { unavailableReason: 'This canvas projects no per-item context.' }),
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

export interface InspectorDescription {
  title: string;
  summary: string;
  readOnly: true;
  chat: { enabled: false; notice: string };
}

/** Read-only context panel derived from route metadata the shell already owns. */
export function describeInspector(pathname: string): InspectorDescription {
  const meta = getPageMeta(pathname);
  const known = isKnownCanvasRoute(pathname);
  return {
    title: known ? meta.title : 'No context projected',
    summary: known ? meta.subtitle : 'This path matches no projected canvas.',
    readOnly: true,
    chat: { enabled: false, notice: HOST_DISPATCH_UNAVAILABLE },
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
