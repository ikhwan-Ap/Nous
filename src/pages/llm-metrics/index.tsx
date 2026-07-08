// LLM Metrics Page - LLM call metrics and recent calls

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { LlmMetricsResponse } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Cpu, Zap, AlertCircle } from 'lucide-react';

function fmtMs(ms: number) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function LLMMetricsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [page, setPage] = useState(1);
  const limit = 10;

  const metricsQuery = useQuery({
    queryKey: ['llm-metrics', activeProject, page],
    queryFn: () =>
      fetchWithAuth<LlmMetricsResponse>(
        withProjectSlug(`/api/llm-metrics?page=${page}&limit=${limit}`)
      ),
    enabled: !!activeProject,
  });

  if (metricsQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (metricsQuery.isError)
    return <ErrorAlert message={metricsQuery.error?.message || 'Failed to load LLM metrics'} />;

  const data = metricsQuery.data;
  if (!data) return <ErrorAlert message="No LLM calls yet" />;

  const generatedAt = data.generatedAt
    ? new Date(data.generatedAt).toLocaleString()
    : '';

  const byRoleEntries = data.byRole ? Object.entries(data.byRole) : [];
  const errorCount =
    (data.byStatus.error ?? 0) +
    (data.byStatus.timeout ?? 0) +
    (data.byStatus.no_provider ?? 0);

  const getStatusVariant = (status: string) => {
    if (status === 'ok') return 'success';
    if (['error', 'timeout', 'no_provider'].includes(status)) return 'error';
    return 'warning';
  };

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-5">
        <KpiCard label="Total" value={data.total} icon={<Cpu className="w-4 h-4" />} />
        <KpiCard label="OK" value={data.byStatus.ok ?? 0} />
        <KpiCard label="Errors" value={errorCount} icon={<AlertCircle className="w-4 h-4" />} />
        <KpiCard label="No Config" value={data.byStatus.no_config ?? 0} />
        <KpiCard label="Esc Hops Avg" value={data.escalationHopsAvg.toFixed(1)} icon={<Zap className="w-4 h-4" />} />
      </div>

      {/* By Role */}
      <Card>
        <CardHeader>
          <CardTitle>By Role</CardTitle>
        </CardHeader>
        <CardContent>
          {byRoleEntries.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Role</TableHead>
                  <TableHead className="text-right">Calls</TableHead>
                  <TableHead className="text-right">Avg Latency</TableHead>
                  <TableHead className="text-right">Avg Input Tok</TableHead>
                  <TableHead className="text-right">Avg Out Len</TableHead>
                  <TableHead className="text-right">Error %</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byRoleEntries.map(([role, m]: [string, any]) => (
                  <TableRow key={role}>
                    <TableCell>
                      <StatusBadge status={role} variant="neutral" />
                    </TableCell>
                    <TableCell className="text-right">{m.count}</TableCell>
                    <TableCell className="text-right">{fmtMs(m.avgLatencyMs)}</TableCell>
                    <TableCell className="text-right">{Math.round(m.avgInputTokensEst)}</TableCell>
                    <TableCell className="text-right">{m.avgOutputLength}</TableCell>
                    <TableCell className="text-right">
                      <StatusBadge
                        status={`${m.errorRate.toFixed(1)}%`}
                        variant={m.errorRate > 10 ? 'error' : 'success'}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No role data</p>
          )}
        </CardContent>
      </Card>

      {/* Recent Calls */}
      <Card>
        <CardHeader>
          <CardTitle>Recent Calls</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recent?.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead className="text-right">Latency</TableHead>
                  <TableHead className="text-right">In Tok</TableHead>
                  <TableHead className="text-right">Out Len</TableHead>
                  <TableHead className="text-right">Hops</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recent.map((call, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(call.at).toLocaleTimeString()}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={call.role} variant="neutral" />
                    </TableCell>
                    <TableCell className="font-medium">{call.model}</TableCell>
                    <TableCell>{call.provider ?? '-'}</TableCell>
                    <TableCell className="text-right">{fmtMs(call.latencyMs)}</TableCell>
                    <TableCell className="text-right">
                      {Math.round(call.inputTokensEst ?? 0)}
                    </TableCell>
                    <TableCell className="text-right">{call.outputLength}</TableCell>
                    <TableCell className="text-right">{call.escalationHops}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={call.status}
                        variant={getStatusVariant(call.status) as any}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No recent calls</p>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      <div className="flex items-center justify-between">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={page === 1}
        >
          Previous
        </Button>
        <span className="text-sm text-muted-foreground">Page {page}</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setPage((p) => p + 1)}
          disabled={data.recent.length < limit}
        >
          Next
        </Button>
      </div>

      {generatedAt && (
        <p className="text-xs text-muted-foreground">Generated: {generatedAt}</p>
      )}
    </div>
  );
}
