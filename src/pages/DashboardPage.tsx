import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { nextSafeAction, lifecycleTaskSummary, projectionAgeState, type LifecycleOverviewResponse } from '@/lib/lifecycle';
import { useAuthStore } from '@/stores/authStore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { KpiCard } from '@/components/shared/KpiCard';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { Activity, AlertCircle, CheckCircle2, Clock, FolderGit2, Package, ShieldAlert } from 'lucide-react';
import type { GraphifyStatus } from '@/types';

interface HealthData {
  status: string;
  runtime: string;
  mode: string;
  autonomousExecution: boolean;
  activeProject?: string;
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
}

interface BrowserTask {
  id: string;
  instruction: string;
  status: 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';
  currentStep: string | null;
  assignedAgentName: string | null;
  updatedAt: string;
}

interface ArtifactSummary {
  id: string;
  lifecycleState?: string;
}

const openTaskStatuses = new Set(['pending', 'in_progress', 'blocked', 'problem']);

/** Only `isError` proves unavailability; a query that has not answered is still pending. */
type QueryPhase = { isSuccess: boolean; isError: boolean };

/** An unanswered or failed count is unknown, never zero or null. */
function countValue(query: QueryPhase, count: number | null | undefined): string | number {
  if (query.isError) return 'unavailable';
  return query.isSuccess && count != null ? count : '—';
}

function severityClass(severity?: string) {
  const s = (severity || '').toLowerCase();
  if (s === 'critical' || s === 'error' || s === 'high') return 'bg-red-500';
  if (s === 'warning' || s === 'medium') return 'bg-yellow-500';
  return 'bg-primary';
}

function formatTime(input?: number | string) {
  if (!input) return 'unknown time';
  return new Date(typeof input === 'number' ? input : input).toLocaleString();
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
    // `ledger` separates a legitimately absent ledger from an unreadable one (503).
    queryFn: () => fetchWithAuth<{ events: AuditEvent[]; ledger?: 'ready' | 'absent' }>(
      withProjectSlug('/api/audit/events?limit=8', activeProject)),
  });

  const alertsQuery = useQuery({
    queryKey: ['alerts-open', activeProject],
    queryFn: () => fetchWithAuth<{ alerts?: AlertItem[]; items?: AlertItem[] }>(withProjectSlug('/api/alerts?status=open&limit=8', activeProject)),
  });

  const tasksQuery = useQuery({
    // browser-tasks binds its scope server-side (browser-tasks-routes.ts reads
    // ctx.projectSlug from the server's active project and ignores caller
    // input), so activeProject stays a cache discriminator here and is not
    // sent as a slug the endpoint would not honour anyway.
    queryKey: ['browser-tasks', activeProject],
    queryFn: () => fetchWithAuth<{ tasks: BrowserTask[] }>('/api/browser-tasks?limit=20'),
    enabled: Boolean(activeProject),
  });

  const artifactsQuery = useQuery({
    queryKey: ['artifacts-recent', activeProject],
    queryFn: () => fetchWithAuth<{ artifacts: ArtifactSummary[]; count: number }>(withProjectSlug('/api/artifacts?limit=50', activeProject)),
  });

  const graphifyQuery = useQuery({
    queryKey: ['graphify-status', activeProject],
    queryFn: () => fetchWithAuth<GraphifyStatus>(withProjectSlug('/api/graphify/status', activeProject)),
  });

  const lifecycleQuery = useQuery({
    queryKey: ['lifecycle-overview', activeProject],
    queryFn: () => fetchWithAuth<LifecycleOverviewResponse>(withProjectSlug('/api/lifecycle/overview', activeProject)),
  });

  // Health is the service-reachability probe, so only it can invalidate the whole page.
  // Every other feed degrades locally so one dead panel cannot erase the live ones.
  if (!healthQuery.isError && !healthQuery.isSuccess) return <LoadingSkeleton type="card" count={4} />;

  if (healthQuery.isError) {
    return (
      <div className="space-y-4">
        <ErrorAlert title="Nous service unreachable" message={describeApiFailure(healthQuery.error)} />
        <Card>
          <CardHeader><CardTitle>Local setup required</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>This control plane reads a local Nous service. Start the service, then reload.</p>
            <p>Any credential the service requires is configured by its operator. This interface never asks for, sends, or stores a browser token.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const health = healthQuery.data ?? null;
  const projects = projectsQuery.isSuccess ? projectsQuery.data.known ?? [] : null;
  const tasks = tasksQuery.isSuccess ? tasksQuery.data.tasks ?? [] : null;
  const alerts = alertsQuery.isSuccess ? alertsQuery.data.alerts ?? alertsQuery.data.items ?? [] : null;
  const events = auditQuery.isSuccess ? auditQuery.data.events ?? [] : null;
  const artifacts = artifactsQuery.isSuccess ? artifactsQuery.data.artifacts ?? [] : null;
  const graphify = graphifyQuery.isSuccess ? graphifyQuery.data : null;

  const openTasks = tasks?.filter((task) => openTaskStatuses.has(task.status)) ?? null;
  const lifecycle = lifecycleQuery.isSuccess ? lifecycleQuery.data : null;
  const lifecycleReady = lifecycle?.state === 'ready' ? lifecycle.overview : null;
  const lifecycleTasks = lifecycleTaskSummary(lifecycle);
  const action = nextSafeAction({ health, alerts, lifecycle });

  return (
    <div className="space-y-6">
      <section aria-labelledby="orientation-heading" className="rounded-2xl border bg-card p-5 shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">Project orientation</p>
        <h1 id="orientation-heading" className="mt-1 text-2xl font-semibold tracking-tight">
          {health?.activeProject || activeProject}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Runtime {health?.runtime || 'unknown'} · mode {health?.mode || 'unknown'} · autonomous execution{' '}
          {health?.autonomousExecution ? 'enabled' : 'disabled'}
        </p>
        <div className="mt-4 rounded-lg border border-dashed p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Next safe action</p>
          <p className="mt-1 text-sm">{action.label}</p>
          {action.to && (
            <Button asChild size="sm" className="mt-3">
              <Link to={action.to}>Go to {action.to.replace('/', '')}</Link>
            </Button>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Open lifecycle tasks"
          value={countValue(lifecycleQuery, lifecycleTasks?.open)}
          icon={<Clock className="h-4 w-4" />}
        />
        <KpiCard
          label="Open alerts"
          value={countValue(alertsQuery, alerts?.length)}
          icon={<AlertCircle className="h-4 w-4" />}
        />
        <KpiCard
          label="Evidence artifacts"
          value={countValue(artifactsQuery, artifacts?.length)}
          icon={<Package className="h-4 w-4" />}
        />
        <KpiCard
          label="Known projects"
          value={countValue(projectsQuery, projects?.length)}
          icon={<FolderGit2 className="h-4 w-4" />}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Clock className="h-5 w-5" />Lifecycle plan and tasks</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!lifecycleQuery.isError && !lifecycleQuery.isSuccess ? (
              <LoadingSkeleton type="list" count={3} />
            ) : lifecycle === null ? (
              <ErrorAlert title="Lifecycle overview unavailable" message={describeApiFailure(lifecycleQuery.error)} />
            ) : lifecycle.state === 'unavailable' ? (
              <ErrorAlert
                title="Lifecycle overview unavailable"
                message={`The service reported ${lifecycle.reason}. No lifecycle state is shown.`}
              />
            ) : lifecycleReady && (
              <>
                <p className="text-xs text-muted-foreground">
                  Lifecycle projection cursor {lifecycleReady.cursor.lastEventId}
                  {lifecycleReady.cursor.updatedAt ? ` · updated ${formatTime(lifecycleReady.cursor.updatedAt)}` : ''}
                </p>
                {lifecycleReady.plans.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                    No current plan in the lifecycle projection.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {lifecycleReady.plans.map((plan) => (
                      <li key={`${plan.planId}@${plan.planVersion}`} className="rounded-lg border bg-muted/40 p-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">{plan.planId} · {plan.planVersion}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {plan.requirementCount} requirements · acceptance {plan.acceptance.verified}/{plan.acceptance.total} verified
                            </p>
                          </div>
                          <Badge variant="outline">{plan.state}</Badge>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lifecycle tasks</p>
                  {lifecycleReady.tasks.open.length === 0 ? (
                    <p className="mt-2 text-sm text-muted-foreground">
                      No open lifecycle tasks ({lifecycleReady.tasks.total} recorded).
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {lifecycleReady.tasks.open.map((task) => (
                        <li key={task.taskId} className="flex items-center justify-between gap-3 rounded-lg bg-muted/50 p-2 text-sm">
                          <span className="truncate">{task.taskId}</span>
                          <Badge variant="outline">{task.status}</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="space-y-2 text-sm">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Latest main resume</p>
                  {lifecycleReady.mainResume === null ? (
                    <p className="text-sm text-muted-foreground">No published main resume for this project.</p>
                  ) : (
                    <div className="rounded-lg border bg-muted/40 p-3">
                      <p className="whitespace-pre-wrap text-sm">{lifecycleReady.mainResume.summary}</p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        renderer v{lifecycleReady.mainResume.rendererVersion} · {lifecycleReady.mainResume.tokens} tokens ·
                        published {formatTime(lifecycleReady.mainResume.publishedAt)}
                        {lifecycleReady.mainResume.summaryTruncated ? ' · summary truncated for display' : ''}
                      </p>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3 text-sm">
                  <span>Coordinator lease</span>
                  <Badge variant="outline">
                    {lifecycleReady.coordinator.status === 'none'
                      ? 'no active submission'
                      : `${lifecycleReady.coordinator.runId} · epoch ${lifecycleReady.coordinator.leaseEpoch} · ${lifecycleReady.coordinator.leaseLive ? 'live' : 'expired'}`}
                  </Badge>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5" />Capability status</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Service</span>
              <Badge variant="outline">{health?.status || 'unknown'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Lifecycle overview</span>
              <Badge variant="outline">
                {!lifecycleQuery.isError && !lifecycleQuery.isSuccess
                  ? 'checking'
                  : lifecycle === null
                    ? 'disconnected'
                    : lifecycle.state !== 'ready'
                      ? `unavailable (${lifecycle.reason})`
                      : projectionAgeState(lifecycle.overview.cursor.updatedAt, new Date()) === 'fresh'
                        ? 'connected'
                        : 'connected (stale)'}
              </Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Ratified decisions</span>
              <Badge variant="outline">{lifecycleReady ? lifecycleReady.capabilities.ratifiedDecisions : 'unavailable'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Evidence verification</span>
              <Badge variant="outline">{lifecycleReady ? lifecycleReady.capabilities.evidenceVerification : 'unavailable'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Worker last run</span>
              <Badge variant="outline">{lifecycleReady ? lifecycleReady.capabilities.workerLastRun : 'unavailable'}</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Browser adapter tasks</span>
              <Badge variant="outline">
                {tasksQuery.isError ? 'unavailable' : tasks === null ? 'checking' : 'connected'}
              </Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Graphify structure</span>
              <Badge variant="outline">
                {graphifyQuery.isError ? 'unavailable' : graphify === null ? 'checking' : graphify.available ? 'built' : 'not built'}
              </Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Omni distillation</span>
              <Badge variant="outline">disabled</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
              <span>Tauri shell</span>
              <Badge variant="outline">later horizon</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Graphify is a structure hint and never acceptance proof. Omni and the Tauri control room are not reachable from
              this build.
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><ShieldAlert className="h-5 w-5" />Decisions and alerts</CardTitle>
            {alerts !== null && <Button asChild variant="outline" size="sm"><Link to="/alerts">Triage</Link></Button>}
          </CardHeader>
          <CardContent>
            {!alertsQuery.isError && !alertsQuery.isSuccess ? (
              <LoadingSkeleton type="list" count={3} />
            ) : alerts === null ? (
              <ErrorAlert title="Alerts unavailable" message={describeApiFailure(alertsQuery.error)} />
            ) : alerts.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No open alerts.</p>
            ) : (
              <ul className="space-y-3">
                {alerts.slice(0, 5).map((alert) => (
                  <li key={alert.id} className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
                    <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${severityClass(alert.severity)}`} />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{alert.title || alert.summary || alert.message || 'Alert'}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">severity {alert.severity || 'unspecified'}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Ratified decision records are not exposed by the current API; this panel shows alert-level signals only.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><Activity className="h-5 w-5" />Runtime audit log</CardTitle>
            {artifacts !== null && <Button asChild variant="outline" size="sm"><Link to="/artifacts">Evidence</Link></Button>}
          </CardHeader>
          <CardContent>
            {!auditQuery.isError && !auditQuery.isSuccess ? (
              <LoadingSkeleton type="list" count={3} />
            ) : events === null ? (
              <ErrorAlert title="Audit log unavailable" message={describeApiFailure(auditQuery.error)} />
            ) : events.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {auditQuery.data?.ledger === 'absent'
                  ? 'No audit ledger has been written for this project yet.'
                  : 'No recorded audit entries yet.'}
              </p>
            ) : (
              <ul className="space-y-3">
                {events.map((event, i) => (
                  <li key={`${event.summary}-${i}`} className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
                    <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${severityClass(event.severity)}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{event.summary || event.event || 'Entry'}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {event.source || 'unknown source'} · {event.eventType || event.event || 'unspecified'} ·{' '}
                        {formatTime(event.ts || event.at)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Runtime audit entries from the service audit log. These are not lifecycle projection events.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2"><Clock className="h-5 w-5" />Browser adapter tasks</CardTitle>
          {tasks !== null && <Button asChild variant="outline" size="sm"><Link to="/tasks">View all</Link></Button>}
        </CardHeader>
        <CardContent>
          {!tasksQuery.isError && !tasksQuery.isSuccess ? (
            <LoadingSkeleton type="list" count={3} />
          ) : tasks === null ? (
            <ErrorAlert title="Browser adapter tasks unavailable" message={describeApiFailure(tasksQuery.error)} />
          ) : openTasks && openTasks.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              No open browser adapter tasks.
            </p>
          ) : (
            <ul className="space-y-3">
              {openTasks?.slice(0, 6).map((task) => (
                <li key={task.id} className="rounded-lg border bg-muted/40 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{task.instruction}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {task.currentStep || task.assignedAgentName || 'unassigned'} · {formatTime(task.updatedAt)}
                      </p>
                    </div>
                    <Badge variant="outline">{task.status}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Browser adapter work queue. This is not lifecycle projection state.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
