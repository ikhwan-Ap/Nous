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
