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

function queryState<T>(query: QueryState<T>, empty: (data: T) => boolean): RuntimeState {
  if (query.loading) return 'loading';
  if (query.error) return 'error';
  if (query.data === undefined) return 'unavailable';
  return empty(query.data) ? 'empty' : 'live';
}

function lifecycleState(query: QueryState<LifecycleOverviewResponse>, now: Date): RuntimeState {
  const state = queryState(query, () => false);
  if (state !== 'live') return state;
  const data = query.data;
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
  const projects = input.projects.data?.projects ?? input.projects.data?.known;
  const sessionCount = input.sessions.data?.sessions.length;
  const auditCount = input.audit.data?.events.length;
  const riskCount = input.risk.data?.logs.length;
  const lifecycleRuntime = lifecycleState(input.lifecycle, now);
  const lifecycleSummary = lifecycleTaskSummary(input.lifecycle.data ?? null);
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
        value: input.health.data ? (input.health.data.safe ? 'OK' : 'Degraded') : null,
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
            input.lifecycle.data?.state === 'unavailable'
              ? input.lifecycle.data.reason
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
        state: projectsRuntime === 'live' ? sessionsRuntime : projectsRuntime,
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
        state: auditRuntime === 'live' ? riskRuntime : auditRuntime,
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
            input.graphify.data?.available
              ? `${input.graphify.data.nodes ?? 0} nodes, ${input.graphify.data.edges ?? 0} edges`
              : 'Structure projection unavailable', true),
        ],
      },
    ],
  };
}
