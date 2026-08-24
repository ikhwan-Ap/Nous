// Attention Page - live alert review with inline details

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, ChevronDown, ChevronUp, Info } from 'lucide-react';
import { format } from 'date-fns';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { Alert, AlertsResponse } from '@/types';
import { SolidBadge } from '@/components/shared/SolidBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { deriveKpis, filterAlerts, severityVariant, statusVariant } from './alertVisuals';

type StatusFilter = 'open' | 'acknowledged' | 'resolved' | 'dismissed' | 'all';
type SeverityFilter = 'critical' | 'high' | 'medium' | 'low' | 'all';

const PAGE_SIZE = 15;

function SeverityIcon({ severity }: { severity: Alert['severity'] }) {
  const className = 'size-4 shrink-0';
  if (severity === 'critical') return <AlertCircle className={className} aria-hidden="true" />;
  if (severity === 'high') return <AlertTriangle className={className} aria-hidden="true" />;
  return <Info className={className} aria-hidden="true" />;
}

export function AlertsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [searchFilter, setSearchFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);

  const buildAlertsUrl = () => {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (severityFilter !== 'all') params.set('severity', severityFilter);
    params.set('limit', String(PAGE_SIZE));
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
    setExpandedAlertId(null);
  }, [statusFilter, severityFilter, searchFilter]);

  if (!activeProject) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-5">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">Attention</h1>
          <p className="mt-1 text-sm text-muted-foreground">Live alert review for the active project.</p>
        </div>
        <Card className="border-dashed shadow-none">
          <CardContent className="px-6 py-12 text-center">
            <Info className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
            <h2 className="mt-3 text-sm font-medium text-foreground">Select a project to view attention items</h2>
            <p className="mt-1 text-sm text-muted-foreground">Alert data is unavailable until a project is active.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (alertsQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (alertsQuery.isError) return <ErrorAlert message={alertsQuery.error?.message || 'Failed to load live alerts'} />;

  const alerts = alertsQuery.data?.alerts ?? [];
  const filteredAlerts = filterAlerts(alerts, searchFilter);
  const kpis = deriveKpis(alerts);
  const isFiltered = statusFilter !== 'all' || severityFilter !== 'all' || searchFilter.trim().length > 0;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <header className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Live signal review</p>
          <h1 className="mt-1 text-lg font-semibold tracking-tight text-foreground">Attention</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {kpis.total} loaded {kpis.total === 1 ? 'alert' : 'alerts'} on this page · {kpis.open} open · {kpis.acknowledged} acknowledged
          </p>
        </div>
        <p className="text-xs text-muted-foreground">Status changes are unavailable in this view.</p>
      </header>

      <Card className="border-border/80 shadow-sm">
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
            <div className="min-w-0 flex-1">
              <Label htmlFor="alert-search" className="text-xs font-medium text-muted-foreground">Search loaded alerts</Label>
              <Input
                id="alert-search"
                className="mt-1.5"
                placeholder="Search summary, source, or event type"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:w-[340px]">
              <div>
                <Label htmlFor="alert-status" className="text-xs font-medium text-muted-foreground">Status</Label>
                <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}>
                  <SelectTrigger id="alert-status" className="mt-1.5"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="open">Open</SelectItem>
                    <SelectItem value="acknowledged">Acknowledged</SelectItem>
                    <SelectItem value="resolved">Resolved</SelectItem>
                    <SelectItem value="dismissed">Dismissed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="alert-severity" className="text-xs font-medium text-muted-foreground">Severity</Label>
                <Select value={severityFilter} onValueChange={(value) => setSeverityFilter(value as SeverityFilter)}>
                  <SelectTrigger id="alert-severity" className="mt-1.5"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All severities</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="low">Low</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <section aria-labelledby="attention-list-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3 px-1">
          <h2 id="attention-list-heading" className="text-sm font-semibold text-foreground">
            {filteredAlerts.length} {filteredAlerts.length === 1 ? 'record' : 'records'} shown
          </h2>
          <p className="text-xs text-muted-foreground">{kpis.critical} critical · {kpis.high} high in loaded records</p>
        </div>

        {filteredAlerts.length === 0 ? (
          <Card className="border-dashed shadow-none">
            <CardContent className="px-6 py-12 text-center">
              <Info className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
              <h3 className="mt-3 text-sm font-medium text-foreground">{isFiltered ? 'No alerts match these filters' : 'No live alerts returned'}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {isFiltered ? 'Change the search or filters to review other loaded alerts.' : 'The active project has no alert records on this page.'}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {filteredAlerts.map((alert) => {
              const isExpanded = expandedAlertId === alert.id;
              const detailId = `alert-detail-${alert.id}`;
              return (
                <Card key={alert.id} className="overflow-hidden border-border/80 shadow-sm transition-shadow hover:shadow-md">
                  <CardContent className="p-0">
                    <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <SolidBadge variant={severityVariant(alert.severity)}>{alert.severity}</SolidBadge>
                          <SolidBadge variant={statusVariant(alert.status)}>{alert.status}</SolidBadge>
                          <span className="text-xs text-muted-foreground">{format(new Date(alert.created_at), 'MMM d, yyyy · HH:mm')}</span>
                        </div>
                        <div className="mt-3 flex min-w-0 items-start gap-2">
                          <span className="mt-0.5 text-muted-foreground"><SeverityIcon severity={alert.severity} /></span>
                          <div className="min-w-0">
                            <h3 className="font-medium text-foreground">{alert.source}</h3>
                            {alert.event_type && <p className="mt-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{alert.event_type}</p>}
                            <p className="mt-2 text-sm leading-6 text-foreground">{alert.summary}</p>
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-full shrink-0 gap-1.5 sm:w-auto"
                        aria-expanded={isExpanded}
                        aria-controls={detailId}
                        aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${alert.summary}`}
                        onClick={() => setExpandedAlertId((current) => (current === alert.id ? null : alert.id))}
                      >
                        {isExpanded ? 'Hide details' : 'View details'}
                        {isExpanded ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
                      </Button>
                    </div>

                    {isExpanded && (
                      <div id={detailId} role="region" aria-label={`Details for ${alert.summary}`} className="border-t border-border bg-muted/30 px-4 py-4 sm:px-5">
                        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(16rem,0.85fr)]">
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Alert detail</h4>
                            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">{alert.detail || 'No additional detail is available for this alert.'}</p>
                          </div>
                          <dl className="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-4 gap-y-2 text-sm">
                            <dt className="text-muted-foreground">Alert ID</dt>
                            <dd className="break-all font-mono text-xs text-foreground">{alert.id}</dd>
                            <dt className="text-muted-foreground">Received</dt>
                            <dd className="text-foreground">{format(new Date(alert.created_at), 'MMM d, yyyy · HH:mm')}</dd>
                            {alert.acknowledged_by && <>
                              <dt className="text-muted-foreground">Acknowledged by</dt>
                              <dd className="text-foreground">{alert.acknowledged_by}</dd>
                            </>}
                          </dl>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <Card className="border-border/80 shadow-sm">
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <p className="text-sm text-muted-foreground">Page {page} · {filteredAlerts.length} shown from {alerts.length} loaded on this page</p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1}>Previous page</Button>
            <Button size="sm" variant="outline" onClick={() => setPage((current) => current + 1)} disabled={alerts.length < PAGE_SIZE}>Next page</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
