import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { HealthResponse, GatesResponse } from '@/types';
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

export function HealthPage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => fetchWithAuth<HealthResponse>('/api/health'),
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
      <div>
        <h1 className="text-base font-medium text-foreground">Health</h1>
        {/* A status line, not a card grid: these read as one sentence about
            one service. An absent value says so rather than showing "Err". */}
        <p className="mt-1 text-[13px] text-muted-foreground">
          {h?.status ?? 'Status unavailable'} · {h?.runtime ?? 'runtime unknown'} · {h?.mode ?? 'mode unknown'} ·{' '}
          autonomous execution {h?.autonomousExecution ? 'on' : 'off'}
          {activeProject ? ` · ${activeProject}` : ''}
        </p>
      </div>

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
    </div>
  );
}
