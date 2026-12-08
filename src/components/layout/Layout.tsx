import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { MonitorUp } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { ShellWorkColumn } from './ShellWorkColumn';
import { ShellStageHeader } from './ShellStageHeader';
import { useLifecycleWork } from '@/lib/use-lifecycle-work';
import { useLayoutStore } from '@/stores/layoutStore';
import { useAuthStore } from '@/stores/authStore';
import { InspectorPanel } from '@/components/workspace/InspectorPanel';
import {
  SHELL_MIN_WIDTH,
  SHELL_PANE_INSET,
  SHELL_RAIL_WIDTH,
  SHELL_SESSIONS_WIDTH,
  describeShellPanels,
  canOpenDetails,
  describeStageIdentity,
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

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return reduced;
}

export function Layout() {
  const location = useLocation();
  const viewportWidth = useViewportWidth();
  const reducedMotion = useReducedMotion();
  const compact = shouldCollapseSessions(viewportWidth);
  const selection = useLayoutStore((s) => s.selection);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const workCollapsed = useLayoutStore((s) => s.workCollapsed);
  const inspectorCollapsed = useLayoutStore((s) => s.inspectorCollapsed);
  const focusMode = useLayoutStore((s) => s.focusMode);
  const detailsOpen = useLayoutStore((s) => s.detailsOpen);
  const toggleWorkCollapsed = useLayoutStore((s) => s.toggleWorkCollapsed);
  const toggleInspectorCollapsed = useLayoutStore((s) => s.toggleInspectorCollapsed);
  const toggleDetails = useLayoutStore((s) => s.toggleDetails);
  const setDetailsOpen = useLayoutStore((s) => s.setDetailsOpen);
  const toggleFocus = useLayoutStore((s) => s.toggleFocus);
  const setFocusMode = useLayoutStore((s) => s.setFocusMode);
  const activeProject = useAuthStore((s) => s.activeProject);

  // The shell's single lifecycle work read. It belongs here because the work
  // column is chrome around every section, and because the column and the Work
  // canvas must never be able to show different work.
  const workView = useLifecycleWork(location.pathname);

  // The header the mockup shares across sections. Null on Work, where the
  // canvas owns the row because only it knows which work is open.
  const stageIdentity = describeStageIdentity(location.pathname, workView.workspaceLabel);

  // The inspector docks only where the shell knows the canvas and the viewport
  // has room beside it. Resolved before render, so nothing on screen can
  // disagree with what the shell decided. `InspectorPanel` re-derives the
  // description itself from the same inputs, so the shell decides only
  // whether the surface is offered at all.
  const panels = describeShellPanels({
    compact,
    focusMode,
    workCollapsed,
    inspectorCollapsed,
    // Details is shown when the operator asks for it on a canvas the shell
    // knows, not merely because something is selected. That is the mockup's
    // rule: `#details-toggle` opens the surface, and with nothing selected it
    // shows its own default content rather than refusing to open.
    inspectorAvailable: isKnownCanvasRoute(location.pathname) && detailsOpen,
  });

  // A selection belongs to one item on one route of one project. Leaving
  // either drops it. This effect is the cleanup, not the guard: it runs
  // after paint, so describeInspector re-checks both identities at render
  // time to keep the intervening frame from showing a stale item.
  // Focus is temporary in the same sense: it belongs to the canvas that was
  // being read, so it does not follow the operator to the next route.
  // Details is transient for the same reason, and the mockup closes it on every
  // section change too.
  useEffect(() => {
    setSelection(null);
    setFocusMode(false);
    setDetailsOpen(false);
  }, [location.pathname, activeProject, setSelection, setFocusMode, setDetailsOpen]);

  // Escape closes Details, as it does in the mockup. Bound once on the shell
  // rather than per panel, so it works wherever focus currently sits.
  useEffect(() => {
    if (!detailsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDetailsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailsOpen, setDetailsOpen]);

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
    <div
      data-reduced-motion={reducedMotion ? 'reduce' : 'no-preference'}
      className="flex h-dvh overflow-hidden bg-background"
    >
      <Sidebar />
      {/* `relative` is what the Details overlay anchors to. Without it the
          overlay would escape to the viewport and sit over the rail. */}
      {/* One direction at every width: compact narrows the work column to
          the mockup's 44px rail rather than stacking it above the canvas. */}
      <div className="relative flex min-w-0 flex-1">
        {/* Shell chrome, not page content: the mockup keeps this column
            beside every section, so it renders outside the outlet and
            survives leaving Work. Focus is the one thing that removes it. */}
        <ShellWorkColumn
          work={panels.work}
          onToggleCollapsed={toggleWorkCollapsed}
          view={workView}
        />
        {/* The stage: one header above whatever surface is mounted, exactly
            as the mockup composes it. The header is what the Details overlay
            anchors to, so it has to exist on every section that can open
            Details — not only on Work. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {stageIdentity && (
            <ShellStageHeader
              identity={stageIdentity}
              details={{ open: detailsOpen, available: canOpenDetails(location.pathname, compact) }}
              onToggleDetails={toggleDetails}
              focus={{ active: panels.focus.active }}
              onToggleFocus={toggleFocus}
            />
          )}
          <main
            data-shell-scroll-pane
            aria-label="Workspace"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin"
          >
            {/* Details and Focus are shell state, so the shell hands the
                canvas the state AND the way to change it. Passing only the
                work collapse is what forced the stage to render two disabled
                buttons and a paragraph explaining why they did nothing. */}
            <Outlet
              context={{
                compact,
                inset: SHELL_PANE_INSET,
                // The shell renders the column itself now; the canvas is told
                // about it so its Focus control still reads the same state.
                work: panels.work,
                onToggleWork: toggleWorkCollapsed,
                // Same question as the shell header asks: can Details open
                // here at all? The canvas must not draw a control the shell
                // would refuse to dock a panel for.
                details: { open: detailsOpen, available: canOpenDetails(location.pathname, compact) },
                onToggleDetails: toggleDetails,
                focus: panels.focus,
                onToggleFocus: toggleFocus,
              }}
            />
          </main>
        </div>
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
  );
}
