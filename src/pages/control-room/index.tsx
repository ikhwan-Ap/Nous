// Control Room Page - Central control panel with health, projects, metrics, audit
// Chunk 1: Imports, state, functions, KPIs, diagnostics, import, runtime, graphify, learning loop

import { useState, useEffect } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import type {
  ControlRoomHealth,
  ProjectListResponse,
  SessionsResponse,
  TokenMetricsResponse,
  AuditEvent,
  RiskLog,
  LearningLoopStatus,
  GraphifyStatus,
} from '@/types';
import { KpiCard } from '@/components/shared/KpiCard';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ImportProjectCard } from './ImportProjectCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface ControlData {
  health: ControlRoomHealth | null;
  projects: ProjectListResponse | null;
  sessions: SessionsResponse | null;
  metrics: TokenMetricsResponse | null;
  audit: { events: AuditEvent[] } | null;
  risk: { logs: RiskLog[] } | null;
  learning: LearningLoopStatus | null;
  graphify: GraphifyStatus | null;
}

export function ControlRoomPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [data, setData] = useState<ControlData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [controlDiag, setControlDiag] = useState('');
  const [graphifyPath, setGraphifyPath] = useState('');
  const [auditPage, setAuditPage] = useState(0);
  const [riskPage, setRiskPage] = useState(0);
  const PAGE_SIZE = 10;

  const loadAllData = async () => {
    if (!activeProject) return;
    setLoading(true);
    setError(null);

    try {
      const results = await Promise.allSettled([
        fetchWithAuth<ControlRoomHealth>('/api/control-room/health'),
        fetchWithAuth<ProjectListResponse>('/api/project'),
        fetchWithAuth<SessionsResponse>(withProjectSlug('/api/sessions', activeProject)),
        fetchWithAuth<TokenMetricsResponse>(withProjectSlug('/api/metrics/tokens?days=1', activeProject)),
        fetchWithAuth<{ events: AuditEvent[] }>(withProjectSlug('/api/audit/events?limit=50', activeProject)),
        fetchWithAuth<{ logs: RiskLog[] }>(withProjectSlug('/api/risk/logs?limit=50', activeProject)),
        fetchWithAuth<LearningLoopStatus>(withProjectSlug('/api/control-room/learning-loop', activeProject)),
        fetchWithAuth<GraphifyStatus>(withProjectSlug('/api/graphify/status', activeProject)),
      ]);

      setData({
        health: results[0].status === 'fulfilled' ? results[0].value : null,
        projects: results[1].status === 'fulfilled' ? results[1].value : null,
        sessions: results[2].status === 'fulfilled' ? results[2].value : null,
        metrics: results[3].status === 'fulfilled' ? results[3].value : null,
        audit: results[4].status === 'fulfilled' ? results[4].value : null,
        risk: results[5].status === 'fulfilled' ? results[5].value : null,
        learning: results[6].status === 'fulfilled' ? results[6].value : null,
        graphify: results[7].status === 'fulfilled' ? results[7].value : null,
      });

      const names = ['health', 'projects', 'sessions', 'metrics', 'audit', 'risks', 'learning', 'graphify'];
      const errors = results
        .map((r, i) => (r.status === 'rejected' ? `${names[i]}: ${r.reason?.message || String(r.reason)}` : null))
        .filter(Boolean);
      setControlDiag(errors.join('\n'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const buildGraphify = async () => {
    if (!graphifyPath) return;
    try {
      await fetchWithAuth('/api/projects/build-graphify', {
        method: 'POST',
        body: JSON.stringify({ path: graphifyPath, projectSlug: activeProject }),
      });
      setGraphifyPath('');
      await loadAllData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  useEffect(() => {
    if (activeProject) loadAllData();
  }, [activeProject]);

  const projectsList = data?.projects?.projects || data?.projects?.known || [];
  const sessionsList = (data?.sessions as any)?.sessions || [];
  const fmtMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);

  if (loading) return <LoadingSkeleton type="card" count={3} />;

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-4 lg:grid-cols-8">
        <KpiCard label="Safe" value={data?.health ? (data.health.safe ? 'OK' : 'DEGRADED') : 'unavailable'} />
        <KpiCard label="Projects" value={projectsList.length} />
        <KpiCard label="Sessions" value={sessionsList.length} />
        <KpiCard label="Token Calls" value={data?.metrics?.summary?.totalCalls ?? 0} />
        <KpiCard label="Avg Latency" value={data?.metrics?.summary?.avgLatency ? Math.round(data.metrics.summary.avgLatency) + 'ms' : '0ms'} />
        <KpiCard label="Audit Events" value={data?.audit?.events?.length || 0} />
        <KpiCard label="Learning" value={data?.learning?.status ?? '-'} />
        <KpiCard label="Risk Logs" value={data?.risk?.logs?.length || 0} />
      </div>

      {error && <ErrorAlert message={error} />}

      {controlDiag && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Control Room Diagnostics</CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="text-xs bg-muted p-3 rounded overflow-auto whitespace-pre-wrap">{controlDiag}</pre>
          </CardContent>
        </Card>
      )}

      {/* Import Project */}
      <ImportProjectCard
        projectsRoot={data?.projects?.projectsRoot || ''}
        onImportSuccess={async () => loadAllData()}
      />

      {/* Runtime Boundary */}
      <Card>
        <CardHeader>
          <CardTitle>Runtime Boundary</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            <div className="rounded bg-muted p-3">
              <div className="font-semibold">Project-scoped canonical</div>
              <div className="font-mono text-xs mt-1">projects/{activeProject}/runtime/*</div>
              <p className="text-xs text-muted-foreground mt-1">
                Audit ledger, evidence, registry, Graphify state for active project.
              </p>
            </div>
            <div className="rounded bg-muted p-3">
              <div className="font-semibold">Global compatibility</div>
              <div className="font-mono text-xs mt-1">audit/ledger.jsonl · Nous/*</div>
              <p className="text-xs text-muted-foreground mt-1">
                Generated aggregate / legacy area. Cleanup waits for PM backup approval.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Graphify Evidence Graph */}
      <Card>
        <CardHeader>
          <CardTitle>Graphify Evidence Graph</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <Card className="bg-muted">
              <CardContent className="pt-6">
                <div className="text-sm font-semibold">Status</div>
                {data?.graphify ? (
                  <span className={`inline-block px-2 py-1 rounded text-xs ${data.graphify.available ? 'bg-emerald-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                    {data.graphify.available ? 'Available' : 'Not Built'}
                  </span>
                ) : (
                  <span className="inline-block px-2 py-1 bg-muted text-muted-foreground rounded text-xs">-</span>
                )}
              </CardContent>
            </Card>
            <Card className="bg-muted">
              <CardContent className="pt-6">
                <div className="text-sm font-semibold">Overview</div>
                <div className="text-xs text-muted-foreground">{data?.graphify?.nodes ?? 0} nodes, {data?.graphify?.edges ?? 0} edges</div>
              </CardContent>
            </Card>
          </div>
          <div className="flex gap-2">
            <Input
              type="text"
              value={graphifyPath}
              onChange={(e) => setGraphifyPath(e.target.value)}
              placeholder="Enter path for graphify"
              className="flex-1"
            />
            <Button onClick={buildGraphify} disabled={!graphifyPath}>
              Build
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Learning Loop */}
      <Card>
        <CardHeader>
          <CardTitle>Learning Loop</CardTitle>
        </CardHeader>
        <CardContent>
          {data?.learning ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b">
                      <td className="p-2">Status</td>
                      <td className="p-2">
                        <span className={`px-2 py-1 rounded text-xs ${data.learning.status === 'synced' ? 'bg-emerald-500 text-white' : data.learning.status === 'degraded' ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                          {data.learning.status ?? '—'}
                        </span>
                      </td>
                    </tr>
                    <tr className="border-b"><td className="p-2">Enabled</td><td className="p-2">{data.learning.enabled ? 'yes' : 'no'}</td></tr>
                    <tr className="border-b"><td className="p-2">Audit Events (24h)</td><td className="p-2 font-mono">{data.learning.auditEventsLast24h ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Feedback Inserted (24h)</td><td className="p-2 font-mono">{data.learning.feedbackInsertedLast24h ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Knowledge Inserted (24h)</td><td className="p-2 font-mono">{data.learning.knowledgeInsertedLast24h ?? '—'}</td></tr>
                  </tbody>
                </table>
              </div>
              {data.learning.status === 'db_disconnected' && (
                <p className="text-xs text-yellow-600 mt-2">DB tidak terhubung — event hanya tercatat ke file ledger. Cek NOUS_DATABASE_URL.</p>
              )}
              {data.learning.status === 'degraded' && (
                <p className="text-xs text-yellow-600 mt-2">Sebagian event audit belum masuk memory. Cek log ingest.</p>
              )}
              {data.learning.status === 'disabled' && (
                <p className="text-xs text-muted-foreground mt-2">Loop dimatikan via NOUS_LEARNING_LOOP_ENABLED=false.</p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No learning loop data</p>
          )}
        </CardContent>
      </Card>

      {/* ponytail: Local health, projects list, sessions, token metrics, audit ledger, risk logs */}
      {/* Local Health */}
      <Card>
        <CardHeader>
          <CardTitle>Local Health</CardTitle>
        </CardHeader>
        <CardContent>
          {data?.health ? (
            <>
              <div className="overflow-x-auto mb-4">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b"><td className="p-2">Status</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${data.health.status === 'ok' ? 'bg-green-500 text-white' : 'bg-yellow-500 text-white'}`}>{data.health.status ?? '—'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Active Project</td><td className="p-2">{activeProject}</td></tr>
                  </tbody>
                </table>
              </div>
              <h3 className="font-semibold text-sm mt-4 mb-2">Nous Install (global, not project runtime)</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b"><td className="p-2">Database Configured</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${data.health.local?.databaseConfigured ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{data.health.local?.databaseConfigured ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Audit Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${data.health.local?.auditDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{data.health.local?.auditDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Backup Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${data.health.local?.backupDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{data.health.local?.backupDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">n8n Workflow Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${data.health.local?.n8nWorkflowDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{data.health.local?.n8nWorkflowDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Backup Count</td><td className="p-2 font-mono">{data.health.backup?.count ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Backup Newest</td><td className="p-2 text-xs">{data.health.backup?.newest ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Backup Age (h)</td><td className="p-2 font-mono">{data.health.backup?.newestAgeHours != null ? Math.round(data.health.backup.newestAgeHours) : '—'}</td></tr>
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No health data</p>
          )}
        </CardContent>
      </Card>

      {/* Project List */}
      <Card>
        <CardHeader>
          <CardTitle>Projects</CardTitle>
        </CardHeader>
        <CardContent>
          {projectsList.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b"><th className="text-left p-2">Slug</th><th className="text-left p-2">Label</th><th className="text-left p-2">Root</th></tr></thead>
                <tbody>
                  {projectsList.map((proj: any) => (
                    <tr key={proj.slug} className="border-b">
                      <td className="p-2">{proj.slug}</td>
                      <td className="p-2">{proj.slug === '_nous' ? 'Nous Root / Global' : (proj.label || proj.name || proj.slug)}</td>
                      <td className="p-2"><span className={`px-2 py-1 rounded text-xs ${proj.rootExists === false ? 'bg-yellow-500 text-white' : 'bg-green-500 text-white'}`}>{proj.rootExists === false ? 'missing' : 'ok'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No projects</p>
          )}
        </CardContent>
      </Card>

      {/* Sessions Table */}
      <Card>
        <CardHeader>
          <CardTitle>Sessions</CardTitle>
        </CardHeader>
        <CardContent>
          {sessionsList.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b"><th className="text-left p-2">ID</th><th className="text-left p-2">Project</th><th className="text-left p-2">Created</th></tr></thead>
                <tbody>
                  {sessionsList.map((session: any) => (
                    <tr key={session.id} className="border-b">
                      <td className="p-2 font-mono text-xs">{session.id}</td>
                      <td className="p-2">{session.projectSlug}</td>
                      <td className="p-2">{new Date(session.created_at).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No sessions</p>
          )}
        </CardContent>
      </Card>

      {/* Token Metrics */}
      <Card>
        <CardHeader>
          <CardTitle>Token Metrics</CardTitle>
        </CardHeader>
        <CardContent>
          {data?.metrics?.summary ? (
            <>
              <div className="overflow-x-auto mb-4">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b"><td className="p-2">Total Calls</td><td className="p-2 font-mono">{data.metrics.summary.totalCalls ?? 0}</td></tr>
                    <tr className="border-b"><td className="p-2">Total Input</td><td className="p-2 font-mono">{data.metrics.summary.totalInput ?? 0}</td></tr>
                    <tr className="border-b"><td className="p-2">Total Output</td><td className="p-2 font-mono">{data.metrics.summary.totalOutput ?? 0}</td></tr>
                    <tr className="border-b"><td className="p-2">Avg Latency</td><td className="p-2 font-mono">{fmtMs(data.metrics.summary.avgLatency ?? 0)}</td></tr>
                    <tr className="border-b"><td className="p-2">Executor Calls</td><td className="p-2 font-mono">{data.metrics.safety?.executorCalls ?? 0}</td></tr>
                    <tr className="border-b"><td className="p-2">Errors</td><td className="p-2 font-mono">{data.metrics.safety?.errors ?? 0}</td></tr>
                    <tr className="border-b"><td className="p-2">Timeouts</td><td className="p-2 font-mono">{data.metrics.safety?.timeouts ?? 0}</td></tr>
                  </tbody>
                </table>
              </div>
              {data.metrics.summary.byRole && Object.keys(data.metrics.summary.byRole).length > 0 && (
                <>
                  <h3 className="font-semibold text-sm mb-2">By Role</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b"><th className="text-left p-2">Role</th><th className="text-left p-2">Calls</th><th className="text-left p-2">Input</th><th className="text-left p-2">Output</th></tr></thead>
                      <tbody>
                        {Object.entries(data.metrics.summary.byRole).map(([role, m]: [string, any]) => (
                          <tr key={role} className="border-b">
                            <td className="p-2"><span className="px-2 py-1 bg-muted rounded text-xs">{role}</span></td>
                            <td className="p-2">{m.count ?? 0}</td>
                            <td className="p-2">{m.input ?? 0}</td>
                            <td className="p-2">{m.output ?? 0}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Metrics unavailable</p>
          )}
        </CardContent>
      </Card>

      {/* Audit Ledger */}
      <Card>
        <CardHeader>
          <CardTitle>Audit Ledger</CardTitle>
        </CardHeader>
        <CardContent>
          {data?.audit?.events?.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b"><th className="text-left p-2">Time</th><th className="text-left p-2">Source</th><th className="text-left p-2">Type</th><th className="text-left p-2">Severity</th><th className="text-left p-2">Summary</th></tr></thead>
                  <tbody>
                    {data.audit.events.slice(auditPage * PAGE_SIZE, (auditPage + 1) * PAGE_SIZE).map((event: any, i: number) => (
                      <tr key={i} className="border-b">
                        <td className="p-2 text-xs whitespace-nowrap">{event.ts || (event.at ? new Date(event.at).toLocaleString() : '-')}</td>
                        <td className="p-2 text-xs">{event.source ?? '-'}</td>
                        <td className="p-2 text-xs">{event.eventType ?? event.event ?? '-'}</td>
                        <td className="p-2">
                          <span className={`px-2 py-1 rounded text-xs ${event.severity === 'critical' ? 'bg-destructive text-destructive-foreground' : event.severity === 'high' || event.severity === 'medium' ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                            {(event.severity ?? 'low').toUpperCase()}
                          </span>
                        </td>
                        <td className="p-2 text-sm max-w-xs truncate">{event.summary ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between mt-3">
                <span className="text-xs text-muted-foreground">
                  {auditPage * PAGE_SIZE + 1}–{Math.min((auditPage + 1) * PAGE_SIZE, data.audit.events.length)} of {data.audit.events.length}
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setAuditPage((p) => Math.max(0, p - 1))} disabled={auditPage === 0}>← Prev</Button>
                  <Button size="sm" variant="outline" onClick={() => setAuditPage((p) => p + 1)} disabled={(auditPage + 1) * PAGE_SIZE >= data.audit.events.length}>Next →</Button>
                </div>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No audit events</p>
          )}
        </CardContent>
      </Card>

      {/* Risk Logs */}
      <Card>
        <CardHeader>
          <CardTitle>Risk Logs</CardTitle>
        </CardHeader>
        <CardContent>
          {data?.risk?.logs?.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b"><th className="text-left p-2">Project</th><th className="text-left p-2">Risk</th><th className="text-left p-2">Gate</th><th className="text-left p-2">Domain</th><th className="text-left p-2">Path</th><th className="text-left p-2">Reason</th></tr></thead>
                  <tbody>
                    {data.risk.logs.slice(riskPage * PAGE_SIZE, (riskPage + 1) * PAGE_SIZE).map((log: any, i: number) => (
                      <tr key={i} className="border-b">
                        <td className="p-2 text-xs">{log.projectSlug ?? '-'}</td>
                        <td className="p-2">
                          <span className={`px-2 py-1 rounded text-xs ${log.riskLevel === 'critical' || log.level === 'error' ? 'bg-red-500 text-white' : log.riskLevel === 'high' ? 'bg-yellow-500 text-white' : 'bg-yellow-400 text-white'}`}>
                            {(log.riskLevel ?? log.level ?? 'low').toUpperCase()}
                          </span>
                        </td>
                        <td className="p-2 text-xs">{log.policyGate ?? '-'}</td>
                        <td className="p-2 text-xs">{log.matchedDomain ?? '-'}</td>
                        <td className="p-2 text-xs font-mono max-w-xs truncate">{log.path ?? '-'}</td>
                        <td className="p-2 text-sm">{log.reason ?? log.message ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between mt-3">
                <span className="text-xs text-muted-foreground">
                  {riskPage * PAGE_SIZE + 1}–{Math.min((riskPage + 1) * PAGE_SIZE, data.risk.logs.length)} of {data.risk.logs.length}
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setRiskPage((p) => Math.max(0, p - 1))} disabled={riskPage === 0}>← Prev</Button>
                  <Button size="sm" variant="outline" onClick={() => setRiskPage((p) => p + 1)} disabled={(riskPage + 1) * PAGE_SIZE >= data.risk.logs.length}>Next →</Button>
                </div>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No risk logs</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
