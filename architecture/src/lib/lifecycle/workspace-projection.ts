/**
 * Bounded read-only workspace DTO. It joins validated lifecycle state to the
 * accepted orchestration submissions without exposing either raw authority body.
 */
import { withNousEventClient } from '../events/store.js';
import {
  validateStoredOrchestrationAuthority,
  type StoredOrchestrationSubmission,
} from '../persistence/orchestration-submissions.js';
import {
  ID_RE,
  validatePointer,
  type AcceptanceCriterion,
  type EvidencePointer,
} from './contracts.js';
import {
  resolveRegisteredLifecycleProjectId,
  type ProjectIdentityEnv,
} from './project-identity.js';
import {
  validStoredProjection,
  type LifecycleProjectionState,
} from '../events/subscribers/host-event-projector.js';

export const WORKSPACE_PROJECTION_MAX_PLANS = 20;
export const WORKSPACE_PROJECTION_MAX_TASKS = 100;
export const WORKSPACE_PROJECTION_MAX_CHECKLIST = 100;
export const WORKSPACE_PROJECTION_MAX_DEPENDS = 200;
export const WORKSPACE_PROJECTION_MAX_EVIDENCE_PER_CHECK = 8;

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

type PlanEntry = LifecycleProjectionState['plans'][string];

type WorkspaceTask = {
  taskId: string;
  planId: string;
  planVersion: string;
  status: LifecycleProjectionState['tasks'][string]['status'] | 'unavailable';
  statusReason?: 'lifecycle_task_missing';
  role?: 'implementer' | 'reviewer';
  execution?: { runId: string; generation: number };
};

type WorkspaceEdge = {
  planId: string;
  planVersion: string;
  taskId: string;
  dependsOnTaskId: string;
};

type WorkspaceChecklist = {
  planId: string;
  planVersion: string;
  acceptanceId: string;
  requirementId: string;
  required: boolean;
  verificationOwner: 'agent_verifiable' | 'operator_required';
  status: string;
  /**
   * `candidate` is the honest ceiling of this read model: it never claims
   * acceptance, because no durable read model proves the evidence body still
   * exists (see `capabilities.evidenceExistence`).
   */
  closure: 'open' | 'candidate';
  closureReason:
    | 'criterion_not_verified'
    | 'blockers_open'
    | 'approval_not_granted'
    | 'evidence_pointers_missing'
    | 'evidence_body_existence_not_persisted';
  candidateEvidenceRefs?: EvidencePointer[];
  candidateEvidenceTruncation?: Truncation;
};

type Truncation = { truncated: boolean; omitted: number };

type SubmissionAuthority = {
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
};

export type LifecycleWorkspaceProjection = {
  project: { slug: string; id: string };
  cursor: { lastEventId: string; updatedAt: string | null };
  tasks: WorkspaceTask[];
  dependsOn: WorkspaceEdge[];
  checklist: WorkspaceChecklist[];
  truncation: { plans: Truncation; tasks: Truncation; dependsOn: Truncation; checklist: Truncation };
  capabilities: {
    orchestrationSubmission:
      | { state: 'ready'; plans: SubmissionAuthority[] }
      | {
        state: 'unavailable';
        reason:
          | 'active_submission_missing'
          | 'submission_corrupt'
          | 'submission_lease_not_live'
          | 'active_submissions_exceed_bound';
      };
    evidenceExistence: { state: 'unavailable'; reason: 'evidence_body_existence_not_persisted' };
  };
};

export type LifecycleWorkspaceProjectionResult =
  | { state: 'ready'; workspace: LifecycleWorkspaceProjection }
  | { state: 'unavailable'; reason: 'project_identity_unmapped' | 'projection_missing' | 'projection_corrupt' | 'database_unavailable' };

export type LifecycleWorkspaceProjectionDeps = {
  databaseUrl?: string;
  client?: QueryClient;
  resolveProjectId?: (slug: string) => string | null;
  /** Environment pairing source. Defaults to process.env. */
  env?: ProjectIdentityEnv;
};

type SubmissionCapability = LifecycleWorkspaceProjection['capabilities']['orchestrationSubmission'];

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function bound<T>(items: T[], limit: number): { items: T[]; truncation: Truncation } {
  return {
    items: items.slice(0, limit),
    truncation: { truncated: items.length > limit, omitted: Math.max(0, items.length - limit) },
  };
}

function candidateEvidence(evidence: EvidencePointer[]): { refs: EvidencePointer[]; truncation: Truncation } {
  const refs: EvidencePointer[] = [];
  let eligible = 0;
  for (const pointer of evidence) {
    if (
      validatePointer(pointer).ok
      && pointer.durable
      && pointer.freshness === 'current'
      && pointer.maySupportCurrentState
    ) {
      eligible += 1;
      if (refs.length < WORKSPACE_PROJECTION_MAX_EVIDENCE_PER_CHECK) {
        refs.push({
          uri: pointer.uri,
          trust: pointer.trust,
          freshness: pointer.freshness,
          durable: pointer.durable,
          maySupportCurrentState: pointer.maySupportCurrentState,
        });
      }
    }
  }
  return {
    refs,
    truncation: {
      truncated: eligible > WORKSPACE_PROJECTION_MAX_EVIDENCE_PER_CHECK,
      omitted: Math.max(0, eligible - WORKSPACE_PROJECTION_MAX_EVIDENCE_PER_CHECK),
    },
  };
}

/**
 * Canonical closure ownership: `deterministic` is the only agent-verifiable
 * class, and validateLifecyclePlan/evaluateAchievement both require an explicit
 * `approved` for every other class. Approval is part of closure, not decoration.
 */
function approvalGranted(criterion: AcceptanceCriterion): boolean {
  return criterion.closureClass === 'deterministic'
    ? criterion.approvalStatus === 'approved' || criterion.approvalStatus === 'not_required'
    : criterion.approvalStatus === 'approved';
}

const ACTIVE_PLAN_STATES = new Set(['proposed', 'approved', 'active', 'blocked']);

function comparePlanEntries(left: PlanEntry, right: PlanEntry): number {
  if (left.lastGeneration !== right.lastGeneration) return right.lastGeneration - left.lastGeneration;
  const key = (entry: PlanEntry) => `${entry.plan.planId}@${entry.plan.planVersion}`;
  return key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0;
}

function checklist(plans: PlanEntry[]): { items: WorkspaceChecklist[]; truncation: Truncation } {
  const source: WorkspaceChecklist[] = plans.flatMap(({ plan }) => plan.acceptanceCriteria.map((criterion) => {
    const evidence = candidateEvidence(criterion.evidence);
    const closure: Pick<WorkspaceChecklist, 'closure' | 'closureReason' | 'candidateEvidenceRefs' | 'candidateEvidenceTruncation'> =
      criterion.status !== 'verified'
        ? { closure: 'open', closureReason: 'criterion_not_verified' }
        : criterion.blockers.length > 0
          ? { closure: 'open', closureReason: 'blockers_open' }
          : !approvalGranted(criterion)
            ? { closure: 'open', closureReason: 'approval_not_granted' }
            : evidence.refs.length === 0
              ? { closure: 'open', closureReason: 'evidence_pointers_missing' }
              : {
                closure: 'candidate',
                closureReason: 'evidence_body_existence_not_persisted',
                candidateEvidenceRefs: evidence.refs,
                candidateEvidenceTruncation: evidence.truncation,
              };
    return {
      planId: plan.planId,
      planVersion: plan.planVersion,
      acceptanceId: criterion.acceptanceId,
      requirementId: criterion.requirementId,
      required: criterion.required,
      // Canonical closureClass is the sole owner vocabulary: deterministic is
      // agent-verifiable; every review closure class requires an operator.
      verificationOwner: criterion.closureClass === 'deterministic' ? 'agent_verifiable' as const : 'operator_required' as const,
      status: criterion.status,
      ...closure,
    };
  }));
  return bound(source, WORKSPACE_PROJECTION_MAX_CHECKLIST);
}

function taskProjection(
  state: LifecycleProjectionState,
  submissions: StoredOrchestrationSubmission[],
): {
  items: WorkspaceTask[];
  truncation: Truncation;
  dependsOn: WorkspaceEdge[];
  dependsOnTruncation: Truncation;
} {
  const seen = new Set<string>();
  const tasks: WorkspaceTask[] = [];
  const edges: WorkspaceEdge[] = [];
  const key = (taskId: string, planId: string, planVersion: string) => `${taskId}@${planId}@${planVersion}`;
  for (const submission of submissions) {
    for (const task of submission.tasks) {
      seen.add(key(task.taskId, submission.planId, submission.planVersion));
      // A task id is unique only inside one plan version, so lifecycle status is
      // canonical for this row only when the lifecycle record carries the same
      // plan identity; otherwise an older run's status reads as current.
      const lifecycle = state.tasks[task.taskId];
      const current = lifecycle
        && lifecycle.planId === submission.planId
        && lifecycle.planVersion === submission.planVersion
        ? lifecycle
        : null;
      tasks.push({
        taskId: task.taskId,
        planId: submission.planId,
        planVersion: submission.planVersion,
        status: current?.status ?? 'unavailable',
        ...(current ? {} : { statusReason: 'lifecycle_task_missing' as const }),
        ...(task.role === 'implementer' || task.role === 'reviewer' ? { role: task.role } : {}),
        execution: { runId: submission.runId, generation: submission.generation },
      });
      for (const dependsOnTaskId of task.dependsOn) {
        edges.push({
          planId: submission.planId,
          planVersion: submission.planVersion,
          taskId: task.taskId,
          dependsOnTaskId,
        });
      }
    }
  }
  for (const [taskId, lifecycle] of Object.entries(state.tasks)) {
    if (seen.has(key(taskId, lifecycle.planId, lifecycle.planVersion))) continue;
    tasks.push({
      taskId,
      planId: lifecycle.planId,
      planVersion: lifecycle.planVersion,
      status: lifecycle.status,
    });
  }
  const boundedEdges = bound(edges, WORKSPACE_PROJECTION_MAX_DEPENDS);
  return {
    ...bound(tasks, WORKSPACE_PROJECTION_MAX_TASKS),
    dependsOn: boundedEdges.items,
    dependsOnTruncation: boundedEdges.truncation,
  };
}

function submissionsFromRows(
  rows: Record<string, unknown>[],
  projectId: string,
): { submissions: StoredOrchestrationSubmission[]; capability: SubmissionCapability } {
  if (rows.length === 0) {
    return { submissions: [], capability: { state: 'unavailable', reason: 'active_submission_missing' } };
  }
  // Only (project_id, plan_id) is unique among active rows, so several plans can
  // be active at once. Past the bound the workspace cannot show them truthfully,
  // so it fails closed instead of presenting one arbitrary plan as the workspace.
  if (rows.length > WORKSPACE_PROJECTION_MAX_PLANS) {
    return { submissions: [], capability: { state: 'unavailable', reason: 'active_submissions_exceed_bound' } };
  }
  const submissions: StoredOrchestrationSubmission[] = [];
  for (const row of rows) {
    const submission = {
      schemaVersion: String(row.schema_version ?? ''),
      projectId: String(row.project_id ?? ''),
      planId: String(row.plan_id ?? ''),
      planVersion: String(row.plan_version ?? ''),
      runId: String(row.run_id ?? ''),
      generation: Number(row.generation),
      leaseEpoch: Number(row.lease_epoch),
      status: String(row.status ?? ''),
      planDigest: String(row.plan_digest ?? ''),
      capabilityRequirements: row.capability_requirements as string[],
      isolationMode: String(row.isolation_mode ?? ''),
      reviewPolicy: row.review_policy as StoredOrchestrationSubmission['reviewPolicy'],
      stopConditions: row.stop_conditions as string[],
      tasks: row.task_graph as StoredOrchestrationSubmission['tasks'],
    } as StoredOrchestrationSubmission;
    if (
      !validateStoredOrchestrationAuthority(submission).ok
      || submission.projectId !== projectId
      || !ID_RE.test(submission.runId)
      || !Number.isSafeInteger(submission.generation)
      || submission.generation < 0
      || submission.status !== 'active'
    ) return { submissions: [], capability: { state: 'unavailable', reason: 'submission_corrupt' } };
    // An active row keeps status 'active' after its coordinator lease expires.
    // Only a live lease with epoch >= 1 is current execution authority, matching
    // the persistence normalizer that owns this table.
    if (
      row.lease_live !== true
      || !Number.isSafeInteger(submission.leaseEpoch)
      || submission.leaseEpoch < 1
    ) return { submissions: [], capability: { state: 'unavailable', reason: 'submission_lease_not_live' } };
    submissions.push(submission);
  }
  return {
    submissions,
    capability: {
      state: 'ready',
      plans: submissions.map(({ planId, planVersion, runId, generation }) => ({ planId, planVersion, runId, generation })),
    },
  };
}

export async function readLifecycleWorkspaceProjection(
  input: { projectSlug: string },
  deps: LifecycleWorkspaceProjectionDeps = {},
): Promise<LifecycleWorkspaceProjectionResult> {
  // An explicitly injected resolver stays fully authoritative and is applied
  // before any connection is opened, so an unmapped project never touches the DB.
  if (deps.resolveProjectId && !deps.resolveProjectId(input.projectSlug)) {
    return { state: 'unavailable', reason: 'project_identity_unmapped' };
  }

  const result = await withNousEventClient(async (client): Promise<LifecycleWorkspaceProjectionResult> => {
    // Identity must be proven against the registration authority, not assumed
    // from the requested slug, so cross-project reads stay impossible.
    const projectId = deps.resolveProjectId
      ? deps.resolveProjectId(input.projectSlug)
      : await resolveRegisteredLifecycleProjectId(input.projectSlug, client, deps.env ?? process.env);
    if (!projectId) return { state: 'unavailable', reason: 'project_identity_unmapped' };

    const projection = await client.query(
      `SELECT state, last_event_id::text AS last_event_id, updated_at
       FROM lifecycle_projection_state WHERE project_id = $1`,
      [projectId],
    );
    const row = projection.rows[0];
    if (!row) return { state: 'unavailable', reason: 'projection_missing' };
    if (!validStoredProjection(row.state, projectId, row.last_event_id)) {
      return { state: 'unavailable', reason: 'projection_corrupt' };
    }
    const state = row.state as LifecycleProjectionState;
    const activeSubmissions = await client.query(
      `SELECT project_id, plan_id, plan_version, run_id, generation, status,
              schema_version, plan_digest, capability_requirements, isolation_mode,
              review_policy, stop_conditions, task_graph, lease_epoch,
              lease_expires_at > clock_timestamp() AS lease_live
       FROM orchestration_submissions
       WHERE project_id = $1 AND status = 'active'
       ORDER BY plan_id ASC
       LIMIT $2`,
      [projectId, WORKSPACE_PROJECTION_MAX_PLANS + 1],
    );
    const authority = submissionsFromRows(activeSubmissions.rows, projectId);
    const tasks = taskProjection(state, authority.submissions);
    // Checklist is an orientation surface for currently actionable plans, not
    // historical closure evidence. Match overview's canonical active state set
    // before ranking so stale/superseded generations cannot consume the bound.
    const planEntries = Object.values(state.plans)
      .filter((entry) => ACTIVE_PLAN_STATES.has(entry.plan.state))
      .sort(comparePlanEntries);
    const checks = checklist(planEntries.slice(0, WORKSPACE_PROJECTION_MAX_PLANS));
    return {
      state: 'ready',
      workspace: {
        project: { slug: input.projectSlug, id: projectId },
        cursor: { lastEventId: state.lastEventId, updatedAt: toIso(row.updated_at) },
        tasks: tasks.items,
        dependsOn: tasks.dependsOn,
        checklist: checks.items,
        truncation: {
          plans: {
            truncated: planEntries.length > WORKSPACE_PROJECTION_MAX_PLANS,
            omitted: Math.max(0, planEntries.length - WORKSPACE_PROJECTION_MAX_PLANS),
          },
          tasks: tasks.truncation,
          dependsOn: tasks.dependsOnTruncation,
          checklist: checks.truncation,
        },
        capabilities: {
          orchestrationSubmission: authority.capability,
          // ponytail: lifecycle stores evidence refs but no durable body-existence read model.
          // Upgrade only after evidence publication persists project-scoped availability.
          evidenceExistence: { state: 'unavailable', reason: 'evidence_body_existence_not_persisted' },
        },
      },
    };
  }, deps.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', deps.client);
  return result.ok ? result.value : { state: 'unavailable', reason: 'database_unavailable' };
}
