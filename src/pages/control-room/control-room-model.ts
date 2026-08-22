import type {
  AuditEvent,
  ControlRoomHealth,
  GraphifyStatus,
  ProjectListResponse,
  RiskLog,
  SessionsResponse,
} from '@/types';
import {
  lifecycleTaskSummary,
  projectionAgeState,
  type LifecycleOverviewResponse,
} from '@/lib/lifecycle';

export type DeliveryState = 'fixture-ready' | 'live-wired' | 'accepted';
export type RuntimeState = 'loading' | 'live' | 'empty' | 'unavailable' | 'stale' | 'error';

export type QueryState<T> = {
  data?: T;
  loading?: boolean;
  error?: string;
};

export type ControlRoomInput = {
  health: QueryState<ControlRoomHealth>;
  projects: QueryState<ProjectListResponse>;
  sessions: QueryState<SessionsResponse>;
  audit: QueryState<{ events: AuditEvent[] }>;
  risk: QueryState<{ logs: RiskLog[] }>;
  graphify: QueryState<GraphifyStatus>;
  lifecycle: QueryState<LifecycleOverviewResponse>;
};

export type ControlRoomKpi = {
  label: string;
  value: string | number | null;
  state: RuntimeState;
  detail?: string;
};

export type ControlRoomChecklistItem = {
  label: string;
  state: RuntimeState;
  detail: string;
  mutationAllowed: boolean;
};

export type ControlRoomChecklistSection = {
  id: string;
  title: string;
  description: string;
  delivery: DeliveryState;
  state: RuntimeState;
  items: ControlRoomChecklistItem[];
};

// Routes answer 200 with a synthetic body plus `schemaReady: false` when the database is down.
// That body is not authority, so it must never read as live or as a valid empty result.
export function isSyntheticPayload(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { schemaReady?: unknown }).schemaReady === false;
}

function authoritative<T>(query: QueryState<T>): T | undefined {
  return isSyntheticPayload(query.data) ? undefined : query.data;
}

function queryState<T>(query: QueryState<T>, empty: (data: T) => boolean): RuntimeState {
  if (query.loading) return 'loading';
  if (query.error) return 'error';
  const data = authoritative(query);
  if (data === undefined) return 'unavailable';
  return empty(data) ? 'empty' : 'live';
}

// An absent optional metric is unknown, never zero.
export const unknownCount = (value: number | undefined): string => (value === undefined ? 'unknown' : String(value));

// A section is only as trustworthy as its weakest feed, so the worst state wins.
const SEVERITY: RuntimeState[] = ['error', 'unavailable', 'stale', 'loading', 'empty', 'live'];
const worst = (...states: RuntimeState[]): RuntimeState =>
  SEVERITY[Math.min(...states.map((state) => SEVERITY.indexOf(state)))];

function lifecycleState(query: QueryState<LifecycleOverviewResponse>, now: Date): RuntimeState {
  const state = queryState(query, () => false);
  if (state !== 'live') return state;
  const data = authoritative(query);
  if (!data || data.state === 'unavailable') return 'unavailable';
  return projectionAgeState(data.overview.cursor.updatedAt, now) === 'stale' ? 'stale' : 'live';
}

function item(
  label: string,
  state: RuntimeState,
  detail: string,
  mutationAllowed = false,
): ControlRoomChecklistItem {
  return { label, state, detail, mutationAllowed };
}

export function buildControlRoomModel(input: ControlRoomInput, now = new Date()): {
  kpis: ControlRoomKpi[];
  sections: ControlRoomChecklistSection[];
} {
  const projectsData = authoritative(input.projects);
  const projects = projectsData?.projects ?? projectsData?.known;
  const sessionCount = authoritative(input.sessions)?.sessions.length;
  const auditCount = authoritative(input.audit)?.events.length;
  const riskCount = authoritative(input.risk)?.logs.length;
  const graphify = authoritative(input.graphify);
  const health = authoritative(input.health);
  const lifecycle = authoritative(input.lifecycle);
  const lifecycleRuntime = lifecycleState(input.lifecycle, now);
  const lifecycleSummary = lifecycleTaskSummary(lifecycle ?? null);
  const healthRuntime = queryState(input.health, () => false);
  const projectsRuntime = queryState(input.projects, (data) => (data.projects ?? data.known ?? []).length === 0);
  const sessionsRuntime = queryState(input.sessions, (data) => data.sessions.length === 0);
  const auditRuntime = queryState(input.audit, (data) => data.events.length === 0);
  const riskRuntime = queryState(input.risk, (data) => data.logs.length === 0);
  const graphifyRuntime = queryState(input.graphify, (data) => !data.available);

  return {
    kpis: [
      {
        label: 'Safety',
        value: health ? (health.safe ? 'OK' : 'Degraded') : null,
        state: healthRuntime,
      },
      { label: 'Projects', value: projects ? projects.length : null, state: projectsRuntime },
      { label: 'Sessions', value: sessionCount ?? null, state: sessionsRuntime },
      { label: 'Open tasks', value: lifecycleSummary?.open ?? null, state: lifecycleRuntime },
      { label: 'Blocked', value: lifecycleSummary?.blocked ?? null, state: lifecycleRuntime },
    ],
    sections: [
      {
        id: 'lifecycle',
        title: 'Lifecycle orientation',
        description: 'Current plan, tasks, blockers, and projection freshness.',
        delivery: 'live-wired',
        state: lifecycleRuntime,
        items: [
          item('Lifecycle projection', lifecycleRuntime,
            lifecycle?.state === 'unavailable'
              ? lifecycle.reason
              : lifecycleSummary
                ? `${lifecycleSummary.open} open, ${lifecycleSummary.blocked} blocked`
                : 'No authoritative projection available'),
          item('Ratified decisions', 'unavailable', 'Backend capability is not exposed yet.'),
          item('Evidence verification', 'unavailable', 'Candidate producer is not wired yet.'),
          item('Worker execution history', 'unavailable', 'No durable worker-run contract exists yet.'),
        ],
      },
      {
        id: 'projects',
        title: 'Projects and sessions',
        description: 'Registered projects, bounded switching/import, and active sessions.',
        delivery: 'live-wired',
        state: worst(projectsRuntime, sessionsRuntime),
        items: [
          item('Registered projects', projectsRuntime, projects ? `${projects.length} registered` : 'Project list unavailable'),
          item('Project switch and import', projectsRuntime, 'Bounded by the registered projects root.', true),
          item('Workspace sessions', sessionsRuntime, sessionCount === undefined ? 'Session list unavailable' : `${sessionCount} active`),
        ],
      },
      {
        id: 'governance',
        title: 'Governance signals',
        description: 'Read-only audit and risk projections.',
        delivery: 'live-wired',
        state: worst(auditRuntime, riskRuntime),
        items: [
          item('Audit ledger', auditRuntime, auditCount === undefined ? 'Audit feed unavailable' : `${auditCount} recent events`),
          item('Risk logs', riskRuntime, riskCount === undefined ? 'Risk feed unavailable' : `${riskCount} recent records`),
        ],
      },
      {
        id: 'integrations',
        title: 'Structural integrations',
        description: 'Replaceable structure hints; never acceptance authority.',
        delivery: 'live-wired',
        state: graphifyRuntime,
        items: [
          item('Graphify structure', graphifyRuntime,
            graphify?.available
              ? `${unknownCount(graphify.nodes)} nodes, ${unknownCount(graphify.edges)} edges`
              : 'Structure projection unavailable', true),
        ],
      },
    ],
  };
}
