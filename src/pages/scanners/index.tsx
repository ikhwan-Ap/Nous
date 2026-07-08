// Scanners Page - Security scanner reports and findings

import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { ScannersResponse, ScannerReport, ScannerDetailResponse } from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Shield, AlertTriangle, Info, X } from 'lucide-react';

function formatAge(hours: number) {
  if (hours < 1) return 'just now';
  if (hours < 24) return `${Math.round(hours)}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export function ScannersPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [selectedReport, setSelectedReport] = useState<ScannerReport | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [searchFilter, setSearchFilter] = useState('');
  const pageSize = 20;

  const scannersQuery = useQuery({
    queryKey: ['scanners', activeProject],
    queryFn: () => fetchWithAuth<ScannersResponse>(withProjectSlug('/api/scanners')),
    enabled: !!activeProject,
    staleTime: 60000,
    refetchInterval: 120000,
  });

  const detailQuery = useQuery({
    queryKey: ['scanner-detail', activeProject, selectedReport?.id, currentPage],
    queryFn: () =>
      fetchWithAuth<ScannerDetailResponse>(
        withProjectSlug(
          `/api/scanners?id=${selectedReport!.id}&limit=${pageSize}&page=${currentPage}`
        )
      ),
    enabled: !!selectedReport && !!activeProject,
  });

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedReport]);

  if (scannersQuery.isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (scannersQuery.isError)
    return <ErrorAlert message={scannersQuery.error?.message || 'Failed to load scanners'} />;

  const reports = scannersQuery.data?.reports || [];
  const filteredReports = searchFilter
    ? reports.filter(
        (r) =>
          (r.name ?? r.id).toLowerCase().includes(searchFilter.toLowerCase()) ||
          r.shape.toLowerCase().includes(searchFilter.toLowerCase())
      )
    : reports;

  const totals = reports.reduce(
    (acc, r) => {
      acc.findings += r.totals.findings;
      acc.critical += r.totals.critical;
      acc.high += r.totals.high;
      acc.medium += r.totals.medium;
      acc.low += r.totals.low;
      acc.info += r.totals.info;
      return acc;
    },
    { findings: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  );

  const findings = detailQuery.data?.findings || [];
  const totalFindings = selectedReport?.totals.findings || 0;
  const totalPages = Math.ceil(totalFindings / pageSize) || 1;

  const getSeverityVariant = (severity: string) => {
    if (severity === 'critical') return 'error';
    if (severity === 'high') return 'warning';
    if (severity === 'medium') return 'info';
    return 'neutral';
  };

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-4 lg:grid-cols-7">
        <KpiCard label="Scanners" value={reports.length} icon={<Shield className="w-4 h-4" />} />
        <KpiCard label="Total" value={totals.findings} />
        <KpiCard label="Critical" value={totals.critical || '-'} icon={<AlertTriangle className="w-4 h-4" />} />
        <KpiCard label="High" value={totals.high || '-'} />
        <KpiCard label="Medium" value={totals.medium || '-'} />
        <KpiCard label="Low" value={totals.low || '-'} />
        <KpiCard label="Info" value={totals.info || '-'} icon={<Info className="w-4 h-4" />} />
      </div>

      {/* Search */}
      <div className="flex gap-2 items-center">
        <Input
          type="text"
          placeholder="Filter scanners..."
          value={searchFilter}
          onChange={(e) => setSearchFilter(e.target.value)}
          className="max-w-xs"
        />
        <span className="text-sm text-muted-foreground">
          {filteredReports.length} of {reports.length} scanners
        </span>
      </div>

      {/* Reports Table */}
      {filteredReports.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-muted-foreground text-center">No scanner reports found</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left p-2 w-1/4">Name</th>
                    <th className="text-left p-2">Shape</th>
                    <th className="text-left p-2">Age</th>
                    <th className="text-left p-2">Severity</th>
                    <th className="text-right p-2">Findings</th>
                    <th className="p-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReports.map((report) => (
                    <tr
                      key={report.id}
                      className="border-b hover:bg-muted/50 cursor-pointer"
                      onClick={() => setSelectedReport(report)}
                    >
                      <td className="p-2 font-medium">{report.name ?? report.id}</td>
                      <td className="p-2">
                        <StatusBadge status={report.shape} variant="neutral" />
                      </td>
                      <td className="p-2 text-muted-foreground">{formatAge(report.ageHours)}</td>
                      <td className="p-2">
                        <div className="flex gap-1 flex-wrap">
                          {report.totals.critical > 0 && (
                            <StatusBadge
                              status={`${report.totals.critical}C`}
                              variant="error"
                            />
                          )}
                          {report.totals.high > 0 && (
                            <StatusBadge
                              status={`${report.totals.high}H`}
                              variant="warning"
                            />
                          )}
                          {report.totals.medium > 0 && (
                            <StatusBadge
                              status={`${report.totals.medium}M`}
                              variant="info"
                            />
                          )}
                          {report.totals.low > 0 && (
                            <StatusBadge
                              status={`${report.totals.low}L`}
                              variant="neutral"
                            />
                          )}
                        </div>
                      </td>
                      <td className="p-2 text-right font-mono">{report.totals.findings}</td>
                      <td className="p-2">
                        <Button size="sm" variant="ghost">
                          View
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Detail Modal */}
      {selectedReport && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-background rounded-lg shadow-lg w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col m-4">
            <Card className="border-0 shadow-none">
              <CardHeader className="pb-4">
                <div className="flex justify-between items-start">
                  <div>
                    <CardTitle>{selectedReport.name ?? selectedReport.id}</CardTitle>
                    <p className="text-sm text-muted-foreground mt-1">
                      {selectedReport.shape} • {formatAge(selectedReport.ageHours)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedReport(null)}
                    aria-label="Close"
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
                <div className="flex gap-4 text-sm mt-2">
                  <span className="text-red-600 font-medium">
                    {selectedReport.totals.critical} Critical
                  </span>
                  <span className="text-yellow-600 font-medium">
                    {selectedReport.totals.high} High
                  </span>
                  <span>{selectedReport.totals.medium} Medium</span>
                  <span className="text-muted-foreground">
                    {selectedReport.totals.low} Low
                  </span>
                </div>
              </CardHeader>

              <CardContent className="overflow-auto flex-1">
                {detailQuery.isLoading ? (
                  <LoadingSkeleton type="table" count={5} />
                ) : detailQuery.isError ? (
                  <ErrorAlert
                    message={detailQuery.error?.message || 'Error loading findings'}
                  />
                ) : findings.length === 0 ? (
                  <p className="text-green-600 text-center py-4">
                    No findings in this report
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-background">
                        <tr className="border-b">
                          <th className="text-left p-2 w-24">Severity</th>
                          <th className="text-left p-2">Message</th>
                          <th className="text-left p-2 w-1/4">File</th>
                          <th className="text-left p-2 w-16">Line</th>
                        </tr>
                      </thead>
                      <tbody>
                        {findings.map((f, i) => (
                          <tr key={i} className="border-b hover:bg-muted/50">
                            <td className="p-2">
                              <StatusBadge
                                status={f.severity}
                                variant={getSeverityVariant(f.severity) as any}
                              />
                            </td>
                            <td className="p-2">{f.message ?? f.category ?? '-'}</td>
                            <td className="p-2 font-mono text-xs truncate" title={f.file ?? ''}>
                              {f.file ?? '-'}
                            </td>
                            <td className="p-2 text-muted-foreground">{f.line ?? '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {totalPages > 1 && (
                  <div className="flex justify-between items-center mt-4 pt-4 border-t">
                    <div className="text-sm text-muted-foreground">
                      Page {currentPage} of {totalPages} ({totalFindings} findings)
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        disabled={currentPage === 1}
                      >
                        Previous
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        disabled={currentPage === totalPages}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>

              <div className="flex justify-end p-4 border-t">
                <Button size="sm" onClick={() => setSelectedReport(null)}>
                  Close
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
