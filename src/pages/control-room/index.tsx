// Control Room Page - Central control panel with health, projects, audit
// Live TanStack queries, bounded operator actions, per-section runtime states

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import type {
  ControlRoomHealth,
  ProjectListResponse,
  SessionsResponse,
  AuditEvent,
  RiskLog,
  GraphifyStatus,
} from '@/types';
import type { LifecycleOverviewResponse } from '@/lib/lifecycle';
import { ControlRoomChecklist } from '@/components/shared/ControlRoomChecklist';
import { ControlRoomStatusGrid } from '@/components/shared/ControlRoomStatusGrid';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { buildControlRoomModel, type QueryState } from './control-room-model';
import { ImportProjectCard } from './ImportProjectCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

function toQueryState<T>(query: { data?: T; isLoading: boolean; error: unknown }): QueryState<T> {
  return {
    data: query.data,
    loading: query.isLoading,
    error: query.error ? describeApiFailure(query.error) : undefined,
  };
}

function boundedPage(page: number, itemCount: number, pageSize: number): number {
  return Math.min(page, Math.max(0, Math.ceil(itemCount / pageSize) - 1));
}

export function ControlRoomPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const queryClient = useQueryClient();

  const [graphifyPath, setGraphifyPath] = useState('');
  const [auditPageIndex, setAuditPage] = useState(0);
  const [riskPageIndex, setRiskPage] = useState(0);
  const PAGE_SIZE = 10;

  const healthQuery = useQuery({
    queryKey: ['control-room-health'],
    queryFn: () => fetchWithAuth<ControlRoomHealth>('/api/control-room/health'),
  });

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => fetchWithAuth<ProjectListResponse>('/api/projects'),
  });

  const sessionsQuery = useQuery({
    queryKey: ['control-room-sessions', activeProject],
    queryFn: () => fetchWithAuth<SessionsResponse>(withProjectSlug('/api/sessions', activeProject)),
    enabled: Boolean(activeProject),
  });

  const auditQuery = useQuery({
    queryKey: ['control-room-audit', activeProject],
    queryFn: () => fetchWithAuth<{ events: AuditEvent[] }>(withProjectSlug('/api/audit/events?limit=50', activeProject)),
    enabled: Boolean(activeProject),
  });

  const riskQuery = useQuery({
    queryKey: ['control-room-risk', activeProject],
    queryFn: () => fetchWithAuth<{ logs: RiskLog[] }>(withProjectSlug('/api/risk/logs?limit=50', activeProject)),
    enabled: Boolean(activeProject),
  });

  const graphifyQuery = useQuery({
    queryKey: ['control-room-graphify', activeProject],
    queryFn: () => fetchWithAuth<GraphifyStatus>(withProjectSlug('/api/graphify/status', activeProject)),
    enabled: Boolean(activeProject),
  });

  const lifecycleQuery = useQuery({
    queryKey: ['control-room-lifecycle', activeProject],
    queryFn: () => fetchWithAuth<LifecycleOverviewResponse>(withProjectSlug('/api/lifecycle/overview', activeProject)),
    enabled: Boolean(activeProject),
  });

  const buildGraphifyMutation = useMutation({
    mutationFn: async (path: string) =>
      fetchWithAuth<unknown>('/api/projects/build-graphify', {
        method: 'POST',
        body: JSON.stringify({ path, projectSlug: activeProject }),
      }),
    onSuccess: () => {
      setGraphifyPath('');
      void queryClient.invalidateQueries({ queryKey: ['control-room-graphify', activeProject] });
      void queryClient.invalidateQueries({ queryKey: ['graphify-status', activeProject] });
    },
  });

  const model = buildControlRoomModel({
    health: toQueryState(healthQuery),
    projects: toQueryState(projectsQuery),
    sessions: toQueryState(sessionsQuery),
    audit: toQueryState(auditQuery),
    risk: toQueryState(riskQuery),
    graphify: toQueryState(graphifyQuery),
    lifecycle: toQueryState(lifecycleQuery),
  });

  const projectsList = projectsQuery.data?.projects ?? projectsQuery.data?.known ?? [];
  const sessionsList = sessionsQuery.data?.sessions ?? [];
  const auditEvents = auditQuery.data?.events ?? [];
  const riskLogs = riskQuery.data?.logs ?? [];
  const auditPage = boundedPage(auditPageIndex, auditEvents.length, PAGE_SIZE);
  const riskPage = boundedPage(riskPageIndex, riskLogs.length, PAGE_SIZE);

  return (
    <div className="space-y-6">
      <section aria-labelledby="control-room-heading" className="rounded-2xl border bg-card p-5 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Nous control plane</p>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 id="control-room-heading" className="text-2xl font-semibold tracking-tight">
              {activeProject || 'Unavailable'}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">Live contracts, explicit gaps, and bounded operator actions.</p>
          </div>
          <span className="rounded-full border px-3 py-1 text-xs text-muted-foreground">Read-first control room</span>
        </div>
      </section>

      <ControlRoomStatusGrid items={model.kpis} />

      <section aria-labelledby="delivery-checklist-heading" className="space-y-3">
        <div>
          <h2 id="delivery-checklist-heading" className="text-lg font-semibold">Delivery checklist</h2>
          <p className="text-sm text-muted-foreground">Fixture-ready, live-wired, and accepted are separate states.</p>
        </div>
        <ControlRoomChecklist sections={model.sections} />
      </section>

      {/* Import Project */}
      <ImportProjectCard
        projectsRoot={projectsQuery.data?.projectsRoot || ''}
        onImportSuccess={async () => {
          await queryClient.invalidateQueries();
        }}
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
              <div className="font-mono text-xs mt-1">projects/{activeProject || 'unknown'}/runtime/*</div>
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
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="bg-muted">
              <CardContent className="pt-6">
                <div className="text-sm font-semibold">Status</div>
                {graphifyQuery.data ? (
                  <span className={`inline-block px-2 py-1 rounded text-xs ${graphifyQuery.data.available ? 'bg-emerald-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                    {graphifyQuery.data.available ? 'Available' : 'Not Built'}
                  </span>
                ) : (
                  <span className="inline-block px-2 py-1 bg-muted text-muted-foreground rounded text-xs">—</span>
                )}
              </CardContent>
            </Card>
            <Card className="bg-muted">
              <CardContent className="pt-6">
                <div className="text-sm font-semibold">Overview</div>
                <div className="text-xs text-muted-foreground">
                  {graphifyQuery.data ? `${graphifyQuery.data.nodes ?? 0} nodes, ${graphifyQuery.data.edges ?? 0} edges` : '—'}
                </div>
              </CardContent>
            </Card>
          </div>
          {buildGraphifyMutation.isError && (
            <ErrorAlert message={describeApiFailure(buildGraphifyMutation.error)} />
          )}
          <div className="flex gap-2">
            <Input
              type="text"
              value={graphifyPath}
              onChange={(e) => setGraphifyPath(e.target.value)}
              placeholder="Enter path for graphify"
              className="flex-1"
              aria-label="Target path for Graphify build"
            />
            <Button
              onClick={() => buildGraphifyMutation.mutate(graphifyPath)}
              disabled={!graphifyPath || buildGraphifyMutation.isPending}
            >
              {buildGraphifyMutation.isPending ? 'Building…' : 'Build'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Local Health */}
      <Card>
        <CardHeader>
          <CardTitle>Local Health</CardTitle>
        </CardHeader>
        <CardContent>
          {healthQuery.data ? (
            <>
              <div className="overflow-x-auto mb-4">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b"><td className="p-2">Status</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${healthQuery.data.status === 'ok' ? 'bg-green-500 text-white' : 'bg-yellow-500 text-white'}`}>{healthQuery.data.status ?? '—'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Active Project</td><td className="p-2">{activeProject || '—'}</td></tr>
                  </tbody>
                </table>
              </div>
              <h3 className="font-semibold text-sm mt-4 mb-2">Nous Install (global, not project runtime)</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b"><td className="p-2">Database Configured</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${healthQuery.data.local?.databaseConfigured ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{healthQuery.data.local?.databaseConfigured ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Audit Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${healthQuery.data.local?.auditDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{healthQuery.data.local?.auditDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Backup Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${healthQuery.data.local?.backupDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{healthQuery.data.local?.backupDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">n8n Workflow Directory</td><td className="p-2"><span className={`px-2 py-1 rounded text-xs ${healthQuery.data.local?.n8nWorkflowDirectory ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>{healthQuery.data.local?.n8nWorkflowDirectory ? 'yes' : 'no'}</span></td></tr>
                    <tr className="border-b"><td className="p-2">Backup Count</td><td className="p-2 font-mono">{healthQuery.data.backup?.count ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Backup Newest</td><td className="p-2 text-xs">{healthQuery.data.backup?.newest ?? '—'}</td></tr>
                    <tr className="border-b"><td className="p-2">Backup Age (h)</td><td className="p-2 font-mono">{healthQuery.data.backup?.newestAgeHours != null ? Math.round(healthQuery.data.backup.newestAgeHours) : '—'}</td></tr>
                  </tbody>
                </table>
              </div>
            </>
          ) : healthQuery.isLoading ? (
            <LoadingSkeleton type="table" count={3} />
          ) : (
            <p className="text-sm text-muted-foreground">{healthQuery.error ? describeApiFailure(healthQuery.error) : 'No health data'}</p>
          )}
        </CardContent>
      </Card>

      {/* Projects */}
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
                  {projectsList.map((proj) => (
                    <tr key={proj.slug} className="border-b">
                      <td className="p-2 font-mono text-xs">{proj.slug}</td>
                      <td className="p-2">{proj.slug === '_nous' ? 'Nous Root / Global' : (proj.label || proj.name || proj.slug)}</td>
                      <td className="p-2"><span className={`px-2 py-1 rounded text-xs ${proj.rootExists === false ? 'bg-yellow-500 text-white' : 'bg-green-500 text-white'}`}>{proj.rootExists === false ? 'missing' : 'ok'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : projectsQuery.isLoading ? (
            <LoadingSkeleton type="table" count={2} />
          ) : (
            <p className="text-sm text-muted-foreground">{projectsQuery.error ? describeApiFailure(projectsQuery.error) : 'No projects'}</p>
          )}
        </CardContent>
      </Card>

      {/* Sessions */}
      <Card>
        <CardHeader>
          <CardTitle>Sessions</CardTitle>
        </CardHeader>
        <CardContent>
          {sessionsList.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b"><th className="text-left p-2">Token</th><th className="text-left p-2">Project</th><th className="text-left p-2">Expires</th></tr></thead>
                <tbody>
                  {sessionsList.map((session) => (
                    <tr key={session.sessionToken} className="border-b">
                      <td className="p-2 font-mono text-xs">{session.sessionToken}</td>
                      <td className="p-2">{session.activeProject}</td>
                      <td className="p-2">{new Date(session.expiresAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : sessionsQuery.isLoading ? (
            <LoadingSkeleton type="table" count={2} />
          ) : (
            <p className="text-sm text-muted-foreground">{sessionsQuery.error ? describeApiFailure(sessionsQuery.error) : 'No sessions'}</p>
          )}
        </CardContent>
      </Card>

      {/* Audit Ledger */}
      <Card>
        <CardHeader>
          <CardTitle>Audit Ledger</CardTitle>
        </CardHeader>
        <CardContent>
          {auditEvents.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b"><th className="text-left p-2">Time</th><th className="text-left p-2">Source</th><th className="text-left p-2">Type</th><th className="text-left p-2">Severity</th><th className="text-left p-2">Summary</th></tr></thead>
                  <tbody>
                    {auditEvents.slice(auditPage * PAGE_SIZE, (auditPage + 1) * PAGE_SIZE).map((event, i) => (
                      <tr key={event.id || i} className="border-b">
                        <td className="p-2 text-xs whitespace-nowrap">{event.ts || (event.at ? new Date(event.at).toLocaleString() : '—')}</td>
                        <td className="p-2 text-xs">{event.source ?? '—'}</td>
                        <td className="p-2 text-xs">{event.eventType ?? event.event ?? '—'}</td>
                        <td className="p-2">
                          <span className={`px-2 py-1 rounded text-xs ${event.severity === 'critical' ? 'bg-destructive text-destructive-foreground' : event.severity === 'high' || event.severity === 'medium' ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                            {(event.severity ?? 'low').toUpperCase()}
                          </span>
                        </td>
                        <td className="p-2 text-sm max-w-xs truncate">{event.summary ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between mt-3">
                <span className="text-xs text-muted-foreground">
                  {auditPage * PAGE_SIZE + 1}–{Math.min((auditPage + 1) * PAGE_SIZE, auditEvents.length)} of {auditEvents.length}
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setAuditPage((p) => Math.max(0, p - 1))} disabled={auditPage === 0}>← Prev</Button>
                  <Button size="sm" variant="outline" onClick={() => setAuditPage((p) => p + 1)} disabled={(auditPage + 1) * PAGE_SIZE >= auditEvents.length}>Next →</Button>
                </div>
              </div>
            </>
          ) : auditQuery.isLoading ? (
            <LoadingSkeleton type="table" count={3} />
          ) : (
            <p className="text-sm text-muted-foreground">{auditQuery.error ? describeApiFailure(auditQuery.error) : 'No audit events'}</p>
          )}
        </CardContent>
      </Card>

      {/* Risk Logs */}
      <Card>
        <CardHeader>
          <CardTitle>Risk Logs</CardTitle>
        </CardHeader>
        <CardContent>
          {riskLogs.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b"><th className="text-left p-2">Project</th><th className="text-left p-2">Risk</th><th className="text-left p-2">Gate</th><th className="text-left p-2">Domain</th><th className="text-left p-2">Path</th><th className="text-left p-2">Reason</th></tr></thead>
                  <tbody>
                    {riskLogs.slice(riskPage * PAGE_SIZE, (riskPage + 1) * PAGE_SIZE).map((log, i) => (
                      <tr key={log.id || i} className="border-b">
                        <td className="p-2 text-xs">{log.projectSlug ?? '—'}</td>
                        <td className="p-2">
                          <span className={`px-2 py-1 rounded text-xs ${log.riskLevel === 'critical' || log.level === 'error' ? 'bg-red-500 text-white' : log.riskLevel === 'high' ? 'bg-yellow-500 text-white' : 'bg-yellow-400 text-white'}`}>
                            {(log.riskLevel ?? log.level ?? 'low').toUpperCase()}
                          </span>
                        </td>
                        <td className="p-2 text-xs">{log.policyGate ?? '—'}</td>
                        <td className="p-2 text-xs">{log.matchedDomain ?? '—'}</td>
                        <td className="p-2 text-xs font-mono max-w-xs truncate">{log.path ?? '—'}</td>
                        <td className="p-2 text-sm">{log.reason ?? log.message ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between mt-3">
                <span className="text-xs text-muted-foreground">
                  {riskPage * PAGE_SIZE + 1}–{Math.min((riskPage + 1) * PAGE_SIZE, riskLogs.length)} of {riskLogs.length}
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setRiskPage((p) => Math.max(0, p - 1))} disabled={riskPage === 0}>← Prev</Button>
                  <Button size="sm" variant="outline" onClick={() => setRiskPage((p) => p + 1)} disabled={(riskPage + 1) * PAGE_SIZE >= riskLogs.length}>Next →</Button>
                </div>
              </div>
            </>
          ) : riskQuery.isLoading ? (
            <LoadingSkeleton type="table" count={3} />
          ) : (
            <p className="text-sm text-muted-foreground">{riskQuery.error ? describeApiFailure(riskQuery.error) : 'No risk logs'}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
