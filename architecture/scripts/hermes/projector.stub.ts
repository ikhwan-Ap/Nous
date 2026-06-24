import type { HermesEvent } from './event-types.js';

export type ProjectionStatus = 'caught_up' | 'lagging' | 'failed';

export type CanonicalState = {
  projectId: string;
  stateVersion: number;
  lastEventSequence: number;
  projectionStatus: ProjectionStatus;
  projectionLagMs: number;
  activeTasks: Record<string, unknown>[];
  activeDecisions: Record<string, unknown>[];
  activeRisks: Record<string, unknown>[];
  pendingApprovals: Record<string, unknown>[];
  agentRuns: Record<string, unknown>[];
  updatedAt: string;
};

export function createEmptyCanonicalState(projectId: string): CanonicalState {
  return {
    projectId,
    stateVersion: 0,
    lastEventSequence: 0,
    projectionStatus: 'caught_up',
    projectionLagMs: 0,
    activeTasks: [],
    activeDecisions: [],
    activeRisks: [],
    pendingApprovals: [],
    agentRuns: [],
    updatedAt: new Date().toISOString(),
  };
}

export function projectCanonicalState(
  previous: CanonicalState,
  events: HermesEvent[],
  now = new Date(),
): CanonicalState {
  const next: CanonicalState = {
    ...previous,
    activeTasks: [...previous.activeTasks],
    activeDecisions: [...previous.activeDecisions],
    activeRisks: [...previous.activeRisks],
    pendingApprovals: [...previous.pendingApprovals],
    agentRuns: [...previous.agentRuns],
    stateVersion: previous.stateVersion + events.length,
    updatedAt: now.toISOString(),
  };

  for (const event of events) {
    if (event.sequence && event.sequence > next.lastEventSequence) {
      next.lastEventSequence = event.sequence;
    }

    switch (event.eventType) {
      case 'TASK_CREATED':
      case 'TASK_UPDATED':
        next.activeTasks = upsertByFingerprint(next.activeTasks, event.subjectFingerprint, {
          fingerprint: event.subjectFingerprint,
          ...event.payload,
        });
        break;

      case 'PM_DECISION_RECORDED':
        next.activeDecisions = upsertByFingerprint(next.activeDecisions, event.subjectFingerprint, {
          fingerprint: event.subjectFingerprint,
          ...event.payload,
        });
        break;

      case 'RISK_REGISTERED':
      case 'RISK_INSIGHT_CREATED':
        next.activeRisks = upsertByFingerprint(next.activeRisks, event.subjectFingerprint, {
          fingerprint: event.subjectFingerprint,
          ...event.payload,
        });
        break;

      case 'APPROVAL_REQUESTED':
        next.pendingApprovals = upsertByFingerprint(next.pendingApprovals, event.subjectFingerprint, {
          fingerprint: event.subjectFingerprint,
          ...event.payload,
        });
        break;

      case 'APPROVAL_REJECTED':
      case 'APPROVAL_APPROVED':
        next.pendingApprovals = next.pendingApprovals.filter(
          (approval) => approval.fingerprint !== event.subjectFingerprint,
        );
        break;

      case 'AGENT_RUN_FINISHED':
        next.agentRuns = upsertByFingerprint(next.agentRuns, event.subjectFingerprint, {
          fingerprint: event.subjectFingerprint,
          ...event.payload,
        });
        break;
    }
  }

  const newestEventAt = newestTimestamp(events) ?? now.getTime();
  next.projectionLagMs = Math.max(0, now.getTime() - newestEventAt);
  next.projectionStatus = next.projectionLagMs > 30000 ? 'lagging' : 'caught_up';
  return next;
}

function newestTimestamp(events: HermesEvent[]): number | null {
  const timestamps = events
    .map((event) => Date.parse(event.createdAt))
    .filter((timestamp) => Number.isFinite(timestamp));
  if (!timestamps.length) return null;
  return Math.max(...timestamps);
}

function upsertByFingerprint<T extends Record<string, unknown>>(
  rows: T[],
  fingerprint: string | undefined,
  value: T,
): T[] {
  if (!fingerprint) return [...rows, value];
  const filtered = rows.filter((row) => row.fingerprint !== fingerprint);
  return [...filtered, value];
}
