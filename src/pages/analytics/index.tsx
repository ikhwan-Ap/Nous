// Analytics Page - Knowledge base analytics and metrics

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { AnalyticsResponse } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { BarChart3, Target, Shield, AlertTriangle } from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';

const COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed', '#64748b'];

export function AnalyticsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const analyticsQuery = useQuery({
    queryKey: ['analytics', activeProject],
    queryFn: () =>
      fetchWithAuth<AnalyticsResponse>(withProjectSlug('/api/analytics')),
    enabled: !!activeProject,
  });

  if (analyticsQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (analyticsQuery.isError)
    return <ErrorAlert message={analyticsQuery.error?.message || 'Failed to load analytics'} />;

  const data = analyticsQuery.data?.analytics;
  if (!data) return <ErrorAlert message="No analytics data" />;

  const generatedAt = data.generatedAt
    ? new Date(data.generatedAt).toLocaleString()
    : '';

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
        <KpiCard label="Active" value={data.totals.active} icon={<Target className="w-4 h-4" />} />
        <KpiCard label="Total" value={data.totals.total} icon={<BarChart3 className="w-4 h-4" />} />
        <KpiCard label="Superseded" value={data.totals.superseded ?? 0} />
        <KpiCard label="Rejected" value={data.totals.rejected ?? 0} />
        <KpiCard label="LLM %" value={data.llmGeneralRatio} />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <KpiCard label="Reused Rows" value={data.reuse.reusedRows} />
        <KpiCard label="Total Reuse" value={data.reuse.totalReuse} />
        <KpiCard label="Challenges" value={data.challenges.total} icon={<AlertTriangle className="w-4 h-4" />} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Coverage Chart</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.coverageByTopic || []}>
                <XAxis dataKey="topic" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" fill="#2563eb" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Confidence Chart</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.confidenceBuckets || []}>
                <XAxis dataKey="bucket" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" fill="#16a34a" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Source Mix Chart</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={data.sourceMix || []} dataKey="count" nameKey="sourceType" outerRadius={90} label>
                  {(data.sourceMix || []).map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Risk Mix Chart</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={data.riskMix || []} dataKey="count" nameKey="risk" outerRadius={90} label>
                  {(data.riskMix || []).map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Coverage by Topic */}
      <Card>
        <CardHeader>
          <CardTitle>Coverage by Topic</CardTitle>
        </CardHeader>
        <CardContent>
          {data.coverageByTopic?.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Topic</TableHead>
                  <TableHead className="text-right">Count</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.coverageByTopic.map((item) => (
                  <TableRow key={item.topic}>
                    <TableCell className="font-medium">{item.topic}</TableCell>
                    <TableCell className="text-right">
                      <Badge variant="secondary">{item.count}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No topic data</p>
          )}
        </CardContent>
      </Card>

      {/* Confidence Distribution */}
      <Card>
        <CardHeader>
          <CardTitle>Confidence Distribution</CardTitle>
        </CardHeader>
        <CardContent>
          {data.confidenceBuckets?.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Bucket</TableHead>
                  <TableHead className="text-right">Count</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.confidenceBuckets.map((item) => (
                  <TableRow key={item.bucket}>
                    <TableCell className="font-medium">{item.bucket}</TableCell>
                    <TableCell className="text-right">
                      <Badge
                        variant={
                          item.bucket === '81-100' ? 'default' :
                          item.bucket === '61-80' ? 'secondary' :
                          item.bucket === '41-60' ? 'outline' : 'destructive'
                        }
                      >
                        {item.count}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No confidence data</p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Source Mix */}
        <Card>
          <CardHeader>
            <CardTitle>Source Mix</CardTitle>
          </CardHeader>
          <CardContent>
            {data.sourceMix?.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source Type</TableHead>
                    <TableHead className="text-right">Count</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.sourceMix.map((item) => (
                    <TableRow key={item.sourceType}>
                      <TableCell className="font-medium">{item.sourceType}</TableCell>
                      <TableCell className="text-right">
                        <Badge variant="outline">{item.count}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">No source data</p>
            )}
          </CardContent>
        </Card>

        {/* Trust Label Mix */}
        <Card>
          <CardHeader>
            <CardTitle>Trust Label Mix</CardTitle>
          </CardHeader>
          <CardContent>
            {data.trustLabelMix?.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trust Label</TableHead>
                    <TableHead className="text-right">Count</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.trustLabelMix.map((item) => (
                    <TableRow key={item.trustLabel}>
                      <TableCell className="font-medium">
                        <span className="flex items-center gap-2">
                          <Shield className="w-3 h-3" />
                          {item.trustLabel}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge variant="outline">{item.count}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">No trust data</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Risk Mix */}
      <Card>
        <CardHeader>
          <CardTitle>Risk Mix</CardTitle>
        </CardHeader>
        <CardContent>
          {data.riskMix?.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Risk Level</TableHead>
                  <TableHead className="text-right">Count</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.riskMix.map((item) => (
                  <TableRow key={item.risk}>
                    <TableCell className="font-medium">
                      <Badge
                        variant={
                          item.risk === 'critical' ? 'destructive' :
                          item.risk === 'high' ? 'destructive' :
                          item.risk === 'medium' ? 'outline' : 'secondary'
                        }
                      >
                        {item.risk}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">{item.count}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No risk data</p>
          )}
        </CardContent>
      </Card>

      {/* Top Reused Queries */}
      <Card>
        <CardHeader>
          <CardTitle>Top Reused Queries</CardTitle>
        </CardHeader>
        <CardContent>
          {data.topReused?.length > 0 ? (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Topic</TableHead>
                    <TableHead>Reuse</TableHead>
                    <TableHead>Confidence</TableHead>
                    <TableHead>Trust</TableHead>
                    <TableHead>Question</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.topReused.map((row, i) => (
                    <TableRow key={i}>
                      <TableCell>{row.topic}</TableCell>
                      <TableCell>
                        <Badge>{row.reusedCount}</Badge>
                      </TableCell>
                      <TableCell>{row.confidence.toFixed(2)}</TableCell>
                      <TableCell>{row.trustLabel ?? '-'}</TableCell>
                      <TableCell className="max-w-xs truncate">{row.question}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-2">
                Generated: {generatedAt}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No reused queries</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
