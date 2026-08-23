import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { MonitorUp } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { useLayoutStore } from '@/stores/layoutStore';
import { useAuthStore } from '@/stores/authStore';
import { InspectorPanel } from '@/components/workspace/InspectorPanel';
import {
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_RAIL_WIDTH,
  SHELL_SESSIONS_WIDTH,
  describeInspector,
  describeShellPanels,
  isKnownCanvasRoute,
  shouldCollapseSessions,
  shouldShowNarrowViewportNotice,
} from '@/lib/shell-design';

/** Widths the canvas needs so its own session panel matches the shell. */
export const SHELL_COLUMNS = { rail: SHELL_RAIL_WIDTH, sessions: SHELL_SESSIONS_WIDTH } as const;

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? SHELL_MIN_WIDTH : window.innerWidth));

  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return width;
}

export function Layout() {
  const location = useLocation();
  const viewportWidth = useViewportWidth();
  const compact = shouldCollapseSessions(viewportWidth);
  const selection = useLayoutStore((s) => s.selection);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const workCollapsed = useLayoutStore((s) => s.workCollapsed);
  const inspectorCollapsed = useLayoutStore((s) => s.inspectorCollapsed);
  const focusMode = useLayoutStore((s) => s.focusMode);
  const toggleWorkCollapsed = useLayoutStore((s) => s.toggleWorkCollapsed);
  const toggleInspectorCollapsed = useLayoutStore((s) => s.toggleInspectorCollapsed);
  const setFocusMode = useLayoutStore((s) => s.setFocusMode);
  const activeProject = useAuthStore((s) => s.activeProject);

  // The inspector docks only where the shell knows the canvas and the viewport
  // has room beside it. Resolved before render, so nothing on screen can
  // disagree with what the shell decided.
  const inspector = describeInspector(location.pathname, selection, activeProject);
  const panels = describeShellPanels({
    compact,
    focusMode,
    workCollapsed,
    inspectorCollapsed,
    inspectorAvailable: isKnownCanvasRoute(location.pathname) && inspector.scope === 'item',
  });

  // A selection belongs to one item on one route of one project. Leaving
  // either drops it. This effect is the cleanup, not the guard: it runs
  // after paint, so describeInspector re-checks both identities at render
  // time to keep the intervening frame from showing a stale item.
  // Focus is temporary in the same sense: it belongs to the canvas that was
  // being read, so it does not follow the operator to the next route.
  useEffect(() => {
    setSelection(null);
    setFocusMode(false);
  }, [location.pathname, activeProject, setSelection, setFocusMode]);

  if (shouldShowNarrowViewportNotice(viewportWidth)) {
    return (
      <main className="grid h-dvh place-items-center bg-background p-6 text-foreground">
        <section className="max-w-sm rounded-[var(--radius)] border border-border bg-card p-6 text-center shadow-sm">
          <MonitorUp className="mx-auto mb-4 h-7 w-7 text-primary" aria-hidden="true" />
          <h1 className="text-base font-semibold">A wider workspace is required</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            This workspace needs at least {SHELL_MIN_WIDTH}px to keep approvals, evidence, and authority state readable.
          </p>
        </section>
      </main>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-dvh overflow-hidden bg-background">
        <Sidebar />
        <div className="flex min-w-0 flex-1">
          <main
            data-shell-scroll-pane
            aria-label="Workspace"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin"
          >
            <Outlet
              context={{
                compact,
                inset: SHELL_PANE_INSET,
                work: panels.work,
                onToggleWork: toggleWorkCollapsed,
              }}
            />
          </main>
          {panels.inspector.visible && (
            <InspectorPanel
              pathname={location.pathname}
              selection={selection}
              activeProject={activeProject}
              panel={panels.inspector}
              onToggleCollapsed={toggleInspectorCollapsed}
              onClose={() => setSelection(null)}
            />
          )}
        </div>
      </div>
    </MotionConfig>
  );
}
