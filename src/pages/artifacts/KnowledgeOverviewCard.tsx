// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Read-only K3 Knowledge Overview card for `/evidence` (US-22).
 *
 * Reads `GET /api/knowledge/overview?projectSlug=...` (bounded, metadata-only,
 * project-locked) and surfaces K3 published counts alongside held candidates
 * awaiting human review. Exposes zero publication, ratification, or mutation
 * actions and renders no raw statements or secrets.
 */
import { useEffect, useRef, useState } from 'react';
import { describeApiFailure, fetchWithAuth, withProjectSlug } from '@/lib/api';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent } from '@/components/ui/card';
import {
  decodeKnowledgeOverview,
  type KnowledgeOverviewView,
} from './knowledge-overview-model';

type LoadState =
  | { status: 'loading' }
  | { status: 'loaded'; view: KnowledgeOverviewView }
  | { status: 'error'; message: string };

export function KnowledgeOverviewCard({
  activeProject,
  reloadSeq = 0,
}: {
  activeProject: string | null;
  reloadSeq?: number;
}) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setState({ status: 'loading' });
  }, [activeProject]);

  useEffect(() => {
    abortRef.current?.abort();
    if (!activeProject) {
      setState({
        status: 'loaded',
        view: decodeKnowledgeOverview({ state: 'unavailable', reason: 'invalid_project_slug' }),
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'loading' });

    void fetchWithAuth<unknown>(
      withProjectSlug('/api/knowledge/overview', activeProject),
      { signal: controller.signal },
    )
      .then((payload) => {
        if (controller.signal.aborted) return;
        setState({ status: 'loaded', view: decodeKnowledgeOverview(payload) });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: 'error', message: describeApiFailure(err) });
      });

    return () => controller.abort();
  }, [activeProject, reloadSeq]);

  return (
    <section aria-labelledby="k3-knowledge-overview-heading">
      <Card className="py-4" data-testid="k3-knowledge-overview-card">
        <CardContent className="space-y-3 px-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <MaterialSymbol
                  name="inventory_2"
                  size={16}
                  className="shrink-0 text-muted-foreground"
                />
                <h2
                  id="k3-knowledge-overview-heading"
                  className="text-[13px] font-medium text-foreground"
                >
                  K3 Knowledge Overview
                </h2>
                <SolidBadge variant="neutral">Read-only</SolidBadge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Published K3 records and candidates held for human review. Metadata only — no
                publication or approval action is exposed here.
              </p>
            </div>

            {state.status === 'loaded' && state.view.state === 'ready' && (
              <div className="flex flex-wrap items-center gap-2">
                <SolidBadge variant="success" className="gap-1">
                  <MaterialSymbol name="check_circle" size={12} />
                  {state.view.publishedCount} published
                </SolidBadge>
                <SolidBadge
                  variant={state.view.heldCount > 0 ? 'warning' : 'neutral'}
                  className="gap-1"
                >
                  <MaterialSymbol name="schedule" size={12} />
                  {state.view.heldCount} held
                </SolidBadge>
                {state.view.discussionRequiredCount > 0 && (
                  <SolidBadge variant="warning" className="gap-1">
                    {state.view.discussionRequiredCount} discussion required
                  </SolidBadge>
                )}
              </div>
            )}
          </div>

          {state.status === 'loading' ? (
            <LoadingSkeleton type="card" count={1} />
          ) : state.status === 'error' ? (
            <p className="text-xs text-muted-foreground">{state.message}</p>
          ) : state.view.state === 'unavailable' ? (
            <p className="text-xs text-muted-foreground">{state.view.message}</p>
          ) : (
            <div className="space-y-3">
              {state.view.publishedCount > 0 && (
                <p className="text-xs text-muted-foreground">
                  Published by tier:{' '}
                  <span className="font-mono text-foreground">
                    A {state.view.publishedByTier.A} · B {state.view.publishedByTier.B} · C{' '}
                    {state.view.publishedByTier.C}
                  </span>
                </p>
              )}

              {state.view.heldCandidates.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No K3 candidates are currently held for human review for this project.
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="overflow-x-auto rounded-md border border-border">
                    <table aria-label="Held K3 knowledge candidates" className="w-full text-xs">
                      <thead>
                        <tr className="border-b bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                          <th scope="col" className="p-2 text-left font-medium">Candidate</th>
                          <th scope="col" className="p-2 text-left font-medium">Tier</th>
                          <th scope="col" className="p-2 text-left font-medium">Hold reason</th>
                          <th scope="col" className="p-2 text-left font-medium">Kind</th>
                          <th scope="col" className="p-2 text-left font-medium">Recorded</th>
                        </tr>
                      </thead>
                      <tbody>
                        {state.view.heldCandidates.map((item) => (
                          <tr
                            key={`${item.knowledgeId}:${item.versionLabel}`}
                            className="border-b last:border-b-0"
                          >
                            <td className="p-2 font-mono text-foreground">
                              {item.shortId}{' '}
                              <span className="text-muted-foreground">{item.versionLabel}</span>
                            </td>
                            <td className="p-2">
                              <SolidBadge variant={item.tierVariant}>Tier {item.tier}</SolidBadge>
                            </td>
                            <td className="p-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <SolidBadge variant={item.holdReasonVariant}>
                                  {item.holdReasonLabel}
                                </SolidBadge>
                                {item.reviewReasonLabel && (
                                  <span className="text-[11px] text-muted-foreground">
                                    {item.reviewReasonLabel}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2 font-mono text-muted-foreground">
                              {item.knowledgeKind}
                            </td>
                            <td className="p-2 text-muted-foreground">{item.recordedLabel}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {state.view.truncated && (
                    <p className="text-[11px] text-muted-foreground">
                      Showing {state.view.heldCandidates.length} of {state.view.heldCount} held
                      candidates (bounded slice capped at {state.view.limit}).
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
