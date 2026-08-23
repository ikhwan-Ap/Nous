import { describeSessionProgress, describeTaskStatus, type SessionGroups, type SessionTask, type StatusTone } from '@/lib/work-canvas';

const TONE_DOT: Record<StatusTone, string> = {
  active: 'bg-primary',
  waiting: 'bg-primary/60',
  attention: 'bg-destructive',
  done: 'bg-muted-foreground/40',
  neutral: 'bg-muted-foreground/40',
};

function SessionRow({
  task,
  selected,
  onSelect,
}: {
  task: SessionTask;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = describeTaskStatus(task);
  const progress = describeSessionProgress(task);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={`w-full border-l-2 px-4 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
        selected ? 'border-l-primary bg-accent/60' : 'border-l-transparent hover:bg-muted/60'
      }`}
    >
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${TONE_DOT[status.tone]}`} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{task.instruction}</span>
      </span>
      <span className="mt-0.5 block pl-3.5 text-xs text-muted-foreground">
        {progress ? `${status.line} · ${progress}` : status.line}
      </span>
    </button>
  );
}

/**
 * The work panel: open work first, recently finished below. It lists only
 * what the queue projection carried — no session, agent, or run is invented.
 */
export function SessionPanel({
  groups,
  selectedId,
  onSelect,
  workspaceLabel,
  loading,
  unavailable,
  compact = false,
}: {
  groups: SessionGroups;
  selectedId: string | null;
  onSelect: (task: SessionTask) => void;
  workspaceLabel: string;
  loading: boolean;
  unavailable: boolean;
  /** Narrow viewport: the list becomes a strip above the canvas, not a column. */
  compact?: boolean;
}) {
  const empty = !loading && !unavailable && groups.now.length === 0 && groups.earlier.length === 0;

  if (compact) {
    // Open work first — at this width only a few rows fit, and finished work is
    // the part that can wait.
    const visible = [...groups.now, ...groups.earlier];
    return (
      <div className="border-b border-border bg-muted/30">
        <div className="flex items-center gap-2 px-4 pb-1 pt-3">
          <span className="truncate text-[13px] font-medium text-muted-foreground">{workspaceLabel}</span>
          {loading && <span className="text-xs text-muted-foreground">loading…</span>}
          {unavailable && <span className="text-xs text-muted-foreground">unavailable</span>}
          {empty && <span className="text-xs text-muted-foreground">no work yet</span>}
        </div>
        <div className="flex gap-2 overflow-x-auto px-4 pb-3 scrollbar-thin">
          {visible.map((task) => {
            const status = describeTaskStatus(task);
            const selected = task.id === selectedId;
            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelect(task)}
                aria-current={selected ? 'true' : undefined}
                className={`flex max-w-[240px] flex-none items-center gap-2 rounded-[var(--radius)] border px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected ? 'border-primary/40 bg-accent/60' : 'border-border hover:bg-muted/60'
                }`}
              >
                <span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${TONE_DOT[status.tone]}`} />
                <span className="truncate text-xs text-foreground">{task.instruction}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col border-r border-border bg-muted/30">
      <div className="flex h-12 flex-none items-center border-b border-border px-4">
        <span className="truncate text-[13px] font-medium text-muted-foreground">{workspaceLabel}</span>
      </div>

      <div className="min-h-0 flex-1">
        {loading && <p className="px-4 py-3 text-xs text-muted-foreground">Loading work…</p>}
        {unavailable && <p className="px-4 py-3 text-xs text-muted-foreground">Work is unavailable right now.</p>}
        {empty && <p className="px-4 py-3 text-xs text-muted-foreground">No work yet.</p>}

        {groups.now.length > 0 && (
          <>
            <p className="px-4 pb-1 pt-4 text-[11px] uppercase tracking-wide text-muted-foreground/70">Now</p>
            {groups.now.map((task) => (
              <SessionRow key={task.id} task={task} selected={task.id === selectedId} onSelect={() => onSelect(task)} />
            ))}
          </>
        )}

        {groups.earlier.length > 0 && (
          <>
            <p className="px-4 pb-1 pt-5 text-[11px] uppercase tracking-wide text-muted-foreground/70">Earlier</p>
            {groups.earlier.map((task) => (
              <SessionRow key={task.id} task={task} selected={task.id === selectedId} onSelect={() => onSelect(task)} />
            ))}
          </>
        )}
      </div>

      {groups.truncated && (
        <p className="flex-none border-t border-border px-4 py-2 text-xs text-muted-foreground">
          Showing the most recent work.
        </p>
      )}
    </div>
  );
}
