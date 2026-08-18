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
import { AnalyticsPage } from '@/pages/analytics';
import { LLMMetricsPage } from '@/pages/llm-metrics';
import { BridgePage } from '@/pages/bridge';
import { GraphifyPage } from '@/pages/graphify';
import { ScannersPage } from '@/pages/scanners';
import { ArtifactsPage } from '@/pages/artifacts';
import { SmokePage } from '@/pages/smoke';
import { ControlRoomPage } from '@/pages/control-room';
import { WorkersPage } from '@/pages/workers';
import { MemoryGraphPage } from '@/pages/memory-graph';
import { ChatPage } from '@/pages/ChatPage';
import { TasksPage } from '@/pages/tasks';
import NotFound from '@/pages/NotFound';
import { useAppStore } from '@/stores/appStore';
import { useEventStream } from '@/hooks/useEventStream';
import { Toaster } from '@/components/ui/sonner';

function ThemeSync() {
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  return null;
}

function App() {
  useEventStream();

  return (
    <QueryClientProvider client={queryClient}>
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
              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/llm-metrics" element={<LLMMetricsPage />} />
              <Route path="/bridge" element={<BridgePage />} />
              <Route path="/graphify" element={<GraphifyPage />} />
              <Route path="/scanners" element={<ScannersPage />} />
              <Route path="/artifacts" element={<ArtifactsPage />} />
              <Route path="/smoke" element={<SmokePage />} />
              <Route path="/control-room" element={<ControlRoomPage />} />
              <Route path="/workers" element={<WorkersPage />} />
              <Route path="/memory-graph" element={<MemoryGraphPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </ErrorBoundary>
      </BrowserRouter>
      <Toaster richColors position="bottom-right" />
    </QueryClientProvider>
  );
}

export default App;
