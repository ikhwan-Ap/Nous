import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';

export const TASK_EVIDENCE_MAX = 50;

interface Selection {
  id: string;
  selector: string;
  textContent: string | null;
  pageUrl: string | null;
  pageTitle: string | null;
  createdAt: string;
}

/**
 * Evidence recorded against one piece of work.
 * Read-only: the UI displays what was captured and never computes, asserts,
 * or promotes a digest. Scope is server-owned, so no slug is sent.
 */
export function TaskEvidence({ taskId, activeProject }: { taskId: string; activeProject: string | null }) {
  const query = useQuery({
    queryKey: ['task-evidence', activeProject, taskId],
    queryFn: () => fetchWithAuth<{ selections: Selection[]; count: number }>(`/api/browser-tasks/${taskId}/evidence?limit=${TASK_EVIDENCE_MAX}`),
    enabled: Boolean(activeProject),
  });

  if (query.isLoading) return <p className="mt-5 text-xs text-muted-foreground">Loading evidence…</p>;
  if (query.isError) return <p className="mt-5 text-xs text-muted-foreground">Evidence is unavailable right now.</p>;

  const selections = (query.data?.selections ?? []).slice(0, TASK_EVIDENCE_MAX);
  const count = Number.isFinite(query.data?.count) ? Math.max(0, query.data!.count) : selections.length;
  if (selections.length === 0 && count === 0) return <p className="mt-5 text-xs text-muted-foreground">Nothing captured for this work yet.</p>;

  return (
    <>
      {count > selections.length && (
        <p className="mt-5 text-xs text-muted-foreground">Showing the most recent {selections.length} of {count} captured items.</p>
      )}
      <ul className="mt-5 space-y-4">
        {selections.map((selection) => (
          <li key={selection.id} className="border-l border-border pl-3">
            <p className="text-xs font-medium text-foreground">
              {selection.pageTitle || selection.pageUrl || 'Captured selection'}
            </p>
            {selection.textContent && (
              <p className="mt-1 line-clamp-3 text-xs leading-5 text-muted-foreground">{selection.textContent}</p>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
