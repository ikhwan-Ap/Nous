/**
 * Acceptance criteria from the canonical lifecycle projection.
 *
 * The rest of this page projects smoke files: diagnostics and a hand-edited
 * operator checklist. This section is the lifecycle read model — and it is
 * deliberately the only section allowed to call itself canonical.
 *
 * Its ceiling is `candidate`: evidence was recorded, not verified. Nothing here
 * may render as passed, accepted or achieved, and the copy comes from
 * `describeCriterion` so that rule lives in one tested place rather than in
 * this markup.
 */

import {
  describeCriterion,
  summariseCriteria,
  type WorkspaceProjectionRead,
} from '@/lib/workspace-projection';

export function CanonicalAcceptance({ read }: { read: WorkspaceProjectionRead | null }) {
  if (!read) return null;

  if (read.state === 'unavailable') {
    return (
      <section aria-label="Canonical acceptance" className="space-y-2">
        <h2 className="text-sm font-semibold text-foreground">Canonical acceptance</h2>
        {/* An unavailable read is stated as unavailable. Falling back to the
            smoke checklist here would quietly present diagnostics as the
            lifecycle model. */}
        <p className="text-xs text-muted-foreground">
          The lifecycle projection could not be read, so what is accepted is unknown
          {read.unavailableReason ? ` (${read.unavailableReason})` : ''}.
        </p>
      </section>
    );
  }

  const summary = summariseCriteria(read.criteria);

  return (
    <section aria-label="Canonical acceptance" className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-semibold text-foreground">Canonical acceptance</h2>
        {/* Counts, not a verdict: candidates are counted as candidates. */}
        <span className="text-xs text-muted-foreground">
          {summary.total === 0
            ? 'no criteria projected'
            : `${summary.candidate} with evidence · ${summary.open} open · ${summary.operatorRequired} need you`}
        </span>
      </div>

      {summary.total === 0 ? (
        <p className="text-xs text-muted-foreground">
          The projection carried no acceptance criteria for this project.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {read.criteria.map((criterion) => {
            const described = describeCriterion(criterion);
            return (
              <li
                key={`${criterion.planId}:${criterion.acceptanceId}:${criterion.requirementId}`}
                className="flex min-w-0 items-baseline gap-3 px-3 py-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[11.5px] text-foreground">
                    {criterion.requirementId}
                  </span>
                  {described.reason && (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {described.reason}
                    </span>
                  )}
                </span>
                {/* Pointer COUNT only. Their existence is not verification, so
                    the number never becomes a tick. */}
                {described.evidenceCount > 0 && (
                  <span className="flex-none text-[11px] text-muted-foreground">
                    {described.evidenceCount} pointer{described.evidenceCount === 1 ? '' : 's'}
                  </span>
                )}
                <span className="flex-none text-[11px] text-muted-foreground">{described.owner}</span>
                <span className="flex-none text-[11px] text-muted-foreground">{described.line}</span>
              </li>
            );
          })}
        </ul>
      )}

      {read.truncated && (
        <p className="text-xs text-muted-foreground">
          Showing the first {read.criteria.length} criteria; more exist.
        </p>
      )}
    </section>
  );
}
