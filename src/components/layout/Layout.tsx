import { useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import { MonitorUp } from 'lucide-react';
import { Sidebar } from './Sidebar';
import {
  SHELL_MIN_WIDTH,
  SHELL_RAIL_WIDTH,
  shouldShowNarrowViewportNotice,
} from '@/lib/shell-design';

/** Widths shared with shell composition checks. */
export const SHELL_COLUMNS = { rail: SHELL_RAIL_WIDTH } as const;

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
  const viewportWidth = useViewportWidth();
  const reducedMotion = useReducedMotion();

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
      <div className="relative flex min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <main
            data-shell-scroll-pane
            aria-label="Workspace"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin"
          >
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}
