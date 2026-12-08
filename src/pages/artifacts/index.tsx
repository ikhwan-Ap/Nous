// Evidence Page — contract-first artifact registry (read-only)
//
// Reads the LIVE artifact API surface:
//   GET /api/artifacts?projectSlug=…&type=…&state=…&limit=…
//   GET /api/artifacts/:id            (server-scoped to the active project)
//
// Layout: a dense ledger where each row discloses its own detail INLINE, so an
// operator auditing evidence never loses the surrounding rows to an overlay.
//
// The detail mapper (architecture/src/lib/persistence/artifact-query.ts)
// returns url:null and promotedAt:null (no such columns) and, when the artifact
// is content-backed, exposes digestAlgorithm/digestAlgorithmVersion from the
// artifact_content_identity join. The version-lineage edge is NOT selected by
// the detail SQL, so lineage is never invented here. All presentation rules
// live in ./evidence-model, where they are unit-tested.

import { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { artifactSelection } from '@/lib/inspector-selection';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import type { ArtifactListItem, ArtifactDetail } from '@/types';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { KnowledgeOverviewCard } from './KnowledgeOverviewCard';
import {
  DASH,
  EVIDENCE_VIEWS,
  LIST_LIMIT,
  UNAVAILABLE_CAPABILITIES,
  detailFacts,
  evidenceChecklist,
  evidenceMap,
  formatBytes,
  formatDate,
  historyEntries,
  lineageNote,
  retentionInfo,
  shortDigest,
  shortId,
  stateIcon,
  stateVariant,
  summarise,
  viewDescription,
  type EvidenceViewKey,
  type RetentionTone,
} from './evidence-model';

// Local detail shape: the frontend ArtifactDetail type predates the
// content-identity join. These fields arrive from the live detail endpoint but
// are read defensively (never invented). contentId is not rendered so it stays
// out of the local extension to keep the surface minimal.
type ArtifactDetailWithContent = ArtifactDetail & {
  digestAlgorithm?: string | null;
  digestAlgorithmVersion?: string | null;
};

// Sentinel for "no filter" — Radix treats "" as a placeholder value, so the
// All-option must use a distinct non-empty sentinel (see alerts/index.tsx).
const ALL = 'all';

// Only values the backend actually writes are offered. A filter that can never
// match reads as "no evidence exists" when it really means "never written".
const typeOptions = [ALL, 'canonical_pointer', 'patch_backup'];
const stateOptions = [ALL, 'generated', 'promoted', 'superseded', 'archived', 'expired'];

const RETENTION_TONE: Record<RetentionTone, string> = {
  danger: 'text-red-600 dark:text-red-400 font-medium',
  warning: 'text-amber-600 dark:text-amber-400 font-medium',
  neutral: 'text-muted-foreground',
  none: 'text-muted-foreground',
};

type QueryStatus = 'idle' | 'loading' | 'succeeded' | 'failed';

/** One label/value pair in the expanded detail grid. */
function Fact({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={`mt-0.5 text-[13px] text-foreground ${mono ? 'font-mono break-all' : ''}`}>{value}</dd>
    </div>
  );
}

export function ArtifactsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const [artifacts, setArtifacts] = useState<ArtifactListItem[]>([]);
  const [detail, setDetail] = useState<ArtifactDetailWithContent | null>(null);
  const [queryStatus, setQueryStatus] = useState<QueryStatus>('idle');
  const [detailLoading, setDetailLoading] = useState(false);
  // Dismissible presentation of the list error. The authoritative queryStatus
  // is separate so dismissing the banner cannot collapse a failed-but-empty
  // response into a legitimate "No evidence found".
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [filterType, setFilterType] = useState(ALL);
  const [filterState, setFilterState] = useState(ALL);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  // Which projection of the SAME fetched rows is on screen. Switching a view
  // never refetches: all three must agree about what evidence exists.
  const [view, setView] = useState<EvidenceViewKey>('ledger');
  // Generation counter: bumped on project change AND on every openDetail call.
  // An in-flight fetch whose generation no longer matches is dropped, so a slow
  // prior response (different project OR a superseded detail selection) cannot
  // overwrite newer state.
  const detailGenRef = useRef(0);
  // AbortController for the list fetch: a slow response from a prior
  // project/filter must not overwrite the current view after a switch.
  const listAbortRef = useRef<AbortController | null>(null);
  // Stable prefix so each row's disclosure button can point at its own region.
  const panelPrefix = useId();

  const loadArtifacts = useCallback(async () => {
    // Abort any in-flight list request before issuing a new one.
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setQueryStatus('loading');
    setError('');
    try {
      const params = new URLSearchParams();
      if (filterType !== ALL) params.set('type', filterType);
      if (filterState !== ALL) params.set('state', filterState);
      const qs = params.toString() ? `&${params}` : '';
      const data = await fetchWithAuth<{ artifacts: ArtifactListItem[]; count: number }>(
        withProjectSlug(`/api/artifacts?limit=${LIST_LIMIT}${qs}`, activeProject),
        { signal: controller.signal },
      );
      // A response from an aborted request (project/filter changed) is dropped.
      if (controller.signal.aborted) return;
      setArtifacts(data.artifacts || []);
      setQueryStatus('succeeded');
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      // Never surface a raw failure message: it can carry backend paths/secrets.
      setError(describeApiFailure(err));
      setQueryStatus('failed');
      // Preserve prior valid artifacts on a transient error; do not clear.
    } finally {
      if (!controller.signal.aborted) setQueryStatus((s) => (s === 'loading' ? 'idle' : s));
    }
  }, [activeProject, filterType, filterState]);

  useEffect(() => {
    loadArtifacts();
    return () => listAbortRef.current?.abort();
  }, [loadArtifacts]);

  // Reset list, detail, and selection on project change. The list must be
  // cleared too, not just the detail: the catch above deliberately preserves
  // prior rows through a transient failure, so leaving them in place across a
  // switch would render project A's artifacts under project B whenever B's
  // fetch fails. Rows and their query verdict are dropped together, so an empty
  // list can never inherit the previous project's status. Bumping the
  // generation invalidates any in-flight detail fetch from the old project.
  useEffect(() => {
    setArtifacts([]);
    setQueryStatus('loading');
    setDetail(null);
    setDetailError('');
    setSelectedId(null);
    detailGenRef.current += 1;
  }, [activeProject]);

  // Activation takes the whole row, not just its id: the inspector can then
  // show the fields the list already has while the detail request is still in
  // flight, and the richer detail replaces that selection when it lands.
  const openDetail = useCallback(async (artifact: ArtifactListItem) => {
    const id = artifact.id;
    // Bump the generation on EVERY open so rapid A→B opens each get a unique
    // generation; a slower A response is dropped so it cannot overwrite B.
    detailGenRef.current += 1;
    const gen = detailGenRef.current;
    setDetailLoading(true);
    setDetailError('');
    setDetail(null);
    setSelectedId(id);
    setSelection(artifactSelection(artifact, activeProject));
    try {
      const d = await fetchWithAuth<ArtifactDetailWithContent>(
        `/api/artifacts/${encodeURIComponent(id)}`,
      );
      // Drop a response that arrived after a newer open or a project change.
      if (detailGenRef.current !== gen) return;
      setDetail(d);
      // Same guard as the panel: a superseded response must not replace the
      // newer item's selection either.
      setSelection(artifactSelection(d, activeProject));
    } catch (err: unknown) {
      if (detailGenRef.current !== gen) return;
      // A detail failure is a LOCAL row failure; it must not erase or pollute
      // the list, which still holds its own valid data. The list-derived
      // selection stays: those rows came from the list and are still true.
      setDetailError(describeApiFailure(err));
    } finally {
      // A stale request must not clear the loading state of a newer request.
      if (detailGenRef.current === gen) setDetailLoading(false);
    }
  }, [activeProject, setSelection]);

  const collapseDetail = useCallback(() => {
    detailGenRef.current += 1;
    setDetail(null);
    setDetailError('');
    setDetailLoading(false);
    setSelectedId(null);
    setSelection(null);
  }, [setSelection]);

  const toggleRow = useCallback((artifact: ArtifactListItem) => {
    if (selectedId === artifact.id) collapseDetail();
    else openDetail(artifact);
  }, [selectedId, collapseDetail, openDetail]);

  // The Map and Checklist are re-presentations of `artifacts` — the one slice
  // already fetched above. Neither issues a request of its own.
  const map = useMemo(() => evidenceMap(artifacts), [artifacts]);
  const checklist = useMemo(() => evidenceChecklist(artifacts), [artifacts]);

  const loading = queryStatus === 'loading';
  const failed = queryStatus === 'failed';
  const summary = summarise(artifacts);
  const COLUMNS = 8;

  return (
    <div className="space-y-5">
      {/* Header. Counts describe the BOUNDED slice, never a registry total. */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        {/* The shell's stage header names this section and its project, so the
            heading and the project crumb were both being printed twice. What
            remains is the one fact the header cannot carry: this registry is
            READ-ONLY, which is why no row offers an action. */}
        <p className="min-w-0 text-[13px] text-muted-foreground">
          Immutable artifact registry. Read-only — no lifecycle action is exposed by this endpoint.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {summary.states.map((s) => (
            <SolidBadge key={s.state} variant={s.variant} className="gap-1">
              <MaterialSymbol name={s.icon} size={12} />
              {s.count} {s.state}
            </SolidBadge>
          ))}
          {summary.expiringSoon > 0 && (
            <SolidBadge variant="warning" className="gap-1">
              <MaterialSymbol name="schedule" size={12} />
              {summary.expiringSoon} expiring soon
            </SolidBadge>
          )}
        </div>
      </header>

      {/* No banner here. A failed list read used to be announced twice at once:
          this banner, plus the in-place state where the rows would have been.
          One unreachable registry read as two failures. The in-place state is
          the one kept — it sits where the missing data is, and it carries the
          bounded reason, so nothing actionable was dropped with the banner. */}

      {/* Filters */}
      <Card className="py-4">
        <CardContent className="px-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-[180px]">
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="evidence-type">
                Type
              </label>
              <Select value={filterType} onValueChange={(v) => setFilterType(v)}>
                <SelectTrigger id="evidence-type">
                  <SelectValue placeholder="All types" />
                </SelectTrigger>
                <SelectContent>
                  {typeOptions.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t === ALL ? 'All types' : t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-[180px]">
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="evidence-state">
                State
              </label>
              <Select value={filterState} onValueChange={(v) => setFilterState(v)}>
                <SelectTrigger id="evidence-state">
                  <SelectValue placeholder="All states" />
                </SelectTrigger>
                <SelectContent>
                  {stateOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s === ALL ? 'All states' : s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setReloadSeq((n) => n + 1);
                void loadArtifacts();
              }}
            >
              Reload
            </Button>
            <p className="ml-auto max-w-[26rem] text-[11px] leading-relaxed text-muted-foreground">
              Showing the first {LIST_LIMIT} records — a bounded slice, not a registry total. This
              endpoint exposes no pagination.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* View switch: three projections of the one fetched slice. */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Plain toggle buttons, not tabs — see the note in alerts/index.tsx:
            a partial tab pattern (no tabpanel, no roving focus) is worse for
            assistive tech than an honest pressed button group. */}
        <div
          role="group"
          aria-label="Evidence view"
          className="inline-flex rounded-md border border-border p-0.5"
        >
          {EVIDENCE_VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => setView(v.key)}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                view === v.key ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <MaterialSymbol name={v.icon} size={14} />
              {v.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{viewDescription(view, summary)}</p>
      </div>

      {loading ? (
        <LoadingSkeleton type="card" count={3} />
      ) : view === 'map' ? (
        /* Map: the same rows grouped by recorded lifecycle state. No edge is
           drawn — the lineage relation never leaves the server. */
        <Card className="py-0" role="region" aria-label="Evidence map">
          <CardContent className="px-4 py-5">
            {map.nodes.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {failed
                  ? 'The registry could not be read, so no state grouping can be shown.'
                  : 'No artifact matches the current filters for this project.'}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {map.nodes.map((node) => (
                  <li key={node.state} className="flex items-center gap-3">
                    <span className="flex w-40 shrink-0 items-center gap-1.5 text-xs text-foreground">
                      <MaterialSymbol
                        name={node.icon}
                        size={14}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{node.state}</span>
                    </span>
                    <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-primary/70"
                        style={{ width: `${map.total > 0 ? (node.count / map.total) * 100 : 0}%` }}
                      />
                    </span>
                    <SolidBadge variant={node.variant}>{node.count}</SolidBadge>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
              {map.note}
            </p>
          </CardContent>
        </Card>
      ) : view === 'checklist' ? (
        /* Checklist: which contract fields each returned artifact records.
           A missing field is "not recorded" — never a failed criterion. */
        <Card className="overflow-hidden py-0" role="region" aria-label="Evidence checklist">
          {checklist.length === 0 ? (
            <CardContent className="px-4 py-10 text-center">
              <p className="text-sm text-muted-foreground">
                {failed
                  ? 'The registry could not be read, so no field report can be shown.'
                  : 'No artifact matches the current filters for this project.'}
              </p>
            </CardContent>
          ) : (
            <ul className="divide-y divide-border">
              {checklist.map((entry) => (
                <li key={entry.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <MaterialSymbol
                      name={entry.icon}
                      size={15}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="font-mono text-xs text-foreground">{shortId(entry.id, 20)}</span>
                    <SolidBadge variant={entry.variant}>{entry.state}</SolidBadge>
                  </div>
                  <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
                    {entry.checks.map((check) => (
                      <li key={check.label} className="flex items-center gap-1.5 text-xs">
                        <MaterialSymbol
                          name={check.recorded ? 'check_circle' : 'cancel'}
                          size={13}
                          className={
                            check.recorded ? 'text-emerald-600' : 'text-muted-foreground/50'
                          }
                        />
                        <span className="text-muted-foreground">{check.label}</span>
                        <span
                          className={
                            check.recorded ? 'text-foreground' : 'text-muted-foreground/70 italic'
                          }
                        >
                          {check.recorded ? check.value : 'not recorded'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : (
      /* Ledger */
      <Card className="overflow-hidden py-0">
        <div className="overflow-x-auto">
          <table aria-label="Evidence ledger" className="w-full text-sm">
            <caption className="sr-only">
              Artifact registry for the active project. Each row expands in place to show its
              recorded detail and lifecycle history.
            </caption>
            <thead>
              <tr className="border-b bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="w-8 p-0" />
                <th scope="col" className="p-2 pl-1 text-left font-medium">ID</th>
                <th scope="col" className="p-2 text-left font-medium">Type</th>
                <th scope="col" className="p-2 text-left font-medium">State</th>
                <th scope="col" className="p-2 text-left font-medium">Digest</th>
                <th scope="col" className="p-2 text-right font-medium">Size</th>
                <th scope="col" className="p-2 text-left font-medium">Retention</th>
                <th scope="col" className="p-2 text-left font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {artifacts.length === 0 ? (
                <tr>
                  <td colSpan={COLUMNS} className="p-10 text-center">
                    <MaterialSymbol
                      name={failed ? 'cancel' : 'inventory_2'}
                      size={28}
                      className="mx-auto mb-2 text-muted-foreground/50"
                    />
                    <p className="text-sm font-medium text-foreground">
                      {failed ? 'Evidence unavailable' : 'No evidence recorded'}
                    </p>
                    <p className="mt-1 text-[13px] text-muted-foreground">
                      {failed
                        // The bounded reason travels with the state it explains
                        // rather than in a separate banner. `error` is already
                        // funnelled through describeApiFailure, so no raw
                        // backend message, path or stack can reach the screen.
                        ? `${error || 'The registry could not be read.'} This list is not a verdict on what exists.`
                        : 'No artifact matches the current filters for this project.'}
                    </p>
                  </td>
                </tr>
              ) : (
                artifacts.map((art) => {
                  const isOpen = selectedId === art.id;
                  const retention = retentionInfo(art.retentionUntil);
                  const note = lineageNote(art.lifecycleState);
                  const panelId = `${panelPrefix}-${art.id}`;
                  return [
                    <tr
                      key={art.id}
                      className={`border-b transition-colors ${isOpen ? 'bg-muted/60' : 'hover:bg-muted/30'}`}
                    >
                      <td className="p-0 pl-1 align-middle">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0 text-muted-foreground"
                          aria-expanded={isOpen}
                          aria-controls={panelId}
                          aria-label={`${isOpen ? 'Hide' : 'View'} details for artifact ${art.id}`}
                          onClick={() => toggleRow(art)}
                        >
                          <span
                            aria-hidden="true"
                            className={`inline-block transition-transform ${isOpen ? 'rotate-90' : ''}`}
                          >
                            ›
                          </span>
                        </Button>
                      </td>
                      <td className="p-2 pl-1 font-mono text-xs text-foreground">{shortId(art.id)}</td>
                      <td className="p-2 text-xs text-muted-foreground">{art.artifactType || DASH}</td>
                      <td className="p-2">
                        <SolidBadge variant={stateVariant(art.lifecycleState)} className="gap-1">
                          <MaterialSymbol name={stateIcon(art.lifecycleState)} size={12} />
                          {art.lifecycleState}
                        </SolidBadge>
                        {note && <span className="ml-2 text-[11px] text-muted-foreground">{note}</span>}
                      </td>
                      <td className="p-2 font-mono text-xs text-muted-foreground">
                        {shortDigest(art.digest)}
                      </td>
                      <td className="p-2 text-right text-xs tabular-nums text-muted-foreground">
                        {formatBytes(art.sizeBytes)}
                      </td>
                      <td className={`p-2 text-xs ${RETENTION_TONE[retention.tone]}`}>
                        {retention.label}
                      </td>
                      <td className="p-2 text-xs text-muted-foreground">{formatDate(art.createdAt)}</td>
                    </tr>,
                    isOpen && (
                      // The detail is a row INSIDE the table, spanning every
                      // column, so opening it never covers the ledger.
                      <tr key={`${art.id}-detail`} className="border-b bg-muted/20">
                        <td colSpan={COLUMNS} className="p-0">
                          <div id={panelId} className="border-l-2 border-primary/60 px-4 py-4">
                            {detailLoading ? (
                              <LoadingSkeleton type="card" count={1} />
                            ) : detailError ? (
                              <ErrorAlert
                                title="Detail unavailable"
                                message={detailError}
                              />
                            ) : detail && detail.id === art.id ? (
                              <DetailBody detail={detail} />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ),
                  ];
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
      )}

      {/* K3 read-only knowledge overview (published count + held candidates). */}
      <KnowledgeOverviewCard activeProject={activeProject} reloadSeq={reloadSeq} />

      {/* Capabilities an evidence surface is expected to offer, and the exact
          contract reason each is absent. Declared rather than omitted so an
          operator can tell "not built" from "hidden behind a filter" — and
          never illustrated with sample data. */}
      <section aria-labelledby="evidence-unavailable" className="space-y-2">
        <h2 id="evidence-unavailable" className="text-[13px] font-medium text-foreground">
          Not available from this contract
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {UNAVAILABLE_CAPABILITIES.map((capability) => (
            <Card key={capability.key} className="border-dashed py-3 shadow-none">
              <CardContent className="px-4">
                <div className="flex items-start gap-3">
                  <MaterialSymbol
                    name={capability.icon}
                    size={18}
                    className="mt-0.5 shrink-0 text-muted-foreground/60"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-foreground">
                        {capability.title}
                      </span>
                      <SolidBadge variant="neutral">Unavailable</SolidBadge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {capability.reason}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}

/** The expanded body for one artifact: recorded facts plus lifecycle history. */
function DetailBody({ detail }: { detail: ArtifactDetailWithContent }) {
  const facts = detailFacts(detail);
  const history = historyEntries(detail.events);
  const note = lineageNote(detail.lifecycleState);

  return (
    <div className="space-y-4">
      {note && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <MaterialSymbol name={stateIcon(detail.lifecycleState)} size={14} />
          {note} — the registry state alone shows currency; the lineage edge linking versions is not
          exposed by this endpoint.
        </p>
      )}

      {facts.length > 0 && (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {facts
            .filter((f) => !f.wide)
            .map((fact) => (
              <Fact key={fact.label} label={fact.label} value={fact.value} mono={fact.mono} />
            ))}
          {facts
            .filter((f) => f.wide)
            .map((fact) => (
              <div key={fact.label} className="sm:col-span-2 lg:col-span-3">
                <Fact label={fact.label} value={fact.value} mono={fact.mono} />
              </div>
            ))}
        </dl>
      )}

      <div>
        <h3 className="mb-2 text-[11px] uppercase tracking-wide text-muted-foreground">
          Lifecycle history
        </h3>
        {history.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No lifecycle event is recorded for this artifact.
          </p>
        ) : (
          <ol className="space-y-2 border-l border-border pl-4">
            {history.map((entry, i) => (
              <li key={i} className="relative">
                <span
                  aria-hidden="true"
                  className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-border ring-2 ring-background"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <SolidBadge variant={entry.variant} className="gap-1">
                    <MaterialSymbol name={entry.icon} size={12} />
                    {entry.eventType}
                  </SolidBadge>
                  {entry.transition && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {entry.transition}
                    </span>
                  )}
                  <span className="ml-auto text-[11px] text-muted-foreground">{entry.when}</span>
                </div>
                {(entry.actor || entry.reason) && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {entry.actor && <span className="font-medium">{entry.actor}</span>}
                    {entry.actor && entry.reason && ' · '}
                    {entry.reason}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
