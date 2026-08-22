import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import { MonitorUp } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { useLayoutStore } from '@/stores/layoutStore';
import { useAuthStore } from '@/stores/authStore';
import { getPageMeta } from '@/config';
import { InspectorPanel } from '@/components/workspace/InspectorPanel';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import {
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_SIDEBAR_COLLAPSED,
  SHELL_SIDEBAR_EXPANDED,
  describeHeaderTools,
  shouldCollapseSidebar,
  shouldDockInspector,
  shouldShowNarrowViewportNotice,
} from '@/lib/shell-design';

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => typeof window === 'undefined' ? SHELL_MIN_WIDTH : window.innerWidth);

  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return width;
}

export function Layout() {
  const location = useLocation();
  const reduceMotion = useReducedMotion();
  const viewportWidth = useViewportWidth();
  const isCollapsed = useLayoutStore((s) => s.isCollapsed);
  const setCollapsed = useLayoutStore((s) => s.setCollapsed);
  const compactMode = shouldCollapseSidebar(viewportWidth);
  const meta = getPageMeta(location.pathname);
  const inspectorOpen = useLayoutStore((s) => s.inspectorOpen);
  const setInspectorOpen = useLayoutStore((s) => s.setInspectorOpen);
  const selection = useLayoutStore((s) => s.selection);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const activeProject = useAuthStore((s) => s.activeProject);
  const inspectorAvailable = describeHeaderTools(location.pathname)
    .some((tool) => tool.id === 'inspector' && tool.available);
  // Resolved before render and handed to Header, so the toggle and its
  // pressed state can never disagree with what is on screen.
  const showInspector = shouldDockInspector({
    open: inspectorOpen,
    available: inspectorAvailable,
    compact: compactMode,
  });
  const inspectorDockable = inspectorAvailable && !compactMode;

  useEffect(() => {
    if (compactMode) setCollapsed(true);
  }, [compactMode, setCollapsed]);

  // A selection belongs to one item on one route of one project. Leaving
  // either drops it. This effect is the cleanup, not the guard: it runs
  // after paint, so describeInspector re-checks both identities at render
  // time to keep the intervening frame from showing a stale item.
  useEffect(() => {
    setSelection(null);
  }, [location.pathname, activeProject, setSelection]);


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
    <div className="h-dvh overflow-hidden bg-background">
      <Sidebar compactMode={compactMode} />
      <div
        className="flex h-full min-w-0 flex-col transition-[margin] duration-200 ease-out"
        style={{ marginLeft: isCollapsed ? SHELL_SIDEBAR_COLLAPSED : SHELL_SIDEBAR_EXPANDED }}
      >
        <Header inspectorDocked={showInspector} inspectorDockable={inspectorDockable} />
        {/* react-resizable-panels v4 defaults to horizontal orientation. */}
        <ResizablePanelGroup className="min-h-0 flex-1">
          {/* Sizes are percentage strings: v4 reads a bare number as pixels.
              No defaultSize: the canvas takes whatever the inspector leaves. */}
          <ResizablePanel minSize="40%" className="flex min-w-0" style={{ overflow: 'hidden' }}>
            <main
              data-shell-scroll-pane
              aria-label={meta.title}
              className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin"
              style={{ padding: SHELL_PANE_INSET }}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={location.pathname}
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
                  transition={{ duration: reduceMotion ? 0 : 0.15, ease: 'easeOut' }}
                  className="min-h-full"
                >
                  <Outlet />
                </motion.div>
              </AnimatePresence>
            </main>
          </ResizablePanel>
          {showInspector && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel
                defaultSize="30%"
                minSize="20%"
                maxSize="45%"
                className="min-w-0"
                style={{ overflow: 'hidden' }}
              >
                <InspectorPanel
                  pathname={location.pathname}
                  selection={selection}
                  activeProject={activeProject}
                  onClose={() => setInspectorOpen(false)}
                />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      </div>
    </div>
    </MotionConfig>
  );
}
