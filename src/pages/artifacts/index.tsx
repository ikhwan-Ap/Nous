// Artifacts Page - Artifact registry with lifecycle management
// Chunk 1: Imports, state, functions, KPIs, filters, table

import { useState, useEffect, useCallback } from 'react';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { ArtifactListItem, ArtifactDetail } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Package, CheckCircle, AlertCircle } from 'lucide-react';

const typeOptions = ['', 'executor_pool', 'worker_evidence', 'advisor', 'patch_backup'];
const stateOptions = ['', 'generated', 'verified', 'active', 'promoted', 'archived', 'expired'];

function formatBytes(bytes: number | null) {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function retentionLabel(until: string | null) {
  if (!until) return '∞';
  const d = new Date(until);
  const now = new Date();
  const diff = d.getTime() - now.getTime();
  if (diff < 0) return 'EXPIRED';
  const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
  return `${days}d left`;
}

function getStateVariant(state: string) {
  switch (state) {
    case 'generated': return 'info';
    case 'verified':
    case 'active': return 'success';
    case 'promoted': return 'neutral';
    case 'archived': return 'neutral';
    case 'expired': return 'error';
    default: return 'neutral';
  }
}

export function ArtifactsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [artifacts, setArtifacts] = useState<ArtifactListItem[]>([]);
  const [detail, setDetail] = useState<ArtifactDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [promoteError, setPromoteError] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterState, setFilterState] = useState('');
  const [showDetail, setShowDetail] = useState(false);

  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (filterType) params.set('type', filterType);
      if (filterState) params.set('state', filterState);
      const qs = params.toString() ? `&${params}` : '';
      const data = await fetchWithAuth<{ artifacts: ArtifactListItem[]; count: number }>(
        withProjectSlug(`/api/artifacts?limit=100${qs}`, activeProject)
      );
      setArtifacts(data.artifacts || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load artifacts');
    } finally {
      setLoading(false);
    }
  }, [activeProject, filterType, filterState]);

  useEffect(() => {
    loadArtifacts();
  }, [loadArtifacts]);

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    setShowDetail(true);
    setPromoteError('');
    try {
      const d = await fetchWithAuth<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(id)}`);
      setDetail(d);
    } catch (err: any) {
      setError(err.message);
      setShowDetail(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const promoteArtifact = async (id: string) => {
    setPromoteError('');
    try {
      const res = await fetchWithAuth<{ ok: boolean; reason?: string }>(
        `/api/artifacts/${encodeURIComponent(id)}/promote`,
        { method: 'POST' }
      );
      if (res.ok) {
        setDetail((prev) => (prev ? { ...prev, lifecycleState: 'promoted' } : prev));
        loadArtifacts();
      } else {
        setPromoteError(res.reason || 'Promotion failed');
      }
    } catch (err: any) {
      setPromoteError(err.message);
    }
  };

  if (loading) return <LoadingSkeleton type="card" count={3} />;
  if (error && !artifacts.length) return <ErrorAlert message={error} />;

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-4">
        <KpiCard label="Total Artifacts" value={artifacts.length} icon={<Package className="w-4 h-4" />} />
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
                      {t || 'All types'}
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
                      {s || 'All states'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button variant="ghost" size="sm" onClick={loadArtifacts}>
              Reload
            </Button>
            <span className="text-xs text-muted-foreground">
              Project: {activeProject || 'all'}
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
            Lifecycle: generated → verified → active → promoted → archived. Expired artifacts
            auto-cleaned by retention cron.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="text-left p-2">ID</th>
                  <th className="text-left p-2">Type</th>
                  <th className="text-left p-2">State</th>
                  <th className="text-left p-2">Job</th>
                  <th className="text-left p-2">Size</th>
                  <th className="text-left p-2">Retention</th>
                  <th className="text-left p-2">Created</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {artifacts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center text-muted-foreground p-4">
                      No artifacts found
                    </td>
                  </tr>
                ) : (
                  artifacts.map((art) => (
                    <tr key={art.id} className="border-b hover:bg-muted/50">
                      <td className="p-2 font-mono text-xs">{art.id.slice(0, 12)}…</td>
                      <td className="p-2">
                        <StatusBadge status={art.artifactType} variant="neutral" />
                      </td>
                      <td className="p-2">
                        <StatusBadge
                          status={art.lifecycleState}
                          variant={getStateVariant(art.lifecycleState) as any}
                        />
                      </td>
                      <td className="p-2 text-xs">
                        {art.jobId ? art.jobId.slice(0, 8) + '…' : '—'}
                      </td>
                      <td className="p-2 text-xs">{formatBytes(art.sizeBytes)}</td>
                      <td className="p-2 text-xs">{retentionLabel(art.retentionUntil)}</td>
                      <td className="p-2 text-xs">
                        {new Date(art.createdAt).toLocaleDateString()}
                      </td>
                      <td className="p-2">
                        <Button size="sm" variant="ghost" onClick={() => openDetail(art.id)}>
                          View
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Detail Modal */}
      {showDetail && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-11/12 max-w-4xl max-h-[90vh] overflow-auto">
            {detailLoading ? (
              <CardContent className="pt-6">
                <LoadingSkeleton type="card" count={3} />
              </CardContent>
            ) : detail ? (
              <>
                <CardHeader>
                  <CardTitle>Artifact {detail.id}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-muted-foreground">Type</p>
                      <StatusBadge status={detail.artifactType} variant="neutral" />
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">State</p>
                      <StatusBadge
                        status={detail.lifecycleState}
                        variant={getStateVariant(detail.lifecycleState) as any}
                      />
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Project</p>
                      <p>{detail.projectSlug || '—'}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Job</p>
                      <p className="font-mono text-xs">
                        {detail.jobId || '—'} ({detail.jobType || '?'})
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
                    {detail.digest && (
                      <div>
                        <p className="text-xs text-muted-foreground">Digest</p>
                        <p className="font-mono text-xs break-all">{detail.digest}</p>
                      </div>
                    )}
                    {detail.path && (
                      <div>
                        <p className="text-xs text-muted-foreground">Path</p>
                        <p className="font-mono text-xs break-all">{detail.path}</p>
                      </div>
                    )}
                    {detail.sourceBranch && (
                      <div>
                        <p className="text-xs text-muted-foreground">Source Branch</p>
                        <p className="font-mono text-xs">{detail.sourceBranch}</p>
                      </div>
                    )}
                    {detail.sourceCommit && (
                      <div>
                        <p className="text-xs text-muted-foreground">Source Commit</p>
                        <p className="font-mono text-xs">{detail.sourceCommit}</p>
                      </div>
                    )}
                    {detail.generatedBy && (
                      <div>
                        <p className="text-xs text-muted-foreground">Generated By</p>
                        <p className="text-xs">{detail.generatedBy}</p>
                      </div>
                    )}
                  </div>

                  {detail.url && (
                    <div>
                      <p className="text-xs text-muted-foreground">URL</p>
                      <a href={detail.url} className="text-sm text-primary hover:underline">
                        {detail.url}
                      </a>
                    </div>
                  )}

                  {detail.metadata && Object.keys(detail.metadata).length > 0 && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-1">Metadata</p>
                      <pre className="bg-muted p-2 rounded text-xs overflow-auto max-h-40">
                        {JSON.stringify(detail.metadata, null, 2)}
                      </pre>
                    </div>
                  )}

                  {detail.lifecycleState !== 'promoted' && detail.lifecycleState !== 'expired' && (
                    <div>
                      {promoteError && <ErrorAlert message={promoteError} />}
                      <Button size="sm" onClick={() => promoteArtifact(detail.id)}>
                        Promote to Knowledge
                      </Button>
                      <span className="text-xs text-muted-foreground ml-2">
                        → assistant_knowledge
                      </span>
                    </div>
                  )}

                  {detail.events && detail.events.length > 0 && (
                    <div>
                      <h4 className="font-semibold text-sm mb-2">Lifecycle Events</h4>
                      <div className="space-y-2">
                        {detail.events.map((evt, i) => (
                          <div key={i} className="border-l-2 border-muted pl-3 py-1">
                            <div className="text-xs text-muted-foreground">
                              {new Date(evt.createdAt).toLocaleString()}
                            </div>
                            <div className="flex items-center gap-2 mt-1">
                              <StatusBadge status={evt.eventType} variant="neutral" />
                              {(evt.fromState || evt.toState) && (
                                <span className="text-xs">
                                  {evt.fromState || '?'} → {evt.toState || '?'}
                                </span>
                              )}
                            </div>
                            {evt.reason && <p className="text-xs mt-1">{evt.reason}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
                <div className="flex justify-end p-4 border-t">
                  <Button onClick={() => setShowDetail(false)}>Close</Button>
                </div>
              </>
            ) : null}
          </Card>
        </div>
      )}
    </div>
  );
}
