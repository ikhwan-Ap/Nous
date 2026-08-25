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

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  describeLogAnchor,
  isNearBottom,
  describeSessionProgress,
  describeTaskStatus,
  groupSessions,
  orderActivityForLog,
  type ActivityEvent,
  type SessionTask,
  type ToolIcon,
} from '@/lib/work-canvas';

/**
 * One inline glyph per projected icon key. The projection chooses the key from
 * a bounded table, so an unrecognised tool lands on `tool` rather than asking
 * for a glyph that does not exist.
 */
const TOOL_ICON_PATHS: Record<ToolIcon, string> = {
  read: 'M4 19V5h16v14zM8 9h8M8 13h6',
  write: 'm14 5 5 5M4 20l3.5-.8L19 7.7a2 2 0 0 0-2.8-2.8L4.8 16.4z',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm5-2 4 4',
  list: 'M3 6h18M5 10h14M8 14h8M10 18h4',
  run: 'm7 8 4 4-4 4M13 16h4',
  tool: 'M14.7 6.3a4 4 0 0 1-5 5L5 16v3h3l4.7-4.7a4 4 0 0 1 5-5z',
};

function ToolGlyph({ icon }: { icon: ToolIcon }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 flex-none"
    >
      <path d={TOOL_ICON_PATHS[icon]} />
    </svg>
  );
}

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

  // The route returns newest-first; the projection keeps the newest window and
  // flips it so this log reads oldest → newest and appends at the end.
  const events = orderActivityForLog(activityQuery.data?.events ?? []);

  // Reading oldest → newest means the interesting end is the BOTTOM, so the
  // log must be moved there rather than opening on ancient history.
  const logRef = useRef<HTMLOListElement | null>(null);
  // Whether the operator was reading the end. Starts pinned so the first paint
  // lands on the latest event. A ref, not state: it is read inside the layout
  // effect and must never itself cause a render.
  const pinnedRef = useRef(true);
  const lastTaskRef = useRef<string | null>(null);
  const lastLatestRef = useRef<string | null>(null);

  const latestId = events.length ? events[events.length - 1].id : null;

  // Layout effect, not effect: the scroll is applied in the same frame as the
  // rows that made it necessary, so the newest event is never briefly shown
  // scrolled to the wrong place.
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;

    const taskChanged = lastTaskRef.current !== taskId;
    const appended = latestId !== null && latestId !== lastLatestRef.current;
    // A task change resets the pin: opening work means following it.
    if (taskChanged) pinnedRef.current = true;

    const anchor = describeLogAnchor({ taskChanged, pinned: pinnedRef.current, appended });
    lastTaskRef.current = taskId;
    lastLatestRef.current = latestId;

    if (anchor === 'hold-position') return;
    log.scrollTop = log.scrollHeight;
  }, [taskId, latestId, events.length]);

  // The pin follows the operator: scrolling up stops the log from chasing new
  // activity, scrolling back to the end resumes it.
  const handleScroll = () => {
    const log = logRef.current;
    if (log) pinnedRef.current = isNearBottom(log);
  };

  // The log owns the only scroll in the canvas, and it keeps that role in every
  // state — so loading, failure and emptiness are spoken inside it rather than
  // replacing it with a bare paragraph that would move the scroll boundary.
  let body: ReactNode;
  if (activityQuery.isLoading) {
    body = <li className="text-[13px] text-muted-foreground">Loading activity…</li>;
  } else if (activityQuery.isError) {
    body = <li className="text-[13px] text-muted-foreground">Activity is unavailable right now.</li>;
  } else if (events.length === 0) {
    body = <li className="text-[13px] text-muted-foreground">Nothing recorded yet.</li>;
  } else {
    body = (
      <>
        {events.map((event, i) => {
          const step = describeActivityStep(event, now);
          return (
            <li key={event.id} className="flex gap-4">
              <span aria-hidden="true" className="flex flex-none flex-col items-center pt-2">
                <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
                {i < events.length - 1 && <span className="w-px flex-1 bg-border" />}
              </span>
              <span className="min-w-0 flex-1 pb-5">
                {/* The message is bounded by character count, not by layout: a
                    200-char URL or digest has no spaces to break at, so it must
                    be allowed to break mid-token or it widens the whole canvas. */}
                <span className="block break-words text-sm leading-relaxed text-foreground">{step.line}</span>
                {step.detail && (
                  <span className="mt-0.5 block break-words font-mono text-[11.5px] text-muted-foreground">
                    {step.detail}
                  </span>
                )}
                {step.tool && (
                  <span className="mt-1.5 flex items-center gap-2 text-[12px] text-muted-foreground">
                    <ToolGlyph icon={step.tool.icon} />
                    <span className="flex-none">{step.tool.name}</span>
                    {/* The producer's own bounded summary of what the tool was
                        pointed at. It is opaque free text, shown as a label and
                        never parsed or linked. */}
                    {step.tool.target && (
                      <span className="min-w-0 truncate font-mono text-[11.5px]">{step.tool.target}</span>
                    )}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </>
    );
  }

  // Bottom padding clears the composer floating above the log, so the newest
  // step is never parked underneath it.
  return (
    <ol
      ref={logRef}
      onScroll={handleScroll}
      role="log"
      aria-label="Work activity"
      aria-live="polite"
      className="min-h-0 flex-1 overflow-y-auto px-8 pb-[124px] pt-6 scrollbar-thin"
    >
      {body}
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

      {/* The canvas is a chat surface: a fixed request line, one scrolling
          activity log, and a composer floating inset over it. The canvas itself
          never scrolls — the log is the sole scroll owner. */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {selected ? (
          <>
            <div className="flex-none px-8 pt-8">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">The work</p>
              <h1 className="mt-2 max-w-[600px] text-base leading-relaxed text-foreground">{selected.instruction}</h1>
              <p className="mt-2 text-[13px] text-muted-foreground">
                {progress ? `${status?.line} · ${progress}` : status?.line}
              </p>
            </div>

            {/* Keyed by task: selecting other work is a different log, not new
                entries in this one. Without the remount the live region would
                announce the replaced history as if it had just happened. */}
            <Timeline key={selected.id} taskId={selected.id} activeProject={activeProject} />
          </>
        ) : (
          <div className="flex-none px-8 pt-8">
            <h1 className="text-base font-medium text-foreground">No work yet</h1>
            <p className="mt-2 max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
              Work started from the host appears here with its progress and activity.
            </p>
          </div>
        )}

        {/* The overlay lane spans the canvas but passes clicks through, so only
            the control itself is interactive and the log stays readable under it. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-8 pb-6">
          <div className="pointer-events-auto flex w-full max-w-[600px] items-center gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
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
