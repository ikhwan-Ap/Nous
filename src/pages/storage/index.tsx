// Storage Page - DB storage summary, audit events, install info

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { KpiCard } from '@/components/shared/KpiCard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Database, HardDrive, FileText } from 'lucide-react';

export function StoragePage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const controlQuery = useQuery({
    queryKey: ['storage-control'],
    queryFn: () => fetchWithAuth('/api/control-room/health'),
  });

  const healthQuery = useQuery({
    queryKey: ['storage-health'],
    queryFn: () => fetchWithAuth('/api/health'),
  });

  const auditQuery = useQuery({
    queryKey: ['storage-audit', activeProject],
    queryFn: () =>
      fetchWithAuth<{ events: any[] }>(
        withProjectSlug('/api/audit/events?limit=50')
      ),
    enabled: !!activeProject,
  });

  const summaryQuery = useQuery({
    queryKey: ['storage-summary', activeProject],
    queryFn: () =>
      fetchWithAuth<any>(withProjectSlug('/api/storage/summary')),
    enabled: !!activeProject,
  });

  const isLoading = controlQuery.isLoading || auditQuery.isLoading || summaryQuery.isLoading;
  const isError = controlQuery.isError || summaryQuery.isError;

  if (isLoading) return <LoadingSkeleton type="card" count={3} />;
  if (isError)
    return <ErrorAlert message={controlQuery.error?.message || summaryQuery.error?.message || 'Failed to load storage'} />;

  const control = controlQuery.data;
  const local = (control as any)?.local || {};
  const summary = (summaryQuery.data as any)?.summary || summaryQuery.data || {};
  const dbCounts = summary.db || {};
  const fileCounts = summary.file || {};
  const health = healthQuery.data as any;
  const events = (auditQuery.data?.events || []).slice(0, 10);

  const storageTable = [
    { source: 'llm_metrics (DB)', count: dbCounts.llmMetrics ?? '—' },
    { source: 'workspace_sessions (DB)', count: dbCounts.sessions ?? '—' },
    { source: 'risk_heuristic_logs (DB)', count: dbCounts.riskLogs ?? '—' },
    { source: 'feedback (DB)', count: dbCounts.feedback ?? '—' },
    { source: 'alerts (DB)', count: dbCounts.alerts ?? '—' },
    { source: `projects/${activeProject}/runtime/audit/ledger.jsonl`, count: fileCounts.auditEvents ?? '—' },
  ];

  const installTable = [
    { label: 'DB Configured', value: local.databaseConfigured },
    { label: 'Audit Directory', value: local.auditDirectory },
    { label: 'Backup Directory', value: local.backupDirectory },
    { label: 'n8n Workflow Directory', value: local.n8nWorkflowDirectory },
    { label: 'Backup Count', value: (control as any)?.backup?.count ?? 0 },
    { label: 'Safe Mode', value: (control as any)?.safe },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Audit Events" value={fileCounts.auditEvents ?? '—'} icon={<FileText className="w-4 h-4" />} />
        <KpiCard label="LLM Metrics" value={dbCounts.llmMetrics ?? '—'} icon={<Database className="w-4 h-4" />} />
        <KpiCard label="Sessions" value={dbCounts.sessions ?? '—'} icon={<Database className="w-4 h-4" />} />
        <KpiCard label="Risk Logs" value={dbCounts.riskLogs ?? '—'} />
        <KpiCard label="Alerts" value={dbCounts.alerts ?? '—'} />
        <KpiCard label="Feedback" value={dbCounts.feedback ?? '—'} />
      </div>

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

      {/* Install Info */}
      <Card>
        <CardHeader>
          <CardTitle>Hermes Install (global)</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableBody>
              {installTable.map((row) => (
                <TableRow key={row.label}>
                  <TableCell className="font-semibold">{row.label}</TableCell>
                  <TableCell>
                    {typeof row.value === 'boolean' ? (
                      <StatusBadge
                        status={row.value ? 'YES' : 'NO'}
                        variant={row.value ? 'success' : 'error'}
                      />
                    ) : (
                      row.value
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground mt-2">
            These flags describe Hermes install itself. They do not change per project.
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
              <li><b>llm_metrics</b> — role, model, latency, tokens, status</li>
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
              <li><b>projects/&lt;slug&gt;/runtime/evidence/*</b> — tool/composer evidence</li>
              <li><b>projects/&lt;slug&gt;/runtime/registry/*</b> — registry indexes</li>
              <li><b>Hermes/*</b> — global/generated compatibility area</li>
              <li><b>audit/ledger.jsonl</b> — generated aggregate (legacy)</li>
            </ul>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base">Storage Status</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <p>Health: <StatusBadge status={health?.status || 'unknown'} variant={health?.status === 'ok' ? 'success' : 'warning'} /></p>
            <p>Runtime: <span className="font-mono text-xs">{health?.runtime || '—'}</span></p>
            <p>Mode: <span className="font-mono text-xs">{health?.mode || '—'}</span></p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Kapan Data Baru Masuk</CardTitle></CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li>Composer/ask selesai dan lolos critic</li>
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
              <li><b>assistant_knowledge</b> = low-trust learned answer</li>
              <li><b>audit/evidence</b> = proof trail</li>
            </ul>
          </CardContent>
        </Card>
      </div>

      {/* Recent Audit Events */}
      {events.length > 0 && (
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
                {events.map((e, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs">{e.ts}</TableCell>
                    <TableCell>{e.source}</TableCell>
                    <TableCell>{e.eventType}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={e.severity}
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
