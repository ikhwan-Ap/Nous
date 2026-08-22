// Storage Page - DB storage summary, audit events, install info

import { useQuery } from '@tanstack/react-query';
import { describeApiFailure, fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Database, HardDrive, FileText } from 'lucide-react';

interface AuditEvent {
  ts?: string | number;
  source?: string;
  eventType?: string;
  severity?: string;
  summary?: string;
}

interface StorageSummary {
  db?: { sessions?: number | null; riskLogs?: number | null; feedback?: number | null; alerts?: number | null };
  file?: { auditEvents?: number | null };
}

interface StorageControl {
  local?: Record<string, boolean>;
  backup?: { count?: number };
  safe?: boolean;
}

interface HealthData {
  status?: string;
  runtime?: string;
  mode?: string;
}

export function StoragePage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const controlQuery = useQuery({
    queryKey: ['storage-control'],
    queryFn: () => fetchWithAuth<StorageControl>('/api/control-room/health'),
  });

  const healthQuery = useQuery({
    queryKey: ['storage-health'],
    queryFn: () => fetchWithAuth<HealthData>('/api/health'),
  });

  const auditQuery = useQuery({
    queryKey: ['storage-audit', activeProject],
    queryFn: () =>
      fetchWithAuth<{ events: AuditEvent[]; ledger?: 'ready' | 'absent' }>(
        withProjectSlug('/api/audit/events?limit=50')
      ),
    enabled: !!activeProject,
  });

  const summaryQuery = useQuery({
    queryKey: ['storage-summary', activeProject],
    queryFn: () => fetchWithAuth<StorageSummary>(withProjectSlug('/api/storage/summary')),
    enabled: !!activeProject,
  });

  // Each feed owns its panel. A dead local dependency must not erase current data
  // from another one or read as an empty/successful result.
  const control = controlQuery.isSuccess ? controlQuery.data : null;
  const local = control?.local ?? {};
  const summary = summaryQuery.isSuccess ? summaryQuery.data : null;
  const dbCounts = summary?.db ?? {};
  const fileCounts = summary?.file ?? {};
  const events = auditQuery.isSuccess ? (auditQuery.data?.events ?? []).slice(0, 10) : null;
  const unavailable = (query: { isError: boolean }, value: number | null | undefined): string =>
    query.isError ? 'Unavailable' : value != null ? String(value) : '—';
  const flagStatus = (query: { isError: boolean }, value: boolean | undefined) => {
    if (query.isError) return <StatusBadge status="Unavailable" variant="warning" />;
    if (value === undefined) return <StatusBadge status="—" variant="neutral" />;
    return <StatusBadge status={value ? 'YES' : 'NO'} variant={value ? 'success' : 'error'} />;
  };

  const storageTable = [
    { source: 'workspace_sessions (DB)', count: unavailable(summaryQuery, dbCounts.sessions) },
    { source: 'risk_heuristic_logs (DB)', count: unavailable(summaryQuery, dbCounts.riskLogs) },
    { source: 'feedback (DB)', count: unavailable(summaryQuery, dbCounts.feedback) },
    { source: 'alerts (DB)', count: unavailable(summaryQuery, dbCounts.alerts) },
    { source: `projects/${activeProject}/runtime/audit/ledger.jsonl`, count: unavailable(summaryQuery, fileCounts.auditEvents) },
  ];

  const installTable = [
    { label: 'DB Configured', value: flagStatus(controlQuery, control ? local.databaseConfigured : undefined) },
    { label: 'Audit Directory', value: flagStatus(controlQuery, control ? local.auditDirectory : undefined) },
    { label: 'Backup Directory', value: flagStatus(controlQuery, control ? local.backupDirectory : undefined) },
    { label: 'n8n Workflow Directory', value: flagStatus(controlQuery, control ? local.n8nWorkflowDirectory : undefined) },
    { label: 'Backup Count', value: unavailable(controlQuery, control?.backup?.count) },
    { label: 'Safe Mode', value: flagStatus(controlQuery, control?.safe) },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
        <KpiCard label="Audit Events" value={unavailable(summaryQuery, fileCounts.auditEvents)} icon={<FileText className="w-4 h-4" />} />
        <KpiCard label="Sessions" value={unavailable(summaryQuery, dbCounts.sessions)} icon={<Database className="w-4 h-4" />} />
        <KpiCard label="Risk Logs" value={unavailable(summaryQuery, dbCounts.riskLogs)} />
        <KpiCard label="Alerts" value={unavailable(summaryQuery, dbCounts.alerts)} />
        <KpiCard label="Feedback" value={unavailable(summaryQuery, dbCounts.feedback)} />
      </div>

      {summaryQuery.isError && (
        <ErrorAlert title="Storage counts unavailable" message={describeApiFailure(summaryQuery.error)} />
      )}

      {/* Storage Table */}
      <Card>
        <CardHeader>
          <CardTitle>Project Runtime Storage — {activeProject}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-4">
            Canonical project-scoped runtime lives under{' '}
            <code className="text-xs bg-muted px-1 py-0.5 rounded">
              projects/{activeProject}/runtime/*
            </code>
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Source</TableHead>
                <TableHead>Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {storageTable.map((row) => (
                <TableRow key={row.source}>
                  <TableCell className="font-medium">{row.source}</TableCell>
                  <TableCell>
                    <StatusBadge status={String(row.count)} variant="info" />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {controlQuery.isError && (
        <ErrorAlert title="Install inspection unavailable" message={describeApiFailure(controlQuery.error)} />
      )}

      {/* Install Info */}
      <Card>
        <CardHeader>
          <CardTitle>Nous Install (global)</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableBody>
              {installTable.map((row) => (
                <TableRow key={row.label}>
                  <TableCell className="font-semibold">{row.label}</TableCell>
                  <TableCell>{row.value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground mt-2">
            These flags describe Nous install itself. They do not change per project.
          </p>
        </CardContent>
      </Card>

      {/* DB Schema Info */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Database className="w-4 h-4" /> Database Tables (PostgreSQL)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li><b>projects</b> — slug, name, topics, metadata</li>
              <li><b>workspace_sessions</b> — session, project, repo, branch</li>
              <li><b>audit_events</b> — source, type, severity, summary</li>
              <li><b>risk_logs</b> — project, level, gate, domain, reason</li>
              <li><b>feedback</b> — session, question, answer, rating</li>
              <li><b>knowledge</b> — question, answer, domain, confidence</li>
              <li><b>alerts</b> — severity, status, source, summary</li>
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <HardDrive className="w-4 h-4" /> File Storage (Local)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li><b>projects/&lt;slug&gt;/runtime/audit/ledger.jsonl</b> — canonical audit</li>
              <li><b>projects/&lt;slug&gt;/runtime/evidence/*</b> — bounded tool evidence</li>
              <li><b>projects/&lt;slug&gt;/runtime/registry/*</b> — registry indexes</li>
              <li><b>Nous/*</b> — global/generated compatibility area</li>
              <li><b>audit/ledger.jsonl</b> — generated aggregate (legacy)</li>
            </ul>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base">Storage Status</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            {healthQuery.isError ? (
              <ErrorAlert title="Health Unavailable" message={describeApiFailure(healthQuery.error)} />
            ) : !healthQuery.isSuccess ? (
              <LoadingSkeleton type="list" count={1} />
            ) : (
              <>
                <p>Health: <StatusBadge status={healthQuery.data.status ?? '—'} variant={healthQuery.data.status === 'ok' ? 'success' : 'warning'} /></p>
                <p>Runtime: <span className="font-mono text-xs">{healthQuery.data.runtime ?? '—'}</span></p>
                <p>Mode: <span className="font-mono text-xs">{healthQuery.data.mode ?? '—'}</span></p>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Kapan Data Baru Masuk</CardTitle></CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li>Answer selesai dan lolos critic</li>
              <li>Audit/event runtime tercatat</li>
              <li>Graphify/build/import memperbarui registry</li>
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Trust Quick</CardTitle></CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li><b>code/canonical</b> = source of truth</li>
              <li><b>memory</b> = bounded continuity, never current PASS proof</li>
              <li><b>audit/evidence</b> = proof trail</li>
            </ul>
          </CardContent>
        </Card>
      </div>

      {/* Recent Audit Events */}
      {!auditQuery.isError && !auditQuery.isSuccess ? (
        <LoadingSkeleton type="list" count={3} />
      ) : auditQuery.isError ? (
        <ErrorAlert title="Audit events unavailable" message={describeApiFailure(auditQuery.error)} />
      ) : events?.length === 0 ? (
        <Card>
          <CardHeader><CardTitle>Recent Audit Events</CardTitle></CardHeader>
          <CardContent>
            <p className="py-4 text-sm text-muted-foreground">
              {auditQuery.data.ledger === 'absent' ? 'No audit events have been recorded yet.' : 'No audit events match this project.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Recent Audit Events (10 terakhir)</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Summary</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events?.map((e, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs">{e.ts}</TableCell>
                    <TableCell>{e.source}</TableCell>
                    <TableCell>{e.eventType}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={e.severity ?? 'unknown'}
                        variant={
                          e.severity === 'error' ? 'error' :
                          e.severity === 'warn' ? 'warning' : 'success'
                        }
                      />
                    </TableCell>
                    <TableCell className="text-xs truncate max-w-xs">{e.summary}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
