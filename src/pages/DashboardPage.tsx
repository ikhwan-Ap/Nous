import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { KpiCard } from '@/components/shared/KpiCard';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { Activity, AlertCircle, Bot, CheckCircle2, Clock, FolderGit2, ShieldAlert, TerminalSquare } from 'lucide-react';

interface HealthData {
  status: string;
  runtime: string;
  mode: string;
  autonomousExecution: boolean;
  llm: boolean;
}

interface AuditEvent {
  ts?: number;
  at?: string;
  source?: string;
  eventType?: string;
  event?: string;
  severity?: string;
  summary?: string;
}

interface ProjectData {
  known?: Array<{ slug: string; label?: string }>;
  activeProject?: string;
}

interface AlertItem {
  id: string;
  severity?: string;
  title?: string;
  message?: string;
  summary?: string;
  status?: string;
}

interface BrowserTask {
  id: string;
  instruction: string;
  status: 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';
  priority: 'low' | 'normal' | 'high';
  assignedAgentName: string | null;
  lockStatus: string;
  currentStep: string | null;
  updatedAt: string;
}

const taskActionStatuses: Set<BrowserTask['status']> = new Set(['pending', 'problem', 'blocked']);
const riskSeverities = new Set(['critical', 'error', 'high', 'warning']);

function severityClass(severity?: string) {
  const s = (severity || '').toLowerCase();
  if (s === 'critical' || s === 'error' || s === 'high') return 'bg-red-500';
  if (s === 'warning' || s === 'medium') return 'bg-yellow-500';
  return 'bg-primary';
}

function formatTime(input?: number | string) {
  if (!input) return '-';
  return new Date(typeof input === 'number' ? input : input).toLocaleString();
}

function countByStatus(tasks: BrowserTask[], status: BrowserTask['status']) {
  return tasks.filter((task) => task.status === status).length;
}

export function DashboardPage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => fetchWithAuth<HealthData>('/api/health'),
  });

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => fetchWithAuth<ProjectData>('/api/project'),
  });

  const auditQuery = useQuery({
    queryKey: ['audit-recent', activeProject],
    queryFn: () => fetchWithAuth<{ events: AuditEvent[] }>(withProjectSlug('/api/audit/events?limit=8', activeProject)),
    enabled: !!activeProject,
  });

  const alertsQuery = useQuery({
    queryKey: ['alerts-open', activeProject],
    queryFn: () => fetchWithAuth<{ alerts?: AlertItem[]; items?: AlertItem[] }>(withProjectSlug('/api/alerts?status=open&limit=8', activeProject)),
    enabled: !!activeProject,
  });

  const tasksQuery = useQuery({
    queryKey: ['browser-tasks', activeProject],
    queryFn: () => fetchWithAuth<{ tasks: BrowserTask[] }>(withProjectSlug('/api/browser-tasks?limit=20', activeProject)),
    enabled: !!activeProject,
  });

  const isLoading = healthQuery.isLoading || projectsQuery.isLoading;
  const hasError = healthQuery.isError || projectsQuery.isError;

  if (isLoading) return <LoadingSkeleton type="card" count={4} />;
  if (hasError) return <ErrorAlert title="Load failed" message="Failed to fetch PM cockpit data" />;

  const health = healthQuery.data;
  const projects = projectsQuery.data?.known || [];
  const tasks = tasksQuery.data?.tasks || [];
  const alerts = alertsQuery.data?.alerts || alertsQuery.data?.items || [];
  const events = auditQuery.data?.events || [];
  const actionTasks = tasks.filter((task) => taskActionStatuses.has(task.status));
  const riskyEvents = events.filter((event) => riskSeverities.has((event.severity || '').toLowerCase()));
  const healthRisk = health?.status === 'ok' && health.llm ? 'OK' : 'Needs attention';

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border bg-card p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-sm font-medium text-muted-foreground">PM Cockpit</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">What needs attention now?</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Project <span className="font-medium text-foreground">{activeProject}</span> · runtime {health?.runtime || '-'} · mode {health?.mode || '-'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm"><Link to="/tasks">View Tasks</Link></Button>
            <Button asChild size="sm" variant="outline"><Link to="/chat">Open Chat + Browser</Link></Button>
            <Button asChild size="sm" variant="outline"><Link to="/alerts">Triage Alerts</Link></Button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Needs Action" value={actionTasks.length} icon={<AlertCircle className="h-4 w-4" />} className={actionTasks.length > 0 ? 'border-amber-300 bg-amber-50/50 dark:bg-amber-950/20' : ''} />
        <KpiCard label="Active Tasks" value={countByStatus(tasks, 'in_progress')} icon={<Bot className="h-4 w-4" />} />
        <KpiCard label="System Health" value={healthRisk} icon={<ShieldAlert className="h-4 w-4" />} className={healthRisk === 'OK' ? '' : 'border-yellow-300'} />
        <KpiCard label="Projects" value={projects.length} icon={<FolderGit2 className="h-4 w-4" />} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><Clock className="h-5 w-5" />Needs PM Action</CardTitle>
            <Button asChild variant="outline" size="sm"><Link to="/tasks">View all</Link></Button>
          </CardHeader>
          <CardContent>
            {tasksQuery.isError ? (
              <ErrorAlert title="Tasks unavailable" message="Browser task API is not available or database is disconnected." />
            ) : actionTasks.length === 0 && alerts.length === 0 && riskyEvents.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                No pending PM action. Monitor activity stream below.
              </div>
            ) : (
              <div className="space-y-3">
                {actionTasks.slice(0, 5).map((task) => (
                  <div key={task.id} className="rounded-lg border bg-muted/40 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{task.instruction}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{task.currentStep || task.assignedAgentName || 'Unassigned'} · {formatTime(task.updatedAt)}</p>
                      </div>
                      <Badge variant="outline">{task.status}</Badge>
                    </div>
                  </div>
                ))}
                {alerts.slice(0, 3).map((alert) => (
                  <div key={alert.id} className="rounded-lg border bg-muted/40 p-3">
                    <div className="flex items-start gap-3">
                      <span className={`mt-1 h-2 w-2 rounded-full ${severityClass(alert.severity)}`} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{alert.title || alert.summary || alert.message || 'Alert'}</p>
                        <p className="mt-1 text-xs text-muted-foreground">alert · {alert.severity || 'info'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5" />System Readiness</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Runtime</span>
              <Badge variant="outline">{health?.runtime || '-'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>LLM</span>
              <Badge variant="outline" className={health?.llm ? 'border-green-300 text-green-700' : 'border-red-300 text-red-700'}>{health?.llm ? 'online' : 'offline'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Autonomous Execution</span>
              <Badge variant="outline">{health?.autonomousExecution ? 'enabled' : 'disabled'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Task DB</span>
              <Badge variant="outline" className={tasksQuery.isError ? 'border-yellow-300 text-yellow-700' : 'border-green-300 text-green-700'}>{tasksQuery.isError ? 'unavailable' : 'connected'}</Badge>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><Activity className="h-5 w-5" />Recent Activity</CardTitle>
            <Button asChild variant="outline" size="sm"><Link to="/tasks">Tasks</Link></Button>
          </CardHeader>
          <CardContent>
            {auditQuery.isLoading ? (
              <LoadingSkeleton type="list" count={3} />
            ) : events.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No recent activity</p>
            ) : (
              <div className="space-y-3">
                {events.map((event, i) => (
                  <div key={`${event.summary}-${i}`} className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
                    <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${severityClass(event.severity)}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{event.summary || event.event || 'Event'}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{event.source || '-'} · {event.eventType || event.event || '-'} · {formatTime(event.ts || event.at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><TerminalSquare className="h-5 w-5" />Task Snapshot</CardTitle>
          </CardHeader>
          <CardContent>
            {tasksQuery.isError ? (
              <p className="text-sm text-muted-foreground">Task snapshot unavailable.</p>
            ) : tasks.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No browser/control-layer tasks yet.</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 text-sm">
                {(['pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled'] as BrowserTask['status'][]).map((status) => (
                  <div key={status} className="rounded-lg bg-muted/50 p-3">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">{status.replace('_', ' ')}</p>
                    <p className="mt-1 text-2xl font-semibold">{countByStatus(tasks, status)}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
