/**
 * The work column, as shell chrome.
 *
 * The approved mockup keeps this column beside every section — its rule is
 * `.app[data-section]:not([data-section=work]) .work-list{display:flex}` — and
 * removes it in exactly one case, focus: `.app[data-focus=on] .work-list
 * {display:none}`. It lived inside the Work page before this slice, so leaving
 * Work took the operator's work list with it and every other section rendered
 * no column at all.
 *
 * It owns no read of its own: `useLifecycleWork` is the shell's single read, so
 * the column and the Work canvas beside it can never show different work.
 */

import { SHELL_SESSIONS_WIDTH, type PanelDescription } from '@/lib/shell-design';
import { SessionPanel } from '@/components/workspace/SessionPanel';
import type { LifecycleWorkView } from '@/lib/use-lifecycle-work';

export function ShellWorkColumn({
  work,
  onToggleCollapsed,
  view,
}: {
  work: PanelDescription;
  onToggleCollapsed: () => void;
  view: LifecycleWorkView;
}) {
  // Focus removes the column outright, so the `data-shell-work` marker the
  // rendered-parity suite measures goes with it rather than surviving as an
  // empty box that would report a width focus is supposed to have reclaimed.
  if (!work.visible) return null;

  const panel = (
    <SessionPanel
      groups={view.groups}
      selectedId={view.selected?.id ?? null}
      onSelect={view.select}
      workspaceLabel={view.workspaceLabel}
      loading={view.loading}
      unavailable={view.unavailable}
      truncated={view.truncated}
      panel={work}
      // Absent where the width is not the operator's to choose, so the panel
      // never draws a toggle that could not act.
      onToggleCollapsed={work.toggleable ? onToggleCollapsed : undefined}
    />
  );

  // One shape at every width. Compact narrows this same column to the mockup's
  // 44px rail through `work.width`; it is not a different layout, so there is
  // no second branch here to disagree with the first.
  return (
    <div
      data-shell-work
      className="shell-panel h-full flex-none overflow-hidden"
      style={{ width: work.width || SHELL_SESSIONS_WIDTH }}
    >
      {panel}
    </div>
  );
}
