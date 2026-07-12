import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';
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

interface StoredHermesEvent {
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
  events: StoredHermesEvent[];
  count: number;
}

interface ActionPayload {
  action: 'claim' | 'release' | 'update_status';
  pmApproved: true;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  status?: TaskStatus;
}

const STATUS_ORDER: TaskStatus[] = ['pending', 'in_progress', 'blocked', 'problem', 'done', 'cancelled'];
const TERMINAL_STATUSES: TaskStatus[] = ['done', 'problem', 'blocked', 'cancelled'];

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
  expanded,
  onToggle,
  agentId,
  agentName,
  sessionId,
}: {
  task: BrowserTask;
  expanded: boolean;
  onToggle: () => void;
  agentId: string;
  agentName: string;
  sessionId: string;
}) {
  const queryClient = useQueryClient();
  const evidenceQuery = useQuery({
    queryKey: ['browser-task-evidence', task.id],
    queryFn: () => fetchWithAuth<EvidenceResponse>(`/api/browser-tasks/${task.id}/evidence`),
    enabled: expanded,
  });
  const activityQuery = useQuery({
    queryKey: ['browser-task-activity', task.id],
    queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${task.id}/activity?limit=100`),
    enabled: expanded,
    refetchInterval: expanded ? 10_000 : false,
    refetchIntervalInBackground: false,
  });
  const actionMutation = useMutation({
    mutationFn: (payload: ActionPayload) =>
      fetchWithAuth<{ task: BrowserTask | null }>(`/api/browser-tasks/${task.id}/actions`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['browser-tasks-list'] });
      queryClient.invalidateQueries({ queryKey: ['browser-task-activity', task.id] });
    },
  });

  const runAction = (payload: Omit<ActionPayload, 'pmApproved'>, label: string) => {
    if (!window.confirm(`PM approval required: ${label} task ${task.id}?`)) return;
    actionMutation.mutate({ ...payload, pmApproved: true });
  };

  const canClaim = task.status === 'pending' && agentId && agentName && sessionId;
  const canRelease = task.lockStatus === 'claimed' && sessionId;
  const canUpdate = task.status === 'in_progress' && sessionId;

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

          <div className="rounded-lg border p-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-semibold">PM-gated actions</p>
              {actionMutation.isError && <span className="text-xs text-destructive">{actionMutation.error.message}</span>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={!canClaim || actionMutation.isPending} onClick={() => runAction({ action: 'claim', agentId, agentName, sessionId }, 'claim')}>
                Claim
              </Button>
              <Button size="sm" variant="outline" disabled={!canRelease || actionMutation.isPending} onClick={() => runAction({ action: 'release', sessionId }, 'release')}>
                Release
              </Button>
              {TERMINAL_STATUSES.map((status) => (
                <Button
                  key={status}
                  size="sm"
                  variant="outline"
                  disabled={!canUpdate || actionMutation.isPending}
                  onClick={() => runAction({ action: 'update_status', sessionId, status }, status)}
                >
                  Mark {statusLabel[status]}
                </Button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Mutations require confirmation, `pmApproved=true`, and matching owner session where the backend requires it.
            </p>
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
                <p className="text-xs text-destructive">{evidenceQuery.error.message}</p>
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
                <p className="text-xs text-destructive">{activityQuery.error.message}</p>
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
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [agentId, setAgentId] = useState('nous-dashboard');
  const [agentName, setAgentName] = useState('Nous Dashboard');
  const [sessionId, setSessionId] = useState('');

  const tasksQuery = useQuery({
    queryKey: ['browser-tasks-list', filter],
    queryFn: () => {
      const qs = filter === 'all' ? '?limit=100' : `?status=${filter}&limit=100`;
      return fetchWithAuth<TasksResponse>(`/api/browser-tasks${qs}`);
    },
    refetchInterval: 15_000,
  });

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

  if (tasksQuery.isLoading) return <LoadingSkeleton type="list" count={5} />;
  if (tasksQuery.isError) {
    return (
      <ErrorAlert
        title="Tasks unavailable"
        message="Browser task API is not available or database is disconnected. Ensure Hermes backend is running with HERMES_DATABASE_URL set."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Control Layer Tasks</h1>
          <p className="text-sm text-muted-foreground">{filtered.length} task{filtered.length !== 1 ? 's' : ''} · auto-refresh 15s</p>
        </div>
        <div className="flex items-center gap-2">
          <Input placeholder="Search tasks..." value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-48" />
          <Button variant="outline" size="sm" onClick={() => tasksQuery.refetch()} disabled={tasksQuery.isFetching}>
            <RefreshCw className={`h-4 w-4 ${tasksQuery.isFetching ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <Card>
        <button
          onClick={() => setAgentConfigOpen(!agentConfigOpen)}
          className="flex w-full items-center justify-between p-3 text-left"
        >
          <span className="text-sm font-medium text-muted-foreground">Agent Config (for manual actions)</span>
          {agentConfigOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        </button>
        {agentConfigOpen && (
          <CardContent className="grid grid-cols-1 gap-3 border-t pt-3 md:grid-cols-3">
            <div>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">Agent ID</p>
              <Input value={agentId} onChange={(e) => setAgentId(e.target.value)} className="h-9" />
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">Agent Name</p>
              <Input value={agentName} onChange={(e) => setAgentName(e.target.value)} className="h-9" />
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">Owner Session ID</p>
              <Input value={sessionId} onChange={(e) => setSessionId(e.target.value)} placeholder="required for actions" className="h-9" />
            </div>
          </CardContent>
        )}
      </Card>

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
          No tasks found. Tasks are created when browser selections are converted to instructions.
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
                    expanded={expanded.has(task.id)}
                    onToggle={() => toggleExpand(task.id)}
                    agentId={agentId}
                    agentName={agentName}
                    sessionId={sessionId}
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
