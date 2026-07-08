import { Link } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Activity, AlertCircle, CheckCircle2, Clock, ExternalLink, Lock, RefreshCw, UserRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { fetchWithAuth } from '@/lib/api';

type TaskStatus = 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';

interface BrowserTask {
  id: string;
  instruction: string;
  status: TaskStatus;
  assignedAgentName: string | null;
  lockStatus: 'unclaimed' | 'claimed' | 'released';
  currentStep: string | null;
  updatedAt: string;
}

interface StoredHermesEvent {
  id: string;
  eventType: string;
  payload: unknown;
  createdAt: string;
}

interface TasksResponse {
  tasks: BrowserTask[];
  count: number;
}

interface ActivityResponse {
  events: StoredHermesEvent[];
  count: number;
}

const terminalStatuses = new Set<TaskStatus>(['done', 'problem', 'blocked', 'cancelled']);

const statusBadgeClass: Record<TaskStatus, string> = {
  pending: 'border-primary/30 text-primary',
  in_progress: 'border-primary/30 text-primary',
  blocked: 'border-destructive/40 text-destructive',
  problem: 'border-amber-500/40 text-amber-600',
  done: 'border-emerald-500/40 text-emerald-600',
  cancelled: 'border-border text-muted-foreground',
};

function relativeTime(input?: string | null) {
  if (!input) return '-';
  const diff = Date.now() - new Date(input).getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

function payloadMessage(payload: unknown) {
  if (!payload || typeof payload !== 'object') return '';
  const data = payload as Record<string, unknown>;
  if (typeof data.message === 'string') return data.message;
  if (typeof data.currentStep === 'string') return data.currentStep;
  if (typeof data.agentName === 'string') return `claimed by ${data.agentName}`;
  return '';
}

function taskIcon(status: TaskStatus) {
  if (status === 'done') return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />;
  if (status === 'problem' || status === 'blocked') return <AlertCircle className="h-3.5 w-3.5 text-amber-600" />;
  if (status === 'in_progress') return <Activity className="h-3.5 w-3.5 text-primary" />;
  return <Clock className="h-3.5 w-3.5 text-muted-foreground" />;
}

export function WorkQueueRail() {
  const tasksQuery = useQuery({
    queryKey: ['browser-tasks-list', 'chat-rail'],
    queryFn: () => fetchWithAuth<TasksResponse>('/api/browser-tasks?limit=12'),
    refetchInterval: 15_000,
  });

  const tasks = (tasksQuery.data?.tasks || [])
    .slice()
    .sort((a, b) => {
      const aTerminal = terminalStatuses.has(a.status) ? 1 : 0;
      const bTerminal = terminalStatuses.has(b.status) ? 1 : 0;
      if (aTerminal !== bTerminal) return aTerminal - bTerminal;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    })
    .slice(0, 6);

  const activityQueries = useQueries({
    queries: tasks.map((task) => ({
      queryKey: ['browser-task-activity', task.id, 'latest'],
      queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${task.id}/activity?limit=1`),
      refetchInterval: terminalStatuses.has(task.status) ? false : 15_000,
      staleTime: 10_000,
    })),
  });

  const activeCount = tasksQuery.data?.tasks.filter((task) => !terminalStatuses.has(task.status)).length ?? 0;

  return (
    <Card className="h-[calc(100vh-8rem)] overflow-hidden">
      <CardHeader className="border-b px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm">Work Queue</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">Parallel agents, browser tasks, latest activity.</p>
          </div>
          <Badge variant="outline" className="text-xs">{activeCount} active</Badge>
        </div>
      </CardHeader>
      <CardContent className="h-full overflow-y-auto p-3">
        <div className="mb-3 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
          OpenCode work appears here only if the worker claims the task, heartbeats, appends activity, and sets terminal status.
        </div>

        {tasksQuery.isLoading && (
          <div className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading queue...
          </div>
        )}

        {tasksQuery.isError && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            {tasksQuery.error.message}
          </div>
        )}

        {!tasksQuery.isLoading && !tasksQuery.isError && tasks.length === 0 && (
          <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
            No browser tasks yet. Select an element, add instruction, then create a task.
          </div>
        )}

        <div className="space-y-2">
          {tasks.map((task, index) => {
            const latestEvent = activityQueries[index]?.data?.events?.[0];
            const latestMessage = latestEvent ? payloadMessage(latestEvent.payload) : '';
            return (
              <div key={task.id} className="rounded-lg border bg-card p-3">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5">{taskIcon(task.status)}</div>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-medium">{task.instruction}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className={statusBadgeClass[task.status]}>{task.status}</Badge>
                      {task.lockStatus === 'claimed' && (
                        <Badge variant="outline" className="gap-1 text-xs"><Lock className="h-3 w-3" /> claimed</Badge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <UserRound className="h-3 w-3" />
                    <span>{task.assignedAgentName || 'unassigned'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Clock className="h-3 w-3" />
                    <span>{task.currentStep || latestMessage || 'waiting for activity'}</span>
                  </div>
                  <p className="font-mono text-[10px] text-muted-foreground/80">{task.id}</p>
                  <p>{latestEvent ? `${latestEvent.eventType} · ${relativeTime(latestEvent.createdAt)}` : `updated ${relativeTime(task.updatedAt)}`}</p>
                </div>
              </div>
            );
          })}
        </div>

        <Button asChild variant="outline" size="sm" className="mt-3 w-full gap-1.5">
          <Link to="/tasks">
            Open task details <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
