/**
 * The lifecycle work read for the Work surface.
 *
 * Read-only: nothing here dispatches, mutates, or writes lifecycle state.
 */

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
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

export function useLifecycleWork(): LifecycleWorkView {
  const activeProject = useAuthStore((s) => s.activeProject);
  const projects = useAuthStore((s) => s.projects);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);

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
  // not the operator's work. The projection keeps every event.
  const entries = (read?.state === 'ready' ? read.entries : []).filter((item) => !isHostChatter(item));
  const unavailable = workQuery.isError || (read !== null && read.state === 'unavailable');

  const groups = groupLifecycleWork(entries, new Date());
  const selected = entries.find((item) => item.id === selectedWorkId)
    ?? groups.now[0]
    ?? groups.earlier[0]
    ?? null;

  const select = (entry: LifecycleWorkEntry) => {
    setSelectedWorkId(entry.id);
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
