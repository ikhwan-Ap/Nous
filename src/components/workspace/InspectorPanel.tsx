import { useState } from 'react';
import { PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  SHELL_INSPECTOR_WIDTH,
  describeInspector,
  type InspectorSelection,
  type InspectorTabId,
  type PanelDescription,
} from '@/lib/shell-design';
import { TaskEvidence } from './TaskEvidence';

/**
 * Read-only detail panel for one item a canvas selected.
 * A pure projection of its props: the contract decides whether a passed
 * selection belongs to this route. Tabs appear only where real data sits
 * behind them, and nothing here mutates lifecycle state.
 */
export function InspectorPanel(
  { pathname, selection = null, activeProject = null, panel, onToggleCollapsed, onClose }: {
    pathname: string;
    selection?: InspectorSelection | null;
    activeProject?: string | null;
    /** Resolved by the shell contract; absent means the panel is always expanded. */
    panel?: PanelDescription;
    onToggleCollapsed?: () => void;
    onClose: () => void;
  },
) {
  const inspector = describeInspector(pathname, selection, activeProject);
  const [tab, setTab] = useState<InspectorTabId>('detail');
  const active = inspector.tabs.some((t) => t.id === tab) ? tab : 'detail';
  const collapsed = Boolean(panel?.collapsed);
  const toggleLabel = panel?.toggleLabel ?? 'Collapse details';
  const toggle = onToggleCollapsed && (
    <button
      type="button"
      onClick={onToggleCollapsed}
      aria-expanded={!collapsed}
      // Only while the region is actually rendered — a dangling reference is
      // worse than none.
      aria-controls={collapsed ? undefined : 'inspector-body'}
      aria-label={toggleLabel}
      title={toggleLabel}
      className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {collapsed
        ? <PanelRightOpen aria-hidden="true" className="h-4 w-4" />
        : <PanelRightClose aria-hidden="true" className="h-4 w-4" />}
    </button>
  );

  if (collapsed) {
    // A reopen strip. The item stays selected underneath, so reopening returns
    // to the same details rather than starting over.
    return (
      <aside
        aria-label="Details"
        className="shell-panel flex h-full flex-none flex-col items-center border-l border-border bg-muted/30"
        style={{ width: panel?.width }}
      >
        <div className="flex h-12 flex-none items-center">{toggle}</div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Details"
      className="shell-panel flex h-full flex-none flex-col border-l border-border bg-muted/30"
      style={{ width: panel?.width ?? SHELL_INSPECTOR_WIDTH }}
    >
      <Tabs
        id="inspector-body"
        value={active}
        onValueChange={(value) => setTab(value as InspectorTabId)}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="flex h-12 flex-none items-end border-b border-border px-2">
          <TabsList aria-label="Details sections" className="h-full rounded-none bg-transparent p-0">
            {inspector.tabs.map((t) => (
              <TabsTrigger
                key={t.id}
                value={t.id}
                className="h-full rounded-none border-0 border-b-[1.5px] border-b-transparent px-3 py-3 text-[13px] font-normal shadow-none data-[state=active]:border-b-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
              >
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <span className="ml-auto mb-1.5 flex flex-none items-center gap-0.5">
            {toggle}
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 flex-shrink-0 rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onClose}
              aria-label="Close details"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </Button>
          </span>
        </div>

        <TabsContent value="detail" className="min-h-0 flex-1 overflow-y-auto scrollbar-thin p-4">
          <p className="truncate text-sm font-medium text-foreground">{inspector.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{inspector.summary}</p>
          {inspector.details.length > 0 && (
            <dl className="mt-5 space-y-3 text-xs">
              {inspector.details.map((row, i) => (
                // Rows are an ordered read-only projection and labels are not
                // unique, so position is what distinguishes them.
                <div key={`${i}-${row.label}`}>
                  <dt className="text-[11px] uppercase tracking-wide text-muted-foreground/70">{row.label}</dt>
                  <dd className="mt-0.5 leading-5 text-foreground">{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {inspector.truncated && (
            <p className="mt-3 text-xs text-muted-foreground">{inspector.truncatedNotice}</p>
          )}
        </TabsContent>

        {selection && inspector.tabs.some((item) => item.id === 'evidence') && (
          <TabsContent value="evidence" className="min-h-0 flex-1 overflow-y-auto scrollbar-thin p-4">
            <p className="truncate text-sm font-medium text-foreground">{inspector.title}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{inspector.summary}</p>
            <TaskEvidence taskId={selection.id} activeProject={activeProject} />
          </TabsContent>
        )}
      </Tabs>
    </aside>
  );
}
