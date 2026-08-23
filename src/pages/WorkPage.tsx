// The orchestration canvas.
//
// Wires only live read contracts:
//   GET /api/browser-tasks                → the work list
//   GET /api/browser-tasks/:id/activity   → the step timeline
// Project scope is server-owned: browser-tasks-routes.ts derives the slug from
// the server's own active project and ignores caller input, so activeProject
// is a cache discriminator here and never a slug on the URL.
//
// Starting, continuing and cancelling work all require the trusted host seam,
// which is not wired. The composer states that instead of offering a control.

import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { fetchWithAuth } from '@/lib/api';
import { taskSelection } from '@/lib/inspector-selection';
import { SHELL_SESSIONS_WIDTH, describeWorkspaceRoot, type PanelDescription } from '@/lib/shell-design';
import { SessionPanel } from '@/components/workspace/SessionPanel';
import {
  ACTIVITY_MAX_STEPS,
  describeActivityStep,
  describeComposer,
  describeSessionProgress,
  describeTaskStatus,
  groupSessions,
  type ActivityEvent,
  type SessionTask,
} from '@/lib/work-canvas';

interface TasksResponse {
  tasks: SessionTask[];
  count: number;
}

interface ActivityResponse {
  events: ActivityEvent[];
  count: number;
}

function Timeline({ taskId, activeProject }: { taskId: string; activeProject: string | null }) {
  const now = new Date();
  const activityQuery = useQuery({
    queryKey: ['task-activity', activeProject, taskId],
    queryFn: () => fetchWithAuth<ActivityResponse>(`/api/browser-tasks/${taskId}/activity?limit=${ACTIVITY_MAX_STEPS}`),
    enabled: Boolean(activeProject),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  });

  if (activityQuery.isLoading) return <p className="text-[13px] text-muted-foreground">Loading activity…</p>;
  if (activityQuery.isError) return <p className="text-[13px] text-muted-foreground">Activity is unavailable right now.</p>;

  const events = (activityQuery.data?.events ?? []).slice(0, ACTIVITY_MAX_STEPS);
  if (events.length === 0) return <p className="text-[13px] text-muted-foreground">Nothing recorded yet.</p>;

  return (
    <ol className="flex flex-col">
      {events.map((event, i) => {
        const step = describeActivityStep(event, now);
        return (
          <li key={event.id} className="flex gap-4">
            <span aria-hidden="true" className="flex flex-none flex-col items-center pt-2">
              <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
              {i < events.length - 1 && <span className="w-px flex-1 bg-border" />}
            </span>
            <span className="min-w-0 flex-1 pb-5">
              <span className="block text-sm leading-relaxed text-foreground">{step.line}</span>
              {step.detail && (
                <span className="mt-0.5 block font-mono text-[11.5px] text-muted-foreground">{step.detail}</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function WorkPage() {
  // The shell owns viewport width, so the canvas is told rather than measuring
  // it a second time and risking disagreement about what is on screen.
  const { compact, work, onToggleWork } = useOutletContext<{
    compact: boolean;
    work?: PanelDescription;
    onToggleWork?: () => void;
  }>() ?? { compact: false };
  const activeProject = useAuthStore((s) => s.activeProject);
  const projects = useAuthStore((s) => s.projects);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const composer = describeComposer();
  const workspace = describeWorkspaceRoot({ activeProject, projects });

  const tasksQuery = useQuery({
    queryKey: ['work-tasks', activeProject],
    queryFn: () => fetchWithAuth<TasksResponse>('/api/browser-tasks?limit=100'),
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
  });

  const tasks = tasksQuery.data?.tasks ?? [];
  const groups = groupSessions(tasks, new Date());
  const selected = tasks.find((task) => task.id === selectedId)
    ?? groups.now[0]
    ?? groups.earlier[0]
    ?? null;

  // Selecting a row is what fills the inspector, so the panel always shows
  // the work the operator just opened.
  const select = (task: SessionTask) => {
    setSelectedId(task.id);
    setSelection(taskSelection({ ...task, priority: task.priority }, activeProject));
  };

  const status = selected ? describeTaskStatus(selected) : null;
  const progress = selected ? describeSessionProgress(selected) : null;

  const panel = (
    <SessionPanel
      groups={groups}
      selectedId={selected?.id ?? null}
      onSelect={select}
      workspaceLabel={workspace.label}
      loading={!activeProject || tasksQuery.isLoading}
      unavailable={tasksQuery.isError}
      compact={compact}
      panel={work}
      onToggleCollapsed={onToggleWork}
    />
  );

  // Below the compact width the 232px column would leave the canvas unreadable,
  // but the list is the only route to other work — so it moves above the canvas
  // as a strip rather than being dropped.
  return (
    <div className={`flex h-full min-w-0 ${compact ? 'flex-col' : ''}`}>
      {compact ? (
        <div className="flex-none">{panel}</div>
      ) : (
        <div className="shell-panel h-full flex-none overflow-hidden" style={{ width: work?.width ?? SHELL_SESSIONS_WIDTH }}>
          {panel}
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col px-8 pt-8">
        {selected ? (
          <>
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">The work</p>
            <h1 className="mt-2 max-w-[600px] text-base leading-relaxed text-foreground">{selected.instruction}</h1>
            <p className="mt-2 text-[13px] text-muted-foreground">
              {progress ? `${status?.line} · ${progress}` : status?.line}
            </p>

            <div className="mt-8 max-w-[600px]">
              <Timeline taskId={selected.id} activeProject={activeProject} />
            </div>
          </>
        ) : (
          <>
            <h1 className="text-base font-medium text-foreground">No work yet</h1>
            <p className="mt-2 max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
              Work started from the host appears here with its progress and activity.
            </p>
          </>
        )}

        <div className="mt-auto max-w-[600px] pb-8 pt-6">
          <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3">
            <label htmlFor="work-composer" className="sr-only">
              Say something
            </label>
            {/* Quietly disabled: the host seam that would carry this is not
                connected, so the field states the boundary rather than
                accepting input it cannot deliver. */}
            <input
              id="work-composer"
              type="text"
              disabled
              readOnly
              value=""
              placeholder={composer.hint}
              aria-describedby="work-composer-hint"
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
          </div>
          <p id="work-composer-hint" className="sr-only">
            {composer.hint}
          </p>
        </div>
      </div>
    </div>
  );
}
