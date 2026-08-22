import { useEffect, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Maximize2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { describeApiFailure, fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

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

interface StoredNousEvent {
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
  events: StoredNousEvent[];
  count: number;
}

const terminalStatuses = new Set<TaskStatus>(['done', 'problem', 'blocked', 'cancelled']);
const PAGE_SIZE = 5;

const statusDot: Record<TaskStatus, string> = {
  pending: 'bg-muted-foreground/40',
  in_progress: 'bg-primary animate-pulse',
  blocked: 'bg-destructive',
  problem: 'bg-amber-500',
  done: 'bg-emerald-500',
  cancelled: 'bg-muted-foreground',
};

const statusBadge: Record<TaskStatus, string> = {
  pending: 'border-muted-foreground/30 text-muted-foreground',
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

function WaitingLoader() {
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="h-3 w-3 animate-spin" />
      <span>waiting</span>
    </span>
  );
}

function TaskCard({
  task,
  latestEvent,
  onOpen,
}: {
  task: BrowserTask;
  latestEvent?: StoredNousEvent;
  onOpen: () => void;
}) {
  const latestMessage = latestEvent ? payloadMessage(latestEvent.payload) : '';
  const step = task.currentStep || latestMessage;

  return (
    <button
      onClick={onOpen}
      className={`flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-left min-w-[300px] max-w-[400px] flex-shrink-0 hover:bg-accent/50 transition-colors ${
        task.status === 'in_progress' ? 'border-primary/30' : 'border-border'
      }`}
    >
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${statusDot[task.status]}`} />

      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium line-clamp-1">{task.instruction}</p>
        <div className="flex items-center gap-1.5 mt-1">
          <Badge variant="outline" className={`text-[10px] h-4 px-1.5 ${statusBadge[task.status]}`}>
            {task.status === 'in_progress' ? 'running' : task.status}
          </Badge>
          {task.status === 'pending' && <WaitingLoader />}
          {task.status === 'in_progress' && step && (
            <span className="text-[10px] text-muted-foreground line-clamp-1">{step}</span>
          )}
          {task.lockStatus === 'claimed' && (
            <Lock className="h-2.5 w-2.5 text-muted-foreground flex-shrink-0" />
          )}
        </div>
      </div>

      <Maximize2 className="h-3.5 w-3.5 text-muted-foreground/50 flex-shrink-0" />
    </button>
  );
}

function eventIcon(eventType: string) {
  if (eventType.includes('done') || eventType.includes('complete'))
    return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />;
  if (eventType.includes('problem') || eventType.includes('error') || eventType.includes('blocked'))
    return <AlertCircle className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-0.5" />;
  if (eventType.includes('tool') || eventType.includes('thinking'))
    return <Activity className="h-3.5 w-3.5 text-primary flex-shrink-0 mt-0.5" />;
  return <Clock className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />;
}

function TaskDetailModal({
  task,
  activeProject,
  onClose,
}: {
  task: BrowserTask;
  activeProject: string | null;
  onClose: () => void;
}) {
  const activityQuery = useQuery({
    queryKey: ['browser-task-activity', activeProject, task.id, 'full'],
    queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${task.id}/activity?limit=100`),
    enabled: Boolean(activeProject),
    refetchInterval: terminalStatuses.has(task.status) ? false : 10_000,
  });

  const events = activityQuery.data?.events || [];

  return (
    <Dialog open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[80vh] p-0 overflow-hidden">
        <DialogHeader className="px-5 py-4 border-b border-border">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogTitle className="text-sm">{task.instruction}</DialogTitle>
              <div className="flex items-center gap-2 mt-2">
                <Badge variant="outline" className={`text-xs ${statusBadge[task.status]}`}>
                  {task.status}
                </Badge>
                {task.lockStatus === 'claimed' && (
                  <Badge variant="outline" className="gap-1 text-xs">
                    <Lock className="h-3 w-3" /> claimed
                  </Badge>
                )}
                {task.assignedAgentName && (
                  <span className="text-xs text-muted-foreground">{task.assignedAgentName}</span>
                )}
                <span className="text-xs text-muted-foreground">
                  {relativeTime(task.updatedAt)}
                </span>
              </div>
            </div>
          </div>
        </DialogHeader>

        <ScrollArea className="h-[calc(80vh-100px)] px-5">
          <div className="py-4 space-y-1">
            {activityQuery.isLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading activity...
              </div>
            )}

            {activityQuery.isError && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                {describeApiFailure(activityQuery.error)}
              </div>
            )}

            {!activityQuery.isLoading && events.length === 0 && (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                {task.status === 'pending' ? (
                  <>
                    <WaitingLoader />
                    <p className="text-xs text-muted-foreground">No agent has claimed this task yet.</p>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">No activity recorded.</p>
                )}
              </div>
            )}

            {events.map((event, i) => {
              const msg = payloadMessage(event.payload);
              return (
                <div key={event.id} className="flex gap-2.5 py-2">
                  <div className="flex flex-col items-center">
                    {eventIcon(event.eventType)}
                    {i < events.length - 1 && <div className="w-px flex-1 bg-border mt-1" />}
                  </div>
                  <div className="min-w-0 flex-1 pb-2">
                    <p className="text-xs font-medium">{msg || event.eventType}</p>
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      {relativeTime(event.createdAt)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

export function TaskCardBar() {
  const [page, setPage] = useState(0);
  // Selection carries the project identity it was made under. A post-paint
  // effect cannot prevent the frame that renders between the switch and the
  // cleanup, so the guard has to be part of the render decision itself.
  const [selection, setSelection] = useState<{ task: BrowserTask; project: string | null } | null>(null);

  const activeProject = useAuthStore((s) => s.activeProject);
  // Identity match, not list membership: the current list may still hold the
  // prior project's rows mid-refetch, so it cannot vouch for this task.
  const selectedTask = selection && selection.project === activeProject ? selection.task : null;

  const tasksQuery = useQuery({
    queryKey: ['browser-tasks-list', activeProject, 'chat-bar'],
    queryFn: () => fetchWithAuth<TasksResponse>('/api/browser-tasks?limit=50'),
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
  });

  // The render guard above already hides a stale selection; this drops the
  // retained object and resets paging once the switch settles.
  useEffect(() => {
    setSelection(null);
    setPage(0);
  }, [activeProject]);

  const allTasks = (tasksQuery.data?.tasks || [])
    .slice()
    .sort((a, b) => {
      const aTerminal = terminalStatuses.has(a.status) ? 1 : 0;
      const bTerminal = terminalStatuses.has(b.status) ? 1 : 0;
      if (aTerminal !== bTerminal) return aTerminal - bTerminal;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

  const totalPages = Math.ceil(allTasks.length / PAGE_SIZE);
  const tasks = allTasks.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const activityQueries = useQueries({
    queries: tasks.map((task) => ({
      queryKey: ['browser-task-activity', activeProject, task.id, 'latest'],
      queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${task.id}/activity?limit=1`),
      enabled: Boolean(activeProject),
      refetchInterval: terminalStatuses.has(task.status) ? false : 15_000,
      staleTime: 10_000,
    })),
  });

  const activeCount = allTasks.filter((task) => !terminalStatuses.has(task.status)).length;

  if (tasksQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading tasks...
      </div>
    );
  }

  if (tasksQuery.isError) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        {describeApiFailure(tasksQuery.error)}
      </div>
    );
  }

  if (allTasks.length === 0) return null;

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 flex-1">
          {tasks.map((task, index) => {
            const latestEvent = activityQueries[index]?.data?.events?.[0];
            return (
              <TaskCard
                key={task.id}
                task={task}
                latestEvent={latestEvent}
                onOpen={() => setSelection({ task, project: activeProject })}
              />
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {totalPages > 1 && (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                {page + 1}/{totalPages}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page >= totalPages - 1}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </>
          )}
          <Badge variant="outline" className="text-xs h-6">
            {activeCount} active
          </Badge>
        </div>
      </div>

      {selectedTask && (
        <TaskDetailModal task={selectedTask} activeProject={activeProject} onClose={() => setSelection(null)} />
      )}
    </>
  );
}
