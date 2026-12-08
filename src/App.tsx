import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { Layout } from '@/components/layout/Layout';
import { DesktopHostStatus } from '@/components/workspace/DesktopHostStatus';
import { ErrorBoundary } from '@/components/layout/ErrorBoundary';
import { WorkPage } from '@/pages/WorkPage';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useEventStream } from '@/hooks/useEventStream';
import { bootstrapWorkspace } from '@/lib/workspace-bootstrap';
import { describeApiFailure } from '@/lib/api';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { Toaster } from '@/components/ui/sonner';

// Keep WorkPage eager; lazy-load secondary routes so initial boot never pulls
// Cytoscape (used only on `/structure`) or other secondary route code into the
// startup chunk.
const ArtifactsPage = lazy(() =>
  import('@/pages/artifacts').then((m) => ({ default: m.ArtifactsPage })),
);
const GraphifyPage = lazy(() =>
  import('@/pages/graphify').then((m) => ({ default: m.GraphifyPage })),
);
const HealthPage = lazy(() =>
  import('@/pages/health').then((m) => ({ default: m.HealthPage })),
);
const AlertsPage = lazy(() =>
  import('@/pages/alerts').then((m) => ({ default: m.AlertsPage })),
);
const SmokePage = lazy(() =>
  import('@/pages/smoke').then((m) => ({ default: m.SmokePage })),
);
const NotFound = lazy(() => import('@/pages/NotFound'));

function RouteFallback() {
  return (
    <div className="p-6" role="status" aria-label="Loading section">
      <LoadingSkeleton type="card" count={3} />
    </div>
  );
}

function WorkspaceBootstrap() {
  const status = useAuthStore((state) => state.bootstrapStatus);
  const setStatus = useAuthStore((state) => state.setBootstrapStatus);

  useEffect(() => {
    if (status !== 'idle') return;
    void bootstrapWorkspace().catch(() => undefined);
  }, [status]);

  if (status === 'loading' || status === 'idle') {
    return (
      <div className="grid min-h-dvh place-items-center bg-background text-sm text-muted-foreground">
        <div className="space-y-3 text-center">
          <p>Connecting to the local Nous service…</p>
          <DesktopHostStatus />
        </div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <main className="grid min-h-dvh place-items-center bg-background p-6">
        <div className="w-full max-w-lg space-y-3">
          <ErrorAlert title="Nous service unavailable" message={describeApiFailure(new Error('workspace bootstrap failed'))} />
          <DesktopHostStatus />
          <button type="button" className="text-sm underline" aria-label="Retry connection" onClick={() => setStatus('idle')}>Retry connection</button>
        </div>
      </main>
    );
  }
  return null;
}

function BootstrappedApp() {
  const status = useAuthStore((state) => state.bootstrapStatus);
  useEventStream();
  if (status !== 'ready') return <WorkspaceBootstrap />;

  return (
    <>
      <ThemeSync />
      <BrowserRouter>
        <ErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route element={<Layout />}>
                <Route path="/" element={<WorkPage />} />
                <Route path="/evidence" element={<ArtifactsPage />} />
                <Route path="/structure" element={<GraphifyPage />} />
                {/* Retained secondary surfaces: deep-linkable, out of the main flow. */}
                <Route path="/health" element={<HealthPage />} />
                <Route path="/alerts" element={<AlertsPage />} />
                <Route path="/checks" element={<SmokePage />} />
                <Route path="/tasks" element={<Navigate replace to="/" />} />
                <Route path="/artifacts" element={<Navigate replace to="/evidence" />} />
                <Route path="/graphify" element={<Navigate replace to="/structure" />} />
                <Route path="/smoke" element={<Navigate replace to="/checks" />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </BrowserRouter>
      <Toaster richColors position="bottom-right" />
    </>
  );
}

function ThemeSync() {
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  return null;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BootstrappedApp />
    </QueryClientProvider>
  );
}

export default App;
