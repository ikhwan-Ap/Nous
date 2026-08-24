// Smoke Page - Smoke test dashboard with runtime probe, checklist, judge

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { SmokeSummaryResponse, SmokeChecklistV2, SmokeRoute } from '@/types';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { SmokeRuntimeProbe } from './SmokeRuntimeProbe';
import { SmokeChecklist } from './SmokeChecklist';
import { SmokeJudgeVerdict } from './SmokeJudgeVerdict';
import { SmokeAcceptanceGates } from './SmokeAcceptanceGates';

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
  const failedCount = routeEntries.length - passedCount;

  const judgeVerdict = judge?.exists
    ? judge.data?.verdict || judge.data?.judge?.verdict || 'unknown'
    : null;

  const totalItems = checklist?.totalItems ?? 0;
  const checkedItems = checklist?.checkedItems ?? 0;

  if (smokeQuery.isLoading || checklistV2Query.isLoading) {
    return <LoadingSkeleton type="card" count={3} />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-base font-medium text-foreground">Release checks</h1>
        {/* Progress reads as a sentence; a missing verdict says so rather than
            rendering "N/A". */}
        <p className="mt-1 text-[13px] text-muted-foreground">
          {passedCount} passed · {failedCount} failed · checklist {checkedItems} of {totalItems} ·{' '}
          {checklist?.sections?.length ?? 0} sections
          {judgeVerdict ? ` · verdict ${judgeVerdict}` : ' · no verdict yet'}
        </p>
      </div>

      {smokeQuery.error ? (
        <ErrorAlert message={smokeQuery.error.message} />
      ) : (
        <>
          <SmokeAcceptanceGates summary={data} checklist={checklist} />

          {/* Runtime Probe Routes */}
          {routeEntries.length > 0 && (
            <SmokeRuntimeProbe routeEntries={routeEntries} runtimeProbe={runtimeProbe} />
          )}

          {/* Checklist */}
          {checklistV2Query.isLoading ? (
            <LoadingSkeleton type="card" count={2} />
          ) : (
            <SmokeChecklist
              checklist={checklist}
              totalItems={totalItems}
              checkedItems={checkedItems}
            />
          )}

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
