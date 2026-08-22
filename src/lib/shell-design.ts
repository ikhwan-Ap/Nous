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
