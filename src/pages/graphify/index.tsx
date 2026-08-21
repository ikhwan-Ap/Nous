import { useState, useEffect, useCallback } from 'react';
import { fetchWithAuth } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { switchProjectWithConfirm } from '@/lib/lifecycle';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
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

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const projectsData = await fetchWithAuth<{ projects: Array<{ slug: string }> }>(
        '/api/projects'
      );
      const slugs = projectsData?.projects?.map((p) => p.slug) || [];
      if (!slugs.length && activeProject) slugs.push(activeProject);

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

  const getPill = (s: GraphifyStatus) => {
    if (!s.available)
      return { variant: 'error' as const, text: 'NO BIN', note: s.error || 'Graphify binary not detected.' };
    if ((s.nodes || 0) > 0)
      return { variant: 'success' as const, text: 'GRAPH', note: `${s.nodes} nodes · ${s.edges} edges` };
    return { variant: 'warning' as const, text: 'EMPTY', note: 'Structure index is empty for this project.' };
  };

  if (loading) return <LoadingSkeleton type="card" count={3} />;
  if (error) return <ErrorAlert message={error} />;

  const activeStatus = overview.find((o) => o.slug === activeProject)?.status || null;

  if (!activeStatus || !activeStatus.available) {
    return (
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2">
          <KpiCard label="Graphify" value="Unavailable" className="border-red-500" />
          <KpiCard label="Active project" value={activeProject || '—'} />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Graphify structure unavailable</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground mb-2">
              Graphify is an optional, non-authoritative structure index. This view is structure-only and read-only; Nous does not expose build, query, or import from this UI.
            </p>
            {activeStatus?.error && (
              <pre className="text-xs bg-muted p-2 rounded mb-2">{activeStatus.error}</pre>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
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

      <Card>
        <CardHeader>
          <CardTitle>Status — {activeProject}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-4">
            Published Graphify structure is non-authoritative and read-only. Native repo and LSP tools remain current authority.
          </p>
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

          {(activeStatus.nodes || 0) === 0 && (
            <p className="text-sm text-muted-foreground mt-4">
              No published graph is available for this project. This view is structure-only and read-only.
            </p>
          )}
        </CardContent>
      </Card>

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
    </div>
  );
}
