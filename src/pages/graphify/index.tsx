// Graphify operator pane.
// Published Graphify structure is non-authoritative and read-only; this view is
// structure-only. Each feed carries its own runtime state so one failure cannot
// present another feed as healthy, and unknown values render as an em dash.

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { fetchWithAuth, describeApiFailure } from '@/lib/api';
import { graphifyNodeSelection } from '@/lib/inspector-selection';
import { switchProjectWithConfirm } from '@/lib/lifecycle';
import type { ProjectListResponse } from '@/types';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { GraphView } from './GraphView';
import {
  DASH,
  activateDisabled,
  buildGraphifyModel,
  rebuildDisabled,
  rebuildRequestMessage,
  type GraphifyStatusPayload,
  type GraphifyViewDto,
  type QueryState,
  type RebuildAccepted,
  type RuntimeState,
} from './graphify-model';

function toQueryState<T>(query: { data?: T; isLoading: boolean; error: unknown }): QueryState<T> {
  return {
    data: query.data,
    loading: query.isLoading,
    error: query.error ? describeApiFailure(query.error) : undefined,
  };
}

/**
 * Why both mutating controls are refused, in one place.
 *
 * It used to be two standing paragraphs — one beside the rebuild button, one
 * beside the project switcher — so a single unavailable registry explained
 * itself twice on the same screen. Held as one constant because two literals
 * saying the same thing are two sentences that can drift apart.
 */
const REGISTRY_UNAVAILABLE = 'Disabled while the registry is unavailable.';

const BADGE_VARIANT = {
  live: 'success',
  empty: 'warning',
  stale: 'warning',
  unavailable: 'error',
  error: 'error',
  loading: 'neutral',
} as const satisfies Record<RuntimeState, 'success' | 'warning' | 'error' | 'neutral'>;

function FeedBadge({ state }: { state: RuntimeState }) {
  return <StatusBadge status={state} variant={BADGE_VARIANT[state]} />;
}

export function GraphifyPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const setSelection = useLayoutStore((s) => s.setSelection);
  // Focus is layout only: it gives the graph the side columns' width. It
  // changes nothing about what the graph is allowed to claim.
  //
  // It comes from the shell rather than straight from the store, so the shell
  // stays the single owner of focus and every canvas gets the same resolved
  // state. Reading the store here made a second owner of the same flag.
  const { focus, onToggleFocus } = useOutletContext<{
    focus?: { active: boolean; toggleLabel: string };
    onToggleFocus?: () => void;
  }>() ?? {};
  const focusMode = Boolean(focus?.active);
  const toggleFocus = onToggleFocus;
  const queryClient = useQueryClient();

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => fetchWithAuth<ProjectListResponse>('/api/projects'),
  });

  // Both project-scoped feeds are keyed by slug, so a project switch discards
  // the previous project's data instead of showing it against the new one.
  const statusQuery = useQuery({
    queryKey: ['graphify-status', activeProject],
    queryFn: () =>
      fetchWithAuth<GraphifyStatusPayload>(
        `/api/graphify/status?projectSlug=${encodeURIComponent(activeProject ?? '')}`,
      ),
    enabled: Boolean(activeProject),
  });

  const viewQuery = useQuery({
    queryKey: ['graphify-view', activeProject],
    queryFn: () =>
      fetchWithAuth<GraphifyViewDto>(
        `/api/graphify/view?projectSlug=${encodeURIComponent(activeProject ?? '')}`,
      ),
    enabled: Boolean(activeProject),
  });

  const activate = useMutation({
    mutationFn: async (slug: string) => {
      const result = await switchProjectWithConfirm(slug, (url, body) =>
        fetchWithAuth<unknown>(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      if (!result.ok) throw new Error(result.error);
      return result.slug;
    },
    onSuccess: (slug) => {
      useAuthStore.getState().setActiveProject(slug);
      queryClient.invalidateQueries({ queryKey: ['graphify-status'] });
      queryClient.invalidateQueries({ queryKey: ['graphify-view'] });
    },
  });

  // Requesting a rebuild is an ASK, not a build. The endpoint records one
  // durable request and answers 202; the schedule and publication lanes remain
  // the only things that prepare and publish a graph. So this mutation reports
  // that the request was accepted and stops there — success here is never
  // evidence that the graph changed, and the queries below are deliberately NOT
  // invalidated on success, because nothing has been republished yet.
  //
  // The body carries the active project slug and nothing else: no path, no
  // root, no ignore flags. The server resolves the source tree from its own
  // registry, so the surface cannot select which tree gets indexed.
  const requestRebuild = useMutation<RebuildAccepted, unknown, string>({
    mutationFn: (slug: string) =>
      fetchWithAuth<RebuildAccepted>('/api/projects/build-graphify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectSlug: slug }),
      }),
  });

  const model = buildGraphifyModel({
    activeProject,
    projects: toQueryState(projectsQuery),
    status: toQueryState(statusQuery),
    view: toQueryState(viewQuery),
  });

  const view =
    model.view.state === 'live' || model.view.state === 'stale' ? viewQuery.data : undefined;

  const rebuildMessage = rebuildRequestMessage({
    pending: requestRebuild.isPending,
    error: requestRebuild.error ? describeApiFailure(requestRebuild.error) : undefined,
    accepted: requestRebuild.data ?? null,
  });
  const rebuildBlocked = rebuildDisabled(model, activeProject, requestRebuild.isPending);

  return (
    <div className="space-y-6">
      {/* The shell's stage header names this section, so repeating it here
          printed the identity twice on one screen. What is NOT routine prose
          is the authority boundary: Graphify is a non-authoritative structural
          index (AGENTS.md rule 9), and a reader who takes these hints for
          proof is misreading the surface. That sentence stays, as the
          section's own standing caveat rather than a second title. */}
      <p className="text-[13px] text-muted-foreground">
        Structure hints only, bound to the last published index. Never proof — the repo itself
        remains the authority.
      </p>

      {/* One status line, not a card grid: these are readings of a single index,
          and each keeps its own badge so one stale feed cannot borrow another's
          freshness. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
        {model.kpis.map((item) => (
          <span key={item.label} className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{item.label}</span>
            <span className="font-medium text-foreground" title={item.value}>{item.value}</span>
            <FeedBadge state={item.state} />
          </span>
        ))}
      </div>

      <section aria-labelledby="graphify-graph-heading">
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle id="graphify-graph-heading">Structure graph</CardTitle>
            <span className="flex items-center gap-2">
              <FeedBadge state={model.view.state} />
              <Button
                size="sm"
                variant="outline"
                onClick={toggleFocus}
                aria-pressed={focusMode}
                className="gap-1.5"
              >
                {focusMode
                  ? <Minimize2 aria-hidden="true" className="h-3.5 w-3.5" />
                  : <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />}
                {focusMode ? 'Exit focus' : 'Focus'}
              </Button>
            </span>
          </CardHeader>
          <CardContent className="space-y-3">
            {view ? (
              // Each tap replaces the previous node. The selection binds the
              // AUTHORITATIVE active project, not the payload's own slug: the
              // shell matches the item against live identity, and a served
              // slug is data, not proof of which project is on screen.
              <GraphView
                view={view}
                projectSlug={view.projectSlug}
                expanded={focusMode}
                onSelectNode={(node) => setSelection(graphifyNodeSelection(node, activeProject))}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{model.view.detail}</p>
            )}
            {model.view.truncatedNote && (
              <p className="text-sm text-amber-600 dark:text-amber-500">{model.view.truncatedNote}</p>
            )}
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              {model.view.provenance.map((entry) => (
                <div key={entry.label} className="flex gap-1.5">
                  <dt className="font-medium">{entry.label}:</dt>
                  <dd className="truncate font-mono">{entry.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="graphify-status-heading">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
              <CardTitle id="graphify-status-heading">Status — {activeProject ?? DASH}</CardTitle>
              <FeedBadge state={model.status.state} />
            </CardHeader>
            <CardContent>
              <p className="mb-3 text-sm text-muted-foreground">{model.status.detail}</p>
              <Table>
                <TableBody>
                  {model.status.rows.map((row) => (
                    <TableRow key={row.label}>
                      <TableCell className="w-1/2 font-medium">{row.label}</TableCell>
                      <TableCell className="truncate font-mono text-sm">{row.value}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {/* An ask, worded as one. The lane that publishes runs on its own
                  schedule, so this reports acceptance and never completion. */}
              <div className="mt-4 space-y-2 border-t pt-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-muted-foreground">
                    Ask the publication lane to rebuild this project&apos;s index.
                  </span>
                  {/* The refusal travels with the control it refuses. It used
                      to be a standing paragraph here AND an identical one
                      beside the project switcher, so one unavailable registry
                      was explained twice on the same screen. The feed's own
                      unavailable line already states the cause once. */}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={rebuildBlocked}
                    title={model.mutationsEnabled ? undefined : REGISTRY_UNAVAILABLE}
                    onClick={() => activeProject && requestRebuild.mutate(activeProject)}
                  >
                    {requestRebuild.isPending ? 'Requesting…' : 'Request rebuild'}
                  </Button>
                </div>
                {rebuildMessage && (
                  <p
                    role="status"
                    className={
                      rebuildMessage.tone === 'error'
                        ? 'text-sm text-red-600 dark:text-red-500'
                        : 'text-sm text-muted-foreground'
                    }
                  >
                    {rebuildMessage.text}
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="graphify-projects-heading">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
              <CardTitle id="graphify-projects-heading">Projects</CardTitle>
              <FeedBadge state={model.projects.state} />
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">{model.projects.detail}</p>
              <ul className="space-y-2">
                {model.projects.slugs.map((slug) => (
                  <li key={slug} className="flex items-center justify-between gap-3">
                    <span className="truncate text-sm">
                      {slug}
                      {slug === activeProject && (
                        <span className="ml-2 text-xs text-muted-foreground">(active)</span>
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={activateDisabled(model, slug, activeProject, activate.isPending)}
                      // Same rule as the rebuild control: the refusal belongs
                      // to the control, not to a second standing paragraph.
                      title={model.mutationsEnabled ? undefined : REGISTRY_UNAVAILABLE}
                      aria-label={`Activate project ${slug}`}
                      onClick={() => activate.mutate(slug)}
                    >
                      Activate
                    </Button>
                  </li>
                ))}
              </ul>
              {activate.error && (
                <p role="alert" className="text-sm text-destructive">
                  {describeApiFailure(activate.error)}
                </p>
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
