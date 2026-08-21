import { useEffect } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { Layout } from '@/components/layout/Layout';
import { ErrorBoundary } from '@/components/layout/ErrorBoundary';
import { DashboardPage } from '@/pages/DashboardPage';
import { HealthPage } from '@/pages/health';
import { AlertsPage } from '@/pages/alerts';
import { StoragePage } from '@/pages/storage';
import { GraphifyPage } from '@/pages/graphify';
import { ArtifactsPage } from '@/pages/artifacts';
import { SmokePage } from '@/pages/smoke';
import { ControlRoomPage } from '@/pages/control-room';
import { ChatPage } from '@/pages/ChatPage';
import { TasksPage } from '@/pages/tasks';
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
    return <div className="grid min-h-dvh place-items-center bg-background text-sm text-muted-foreground">Connecting to the local Nous service…</div>;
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
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/chat" element={<ChatPage />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/health" element={<HealthPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/storage" element={<StoragePage />} />
              <Route path="/graphify" element={<GraphifyPage />} />
              <Route path="/artifacts" element={<ArtifactsPage />} />
              <Route path="/smoke" element={<SmokePage />} />
              <Route path="/control-room" element={<ControlRoomPage />} />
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
