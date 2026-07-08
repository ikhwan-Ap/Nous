// Health Page - System health, governance gates, n8n status

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { HealthResponse, N8nStatus, GatesResponse } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Activity, Shield, Server, Cpu } from 'lucide-react';

export function HealthPage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => fetchWithAuth<HealthResponse>('/api/health'),
  });

  const n8nQuery = useQuery({
    queryKey: ['n8n-status'],
    queryFn: () => fetchWithAuth<N8nStatus>('/api/n8n/status'),
  });

  const gatesQuery = useQuery({
    queryKey: ['gates', activeProject],
    queryFn: () =>
      fetchWithAuth<GatesResponse>(withProjectSlug('/api/governance/gates')),
    enabled: !!activeProject,
  });

  if (healthQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (healthQuery.isError)
    return (
      <ErrorAlert
        title="Gagal memuat health"
        message={healthQuery.error?.message || 'Unknown error'}
      />
    );

  const h = healthQuery.data;

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Status" value={h?.status ?? 'Err'} icon={<Activity className="w-4 h-4" />} />
        <KpiCard label="Runtime" value={h?.runtime ?? 'Err'} icon={<Server className="w-4 h-4" />} />
        <KpiCard label="Mode" value={h?.mode ?? 'Err'} icon={<Cpu className="w-4 h-4" />} />
        <KpiCard
          label="Autonomous"
          value={h?.autonomousExecution ? 'ON' : 'OFF'}
          icon={<Shield className="w-4 h-4" />}
        />
        <KpiCard label="LLM" value={h?.llm ? 'On' : 'Off'} />
        <KpiCard label="Project" value={activeProject} />
      </div>

      {/* Gate Status */}
      <Card>
        <CardHeader>
          <CardTitle>Gate Status</CardTitle>
        </CardHeader>
        <CardContent>
          {gatesQuery.isLoading ? (
            <LoadingSkeleton type="table" count={3} />
          ) : gatesQuery.isError ? (
            <ErrorAlert
              title="Gagal memuat gates"
              message={gatesQuery.error?.message || 'Unknown error'}
            />
          ) : gatesQuery.data ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Global Gates */}
              <div>
                <h3 className="font-semibold mb-3">Global</h3>
                {gatesQuery.data.global?.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Gate</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Level</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {gatesQuery.data.global.map((gate) => (
                        <TableRow key={gate.name}>
                          <TableCell className="font-medium">{gate.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{gate.status}</Badge>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={gate.level} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No global gates configured
                  </p>
                )}
              </div>

              {/* Project Gates */}
              <div>
                <h3 className="font-semibold mb-3">Project: {activeProject}</h3>
                {gatesQuery.data.project?.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Gate</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Level</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {gatesQuery.data.project.map((gate) => (
                        <TableRow key={gate.name}>
                          <TableCell className="font-medium">{gate.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{gate.status}</Badge>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={gate.level} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No gates configured for this project
                  </p>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No gate data</p>
          )}
        </CardContent>
      </Card>

      {/* Active Assistant Layers */}
      <Card>
        <CardHeader>
          <CardTitle>Active Assistant Layers</CardTitle>
        </CardHeader>
        <CardContent>
          {h?.assistantLayers?.length ? (
            <div className="flex flex-wrap gap-2">
              {h.assistantLayers.map((layer) => (
                <Badge key={layer} variant="secondary">
                  {layer}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No assistant layers active
            </p>
          )}
        </CardContent>
      </Card>

      {/* Server Note */}
      {h?.note && (
        <Card>
          <CardHeader>
            <CardTitle>Server Note</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm">{h.note}</p>
          </CardContent>
        </Card>
      )}

      {/* n8n Workflows */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>n8n Workflows</CardTitle>
            {n8nQuery.data && (
              <StatusBadge
                status={n8nQuery.data.n8nOnline ? 'n8n online' : 'n8n offline'}
                variant={n8nQuery.data.n8nOnline ? 'success' : 'error'}
              />
            )}
          </div>
        </CardHeader>
        <CardContent>
          {n8nQuery.isLoading ? (
            <LoadingSkeleton type="table" count={4} />
          ) : n8nQuery.isError ? (
            <ErrorAlert
              title="n8n Error"
              message={n8nQuery.error?.message || 'Unknown error'}
            />
          ) : n8nQuery.data ? (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead>Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell>Online</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={n8nQuery.data.n8nOnline ? 'Yes' : 'No'}
                        variant={n8nQuery.data.n8nOnline ? 'success' : 'error'}
                      />
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>API Key Configured</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={n8nQuery.data.apiKeyConfigured ? 'Yes' : 'No'}
                        variant={n8nQuery.data.apiKeyConfigured ? 'success' : 'error'}
                      />
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Total Workflows</TableCell>
                    <TableCell>{n8nQuery.data.totalWorkflows ?? '-'}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Active</TableCell>
                    <TableCell>{n8nQuery.data.activeWorkflows ?? '-'}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Inactive</TableCell>
                    <TableCell>{n8nQuery.data.inactiveWorkflows ?? '-'}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Missing Expected</TableCell>
                    <TableCell>
                      {n8nQuery.data.missingWorkflows?.length ?? 0}
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Checked At</TableCell>
                    <TableCell className="text-xs">
                      {n8nQuery.data.checkedAt ?? '-'}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>

              {n8nQuery.data.workflows &&
                n8nQuery.data.workflows.length > 0 && (
                  <>
                    <h3 className="font-semibold">Workflows</h3>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Name</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {n8nQuery.data.workflows.map((wf) => (
                          <TableRow key={wf.name}>
                            <TableCell className="font-medium">{wf.name}</TableCell>
                            <TableCell>
                              <StatusBadge
                                status={wf.active ? 'Active' : 'Inactive'}
                                variant={wf.active ? 'success' : 'inactive'}
                              />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </>
                )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Click reload to fetch n8n status
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
