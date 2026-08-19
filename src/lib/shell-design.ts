export const SHELL_SIDEBAR_EXPANDED = 232;
export const SHELL_SIDEBAR_COLLAPSED = 60;
export const SHELL_HEADER_HEIGHT = 52;
export const SHELL_MIN_WIDTH = 640;
export const SHELL_COMPACT_WIDTH = 1024;

export function shouldShowNarrowViewportNotice(width: number): boolean {
  return width < SHELL_MIN_WIDTH;
}

export function shouldCollapseSidebar(width: number): boolean {
  return width < SHELL_COMPACT_WIDTH;
}
