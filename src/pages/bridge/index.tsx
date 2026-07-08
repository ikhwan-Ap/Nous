// Bridge Page - Hermes v2 integration status and flow
// Chunk 1: Imports, queries, KPIs, verdicts

import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { KpiCard } from '@/components/shared/KpiCard';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CheckCircle, AlertTriangle, XCircle } from 'lucide-react';

interface Session {
  sessionToken: string;
  activeProject: string;
  eventSource: string;
  expiresAt: string;
}

export function BridgePage() {
  const activeProject = useAuthStore((s) => s.activeProject);

  const healthQuery = useQuery({
    queryKey: ['bridge-health'],
    queryFn: () => fetchWithAuth('/api/health'),
  });

  const llmQuery = useQuery({
    queryKey: ['bridge-llm', activeProject],
    queryFn: () => fetchWithAuth(withProjectSlug('/api/llm-metrics')),
    enabled: !!activeProject,
  });

  const sessionsQuery = useQuery({
    queryKey: ['bridge-sessions', activeProject],
    queryFn: () => fetchWithAuth<{ sessions: Session[] }>(withProjectSlug('/api/sessions')),
    enabled: !!activeProject,
  });

  const metricsQuery = useQuery({
    queryKey: ['bridge-metrics', activeProject],
    queryFn: () =>
      fetchWithAuth(`/api/metrics/tokens?projectSlug=${encodeURIComponent(activeProject)}&days=1`),
    enabled: !!activeProject,
  });

  const learningQuery = useQuery({
    queryKey: ['bridge-learning', activeProject],
    queryFn: () =>
      fetchWithAuth(`/api/control-room/learning-loop?projectSlug=${encodeURIComponent(activeProject)}`),
    enabled: !!activeProject,
  });

  const analyticsQuery = useQuery({
    queryKey: ['bridge-analytics', activeProject],
    queryFn: () => fetchWithAuth(withProjectSlug('/api/analytics')),
    enabled: !!activeProject,
  });

  const auditQuery = useQuery({
    queryKey: ['bridge-audit', activeProject],
    queryFn: () => fetchWithAuth<{ events: any[] }>(withProjectSlug('/api/audit/events?limit=20', activeProject)),
    enabled: !!activeProject,
  });

  const isLoading =
    healthQuery.isLoading ||
    llmQuery.isLoading ||
    sessionsQuery.isLoading ||
    learningQuery.isLoading ||
    analyticsQuery.isLoading;

  if (isLoading) return <LoadingSkeleton type="card" count={3} />;

  const health = healthQuery.data as any;
  const llm = llmQuery.data as any;
  const sessions = sessionsQuery.data?.sessions || [];
  const metrics = metricsQuery.data as any;
  const learning = learningQuery.data as any;
  const analytics = analyticsQuery.data as any;

  // Derived states
  const composerLive = health?.status === 'ok' && health?.llm === true;
  const runtimeUsed = (llm?.total || 0) > 0 || (metrics?.summary?.totalCalls || 0) > 0;
  const knowledge24h = learning?.knowledgeInsertedLast24h ?? 0;
  const feedback24h = learning?.feedbackInsertedLast24h ?? 0;
  const learningLive = learning?.status === 'synced';

  const trustRows = analytics?.analytics?.trustLabelMix || [];
  const canonicalCount = trustRows.reduce((sum: number, row: any) => {
    const label = String(row.trustLabel || '').toLowerCase();
    return sum + (label === 'canonical' || label === 'code' ? Number(row.count || 0) : 0);
  }, 0);
  const sourceTruthReady = canonicalCount > 0;

  // Verdicts
  const verdicts = [
    {
      label: 'Apakah Hermes v2 jalan?',
      value: composerLive ? 'YA' : 'TIDAK / belum kebaca',
      ok: composerLive,
      warn: false,
      note: composerLive
        ? 'Endpoint /api/health OK dan LLM aktif.'
        : 'Cek server :8731, token, atau HERMES_DATABASE_URL.',
    },
    {
      label: 'Apakah flow composer terpakai?',
      value: runtimeUsed ? 'YA, ada call' : 'BELUM ADA BUKTI LIVE',
      ok: runtimeUsed,
      warn: !runtimeUsed,
      note: runtimeUsed
        ? 'Ada LLM/token metrics dari Hermes v2.'
        : 'Belum ada call tercatat sejak server hidup atau metrics kosong.',
    },
    {
      label: 'Apakah data baru masuk memory?',
      value: knowledge24h || feedback24h ? 'YA' : 'BELUM 24 JAM INI',
      ok: Boolean(knowledge24h || feedback24h),
      warn: !(knowledge24h || feedback24h),
      note: `Knowledge=${knowledge24h}, feedback=${feedback24h} dalam 24 jam.`,
    },
    {
      label: 'Apakah jadi source of truth?',
      value: sourceTruthReady ? `ADA ${canonicalCount} ROW` : 'BELUM OTOMATIS',
      ok: sourceTruthReady,
      warn: !sourceTruthReady,
      note: sourceTruthReady
        ? 'Sudah ada canonical/code di analytics.'
        : 'Perlu promotion gate: PM approval untuk canonical, repo/test evidence untuk code.',
    },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          label="Composer Server"
          value={composerLive ? 'JALAN' : 'CEK'}
          className={composerLive ? 'border-emerald-500' : 'border-red-500'}
        />
        <KpiCard
          label="Composer Calls"
          value={llm?.total || 0}
          className={runtimeUsed ? 'border-emerald-500' : 'border-yellow-500'}
        />
        <KpiCard
          label="Learning Loop"
          value={(learning?.status || 'unknown').toUpperCase()}
          className={learningLive ? 'border-emerald-500' : 'border-yellow-500'}
        />
        <KpiCard
          label="Knowledge 24h"
          value={knowledge24h}
          className={knowledge24h ? 'border-emerald-500' : 'border-border'}
        />
        <KpiCard
          label="Feedback 24h"
          value={feedback24h}
          className={feedback24h ? 'border-emerald-500' : 'border-border'}
        />
        <KpiCard
          label="Canonical/Code"
          value={canonicalCount}
          className={sourceTruthReady ? 'border-emerald-500' : 'border-purple-500'}
        />
      </div>

      {/* Verdicts */}
      <Card>
        <CardHeader>
          <CardTitle>Verdict Live</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {verdicts.map((v, i) => (
              <div
                key={i}
                className={`border rounded-lg p-4 ${
                  v.ok
                    ? 'border-emerald-500 bg-green-500/5'
                    : v.warn
                      ? 'border-yellow-500 bg-yellow-500/5'
                      : 'border-red-500 bg-red-500/5'
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  {v.ok ? (
                    <CheckCircle className="w-4 h-4 text-green-600" />
                  ) : v.warn ? (
                    <AlertTriangle className="w-4 h-4 text-yellow-600" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-600" />
                  )}
                  <div className="font-bold text-sm">{v.label}</div>
                </div>
                <div className="text-lg font-bold mt-1">{v.value}</div>
                <p className="text-xs text-muted-foreground mt-2">{v.note}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Flow Diagram */}
      <Card>
        <CardHeader>
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
            <div>
              <CardTitle>Flow Nous ⇄ Hermes v2</CardTitle>
              <p className="text-xs text-muted-foreground mt-1">
                Diagram = arsitektur target. Verdict di atas = bukti live dari endpoint.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="px-2 py-1 rounded bg-green-500/10 text-green-600 border border-emerald-500">
                LIVE runtime
              </span>
              <span className="px-2 py-1 rounded bg-yellow-500/10 text-yellow-600 border border-yellow-500">
                WARN / external
              </span>
              <span className="px-2 py-1 rounded bg-purple-500/10 text-purple-600 border border-purple-500">
                PENDING source-of-truth
              </span>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-1 text-xs font-mono">
            <span className="px-2 py-1 rounded bg-muted">User</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">Nous / Dashboard / n8n</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-blue-500/10 text-blue-600 border border-blue-500">Composer</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">Evidence Search</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">Context Pack</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">LLM</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">Critic</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-muted">Answer</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-purple-500/10 text-purple-600 border border-purple-500">Knowledge (low-trust)</span>
            <span>→</span>
            <span className="px-2 py-1 rounded bg-green-500/10 text-green-600 border border-emerald-500">Canonical / Code</span>
          </div>
        </CardContent>
      </Card>

      {/* Info Cards */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Kapan Hermes dapat data?</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li>
                <b>Saat menjawab via composer</b>: search repo/docs/memory dipakai real-time
              </li>
              <li>
                <b>Saat jawaban lolos critic</b>: masuk assistant_knowledge low-trust
              </li>
              <li>
                <b>Saat n8n/audit event masuk</b>: feedback + metadata disimpan learning loop
              </li>
              <li>
                <b>Saat import/Graphify</b>: project map/evidence pointer diperbarui
              </li>
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Kapan perlu inject lagi?</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc list-inside text-sm space-y-1">
              <li>Kalau file baru belum pernah ditanya/search/import</li>
              <li>
                Kalau evidence cuma ada di disk tapi belum masuk Graphify/metadata
              </li>
              <li>
                Kalau jawaban masih llm_general/metadata_index dan perlu jadi pegangan
              </li>
              <li>Kalau mau jadi final: promote ke canonical/code</li>
            </ul>
          </CardContent>
        </Card>
      </div>

      {/* Audit Events */}
      {auditQuery.data?.events && auditQuery.data.events.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Recent Audit Events (20)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left p-2">Time</th>
                    <th className="text-left p-2">Source</th>
                    <th className="text-left p-2">Type</th>
                    <th className="text-left p-2">Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {auditQuery.data.events.map((evt: any, i: number) => (
                    <tr key={i} className="border-b">
                      <td className="p-2 text-xs whitespace-nowrap">
                        {evt.ts || (evt.at ? new Date(evt.at).toLocaleString() : '—')}
                      </td>
                      <td className="p-2 text-xs">{evt.source ?? '—'}</td>
                      <td className="p-2 text-xs">{evt.eventType ?? evt.event ?? '—'}</td>
                      <td className="p-2 text-xs max-w-xs truncate">{evt.summary ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Sessions */}
      {sessions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Session Aktif</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left p-2">Token</th>
                    <th className="text-left p-2">Project</th>
                    <th className="text-left p-2">Source</th>
                    <th className="text-left p-2">Expires</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.slice(0, 8).map((s, i) => (
                    <tr key={i} className="border-b">
                      <td className="p-2">
                        <code className="text-xs bg-muted px-1 py-0.5 rounded">
                          {s.sessionToken.slice(0, 16)}...
                        </code>
                      </td>
                      <td className="p-2">{s.activeProject}</td>
                      <td className="p-2">{s.eventSource}</td>
                      <td className="p-2 text-xs">{s.expiresAt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
