// Alerts Page - Alert management and acknowledgement

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { AlertsResponse } from '@/types';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertCircle, AlertTriangle, Info } from 'lucide-react';
import { format } from 'date-fns';

type StatusFilter = 'open' | 'acknowledged' | 'resolved' | 'dismissed' | 'all';
type SeverityFilter = 'critical' | 'high' | 'medium' | 'low' | 'all';

export function AlertsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [searchFilter, setSearchFilter] = useState('');
  const [page, setPage] = useState(1);
  const limit = 15;

  const buildAlertsUrl = () => {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (severityFilter !== 'all') params.set('severity', severityFilter);
    params.set('limit', String(limit));
    params.set('page', String(page));
    return withProjectSlug(`/api/alerts?${params.toString()}`, activeProject);
  };

  const alertsQuery = useQuery({
    queryKey: ['alerts', activeProject, statusFilter, severityFilter, page],
    queryFn: () => fetchWithAuth<AlertsResponse>(buildAlertsUrl()),
    enabled: !!activeProject,
    staleTime: 30000,
  });

  useEffect(() => {
    setPage(1);
  }, [statusFilter, severityFilter, searchFilter]);

  if (alertsQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (alertsQuery.isError)
    return <ErrorAlert message={alertsQuery.error?.message || 'Failed to load alerts'} />;

  const alerts = alertsQuery.data?.alerts ?? [];
  const filteredAlerts = searchFilter
    ? alerts.filter(
        (a) =>
          a.summary.toLowerCase().includes(searchFilter.toLowerCase()) ||
          a.source.toLowerCase().includes(searchFilter.toLowerCase()) ||
          (a.event_type ?? '').toLowerCase().includes(searchFilter.toLowerCase())
      )
    : alerts;

  const kpis = {
    open: alerts.filter((a) => a.status === 'open').length,
    acknowledged: alerts.filter((a) => a.status === 'acknowledged').length,
    critical: alerts.filter((a) => a.severity === 'critical').length,
    high: alerts.filter((a) => a.severity === 'high').length,
    total: alerts.length,
  };

  const getSeverityIcon = (severity: string) => {
    if (severity === 'critical') return <AlertCircle className="w-4 h-4" />;
    if (severity === 'high') return <AlertTriangle className="w-4 h-4" />;
    return <Info className="w-4 h-4" />;
  };

  const getSeverityVariant = (severity: string) => {
    if (severity === 'critical') return 'error';
    if (severity === 'high') return 'warning';
    if (severity === 'medium') return 'info';
    return 'neutral';
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-base font-medium text-foreground">Alerts</h1>
        {/* One status line rather than a card grid: these are five readings of
            the same list, not five independent measures. */}
        <p className="mt-1 text-[13px] text-muted-foreground">
          {kpis.open} open · {kpis.acknowledged} acknowledged · {kpis.critical} critical · {kpis.high} high ·{' '}
          {kpis.total} total
        </p>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-4 items-end">
            <div className="flex-1 min-w-[200px]">
              <Label htmlFor="search">Search</Label>
              <Input
                id="search"
                placeholder="Search alerts..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
              />
            </div>
            <div className="w-[150px]">
              <Label htmlFor="status">Status</Label>
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
                <SelectTrigger id="status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="open">Open</SelectItem>
                  <SelectItem value="acknowledged">Acknowledged</SelectItem>
                  <SelectItem value="resolved">Resolved</SelectItem>
                  <SelectItem value="dismissed">Dismissed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="w-[150px]">
              <Label htmlFor="severity">Severity</Label>
              <Select value={severityFilter} onValueChange={(v) => setSeverityFilter(v as SeverityFilter)}>
                <SelectTrigger id="severity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="critical">Critical</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="low">Low</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Alert List */}
      {filteredAlerts.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-muted-foreground text-center">No alerts match current filter</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredAlerts.map((alert) => (
            <Card key={alert.id} className="hover:shadow-md transition-shadow">
              <CardContent className="pt-6">
                <div className="flex justify-between items-start gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-2">
                      <span className="text-xs text-muted-foreground">
                        {format(new Date(alert.created_at), 'MMM d, HH:mm')}
                      </span>
                      <StatusBadge
                        status={alert.severity}
                        variant={getSeverityVariant(alert.severity) as any}
                      />
                      <StatusBadge status={alert.status} />
                    </div>
                    <h4 className="font-medium flex items-center gap-2">
                      {getSeverityIcon(alert.severity)}
                      {alert.source}
                      {alert.event_type && <span className="text-muted-foreground">— {alert.event_type}</span>}
                    </h4>
                    <p className="text-sm mt-1">{alert.summary}</p>
                    {alert.detail && (
                      <p className="text-xs text-muted-foreground mt-1">{alert.detail}</p>
                    )}
                    {alert.acknowledged_by && (
                      <p className="text-xs text-green-600 mt-2">
                        Acknowledged by {alert.acknowledged_by}
                      </p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Summary + Pagination */}
      <Card>
        <CardContent className="pt-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              Page {page} · {filteredAlerts.length} alerts on this page
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
              >
                ← Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPage((p) => p + 1)}
                disabled={filteredAlerts.length < limit}
              >
                Next →
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
