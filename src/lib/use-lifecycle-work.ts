/**
 * The one lifecycle work read the whole shell shares.
 *
 * The work column is shell chrome — the approved mockup keeps it beside every
 * section and removes it only under focus — while the Work canvas renders the
 * activity of whatever row is open. Those are two surfaces reading the SAME
 * work, so they must not each own a read: two owners means two selections, two
 * parse results, and a column that can disagree with the canvas beside it.
 *
 * So the read lives here and both callers ask for it. React Query's cache key
 * makes that one request, not one per caller, and the selected row lives in the
 * shell store rather than in a page that unmounts on every route change.
 *
 * Read-only: nothing here dispatches, mutates, or writes lifecycle state.
 */

import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { lifecycleWorkSelection } from '@/lib/inspector-selection';
import { describeWorkspaceRoot } from '@/lib/shell-design';
import {
  LIFECYCLE_WORK_MAX_ENTRIES,
  groupLifecycleWork,
  isHostChatter,
  readLifecycleWork,
  type LifecycleWorkEntry,
  type LifecycleWorkGroups,
} from '@/lib/work-canvas';

export interface LifecycleWorkView {
  /** Every entry the bounded read carried, minus harness chatter. */
  entries: LifecycleWorkEntry[];
  groups: LifecycleWorkGroups;
  /** The open row: the operator's choice, else the newest work. */
  selected: LifecycleWorkEntry | null;
  select: (entry: LifecycleWorkEntry) => void;
  loading: boolean;
  /** True when the read failed OR parsed as unusable. Never "no work". */
  unavailable: boolean;
  truncated: boolean;
  workspaceLabel: string;
}

/**
 * @param pathname Current route. The inspector selection contract is
 * route-scoped, so a row opened from a section that does not render Work
 * updates the column without planting a selection the shell would refuse to
 * display anyway.
 */
export function useLifecycleWork(pathname: string): LifecycleWorkView {
  const activeProject = useAuthStore((s) => s.activeProject);
  const projects = useAuthStore((s) => s.projects);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const selectedWorkId = useLayoutStore((s) => s.selectedWorkId);
  const setSelectedWorkId = useLayoutStore((s) => s.setSelectedWorkId);

  const workQuery = useQuery({
    queryKey: ['lifecycle-work', activeProject],
    queryFn: () => fetchWithAuth<unknown>(
      withProjectSlug(`/api/lifecycle/recent-work?limit=${LIFECYCLE_WORK_MAX_ENTRIES}`, activeProject),
    ),
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
  });

  // The read fails CLOSED: a malformed or unavailable body is never rendered
  // as "no work", because that is a claim this surface has no right to make.
  const read = workQuery.data === undefined ? null : readLifecycleWork(workQuery.data);
  // Display-only. The harness writing about its own tool calls is machinery,
  // not the operator's work: dropping it here keeps the list, the selection,
  // and the log showing the same thing, so opening a row can never land on an
  // entry the surface refuses to render. The projection keeps every event.
  const entries = (read?.state === 'ready' ? read.entries : []).filter((item) => !isHostChatter(item));
  const unavailable = workQuery.isError || (read !== null && read.state === 'unavailable');

  const groups = groupLifecycleWork(entries, new Date());
  const selected = entries.find((item) => item.id === selectedWorkId)
    ?? groups.now[0]
    ?? groups.earlier[0]
    ?? null;

  // Selecting a row is what fills the inspector, so the panel always shows
  // the work the operator just opened.
  const select = (entry: LifecycleWorkEntry) => {
    setSelectedWorkId(entry.id);
    if (pathname === '/') setSelection(lifecycleWorkSelection(entry, activeProject));
  };

  return {
    entries,
    groups,
    selected,
    select,
    loading: !activeProject || workQuery.isLoading,
    unavailable,
    truncated: read?.truncated ?? false,
    workspaceLabel: describeWorkspaceRoot({ activeProject, projects }).label,
  };
}
