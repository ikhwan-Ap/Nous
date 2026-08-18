// Graphify Page - Evidence graph management
// Chunk 1: Imports, state, functions, KPIs, status

import { useState, useEffect, useCallback } from 'react';
import { fetchWithAuth, authHeaders } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { switchProjectWithConfirm } from '@/lib/lifecycle';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { Network, GitBranch, Boxes } from 'lucide-react';

interface GraphifyStatus {
  available: boolean;
  version?: string;
  nodes?: number;
  edges?: number;
  communities?: number;
  treeHtml?: boolean;
  error?: string;
  freshness?: string;
  builtAt?: string | null;
  ageHours?: number | null;
}

interface OverviewItem {
  slug: string;
  status: GraphifyStatus;
}

export function GraphifyPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [overview, setOverview] = useState<OverviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [queryText, setQueryText] = useState('');
  const [queryResult, setQueryResult] = useState('');
  const [showBuildModal, setShowBuildModal] = useState(false);
  const [buildLoading, setBuildLoading] = useState(false);
  const [buildPath, setBuildPath] = useState('');
  const [buildAndImport, setBuildAndImport] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const projectsData = await fetchWithAuth<{ projects: Array<{ slug: string }> }>(
        '/api/projects'
      );
      const slugs = projectsData?.projects?.map((p) => p.slug) || [];
      if (!slugs.length) slugs.push(activeProject);

      const statuses = await Promise.allSettled(
        slugs.map((s) =>
          fetchWithAuth<GraphifyStatus>(
            `/api/graphify/status?projectSlug=${encodeURIComponent(s)}`
          )
        )
      );

      setOverview(
        slugs.map((s, i) => ({
          slug: s,
          status:
            statuses[i].status === 'fulfilled'
              ? statuses[i].value
              : { available: false, error: 'no response' },
        }))
      );
    } catch (err: any) {
      setError(err.message || 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [activeProject]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const executeQuery = async (question = queryText) => {
    const trimmed = question.trim();
    if (!trimmed) return;
    setQueryText(trimmed);
    setQueryResult('');
    try {
      const result = await fetchWithAuth<any>('/api/graphify/query', {
        method: 'POST',
        body: JSON.stringify({ projectSlug: activeProject, question: trimmed }),
      });
      setQueryResult(JSON.stringify(result, null, 2));
    } catch (err: any) {
      setQueryResult(`Error: ${err.message}`);
    }
  };

  const openTree = (s: string) => {
    window.open(`/api/graphify/tree?projectSlug=${encodeURIComponent(s)}`, '_blank');
  };

  const viewReport = async (s: string) => {
    if (!s) return;
    try {
      const res = await fetch(
        `/api/graphify/report?projectSlug=${encodeURIComponent(s)}`,
        { headers: authHeaders() }
      );
      if (!res.ok) return;
      const text = await res.text();
      const win = window.open('', '_blank');
      if (win) {
        win.document.title = `Graphify Report — ${s}`;
        win.document.body.innerText = text;
      }
    } catch {}
  };

  const confirmBuild = async () => {
    setBuildLoading(true);
    try {
      await fetchWithAuth<any>('/api/projects/build-graphify', {
        method: 'POST',
        body: JSON.stringify({
          projectSlug: activeProject,
          path: buildPath.trim() || undefined,
          importProject: buildAndImport,
        }),
      });
      setShowBuildModal(false);
      setBuildPath('');
      setBuildAndImport(false);
      loadOverview();
    } catch (err: any) {
      setError(`Build failed: ${err.message}`);
    } finally {
      setBuildLoading(false);
    }
  };

  const getPill = (s: GraphifyStatus) => {
    if (!s.available)
      return { variant: 'error' as const, text: 'NO BIN', note: s.error || 'Graphify binary not detected.' };
    if ((s.nodes || 0) > 0)
      return { variant: 'success' as const, text: 'GRAPH', note: `${s.nodes} nodes · ${s.edges} edges` };
    return { variant: 'warning' as const, text: 'EMPTY', note: 'Graphify ready, graph belum di-build.' };
  };

  if (loading) return <LoadingSkeleton type="card" count={3} />;
  if (error) return <ErrorAlert message={error} />;

  const activeStatus = overview.find((o) => o.slug === activeProject)?.status || null;

  // Unavailable state
  if (!activeStatus || !activeStatus.available) {
    return (
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2">
          <KpiCard label="Graphify" value="Unavailable" className="border-red-500" />
          <KpiCard label="Active project" value={activeProject || '—'} />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Graphify belum siap</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground mb-2">
              Graphify adalah engine evidence graph (code map) opsional. Nous tetap berjalan tanpa ini.
            </p>
            {activeStatus?.error && (
              <pre className="text-xs bg-muted p-2 rounded mb-2">{activeStatus.error}</pre>
            )}
            <div className="bg-muted p-3 rounded text-sm font-mono mb-2">
              uv tool install graphifyy[mcp]
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Setelah install, klik <strong>Build Graphify</strong> untuk membuat graph dari project.
            </p>
            <Button variant="outline" onClick={() => setShowBuildModal(true)}>
              Build Graphify
            </Button>
          </CardContent>
        </Card>
        {showBuildModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <Card className="w-full max-w-md">
              <CardHeader>
                <CardTitle>Build Graphify</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm">
                  Build graph untuk project <strong>{activeProject}</strong>? Source root dibaca read-only; output ditulis ke Nous runtime.
                </p>
                <div>
                  <Label htmlFor="buildPathUnavailable">Project path override</Label>
                  <Input
                    id="buildPathUnavailable"
                    value={buildPath}
                    onChange={(e) => setBuildPath(e.target.value)}
                    placeholder="Kosongkan untuk registered root"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="buildAndImportUnavailable"
                    checked={buildAndImport}
                    onChange={(e) => setBuildAndImport(e.target.checked)}
                    className="rounded"
                  />
                  <Label htmlFor="buildAndImportUnavailable" className="cursor-pointer">
                    Import/update project registry after build
                  </Label>
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setShowBuildModal(false)}>
                    Cancel
                  </Button>
                  <Button onClick={confirmBuild} disabled={buildLoading}>
                    {buildLoading ? 'Building...' : 'Build'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    );
  }

  // Available state
  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Active project" value={activeProject || '—'} icon={<Network className="w-4 h-4" />} />
        <KpiCard label="Version" value={activeStatus.version || '—'} />
        <KpiCard label="Nodes" value={activeStatus.nodes ?? 0} icon={<GitBranch className="w-4 h-4" />} />
        <KpiCard label="Edges" value={activeStatus.edges ?? 0} />
        <KpiCard label="Communities" value={activeStatus.communities ?? 0} icon={<Boxes className="w-4 h-4" />} />
        <KpiCard
          label="Tree HTML"
          value={activeStatus.treeHtml ? 'YES' : 'NO'}
          className={activeStatus.treeHtml ? 'border-emerald-500' : 'border-border'}
        />
      </div>

      {/* Status Detail */}
      <Card>
        <CardHeader>
          <CardTitle>Status — {activeProject}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableBody>
              <TableRow>
                <TableCell className="font-semibold w-1/3">Version</TableCell>
                <TableCell>{activeStatus.version || '—'}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-semibold">Graph Nodes</TableCell>
                <TableCell>{activeStatus.nodes ?? '—'}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-semibold">Graph Edges</TableCell>
                <TableCell>{activeStatus.edges ?? '—'}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-semibold">Communities</TableCell>
                <TableCell>{activeStatus.communities ?? '—'}</TableCell>
              </TableRow>
              {activeStatus.builtAt && (
                <>
                  <TableRow>
                    <TableCell className="font-semibold">Built At</TableCell>
                    <TableCell>{activeStatus.builtAt}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-semibold">Age</TableCell>
                    <TableCell>
                      {activeStatus.ageHours != null ? `${activeStatus.ageHours}h` : '—'}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-semibold">Freshness</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={activeStatus.freshness || '—'}
                        variant={
                          activeStatus.freshness === 'fresh'
                            ? 'success'
                            : activeStatus.freshness === 'stale'
                              ? 'warning'
                              : 'error'
                        }
                      />
                    </TableCell>
                  </TableRow>
                </>
              )}
            </TableBody>
          </Table>

          {(activeStatus.nodes || 0) > 0 ? (
            <div className="flex gap-2 mt-4">
              <Button
                size="sm"
                onClick={() => {
                  const q = prompt('Tanya Graphify:');
                  if (q) {
                    executeQuery(q);
                  }
                }}
              >
                Query Graph
              </Button>
              <Button size="sm" variant="outline" onClick={() => openTree(activeProject)}>
                Open Graph Tree
              </Button>
              <Button size="sm" variant="outline" onClick={() => viewReport(activeProject)}>
                View Report
              </Button>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground mt-4">
                Graphify terinstall tapi graph belum dibuat. Klik <strong>Build Graphify</strong>.
              </p>
              <Button variant="outline" className="mt-2" onClick={() => setShowBuildModal(true)}>
                Build Graphify
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      {/* Query Result */}
      {queryResult && (
        <Card>
          <CardHeader>
            <CardTitle>Graph Query Result</CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="text-sm bg-muted p-4 rounded overflow-auto max-h-64">
              {queryResult}
            </pre>
          </CardContent>
        </Card>
      )}

      {/* All Projects Grid */}
      <Card>
        <CardHeader>
          <CardTitle>All Projects</CardTitle>
        </CardHeader>
        <CardContent>
          {overview.length > 0 ? (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {overview.map((item) => {
                const pill = getPill(item.status);
                return (
                  <Card
                    key={item.slug}
                    className={item.slug === activeProject ? 'ring-2 ring-primary' : ''}
                  >
                    <CardContent className="pt-6">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="font-semibold">{item.slug}</span>
                        <StatusBadge status={pill.text} variant={pill.variant} />
                      </div>
                      <p className="text-xs text-muted-foreground mb-3">{pill.note}</p>
                      <div className="flex gap-1">
                        {item.status.available && (item.status.nodes || 0) > 0 && (
                          <>
                            <Button size="sm" variant="outline" onClick={() => openTree(item.slug)}>
                              Tree
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => viewReport(item.slug)}>
                              Report
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          onClick={() => {
                            switchProjectWithConfirm(item.slug, (url, body) =>
                              fetchWithAuth<unknown>(url, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify(body),
                              }),
                            ).then((result) => {
                              if (result.ok) useAuthStore.getState().setActiveProject(result.slug);
                            });
                          }}
                        >
                          Activate
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Belum ada project terdaftar di registry.</p>
          )}
        </CardContent>
      </Card>

      {/* Build Modal */}
      {showBuildModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle>Build Graphify</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm">
                Build graph untuk project <strong>{activeProject}</strong>? Source root dibaca
                read-only; output ditulis ke Nous runtime{' '}
                <code className="text-xs bg-muted px-1 py-0.5 rounded">
                  projects/&lt;slug&gt;/runtime/graphify
                </code>
                . Bisa 2-10 menit.
              </p>
              <div>
                <Label htmlFor="buildPath">Project path override</Label>
                <Input
                  id="buildPath"
                  value={buildPath}
                  onChange={(e) => setBuildPath(e.target.value)}
                  placeholder="Kosongkan untuk registered root"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="buildAndImport"
                  checked={buildAndImport}
                  onChange={(e) => setBuildAndImport(e.target.checked)}
                  className="rounded"
                />
                <Label htmlFor="buildAndImport" className="cursor-pointer">
                  Import/update project registry after build
                </Label>
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setShowBuildModal(false)}>
                  Cancel
                </Button>
                <Button onClick={confirmBuild} disabled={buildLoading}>
                  {buildLoading ? 'Building...' : 'Build'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
