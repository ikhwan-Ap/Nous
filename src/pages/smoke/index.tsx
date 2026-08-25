// Smoke Page - Smoke test dashboard with runtime probe, checklist, judge

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeRoute } from '@/types';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { SmokeRuntimeProbe } from './SmokeRuntimeProbe';
import { SmokeChecklist } from './SmokeChecklist';
import { SmokeJudgeVerdict } from './SmokeJudgeVerdict';
import { SmokeAcceptanceGates } from './SmokeAcceptanceGates';
import { manualReleaseChecks } from './smoke-gates';

export function SmokePage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const smokeQuery = useQuery({
    queryKey: ['smoke-summary', activeProject],
    queryFn: () => fetchWithAuth<SmokeSummaryResponse>(withProjectSlug('/api/smoke/summary')),
    enabled: !!activeProject,
  });

  const checklistV2Query = useQuery({
    queryKey: ['smoke-checklist-v2', activeProject],
    queryFn: () => fetchWithAuth<SmokeChecklistV2>(withProjectSlug('/api/smoke/checklist/v2')),
    enabled: !!activeProject,
  });

  const data = smokeQuery.data;
  const runtimeProbe = data?.runtimeProbe;
  const judge = data?.judge;
  const checklist = checklistV2Query.data;

  const routeEntries = runtimeProbe?.data?.routes
    ? (Object.entries(runtimeProbe.data.routes) as [string, SmokeRoute][])
    : [];

  const passedCount = routeEntries.filter(
    ([, r]) =>
      r.routeContentReady &&
      (!r.apiErrors || r.apiErrors.length === 0) &&
      (!r.pageErrors || r.pageErrors.length === 0) &&
      !r.pickerStuck
  ).length;

  const judgeVerdict = judge?.exists
    ? judge.data?.verdict || judge.data?.judge?.verdict || 'unknown'
    : null;

  const totalItems = checklist?.totalItems ?? 0;
  const checkedItems = checklist?.checkedItems ?? 0;
  const manual = manualReleaseChecks(checklist);
  const loading = smokeQuery.isLoading || checklistV2Query.isLoading;

  return (
    <div className="space-y-6">
      {/* The heading renders in every state — loading, failed, and empty — so
          the route always carries an accessible name. */}
      <div>
        <h1 className="text-base font-medium text-foreground">Acceptance</h1>
        {/* Progress reads as a sentence; a missing verdict says so rather than
            rendering "N/A". */}
        <p className="mt-1 text-[13px] text-muted-foreground">
          {loading ? (
            'Loading the live acceptance projection…'
          ) : (
            <>
              {/* These count probe ROUTES, not acceptance gates — the gate
                  tally lives on the Acceptance gates card. Saying which is
                  which stops the two numbers from reading as contradictions. */}
              {routeEntries.length > 0
                ? `${passedCount} of ${routeEntries.length} probed routes ready`
                : 'no probed routes'}{' '}
              · manual release checks {checkedItems} of {totalItems} ·{' '}
              {checklist?.sections?.length ?? 0} sections
              {judgeVerdict ? ` · recorded verdict ${judgeVerdict}` : ' · no verdict yet'}
            </>
          )}
        </p>
      </div>

      {loading ? (
        <LoadingSkeleton type="card" count={3} />
      ) : smokeQuery.error ? (
        <ErrorAlert title="Acceptance unavailable" message={describeApiFailure(smokeQuery.error)} />
      ) : (
        <>
          <SmokeAcceptanceGates summary={data} checklist={checklist} />

          {/* Runtime Probe Routes */}
          {routeEntries.length > 0 && (
            <SmokeRuntimeProbe routeEntries={routeEntries} runtimeProbe={runtimeProbe} />
          )}

          {/* Manual release checks. This is a mutable Markdown file an operator
              edits by hand — it records what a human checked, and is not a
              canonical lifecycle projection or an acceptance verdict. */}
          <section aria-label={manual.title} className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-sm font-semibold text-foreground">{manual.title}</h2>
              <span className="text-xs text-muted-foreground">
                {manual.available ? `${manual.checked} of ${manual.total} checked` : 'Unavailable'}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{manual.note}</p>
            {manual.available ? (
              <SmokeChecklist
                checklist={checklist}
                totalItems={totalItems}
                checkedItems={checkedItems}
              />
            ) : (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
                No release checklist file is recorded for this project.
              </p>
            )}
          </section>

          {/* Judge Verdict */}
          <SmokeJudgeVerdict judge={judge} judgeVerdict={judgeVerdict} />

          {/* Source file info */}
          {checklist?.path && (
            <div className="text-xs text-muted-foreground font-mono text-right">
              Source: {checklist.path}
              {checklist.mtime && (
                <span className="ml-2">
                  Last modified: {new Date(checklist.mtime).toLocaleString()}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
