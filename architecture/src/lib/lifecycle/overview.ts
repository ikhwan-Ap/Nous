/**
 * Read-only lifecycle overview provider.
 *
 * Reads only durable tables that exist today: lifecycle_projection_state
 * (validated with the production validStoredProjection) and the active
 * orchestration_submissions row for coordinator/lease status. Anything the
 * current durable schema cannot answer reliably is reported as an explicit
 * `unavailable` capability rather than guessed or read from JSONL.
 */
import { withNousEventClient } from '../events/store.js';
import {
  resolveLifecycleProjectId,
  resolveRegisteredLifecycleProjectId,
  type ProjectIdentityEnv,
} from './project-identity.js';
import {
  validStoredProjection,
  type LifecycleProjectionState,
} from '../events/subscribers/host-event-projector.js';

// Canonical identity resolution lives in project-identity.js so every read
// surface shares one resolver. Re-exported here for existing importers.
export { resolveLifecycleProjectId, resolveRegisteredLifecycleProjectId };

export const OVERVIEW_SUMMARY_MAX_CHARS = 600;
export const OVERVIEW_MAX_PLANS = 5;
export const OVERVIEW_MAX_OPEN_TASKS = 20;

const ACTIVE_PLAN_STATES = new Set(['proposed', 'approved', 'active', 'blocked']);
const OPEN_TASK_STATUSES = new Set(['pending', 'started', 'blocked']);

export type OverviewUnavailableReason =
  | 'project_identity_unmapped'
  | 'projection_missing'
  | 'projection_corrupt'
  | 'database_unavailable';

export type OverviewPlan = {
  planId: string;
  planVersion: string;
  state: string;
  requirementCount: number;
  acceptance: { total: number; verified: number; open: number };
};

export type OverviewTasks = {
  total: number;
  byStatus: Record<string, number>;
  open: Array<{ taskId: string; planId: string; planVersion: string; status: string }>;
};

export type OverviewMainResume = {
  rendererVersion: string;
  summary: string;
  summaryTruncated: boolean;
  digest: string;
  sourceDigest: string;
  tokens: number;
  publishedEventId: string;
  publishedAt: string;
};

export type OverviewCoordinator =
  | { status: 'none' }
  | {
    status: 'active';
    planId: string;
    planVersion: string;
    runId: string;
    generation: number;
    leaseEpoch: number;
    leaseLive: boolean;
    leaseExpiresAt: string | null;
    planDigest: string;
  };

export type LifecycleOverview = {
  projectSlug: string;
  projectId: string;
  cursor: { lastEventId: string; updatedAt: string | null };
  planCount: number;
  plans: OverviewPlan[];
  tasks: OverviewTasks;
  mainResume: OverviewMainResume | null;
  coordinator: OverviewCoordinator;
  capabilities: {
    ratifiedDecisions: 'unavailable';
    evidenceVerification: 'unavailable';
    workerLastRun: 'unavailable';
  };
};

export type LifecycleOverviewResult =
  | { state: 'ready'; overview: LifecycleOverview }
  | { state: 'unavailable'; reason: OverviewUnavailableReason };

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export type LifecycleOverviewDeps = {
  databaseUrl?: string;
  client?: QueryClient;
  /** Slug → lifecycle project id. Must fail closed (null) when unmapped. */
  resolveProjectId?: (slug: string) => string | null;
  /** Environment pairing source. Defaults to process.env. */
  env?: ProjectIdentityEnv;
};

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function boundPlans(state: LifecycleProjectionState): OverviewPlan[] {
  return Object.values(state.plans)
    .filter((entry) => ACTIVE_PLAN_STATES.has(entry.plan.state))
    .sort((left, right) => (BigInt(left.lastEventId) < BigInt(right.lastEventId) ? 1 : -1))
    .slice(0, OVERVIEW_MAX_PLANS)
    .map((entry) => ({
      planId: entry.plan.planId,
      planVersion: entry.plan.planVersion,
      state: entry.plan.state,
      requirementCount: entry.plan.requirements.length,
      acceptance: {
        total: entry.plan.acceptanceCriteria.length,
        verified: entry.plan.acceptanceCriteria.filter((item) => item.status === 'verified').length,
        open: entry.plan.acceptanceCriteria.filter((item) => item.status === 'open').length,
      },
    }));
}

function boundTasks(state: LifecycleProjectionState): OverviewTasks {
  const entries = Object.entries(state.tasks);
  const byStatus: Record<string, number> = {};
  for (const [, task] of entries) byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
  const open = entries
    .filter(([, task]) => OPEN_TASK_STATUSES.has(task.status))
    .slice(0, OVERVIEW_MAX_OPEN_TASKS)
    .map(([taskId, task]) => ({ taskId, planId: task.planId, planVersion: task.planVersion, status: task.status }));
  return { total: entries.length, byStatus, open };
}

function boundMainResume(state: LifecycleProjectionState): OverviewMainResume | null {
  const resume = state.mainResume;
  if (!resume) return null;
  return {
    rendererVersion: resume.rendererVersion,
    summary: resume.summary.slice(0, OVERVIEW_SUMMARY_MAX_CHARS),
    summaryTruncated: resume.summary.length > OVERVIEW_SUMMARY_MAX_CHARS,
    digest: resume.digest,
    sourceDigest: resume.sourceDigest,
    tokens: resume.tokens,
    publishedEventId: resume.publishedEventId,
    publishedAt: resume.publishedAt,
  };
}

/** IDs, status, generation, lease expiry and digest only — never capsule/result/secret JSON. */
function boundCoordinator(row: Record<string, unknown> | undefined): OverviewCoordinator {
  if (!row) return { status: 'none' };
  return {
    status: 'active',
    planId: String(row.plan_id),
    planVersion: String(row.plan_version),
    runId: String(row.run_id),
    generation: Number(row.generation),
    leaseEpoch: Number(row.lease_epoch),
    leaseLive: row.lease_live === true,
    leaseExpiresAt: toIso(row.lease_expires_at),
    planDigest: String(row.plan_digest),
  };
}

export async function readLifecycleOverview(
  input: { projectSlug: string },
  deps: LifecycleOverviewDeps = {},
): Promise<LifecycleOverviewResult> {
  // An explicitly injected resolver stays fully authoritative and is applied
  // before any connection is opened, so an unmapped project never touches the DB.
  if (deps.resolveProjectId && !deps.resolveProjectId(input.projectSlug)) {
    return { state: 'unavailable', reason: 'project_identity_unmapped' };
  }

  const read = await withNousEventClient(async (client): Promise<LifecycleOverviewResult> => {
    // Identity must be proven against the registration authority, not assumed
    // from the requested slug, so cross-project reads stay impossible.
    const projectId = deps.resolveProjectId
      ? deps.resolveProjectId(input.projectSlug)
      : await resolveRegisteredLifecycleProjectId(input.projectSlug, client, deps.env ?? process.env);
    if (!projectId) return { state: 'unavailable', reason: 'project_identity_unmapped' };

    const projection = await client.query(
      `SELECT state, last_event_id::text AS last_event_id, updated_at
       FROM lifecycle_projection_state
       WHERE project_id = $1`,
      [projectId],
    );
    const row = projection.rows[0];
    if (!row) return { state: 'unavailable', reason: 'projection_missing' };
    if (!validStoredProjection(row.state, projectId, row.last_event_id)) {
      return { state: 'unavailable', reason: 'projection_corrupt' };
    }
    const state = row.state as LifecycleProjectionState;

    const submission = await client.query(
      `SELECT plan_id, plan_version, run_id, generation, lease_epoch,
              lease_expires_at, lease_expires_at > clock_timestamp() AS lease_live,
              plan_digest
       FROM orchestration_submissions
       WHERE project_id = $1 AND status = 'active'
       ORDER BY updated_at DESC
       LIMIT 1`,
      [projectId],
    );

    return {
      state: 'ready',
      overview: {
        projectSlug: input.projectSlug,
        projectId,
        cursor: { lastEventId: state.lastEventId, updatedAt: toIso(row.updated_at) },
        planCount: Object.keys(state.plans).length,
        plans: boundPlans(state),
        tasks: boundTasks(state),
        mainResume: boundMainResume(state),
        coordinator: boundCoordinator(submission.rows[0]),
        // ponytail: ceiling — no durable table today records ratified decisions
        // for this project scope, evidence verification, or worker last-run.
        // Upgrade path: read decision_authority_store / a worker run table once
        // they are project-scoped and populated, instead of JSONL audit files.
        capabilities: {
          ratifiedDecisions: 'unavailable',
          evidenceVerification: 'unavailable',
          workerLastRun: 'unavailable',
        },
      },
    };
  }, deps.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', deps.client);

  return read.ok ? read.value : { state: 'unavailable', reason: 'database_unavailable' };
}
