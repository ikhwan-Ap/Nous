import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { describeApiFailure, fetchWithAuth } from '@/lib/api';
import { taskSelection } from '@/lib/inspector-selection';
import { getPageMeta } from '@/config';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { ChevronDown, ChevronRight, Clock, Lock, RefreshCw, User } from 'lucide-react';

type TaskStatus = 'pending' | 'in_progress' | 'done' | 'problem' | 'blocked' | 'cancelled';
type LockStatus = 'unclaimed' | 'claimed' | 'released';

interface BrowserTask {
  id: string;
  selectionId: string;
  instruction: string;
  status: TaskStatus;
  priority: 'low' | 'normal' | 'high';
  assignedAgentName: string | null;
  ownerSessionId: string | null;
  lockStatus: LockStatus;
  lockExpiresAt: string | null;
  aggregatorCaseId: string | null;
  executorJobId: string | null;
  currentStep: string | null;
  stepIndex: number | null;
  stepTotal: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface BrowserSelection {
  id: string;
  selector: string;
  textContent: string | null;
  pageUrl: string | null;
  pageTitle: string | null;
  sourceFileCandidates: unknown[];
  evidencePaths: Record<string, string>;
  createdAt: string;
}

interface StoredNousEvent {
  id: string;
  eventType: string;
  source: string;
  payload: unknown;
  createdAt: string;
}

interface TasksResponse {
  tasks: BrowserTask[];
  count: number;
}

interface EvidenceResponse {
  selections: BrowserSelection[];
  count: number;
}

interface ActivityResponse {
  events: StoredNousEvent[];
  count: number;
}

const STATUS_ORDER: TaskStatus[] = ['pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled'];

const statusLabel: Record<TaskStatus, string> = {
  pending: 'Pending',
  in_progress: 'In Progress',
  blocked: 'Blocked',
  problem: 'Problem',
  done: 'Done',
  cancelled: 'Cancelled',
};

const statusBadgeClass: Record<TaskStatus, string> = {
  pending: 'border-primary/30 text-primary',
  in_progress: 'border-primary/30 text-primary',
  blocked: 'border-destructive/40 text-destructive',
  problem: 'border-amber-500/40 text-amber-600',
  done: 'border-emerald-500/40 text-emerald-600',
  cancelled: 'border-border text-muted-foreground',
};

const priorityBadgeClass: Record<string, string> = {
  high: 'border-destructive/40 text-destructive',
  normal: 'border-primary/30 text-primary',
  low: 'border-border text-muted-foreground',
};

function formatTime(input?: string | null) {
  if (!input) return '-';
  return new Date(input).toLocaleString();
}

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
  return typeof data.message === 'string' ? data.message : '';
}

function payloadTool(payload: unknown) {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as Record<string, unknown>;
  return typeof data.toolName === 'string' ? data.toolName : null;
}

function TaskRow({
  task,
  activeProject,
  expanded,
  onToggle,
}: {
  task: BrowserTask;
  activeProject: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  // activeProject is a cache discriminator only: the server binds the real
  // scope from its own active project, so a switch must miss the cache rather
  // than replay the prior project's evidence.
  const ready = expanded && Boolean(activeProject);
  const evidenceQuery = useQuery({
    queryKey: ['browser-task-evidence', activeProject, task.id],
    queryFn: () => fetchWithAuth<EvidenceResponse>(`/api/browser-tasks/${task.id}/evidence`),
    enabled: ready,
  });
  const activityQuery = useQuery({
    queryKey: ['browser-task-activity', activeProject, task.id],
    queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${task.id}/activity?limit=100`),
    enabled: ready,
    refetchInterval: ready ? 10_000 : false,
    refetchIntervalInBackground: false,
  });
  return (
    <Card className="mb-2">
      <button onClick={onToggle} className="flex w-full items-center gap-3 p-3 text-left" aria-expanded={expanded}>
        {expanded ? (
          <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{task.instruction}</p>
          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
            <Clock className="h-3 w-3" />
            <span>{relativeTime(task.updatedAt)}</span>
            {task.assignedAgentName && (
              <>
                <User className="ml-1 h-3 w-3" />
                <span>{task.assignedAgentName}</span>
              </>
            )}
            {task.lockStatus === 'claimed' && (
              <>
                <Lock className="ml-1 h-3 w-3" />
                <span>locked</span>
              </>
            )}
          </div>
        </div>
        <Badge variant="outline" className={statusBadgeClass[task.status]}>
          {task.status}
        </Badge>
        <Badge variant="outline" className={priorityBadgeClass[task.priority]}>
          {task.priority}
        </Badge>
      </button>
      {expanded && (
        <CardContent className="space-y-4 border-t pt-3">
          <div className="grid grid-cols-1 gap-3 text-sm md:grid-cols-2">
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Task ID</p>
              <p className="font-mono text-xs">{task.id}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Selection ID</p>
              <p className="font-mono text-xs">{task.selectionId || '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Current Step</p>
              <p>{task.currentStep || '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Step Progress</p>
              <p>{task.stepIndex != null && task.stepTotal != null ? `${task.stepIndex} / ${task.stepTotal}` : '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Lock Status</p>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{task.lockStatus}</Badge>
                {task.lockExpiresAt && <span className="text-xs text-muted-foreground">expires {formatTime(task.lockExpiresAt)}</span>}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Aggregator Case</p>
              <p className="font-mono text-xs">{task.aggregatorCaseId || '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Executor Job</p>
              <p className="font-mono text-xs">{task.executorJobId || '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Owner Session</p>
              <p className="font-mono text-xs">{task.ownerSessionId || '-'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Created By</p>
              <p>{task.createdBy}</p>
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Created</p>
              <p>{formatTime(task.createdAt)}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="rounded-lg border p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold">Evidence</p>
                <Badge variant="outline">{evidenceQuery.data?.count ?? 0}</Badge>
              </div>
              {evidenceQuery.isLoading ? (
                <p className="text-xs text-muted-foreground">Loading evidence...</p>
              ) : evidenceQuery.isError ? (
                <p className="text-xs text-destructive">{describeApiFailure(evidenceQuery.error)}</p>
              ) : evidenceQuery.data?.selections.length ? (
                <div className="space-y-2">
                  {evidenceQuery.data.selections.map((selection) => (
                    <div key={selection.id} className="rounded-md bg-muted/40 p-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono">#{selection.id}</span>
                        <span className="text-muted-foreground">{relativeTime(selection.createdAt)}</span>
                      </div>
                      <p className="mt-1 font-medium">{selection.pageTitle || selection.pageUrl || 'Untitled page'}</p>
                      <p className="mt-1 font-mono text-muted-foreground">{selection.selector}</p>
                      {selection.textContent && <p className="mt-1 line-clamp-3">{selection.textContent}</p>}
                      {Object.keys(selection.evidencePaths || {}).length > 0 && (
                        <div className="mt-1 space-y-1">
                          {Object.entries(selection.evidencePaths).map(([kind, path]) => (
                            <p key={kind} className="break-all font-mono text-muted-foreground">{kind}: {path}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No evidence linked to this task yet.</p>
              )}
            </div>

            <div className="rounded-lg border p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold">Activity</p>
                <Badge variant="outline">{activityQuery.data?.count ?? 0}</Badge>
              </div>
              {activityQuery.isLoading ? (
                <p className="text-xs text-muted-foreground">Loading activity...</p>
              ) : activityQuery.isError ? (
                <p className="text-xs text-destructive">{describeApiFailure(activityQuery.error)}</p>
              ) : activityQuery.data?.events.length ? (
                <div className="space-y-2">
                  {activityQuery.data.events.map((event) => (
                    <div key={event.id} className="rounded-md bg-muted/40 p-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{event.eventType}</span>
                        <span className="text-muted-foreground">{relativeTime(event.createdAt)}</span>
                      </div>
                      {payloadMessage(event.payload) && <p className="mt-1">{payloadMessage(event.payload)}</p>}
                      {payloadTool(event.payload) && <p className="mt-1 font-mono text-muted-foreground">tool: {payloadTool(event.payload)}</p>}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No activity recorded for this task yet.</p>
              )}
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  );
}

export function TasksPage() {
  const [filter, setFilter] = useState<'all' | TaskStatus>('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');

  const activeProject = useAuthStore((s) => s.activeProject);
  const setSelection = useLayoutStore((s) => s.setSelection);

  const tasksQuery = useQuery({
    queryKey: ['browser-tasks-list', activeProject, filter],
    queryFn: () => {
      const qs = filter === 'all' ? '?limit=100' : `?status=${filter}&limit=100`;
      return fetchWithAuth<TasksResponse>(`/api/browser-tasks${qs}`);
    },
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
  });

  // Expanding a row is what selects it, so the inspector always shows the task
  // the operator just opened. Collapsing clears the selection only when it is
  // that same task's — several rows can be open at once, and collapsing one
  // must not drop another's selection. Read through getState() so the page does
  // not re-render on every selection change.
  const toggleExpand = (task: BrowserTask) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(task.id)) next.delete(task.id);
      else next.add(task.id);
      return next;
    });
    if (expanded.has(task.id)) {
      if (useLayoutStore.getState().selection?.id === task.id) setSelection(null);
    } else {
      setSelection(taskSelection(task, activeProject));
    }
  };

  const tasks = tasksQuery.data?.tasks || [];
  const filtered = search
    ? tasks.filter(
        (task) =>
          task.instruction.toLowerCase().includes(search.toLowerCase()) ||
          task.id.includes(search) ||
          task.assignedAgentName?.toLowerCase().includes(search.toLowerCase()),
      )
    : tasks;

  const grouped = STATUS_ORDER.reduce(
    (acc, status) => {
      acc[status] = filtered.filter((task) => task.status === status);
      return acc;
    },
    {} as Record<TaskStatus, BrowserTask[]>,
  );

  // Fail closed on an unresolved identity. The query is gated off until a
  // project is known, so it never reports isLoading here -- without this the
  // page would render "0 tasks" and the empty-queue copy, asserting a queue is
  // empty when it has not been allowed to ask.
  if (!activeProject) return <LoadingSkeleton type="list" count={5} />;
  if (tasksQuery.isLoading) return <LoadingSkeleton type="list" count={5} />;
  if (tasksQuery.isError) {
    return <ErrorAlert title="Tasks unavailable" message={describeApiFailure(tasksQuery.error)} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          {/* One spoken name for this route: the nav item, the header subtitle,
              and this heading all resolve from getPageMeta('/tasks'). */}
          <h1 className="text-xl font-semibold">{getPageMeta('/tasks').title}</h1>
          <p className="text-sm text-muted-foreground">{filtered.length} task{filtered.length !== 1 ? 's' : ''} · auto-refresh 15s</p>
        </div>
        <div className="flex items-center gap-2">
          <Input placeholder="Search tasks..." value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-48" />
          <Button variant="outline" size="sm" onClick={() => tasksQuery.refetch()} disabled={tasksQuery.isFetching}>
            <RefreshCw className={`h-4 w-4 ${tasksQuery.isFetching ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1">
        <Button variant={filter === 'all' ? 'default' : 'outline'} size="sm" onClick={() => setFilter('all')}>All ({tasks.length})</Button>
        {STATUS_ORDER.map((status) => (
          <Button key={status} variant={filter === status ? 'default' : 'outline'} size="sm" onClick={() => setFilter(status)}>
            {statusLabel[status]} ({grouped[status]?.length || 0})
          </Button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          This queue is a read-only projection. Task creation and action are unavailable until a trusted host workflow exists.
        </div>
      ) : (
        <div className="space-y-2">
          {(filter === 'all' ? STATUS_ORDER : [filter]).map((status) => {
            const items = grouped[status] || [];
            if (items.length === 0) return null;
            return (
              <div key={status}>
                {filter === 'all' && (
                  <div className="mb-1 mt-3 px-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{statusLabel[status]} ({items.length})</span>
                  </div>
                )}
                {items.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    activeProject={activeProject}
                    expanded={expanded.has(task.id)}
                    onToggle={() => toggleExpand(task)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
