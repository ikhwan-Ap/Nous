import { useEffect } from 'react';
import { BrowserRouter, Navigate, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { Layout } from '@/components/layout/Layout';
import { DesktopHostStatus } from '@/components/workspace/DesktopHostStatus';
import { ErrorBoundary } from '@/components/layout/ErrorBoundary';
import { WorkPage } from '@/pages/WorkPage';
import { HealthPage } from '@/pages/health';
import { AlertsPage } from '@/pages/alerts';
import { GraphifyPage } from '@/pages/graphify';
import { ArtifactsPage } from '@/pages/artifacts';
import { SmokePage } from '@/pages/smoke';
import NotFound from '@/pages/NotFound';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useEventStream } from '@/hooks/useEventStream';
import { bootstrapWorkspace } from '@/lib/workspace-bootstrap';
import { describeApiFailure } from '@/lib/api';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { Toaster } from '@/components/ui/sonner';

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
