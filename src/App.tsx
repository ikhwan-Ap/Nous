import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Routes, Route } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { Layout } from '@/components/layout/Layout';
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

// Keep WorkPage eager; lazy-load the fallback NotFound route.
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
        </div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <main className="grid min-h-dvh place-items-center bg-background p-6">
        <div className="w-full max-w-lg space-y-3">
          <ErrorAlert title="Nous service unavailable" message={describeApiFailure(new Error('workspace bootstrap failed'))} />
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
                <Route path="/tasks" element={<Navigate replace to="/" />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </BrowserRouter>
      <Toaster richColors position="top-center" />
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
