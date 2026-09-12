import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { PanelDescription } from '@/lib/shell-design';
import {
  describeLifecycleWorkDetail,
  describeLifecycleWorkStatus,
  type LifecycleWorkEntry,
  type LifecycleWorkGroups,
  type StatusTone,
} from '@/lib/work-canvas';

const TONE_DOT: Record<StatusTone, string> = {
  active: 'bg-primary',
  waiting: 'bg-primary/60',
  attention: 'bg-destructive',
  done: 'bg-muted-foreground/40',
  neutral: 'bg-muted-foreground/40',
};

/** The row label, bounded by the same projection the canvas uses. */
const rowTitle = (entry: LifecycleWorkEntry) => describeLifecycleWorkDetail(entry, new Date()).title;

function SessionRow({
  entry,
  selected,
  onSelect,
}: {
  entry: LifecycleWorkEntry;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = describeLifecycleWorkStatus(entry);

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
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{rowTitle(entry)}</span>
      </span>
      <span className="mt-0.5 block pl-3.5 text-xs text-muted-foreground">{status.line}</span>
    </button>
  );
}

/**
 * The work panel: open work first, terminated work below. It lists only what
 * the lifecycle projection carried — no session, agent, or run is invented,
 * and an unavailable read is never rendered as an empty list.
 */
export function SessionPanel({
  groups,
  selectedId,
  onSelect,
  workspaceLabel,
  loading,
  unavailable,
  truncated = false,
  panel,
  onToggleCollapsed,
}: {
  groups: LifecycleWorkGroups;
  selectedId: string | null;
  onSelect: (entry: LifecycleWorkEntry) => void;
  workspaceLabel: string;
  loading: boolean;
  unavailable: boolean;
  /** True when more work exists than this window carries. */
  truncated?: boolean;
  /** Resolved by the shell contract; absent means the panel is always expanded. */
  panel?: PanelDescription;
  onToggleCollapsed?: () => void;
}) {
  const empty = !loading && !unavailable && groups.now.length === 0 && groups.earlier.length === 0;
  // Compact is not a second layout: the mockup narrows this same column to a
  // 44px rail (`@media(max-width:900px){.work-list{width:44px}}`), which is the
  // collapsed state the shell already resolves. So the panel reads one flag.
  const collapsed = Boolean(panel?.collapsed);
  const toggleLabel = panel?.toggleLabel ?? 'Collapse work list';
  const toggle = onToggleCollapsed && (
    <button
      type="button"
      onClick={onToggleCollapsed}
      aria-expanded={!collapsed}
      // The list region is always `#work-list`, expanded or railed, so this
      // control can always name what it expands. It used to be omitted at
      // compact widths because that branch rendered a strip with no such
      // region — announcing a control over nothing. Compact is the same
      // column now, so the reference is unconditional.
      aria-controls="work-list"
      aria-label={toggleLabel}
      title={toggleLabel}
      className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {collapsed
        ? <PanelLeftOpen aria-hidden="true" className="h-4 w-4" />
        : <PanelLeftClose aria-hidden="true" className="h-4 w-4" />}
    </button>
  );

  if (collapsed) {
    // A rail, not a disappearance: every open item keeps a reachable target,
    // named by the work itself so the way back never depends on memory.
    return (
      <div className="flex h-full flex-col items-center border-r border-border bg-muted/30">
        <div className="flex h-12 flex-none items-center">{toggle}</div>
        <ul id="work-list" className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-1 scrollbar-none">
          {[...groups.now, ...groups.earlier].map((entry) => {
            const status = describeLifecycleWorkStatus(entry);
            const selected = entry.id === selectedId;
            const title = rowTitle(entry);
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => onSelect(entry)}
                  aria-current={selected ? 'true' : undefined}
                  aria-label={title}
                  title={`${title} — ${status.line}`}
                  className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected ? 'bg-accent' : 'hover:bg-muted/60'
                  }`}
                >
                  <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[status.tone]}`} />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col border-r border-border bg-muted/30">
      <div className="flex h-12 flex-none items-center gap-2 border-b border-border pl-4 pr-2">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-muted-foreground">{workspaceLabel}</span>
        {toggle}
      </div>

      <div id="work-list" className="min-h-0 flex-1">
        {loading && <p className="px-4 py-3 text-xs text-muted-foreground">Loading work…</p>}
        {unavailable && <p className="px-4 py-3 text-xs text-muted-foreground">Work is unavailable right now.</p>}
        {empty && <p className="px-4 py-3 text-xs text-muted-foreground">No work yet.</p>}

        {groups.now.length > 0 && (
          <>
            <p className="px-4 pb-1 pt-4 text-[11px] uppercase tracking-wide text-muted-foreground/70">Now</p>
            {groups.now.map((entry) => (
              <SessionRow key={entry.id} entry={entry} selected={entry.id === selectedId} onSelect={() => onSelect(entry)} />
            ))}
          </>
        )}

        {groups.earlier.length > 0 && (
          <>
            <p className="px-4 pb-1 pt-5 text-[11px] uppercase tracking-wide text-muted-foreground/70">Earlier</p>
            {groups.earlier.map((entry) => (
              <SessionRow key={entry.id} entry={entry} selected={entry.id === selectedId} onSelect={() => onSelect(entry)} />
            ))}
          </>
        )}
      </div>

      {(groups.truncated || truncated) && (
        <p className="flex-none border-t border-border px-4 py-2 text-xs text-muted-foreground">
          Showing the most recent work.
        </p>
      )}
    </div>
  );
}
