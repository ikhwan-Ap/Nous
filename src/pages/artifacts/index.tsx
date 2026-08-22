// Artifacts Page — contract-first artifact registry (read-only)
//
// Reads the LIVE artifact API surface:
//   GET /api/artifacts?projectSlug=…&type=…&state=…&limit=…
//   GET /api/artifacts/:id            (server-scoped to the active project)
//
// The detail mapper (architecture/src/lib/persistence/artifact-query.ts)
// returns url:null and promotedAt:null (no such columns) and, when the
// artifact is content-backed, exposes digestAlgorithm/digestAlgorithmVersion
// from the artifact_content_identity join. The version-lineage edge is NOT
// selected by the detail SQL, so lineage is never invented here.

import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { artifactSelection } from '@/lib/inspector-selection';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import type { ArtifactListItem, ArtifactDetail } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Package, CheckCircle, AlertCircle } from 'lucide-react';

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

const typeOptions = [ALL, 'executor_pool', 'worker_evidence', 'patch_backup', 'canonical_pointer'];
const stateOptions = [ALL, 'generated', 'verified', 'active', 'promoted', 'released', 'superseded', 'archived', 'expired', 'stale'];

const EM_DASH = '—';
const LIST_LIMIT = 100;

function formatBytes(bytes: number | null | undefined) {
  if (bytes == null) return EM_DASH;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function retentionLabel(until: string | null | undefined) {
  if (!until) return EM_DASH;
  const d = new Date(until);
  const ms = d.getTime();
  // Guard against a malformed timestamp: NaN must render as unavailable, never
  // "NaNd left".
  if (!Number.isFinite(ms)) return EM_DASH;
  const now = Date.now();
  const diff = ms - now;
  if (diff < 0) return 'EXPIRED';
  const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
  return `${days}d left`;
}

// Mirrors StatusBadge's variant union without importing the shared type, so
// the result is compile-checked against the exact literals StatusBadge accepts.
type BadgeVariant = 'success' | 'warning' | 'error' | 'info' | 'neutral' | 'active' | 'inactive';

function getStateVariant(state: string): BadgeVariant {
  switch (state) {
    case 'generated': return 'info';
    case 'verified':
    case 'active':
    case 'released': return 'success';
    case 'promoted': return 'success';
    case 'superseded': return 'neutral';
    case 'archived': return 'neutral';
    case 'expired': return 'error';
    case 'stale': return 'warning';
    default: return 'neutral';
  }
}

// superseded is retired (E1-b), promoted is current — visually distinct without
// inventing a lineage edge the endpoint does not expose.
function lineageNote(state: string | undefined | null): string | null {
  if (state === 'superseded') return 'Retired predecessor version';
  if (state === 'promoted') return 'Current version';
  return null;
}

type QueryStatus = 'idle' | 'loading' | 'succeeded' | 'failed';

export function ArtifactsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const [artifacts, setArtifacts] = useState<ArtifactListItem[]>([]);
  const [detail, setDetail] = useState<ArtifactDetailWithContent | null>(null);
  const [queryStatus, setQueryStatus] = useState<QueryStatus>('idle');
  const [detailLoading, setDetailLoading] = useState(false);
  // Dismissible presentation of the list error. The authoritative queryStatus
  // is separate so dismissing the banner cannot collapse a failed-but-empty
  // response into a legitimate "No artifacts found".
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [filterType, setFilterType] = useState(ALL);
  const [filterState, setFilterState] = useState(ALL);
  const [showDetail, setShowDetail] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Generation counter: bumped on project change AND on every openDetail call.
  // An in-flight fetch whose generation no longer matches is dropped, so a slow
  // prior response (different project OR a superseded detail selection) cannot
  // overwrite newer state.
  const detailGenRef = useRef(0);
  // AbortController for the list fetch: a slow response from a prior
  // project/filter must not overwrite the current view after a switch.
  const listAbortRef = useRef<AbortController | null>(null);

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
      if (!controller.signal.aborted) setQueryStatus((s) => s === 'loading' ? 'idle' : s);
    }
  }, [activeProject, filterType, filterState]);

  useEffect(() => {
    loadArtifacts();
    return () => listAbortRef.current?.abort();
  }, [loadArtifacts]);

  // Reset list, detail, and selection on project change. The list must be
  // cleared too, not just the detail: the catch below deliberately preserves
  // prior rows through a transient failure, so leaving them in place across a
  // switch would render project A's artifacts under project B whenever B's
  // fetch fails. Rows and their query verdict are dropped together, so an empty
  // list can never inherit the previous project's status. Bumping the
  // generation invalidates any in-flight detail fetch from the old project.
  useEffect(() => {
    setArtifacts([]);
    setQueryStatus('loading');
    setDetail(null);
    setShowDetail(false);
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
    setShowDetail(true);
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
      // A detail failure is a LOCAL panel failure; it must not erase or pollute
      // the list, which still holds its own valid data. The list-derived
      // selection stays: those rows came from the list and are still true.
      setDetailError(describeApiFailure(err));
    } finally {
      // A stale request must not clear the loading state of a newer request.
      if (detailGenRef.current === gen) setDetailLoading(false);
    }
  }, [activeProject, setSelection]);

  const closeDetail = () => {
    setShowDetail(false);
    setDetail(null);
    setDetailError('');
    setSelectedId(null);
    setSelection(null);
  };

  // --- Loading: distinct from empty/unavailable/error ---
  if (queryStatus === 'loading') return <LoadingSkeleton type="card" count={3} />;

  const failed = queryStatus === 'failed';
  const note = lineageNote;

  return (
    <div className="space-y-6">
      {/* KPI Row — counts are the BOUNDED slice (limit=100), not a complete total. */}
      <div className="grid gap-4 md:grid-cols-4">
        <KpiCard label="Shown Artifacts" value={artifacts.length} icon={<Package className="w-4 h-4" />} />
        <KpiCard
          label="Generated"
          value={artifacts.filter((a) => a.lifecycleState === 'generated').length}
        />
        <KpiCard
          label="Promoted"
          value={artifacts.filter((a) => a.lifecycleState === 'promoted').length}
          icon={<CheckCircle className="w-4 h-4" />}
        />
        <KpiCard
          label="Expired"
          value={artifacts.filter((a) => a.lifecycleState === 'expired').length}
          icon={<AlertCircle className="w-4 h-4" />}
        />
      </div>

      {/* Unavailable / error banner (dismissible; queryStatus stays authoritative) */}
      {error && (
        <ErrorAlert message={error} onDismiss={() => setError('')} />
      )}

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-3 items-end">
            <div className="w-[180px]">
              <label className="text-xs mb-1 block">Type</label>
              <Select value={filterType} onValueChange={(v) => setFilterType(v)}>
                <SelectTrigger>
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
              <label className="text-xs mb-1 block">State</label>
              <Select value={filterState} onValueChange={(v) => setFilterState(v)}>
                <SelectTrigger>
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
            <Button variant="ghost" size="sm" onClick={loadArtifacts}>
              Reload
            </Button>
            <span className="text-xs text-muted-foreground">
              Project: {activeProject || EM_DASH}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle>Artifact Registry</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-4">
            Showing the first {LIST_LIMIT} artifacts (bounded slice; no pagination is exposed by this
            endpoint). Registry states are generated, promoted, released, superseded, or expired. A
            superseded version is a retired predecessor — the version-lineage edge is not exposed
            here. Retention marks eligible records expired; the separate payload janitor removes only
            contained, unreferenced files.
          </p>
          <div className="overflow-x-auto">
            <table
              aria-label="Artifact registry"
              className="w-full text-sm"
            >
              <thead>
                <tr className="border-b">
                  <th className="text-left p-2">ID</th>
                  <th className="text-left p-2">Type</th>
                  <th className="text-left p-2">State</th>
                  <th className="text-left p-2">Lineage</th>
                  <th className="text-left p-2">Job</th>
                  <th className="text-left p-2">Size</th>
                  <th className="text-left p-2">Retention</th>
                  <th className="text-left p-2">Created</th>
                  <th className="p-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {artifacts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center text-muted-foreground p-4">
                      {failed ? 'Unavailable' : 'No artifacts found'}
                    </td>
                  </tr>
                ) : (
                  artifacts.map((art) => {
                    const isSelected = selectedId === art.id;
                    return (
                      <tr
                        key={art.id}
                        className={`border-b hover:bg-muted/50 ${isSelected ? 'bg-muted/60' : ''}`}
                      >
                        <td className="p-2 font-mono text-xs">{art.id.slice(0, 12)}…</td>
                        <td className="p-2">
                          <StatusBadge status={art.artifactType} variant="neutral" />
                        </td>
                        <td className="p-2">
                          <StatusBadge
                            status={art.lifecycleState}
                            variant={getStateVariant(art.lifecycleState)}
                          />
                        </td>
                        <td className="p-2 text-xs">{note(art.lifecycleState) || EM_DASH}</td>
                        <td className="p-2 text-xs">
                          {art.jobId ? art.jobId.slice(0, 8) + '…' : EM_DASH}
                        </td>
                        <td className="p-2 text-xs">{formatBytes(art.sizeBytes)}</td>
                        <td className="p-2 text-xs">{retentionLabel(art.retentionUntil)}</td>
                        <td className="p-2 text-xs">
                          {art.createdAt ? new Date(art.createdAt).toLocaleDateString() : EM_DASH}
                        </td>
                        <td className="p-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`View artifact ${art.id}`}
                            onClick={() => openDetail(art)}
                          >
                            View
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Detail Dialog (Radix: role=dialog, focus trap, Esc-to-close) */}
      <Dialog open={showDetail} onOpenChange={(open) => { if (!open) closeDetail(); }}>
        <DialogContent
          className="max-w-4xl max-h-[90vh] overflow-auto"
          aria-label="Artifact detail"
        >
          {/* Hoist the header (DialogTitle/DialogDescription) above the branch
              conditionals so loading and error branches also carry an accessible
              name. DialogDescription is rendered only when a real note exists. */}
          <DialogHeader>
            <DialogTitle>Artifact {detail?.id ?? selectedId ?? EM_DASH}</DialogTitle>
            {detail && note(detail.lifecycleState) && (
              <DialogDescription>{note(detail.lifecycleState)}</DialogDescription>
            )}
          </DialogHeader>

          {detailLoading ? (
            <LoadingSkeleton type="card" count={3} />
          ) : detailError ? (
            <ErrorAlert message={detailError} />
          ) : detail ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Type</p>
                  <StatusBadge status={detail.artifactType} variant="neutral" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">State</p>
                  <StatusBadge
                    status={detail.lifecycleState}
                    variant={getStateVariant(detail.lifecycleState)}
                  />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Project</p>
                  <p>{detail.projectSlug || EM_DASH}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Job</p>
                  <p className="font-mono text-xs">
                    {detail.jobId ? `${detail.jobId.slice(0, 8)}…` : EM_DASH}
                    {detail.jobType ? ` (${detail.jobType})` : ''}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Size</p>
                  <p>{formatBytes(detail.sizeBytes)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Retention</p>
                  <p>{retentionLabel(detail.retentionUntil)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Digest</p>
                  <p className="font-mono text-xs break-all">{detail.digest || EM_DASH}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Digest Algorithm</p>
                  <p className="font-mono text-xs">
                    {detail.digestAlgorithm
                      ? `${detail.digestAlgorithm}${detail.digestAlgorithmVersion ? ` v${detail.digestAlgorithmVersion}` : ''}`
                      : EM_DASH}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Source Branch</p>
                  <p className="font-mono text-xs">{detail.sourceBranch || EM_DASH}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Source Commit</p>
                  <p className="font-mono text-xs">{detail.sourceCommit || EM_DASH}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Generated By</p>
                  <p className="text-xs">{detail.generatedBy || EM_DASH}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Promoted At</p>
                  {/* promotedAt is always null (no column); do not invent a date. */}
                  <p className="text-xs">{detail.promotedAt || EM_DASH}</p>
                </div>
              </div>

              <div>
                <p className="text-xs text-muted-foreground">Pointer Path</p>
                <p className="font-mono text-xs break-all">{detail.path || EM_DASH}</p>
              </div>

              {detail.metadata && Object.keys(detail.metadata).length > 0 && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Metadata</p>
                  <pre className="bg-muted p-2 rounded text-xs overflow-auto max-h-40">
                    {JSON.stringify(detail.metadata, null, 2)}
                  </pre>
                </div>
              )}

              {detail.events && detail.events.length > 0 && (
                <div>
                  <h3 className="font-semibold text-sm mb-2">Lifecycle Events</h3>
                  <div className="space-y-2">
                    {detail.events.map((evt, i) => (
                      <div key={i} className="border-l-2 border-muted pl-3 py-1">
                        <div className="text-xs text-muted-foreground">
                          {evt.createdAt ? new Date(evt.createdAt).toLocaleString() : EM_DASH}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          <StatusBadge status={evt.eventType} variant="neutral" />
                          {(evt.fromState || evt.toState) && (
                            <span className="text-xs">
                              {evt.fromState || EM_DASH} → {evt.toState || EM_DASH}
                            </span>
                          )}
                        </div>
                        {evt.reason && <p className="text-xs mt-1">{evt.reason}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}
          <div className="flex justify-end pt-2">
            <Button variant="ghost" onClick={closeDetail}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
