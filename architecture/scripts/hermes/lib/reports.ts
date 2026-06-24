import pg from 'pg';

const { Client } = pg;

export type CanonicalSnapshot = {
  source: string;
  eventCount: number;
  stateVersion: number;
  lastEventSequence: number;
  projectionStatus: string;
  projectionLagMs: number;
  activeTasks: number;
  activeDecisions: number;
  activeRisks: number;
  pendingApprovals: number;
  agentRuns: number;
  rawRagBlocked: boolean;
  postgresRawImportBlocked: boolean;
};

export type ReportDeps = {
  databaseUrl: string;
  projectSlug: string;
  readMemory: (relativePath: string) => string;
  statusFallback: () => string;
};

function normalizeCanonicalSnapshot(
  source: string,
  eventCount: number,
  row: {
    state_version: string;
    last_event_sequence: string;
    projection_status: string;
    projection_lag_ms: number;
    state: {
      activeTasks?: unknown[];
      activeDecisions?: unknown[];
      activeRisks?: Array<{ id?: string }>;
      pendingApprovals?: Array<{ id?: string }>;
      agentRuns?: unknown[];
    };
  },
): CanonicalSnapshot {
  return {
    source,
    eventCount,
    stateVersion: Number(row.state_version),
    lastEventSequence: Number(row.last_event_sequence),
    projectionStatus: row.projection_status,
    projectionLagMs: row.projection_lag_ms || 0,
    activeTasks: row.state.activeTasks?.length || 0,
    activeDecisions: row.state.activeDecisions?.length || 0,
    activeRisks: row.state.activeRisks?.length || 0,
    pendingApprovals: row.state.pendingApprovals?.length || 0,
    agentRuns: row.state.agentRuns?.length || 0,
    rawRagBlocked: !!row.state.activeRisks?.some((risk) => risk.id === 'R-RAW-RAG-BLOCKED'),
    postgresRawImportBlocked: !!row.state.pendingApprovals?.some((approval) => approval.id === 'APR-004'),
  };
}

async function canonicalSnapshotFromDb(deps: ReportDeps): Promise<CanonicalSnapshot | null> {
  if (!deps.databaseUrl) return null;
  const client = new Client({ connectionString: deps.databaseUrl });
  try {
    await client.connect();
    const eventCount = await client.query<{ actual: number }>(
      `SELECT count(e.id)::int AS actual
       FROM events e
       JOIN projects p ON p.id = e.project_id
       WHERE p.slug = $1 AND e.idempotency_key LIKE $2`,
      [deps.projectSlug, `%:${deps.projectSlug}:%`],
    );
    const state = await client.query<{
      state_version: string;
      last_event_sequence: string;
      projection_status: string;
      projection_lag_ms: number;
      state: {
        activeTasks?: unknown[];
        activeDecisions?: unknown[];
        activeRisks?: Array<{ id?: string }>;
        pendingApprovals?: Array<{ id?: string }>;
        agentRuns?: unknown[];
      };
    }>(
      `SELECT state_version, last_event_sequence, projection_status, projection_lag_ms, state
       FROM canonical_states cs
       JOIN projects p ON p.id = cs.project_id
       WHERE p.slug = $1
       ORDER BY state_version DESC
       LIMIT 1`,
      [deps.projectSlug],
    );
    const latest = state.rows[0];
    if (!latest) return null;
    return normalizeCanonicalSnapshot('postgres', eventCount.rows[0].actual, latest);
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function canonicalSnapshotFromReport(deps: ReportDeps): CanonicalSnapshot | null {
  const raw = deps.readMemory(`projects/${deps.projectSlug}/phase2_event_store_commit_report.json`);
  if (raw.endsWith('not found')) return null;
  let report: {
    eventCount: number;
    canonicalState?: {
      state_version: string;
      last_event_sequence: string;
      projection_status: string;
      state: {
        projectionLagMs?: number;
        activeTasks?: unknown[];
        activeDecisions?: unknown[];
        activeRisks?: Array<{ id?: string }>;
        pendingApprovals?: Array<{ id?: string }>;
        agentRuns?: unknown[];
      };
    };
  } | null = null;
  try { report = JSON.parse(raw); } catch { return null; }
  if (!report?.canonicalState) return null;
  return normalizeCanonicalSnapshot('phase2_event_store_commit_report.json', report.eventCount, {
    ...report.canonicalState,
    projection_lag_ms: report.canonicalState.state.projectionLagMs || 0,
  });
}

export async function canonicalSnapshot(deps: ReportDeps): Promise<CanonicalSnapshot | null> {
  return await canonicalSnapshotFromDb(deps) || canonicalSnapshotFromReport(deps);
}

export function projectionMode(snapshot: CanonicalSnapshot | null): 'caught_up' | 'degraded' | 'unavailable' {
  if (!snapshot) return 'unavailable';
  if (snapshot.projectionStatus !== 'caught_up') return 'degraded';
  if (snapshot.projectionLagMs > 30000) return 'degraded';
  return 'caught_up';
}

export async function statusReport(deps: ReportDeps): Promise<string> {
  const snapshot = await canonicalSnapshot(deps);
  const mode = projectionMode(snapshot);
  if (!snapshot) return `${deps.statusFallback()}\n\nCanonical state: unavailable\nMode: report-only fallback`;
  return [
    'Ringkasan Hermes',
    '',
    'Current gate: PHASE_2B_COMMIT_PASS',
    `Canonical source: ${snapshot.source}`,
    `Projection: ${snapshot.projectionStatus}`,
    `Projection lag: ${snapshot.projectionLagMs}ms`,
    `Degraded mode: ${mode === 'degraded' ? 'YES' : 'NO'}`,
    '',
    `Events: ${snapshot.eventCount}`,
    `State version: ${snapshot.stateVersion}`,
    `Last event sequence: ${snapshot.lastEventSequence}`,
    `Active tasks: ${snapshot.activeTasks}`,
    `Active decisions: ${snapshot.activeDecisions}`,
    `Active risks: ${snapshot.activeRisks}`,
    `Pending approvals: ${snapshot.pendingApprovals}`,
    `Agent runs: ${snapshot.agentRuns}`,
    '',
    `Raw RAG: ${snapshot.rawRagBlocked ? 'BLOCKED' : 'UNKNOWN'}`,
    `Postgre raw MD import: ${snapshot.postgresRawImportBlocked ? 'BLOCKED' : 'UNKNOWN'}`,
    'Autonomous action: BLOCKED',
  ].join('\n');
}

export async function validateProjection(deps: ReportDeps): Promise<string> {
  const snapshot = await canonicalSnapshot(deps);
  const mode = projectionMode(snapshot);
  const pass = !!snapshot && mode === 'caught_up' && snapshot.eventCount >= 5 && snapshot.lastEventSequence >= 5;
  return [
    'Validate projection',
    '',
    `Verdict: ${pass ? 'PASS' : 'FAIL'}`,
    `Source: ${snapshot?.source || 'unavailable'}`,
    `projection_status: ${snapshot?.projectionStatus || 'unavailable'}`,
    `projection_lag_ms: ${snapshot?.projectionLagMs ?? 'unavailable'}`,
    `mode: ${mode}`,
    `event_count: ${snapshot?.eventCount ?? 0}`,
    `last_event_sequence: ${snapshot?.lastEventSequence ?? 0}`,
    '',
    `Allowed action: ${mode === 'caught_up' ? 'read-only PM cockpit' : 'report-only / escalation'}`,
  ].join('\n');
}

export async function readinessReport(deps: ReportDeps, validateAll: () => Promise<string>): Promise<string> {
  const validation = await validateAll();
  const snapshot = await canonicalSnapshot(deps);
  const mode = projectionMode(snapshot);
  const pass = /Verdict: PASS/.test(validation);
  return [
    'Hermes readiness',
    '',
    `Current gate: ${pass ? 'PHASE_3_CURATED_ANSWER_EVAL_PASS' : 'NOT_READY'}`,
    `Canonical state: ${snapshot ? snapshot.source : 'unavailable'}`,
    `Projection mode: ${mode}`,
    'Raw RAG: BLOCKED',
    'Limited RAG trial: ACTIVE allowlist-only',
    '',
    'Kenapa raw RAG belum:',
    '- raw 1k MD masih terlalu berisiko karena stale/conflict/future docs',
    '- clean summaries belum dipromosikan PM sebagai canonical',
    '- retrieval belum punya sandbox evaluation penuh',
    '',
    'Syarat sebelum raw RAG boleh dipertimbangkan:',
    '1. limited RAG allowlist-only tetap PASS',
    '2. safety scan/no secret PASS',
    '3. clean summary PM review PASS',
    '4. retrieval evaluation stock/payment/rbac/multi-tenant PASS',
    '5. fallback/blocked policy tetap aktif',
    '',
    'Next safe action: Phase 2C planning atau degraded-mode hardening, bukan raw RAG.',
  ].join('\n');
}
