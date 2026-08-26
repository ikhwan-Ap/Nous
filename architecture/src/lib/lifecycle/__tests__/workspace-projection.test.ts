import assert from 'node:assert/strict';
import test from 'node:test';
import { toSubmissionRecord } from '../../persistence/orchestration-submissions.js';
import type { EvidencePointer } from '../contracts.js';
import {
  readLifecycleWorkspaceProjection,
  WORKSPACE_PROJECTION_MAX_DEPENDS,
  WORKSPACE_PROJECTION_MAX_PLANS,
} from '../workspace-projection.js';
import { routeLifecycle } from '../../../routes/lifecycle-routes.js';
import { Readable } from 'node:stream';

const projectId = 'lifecycle-proj-nous';
const evidence: EvidencePointer = {
  uri: 'artifact://verified-report',
  trust: 'artifact',
  freshness: 'current',
  durable: true,
  maySupportCurrentState: true,
};

const lifecycleState = {
  schemaVersion: '1' as const,
  projectId,
  lastEventId: '12',
  plans: {
    'plan-1@v1': {
      plan: {
        schemaVersion: '1',
        planId: 'plan-1',
        planVersion: 'v1',
        state: 'active',
        requirements: [{ requirementId: 'req-1', title: 'private requirement body' }],
        acceptanceCriteria: [
          {
            acceptanceId: 'check-agent',
            requirementId: 'req-1',
            required: true,
            closureClass: 'deterministic',
            status: 'verified',
            approvalStatus: 'not_required',
            blockers: [],
            evidence: [evidence],
          },
          {
            acceptanceId: 'check-operator',
            requirementId: 'req-1',
            required: true,
            closureClass: 'security_review',
            status: 'open',
            approvalStatus: 'pending',
            blockers: ['security-review'],
            evidence: [],
          },
        ],
      },
      lastEventId: '10',
      lastGeneration: 1,
    },
  },
  tasks: {
    'task-agent': { planId: 'plan-1', planVersion: 'v1', status: 'started', lastEventId: '11', lastGeneration: 1 },
    'task-lifecycle-only': { planId: 'plan-1', planVersion: 'v1', status: 'completed', lastEventId: '12', lastGeneration: 1 },
  },
  hostSessions: {},
};

/**
 * Rows are always built through the canonical record builder so `plan_digest`
 * stays valid: a hand-mutated task graph would fail authority validation and
 * make every assertion below pass for the wrong reason.
 */
function submissionRow(
  overrides: Record<string, unknown> = {},
  task: { role?: string; dependsOn?: string[] } = {},
  identity: { planId: string; planVersion: string; runId: string } = {
    planId: 'plan-1', planVersion: 'v1', runId: 'run-1',
  },
) {
  const authority = toSubmissionRecord(projectId, {
    schemaVersion: '1',
    planId: identity.planId,
    planVersion: identity.planVersion,
    capabilityRequirements: ['read'],
    tasks: [
      {
        taskId: 'task-agent',
        role: task.role ?? 'implementer',
        prompt: 'private task prompt',
        dependsOn: task.dependsOn ?? ['task-review'],
        capabilityRequirements: ['read'],
        outputSchemaVersion: 'result-v1',
      },
      {
        taskId: 'task-review',
        role: 'reviewer',
        prompt: 'private review prompt',
        dependsOn: [],
        capabilityRequirements: ['read'],
        outputSchemaVersion: 'result-v1',
      },
    ],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  }, {
    schemaVersion: '2',
    planId: identity.planId,
    planVersion: identity.planVersion,
    runId: identity.runId,
    tasks: [
      { taskId: 'task-agent', hostAgentId: 'agent-1', executionId: 'execution-task-agent', capsuleId: 'capsule-task-agent', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64) },
      { taskId: 'task-review', hostAgentId: 'agent-2', executionId: 'execution-task-review', capsuleId: 'capsule-task-review', capsuleDigest: 'c'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'd'.repeat(64) },
    ],
  }, identity.runId);

  return {
    project_id: authority.projectId,
    plan_id: authority.planId,
    plan_version: authority.planVersion,
    run_id: authority.runId,
    generation: 3,
    status: 'active',
    schema_version: authority.schemaVersion,
    plan_digest: authority.planDigest,
    capability_requirements: authority.capabilityRequirements,
    isolation_mode: authority.isolationMode,
    review_policy: authority.reviewPolicy,
    stop_conditions: authority.stopConditions,
    task_graph: authority.tasks,
    lease_epoch: 1,
    lease_expires_at: '2026-08-24T00:00:00.000Z',
    lease_live: true,
    ...overrides,
  };
}

/** A second plan that is active at the same time as plan-1, sharing a task id. */
function secondSubmissionRow() {
  const authority = toSubmissionRecord(projectId, {
    schemaVersion: '1',
    planId: 'plan-2',
    planVersion: 'v1',
    capabilityRequirements: ['read'],
    tasks: [{
      taskId: 'task-agent',
      role: 'implementer',
      prompt: 'second plan prompt',
      dependsOn: [],
      capabilityRequirements: ['read'],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  }, {
    schemaVersion: '2',
    planId: 'plan-2',
    planVersion: 'v1',
    runId: 'run-2',
    tasks: [{ taskId: 'task-agent', hostAgentId: 'agent-9', executionId: 'execution-task-agent', capsuleId: 'capsule-task-agent', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64) }],
  }, 'run-2');

  return {
    project_id: authority.projectId,
    plan_id: authority.planId,
    plan_version: authority.planVersion,
    run_id: authority.runId,
    generation: 1,
    status: 'active',
    schema_version: authority.schemaVersion,
    plan_digest: authority.planDigest,
    capability_requirements: authority.capabilityRequirements,
    isolation_mode: authority.isolationMode,
    review_policy: authority.reviewPolicy,
    stop_conditions: authority.stopConditions,
    task_graph: authority.tasks,
    lease_epoch: 1,
    lease_expires_at: '2026-08-24T00:00:00.000Z',
    lease_live: true,
  };
}

function client(rows: unknown[], state: unknown) {
  return {
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('lifecycle_projection_state')) {
        return { rows: [{ state, last_event_id: '12', updated_at: '2026-08-23T00:00:00.000Z' }] };
      }
      if (sql.includes('orchestration_submissions')) {
        const limit = Number(params?.[1]);
        return { rows: Number.isFinite(limit) ? rows.slice(0, limit) : rows };
      }
      return { rows: [] };
    },
  };
}

async function read(rows: unknown[] = [submissionRow()], state: unknown = lifecycleState) {
  return readLifecycleWorkspaceProjection({ projectSlug: 'nous' }, {
    client: client(rows, state),
    resolveProjectId: (slug) => slug === 'nous' ? projectId : null,
  });
}

test('workspace projection safely joins canonical lifecycle status with the accepted task graph', async () => {
  const result = await read();

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const { workspace } = result;
  assert.deepEqual(workspace.project, { slug: 'nous', id: projectId });
  assert.deepEqual(workspace.tasks, [
    {
      taskId: 'task-agent',
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'started',
      role: 'implementer',
      execution: { runId: 'run-1', generation: 3 },
    },
    {
      taskId: 'task-review',
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'unavailable',
      statusReason: 'lifecycle_task_missing',
      role: 'reviewer',
      execution: { runId: 'run-1', generation: 3 },
    },
    {
      taskId: 'task-lifecycle-only',
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'completed',
    },
  ]);
  assert.deepEqual(workspace.dependsOn, [{
    planId: 'plan-1',
    planVersion: 'v1',
    taskId: 'task-agent',
    dependsOnTaskId: 'task-review',
  }]);
  assert.deepEqual(workspace.checklist, [
    {
      planId: 'plan-1',
      planVersion: 'v1',
      acceptanceId: 'check-agent',
      requirementId: 'req-1',
      required: true,
      verificationOwner: 'agent_verifiable',
      status: 'verified',
      closure: 'candidate',
      closureReason: 'evidence_body_existence_not_persisted',
      candidateEvidenceRefs: [evidence],
      candidateEvidenceTruncation: { truncated: false, omitted: 0 },
    },
    {
      planId: 'plan-1',
      planVersion: 'v1',
      acceptanceId: 'check-operator',
      requirementId: 'req-1',
      required: true,
      verificationOwner: 'operator_required',
      status: 'open',
      closure: 'open',
      closureReason: 'criterion_not_verified',
    },
  ]);
  assert.deepEqual(workspace.truncation, {
    plans: { truncated: false, omitted: 0 },
    tasks: { truncated: false, omitted: 0 },
    dependsOn: { truncated: false, omitted: 0 },
    checklist: { truncated: false, omitted: 0 },
  });
  assert.deepEqual(workspace.capabilities.orchestrationSubmission, {
    state: 'ready',
    plans: [{ planId: 'plan-1', planVersion: 'v1', runId: 'run-1', generation: 3 }],
  });
  assert.deepEqual(workspace.capabilities.evidenceExistence, {
    state: 'unavailable',
    reason: 'evidence_body_existence_not_persisted',
  });

  const serialized = JSON.stringify(workspace);
  assert.equal(/private requirement body|private task prompt|private review prompt|promptDigest|promptByteCount|model|provider/.test(serialized), false);

  const unknownRoleResult = await read([submissionRow({}, { role: 'untrusted-task-label' })]);
  assert.equal(unknownRoleResult.state, 'ready');
  if (unknownRoleResult.state === 'ready') assert.equal('role' in unknownRoleResult.workspace.tasks[0], false);
});

test('workspace projection never reads a task status across a different plan version', async () => {
  // The active submission is plan-1@v2 and reuses the task id. The lifecycle
  // record still carries v1 status, which is a prior run, never current for v2.
  const authority = toSubmissionRecord(projectId, {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v2',
    capabilityRequirements: ['read'],
    tasks: [{
      taskId: 'task-agent',
      role: 'implementer',
      prompt: 'v2 prompt',
      dependsOn: [],
      capabilityRequirements: ['read'],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  }, {
    schemaVersion: '2',
    planId: 'plan-1',
    planVersion: 'v2',
    runId: 'run-1',
    tasks: [{ taskId: 'task-agent', hostAgentId: 'agent-1', executionId: 'execution-task-agent', capsuleId: 'capsule-task-agent', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64) }],
  }, 'run-1');
  const v2 = submissionRow({
    plan_version: authority.planVersion,
    plan_digest: authority.planDigest,
    task_graph: authority.tasks,
  });

  const result = await read([v2]);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.tasks[0], {
    taskId: 'task-agent',
    planId: 'plan-1',
    planVersion: 'v2',
    status: 'unavailable',
    statusReason: 'lifecycle_task_missing',
    role: 'implementer',
    execution: { runId: 'run-1', generation: 3 },
  });
  // The v1 lifecycle row survives under its own plan identity, never as v2.
  assert.ok(result.workspace.tasks.some((task) =>
    task.taskId === 'task-agent' && task.planVersion === 'v1' && task.status === 'started'));
});

test('workspace projection keeps every concurrently active plan distinct instead of picking one', async () => {
  const result = await read([submissionRow(), secondSubmissionRow()]);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const capability = result.workspace.capabilities.orchestrationSubmission;
  assert.equal(capability.state, 'ready');
  if (capability.state !== 'ready') return;
  assert.deepEqual(capability.plans, [
    { planId: 'plan-1', planVersion: 'v1', runId: 'run-1', generation: 3 },
    { planId: 'plan-2', planVersion: 'v1', runId: 'run-2', generation: 1 },
  ]);
  // The shared task id belongs to both plans and is attributed to each, never merged.
  const shared = result.workspace.tasks.filter((task) => task.taskId === 'task-agent');
  assert.deepEqual(shared.map((task) => `${task.planId}@${task.planVersion}:${task.status}`), [
    'plan-1@v1:started',
    'plan-2@v1:unavailable',
  ]);
  assert.deepEqual(shared.map((task) => task.execution?.runId), ['run-1', 'run-2']);
});

test('workspace projection fails closed when active plans exceed the projection bound', async () => {
  const rows = Array.from({ length: WORKSPACE_PROJECTION_MAX_PLANS + 1 }, (_, index) => submissionRow({}, {}, {
    planId: `plan-${index + 1}`,
    planVersion: 'v1',
    runId: `run-${index + 1}`,
  }));
  const result = await read(rows);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.capabilities.orchestrationSubmission, {
    state: 'unavailable',
    reason: 'active_submissions_exceed_bound',
  });
  assert.deepEqual(result.workspace.dependsOn, []);
  assert.equal(result.workspace.tasks.every((task) => !('execution' in task)), true);
});

test('workspace projection rejects an active row whose coordinator lease is not live', async () => {
  for (const dead of [
    submissionRow({ lease_live: false }),
    submissionRow({ lease_live: undefined }),
    submissionRow({ lease_epoch: 0 }),
  ]) {
    const result = await read([dead]);
    assert.equal(result.state, 'ready');
    if (result.state !== 'ready') continue;
    assert.deepEqual(result.workspace.capabilities.orchestrationSubmission, {
      state: 'unavailable',
      reason: 'submission_lease_not_live',
    });
    assert.equal(result.workspace.tasks.every((task) => !('execution' in task)), true);
  }
});

test('workspace projection rejects a row bound to another project', async () => {
  const result = await read([submissionRow({ project_id: 'lifecycle-proj-other' })]);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.capabilities.orchestrationSubmission, {
    state: 'unavailable',
    reason: 'submission_corrupt',
  });
});

test('workspace projection bounds dependency edges and reports the omitted count', async () => {
  // Neither the orchestration contract nor stored-authority validation caps a
  // task's dependsOn array, so a valid graph can carry unbounded repeated edges.
  const result = await read([submissionRow({}, {
    dependsOn: Array.from({ length: WORKSPACE_PROJECTION_MAX_DEPENDS + 5 }, () => 'task-review'),
  })]);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.workspace.dependsOn.length, WORKSPACE_PROJECTION_MAX_DEPENDS);
  assert.deepEqual(result.workspace.truncation.dependsOn, { truncated: true, omitted: 5 });
});

test('workspace projection never claims closure beyond approval or evidence-existence authority', async () => {
  const state = structuredClone(lifecycleState);
  const criteria = state.plans['plan-1@v1'].plan.acceptanceCriteria;
  // An operator-owned criterion marked verified with current durable evidence
  // still lacks the canonical approval every non-deterministic class requires.
  criteria[1].status = 'verified';
  criteria[1].evidence = [evidence];
  criteria[1].blockers = [];
  criteria[1].approvalStatus = 'pending';

  const result = await read([submissionRow()], state);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.checklist[1], {
    planId: 'plan-1',
    planVersion: 'v1',
    acceptanceId: 'check-operator',
    requirementId: 'req-1',
    required: true,
    verificationOwner: 'operator_required',
    status: 'verified',
    closure: 'open',
    closureReason: 'approval_not_granted',
  });

  // Approved operator review still stops at candidate: no body-existence proof.
  const approved = structuredClone(state);
  approved.plans['plan-1@v1'].plan.acceptanceCriteria[1].approvalStatus = 'approved';
  const next = await read([submissionRow()], approved);
  assert.equal(next.state, 'ready');
  if (next.state !== 'ready') return;
  const approvedCriterion = next.workspace.checklist[1];
  assert.deepEqual({
    closure: approvedCriterion.closure,
    closureReason: approvedCriterion.closureReason,
    candidateEvidenceRefs: approvedCriterion.candidateEvidenceRefs,
  }, {
    closure: 'candidate',
    closureReason: 'evidence_body_existence_not_persisted',
    candidateEvidenceRefs: [evidence],
  });
  assert.deepEqual(approvedCriterion.candidateEvidenceTruncation, { truncated: false, omitted: 0 });
  assert.equal('accepted' in approvedCriterion, false);
});

test('workspace projection leaves verified criteria with blockers open', async () => {
  const state = structuredClone(lifecycleState);
  state.plans['plan-1@v1'].plan.acceptanceCriteria[0].blockers = ['awaiting-operator'];

  const result = await read([submissionRow()], state);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const criterion = result.workspace.checklist[0];
  assert.equal(criterion.closure, 'open');
  assert.equal(criterion.closureReason, 'blockers_open');
  assert.equal('candidateEvidenceRefs' in criterion, false);
});

test('workspace projection filters non-live plans before checklist ranking and bounds', async () => {
  const state = structuredClone(lifecycleState);
  const plans = state.plans as Record<string, typeof state.plans['plan-1@v1']>;
  for (let index = 0; index < WORKSPACE_PROJECTION_MAX_PLANS; index += 1) {
    const plan = structuredClone(plans['plan-1@v1']);
    plan.plan.planId = `stale-plan-${index}`;
    plan.plan.planVersion = 'v1';
    plan.plan.state = index % 2 === 0 ? 'stale' : 'superseded';
    plan.lastGeneration = 100 + index;
    plans[`${plan.plan.planId}@v1`] = plan;
  }

  const result = await read([submissionRow()], state);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.workspace.checklist.every((item) => item.planId === 'plan-1'), true);
  assert.deepEqual(result.workspace.truncation.plans, { truncated: false, omitted: 0 });
});

test('workspace projection accounts for candidate evidence omitted by its per-criterion cap', async () => {
  const state = structuredClone(lifecycleState);
  state.plans['plan-1@v1'].plan.acceptanceCriteria[0].evidence = Array.from(
    { length: 10 },
    (_, index) => ({ ...evidence, uri: `artifact://verified-report-${index}` }),
  );

  const result = await read([submissionRow()], state);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const criterion = result.workspace.checklist[0] as unknown as {
    closure: string;
    candidateEvidenceRefs?: EvidencePointer[];
    candidateEvidenceTruncation?: { truncated: boolean; omitted: number };
  };
  assert.equal(criterion.closure, 'candidate');
  assert.equal(criterion.candidateEvidenceRefs?.length, 8);
  assert.deepEqual(criterion.candidateEvidenceTruncation, { truncated: true, omitted: 2 });
});

test('workspace projection keeps non-current or non-durable checklist evidence unclosed', async () => {
  const stale = structuredClone(lifecycleState);
  stale.plans['plan-1@v1'].plan.acceptanceCriteria[0].evidence = [{ ...evidence, freshness: 'stale' as const }];
  const result = await read([submissionRow()], stale);
  assert.equal(result.state, 'ready');
  if (result.state === 'ready') {
    assert.deepEqual(result.workspace.checklist[0], {
      planId: 'plan-1',
      planVersion: 'v1',
      acceptanceId: 'check-agent',
      requirementId: 'req-1',
      required: true,
      verificationOwner: 'agent_verifiable',
      status: 'verified',
      closure: 'open',
      closureReason: 'evidence_pointers_missing',
    });
  }
});

class MockResponse {
  statusCode = 0;
  body = '';
  writeHead(statusCode: number) { this.statusCode = statusCode; }
  end(body = '') { this.body += String(body); }
}

function request(url: string) {
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method: 'GET', url, headers: {} });
  return req as never;
}

test('workspace projection route validates active project binding and omits provider errors', async () => {
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug: string) => slug === 'nous',
    readOverview: async () => ({ state: 'unavailable' as const, reason: 'projection_missing' as const }),
    readWorkspaceProjection: async () => ({ state: 'ready' as const, workspace: { project: { slug: 'nous', id: projectId } } as never }),
  };
  const ok = new MockResponse();
  assert.equal(await routeLifecycle(request('/api/lifecycle/workspace-projection?projectSlug=nous'), ok as never, ctx), true);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(JSON.parse(ok.body), { state: 'ready', workspace: { project: { slug: 'nous', id: projectId } } });

  const unknown = new MockResponse();
  await routeLifecycle(request('/api/lifecycle/workspace-projection?projectSlug=other'), unknown as never, ctx);
  assert.deepEqual(JSON.parse(unknown.body), { state: 'unavailable', reason: 'unknown_project' });

  const unavailable = new MockResponse();
  await routeLifecycle(request('/api/lifecycle/workspace-projection'), unavailable as never, {
    ...ctx,
    readWorkspaceProjection: async () => { throw new Error('postgres://user:secret@host'); },
  });
  assert.equal(unavailable.statusCode, 503);
  assert.deepEqual(JSON.parse(unavailable.body), { state: 'unavailable', reason: 'workspace_projection_read_failed' });
});

test('workspace projection route uses its production default only for the active server project', async () => {
  const saved = {
    database: process.env.NOUS_DATABASE_URL,
    slug: process.env.NOUS_PROJECT_SLUG,
    id: process.env.NOUS_PROJECT_ID,
  };
  delete process.env.NOUS_DATABASE_URL;
  process.env.NOUS_PROJECT_SLUG = 'nous';
  process.env.NOUS_PROJECT_ID = projectId;
  try {
    const ctx = {
      allowedOrigins: [],
      activeProjectSlug: 'nous',
      isKnownProject: (slug: string) => slug === 'nous' || slug === 'other',
      readOverview: async () => ({ state: 'unavailable' as const, reason: 'projection_missing' as const }),
    };
    const active = new MockResponse();
    await routeLifecycle(request('/api/lifecycle/workspace-projection'), active as never, ctx);
    assert.deepEqual(JSON.parse(active.body), { state: 'unavailable', reason: 'database_unavailable' });

    const override = new MockResponse();
    await routeLifecycle(request('/api/lifecycle/workspace-projection?projectSlug=other'), override as never, ctx);
    assert.equal(override.statusCode, 403);
    assert.deepEqual(JSON.parse(override.body), { state: 'unavailable', reason: 'active_project_mismatch' });
  } finally {
    if (saved.database === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = saved.database;
    if (saved.slug === undefined) delete process.env.NOUS_PROJECT_SLUG;
    else process.env.NOUS_PROJECT_SLUG = saved.slug;
    if (saved.id === undefined) delete process.env.NOUS_PROJECT_ID;
    else process.env.NOUS_PROJECT_ID = saved.id;
  }
});

test('workspace projection leaves task graph unavailable when no accepted submission exists', async () => {
  const result = await read([]);

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.workspace.capabilities.orchestrationSubmission, {
    state: 'unavailable',
    reason: 'active_submission_missing',
  });
  assert.deepEqual(result.workspace.dependsOn, []);
  assert.equal(result.workspace.tasks.some((task) => 'execution' in task), false);
});
