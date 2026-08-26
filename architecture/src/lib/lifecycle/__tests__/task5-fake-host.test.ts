import assert from 'node:assert/strict';
import test from 'node:test';
import type { EventPersistResult, StoredNousEvent } from '../../events/types.js';
import { projectLifecycleEvents } from '../../events/subscribers/host-event-projector.js';
import { mapClaudeCodeHook } from '../../integrations/claude-code-adapter.js';
import type {
  LifecycleEventEnvelope,
  OrchestrationPlan,
  OrchestrationResult,
} from '../contracts.js';
import {
  validateHostDispatchReceipt,
  type HostDispatchReceipt,
} from '../../orchestration/host-dispatch-receipt.js';
import { orchestratePlan } from '../../orchestration/plan-provider.js';
import {
  submitOrchestrationResult,
  type SubmitResultDependencies,
} from '../../orchestration/submit-result.js';

const NOW = '2026-08-15T12:00:00.000Z';

function fakeClaudeDispatch(
  plan: OrchestrationPlan,
  runId: string,
): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId: plan.planId,
    planVersion: plan.planVersion,
    runId,
    tasks: plan.tasks.map((task, index) => ({
      taskId: task.taskId,
      hostAgentId: `agent-${task.taskId}`,
      executionId: `execution-${task.taskId}`,
      capsuleId: `capsule-${task.taskId}`,
      capsuleDigest: String(index).repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: String(index + 5).repeat(64),
    })),
  };
}

function stored(
  id: string,
  event: LifecycleEventEnvelope,
): StoredNousEvent {
  return {
    id,
    eventType: event.type,
    source: event.source,
    subjectType: event.subject.type,
    subjectId: event.subject.id,
    taskId: event.taskId ?? null,
    sessionId: event.sessionId,
    payload: event.payload,
    createdAt: event.receivedAt,
    consumedAt: null,
    idempotencyKey: event.idempotencyKey,
    hostEventId: event.hostEventId,
    projectId: event.projectId,
    runId: event.runId ?? null,
    eventClass: event.eventClass,
    causationId: event.causationId ?? null,
    correlationId: event.correlationId,
    generation: event.generation,
    trustLevel: event.trustLevel,
    receivedAt: event.receivedAt,
  };
}

test('fake Claude host completes implementation and review with replay-inert lifecycle state', async () => {
  const planned = orchestratePlan({
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [
      {
        taskId: 'implement',
        role: 'implementer',
        prompt: 'Implement the bounded task and return evidence pointers.',
        dependsOn: [],
        capabilityRequirements: ['read', 'test'],
        outputSchemaVersion: 'implementation-v1',
      },
      {
        taskId: 'review',
        role: 'reviewer',
        prompt: 'Review the implementation and return a structured verdict.',
        dependsOn: ['implement'],
        capabilityRequirements: ['read'],
        outputSchemaVersion: 'review-v1',
      },
    ],
    isolationMode: 'worktree',
    reviewPolicy: {
      requireReview: true,
      judgeMode: 'heuristic',
    },
    stopConditions: ['blocked', 'approval_required'],
  });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.equal(planned.plan.tasks[1].role, 'reviewer');
  assert.deepEqual(
    planned.plan.tasks[1].dependsOn,
    ['implement'],
  );

  const dispatch = fakeClaudeDispatch(
    planned.plan,
    'run-1',
  );
  assert.deepEqual(
    validateHostDispatchReceipt(
      dispatch,
      planned.plan,
      'run-1',
    ),
    { ok: true },
  );
  assert.deepEqual(dispatch, {
    schemaVersion: '2',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    tasks: [
      {
        taskId: 'implement',
        hostAgentId: 'agent-implement',
        executionId: 'execution-implement',
        capsuleId: 'capsule-implement',
        capsuleDigest: '0'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: '5'.repeat(64),
      },
      {
        taskId: 'review',
        hostAgentId: 'agent-review',
        executionId: 'execution-review',
        capsuleId: 'capsule-review',
        capsuleDigest: '1'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: '6'.repeat(64),
      },
    ],
  });
  assert.equal(
    new Set(
      dispatch.tasks.map((task) => task.taskId),
    ).size,
    planned.plan.tasks.length,
  );
  assert.equal(
    new Set(
      dispatch.tasks.map((task) =>
        task.hostAgentId),
    ).size,
    planned.plan.tasks.length,
  );
  assert.equal(
    validateHostDispatchReceipt({
      ...dispatch,
      tasks: dispatch.tasks.map((task) => ({
        ...task,
        hostAgentId: 'agent-collapsed',
      })),
    }, planned.plan, 'run-1').ok,
    false,
  );
  assert.equal(
    validateHostDispatchReceipt({
      ...dispatch,
      tasks: dispatch.tasks.slice(0, 1),
    }, planned.plan, 'run-1').ok,
    false,
  );
  assert.equal(
    validateHostDispatchReceipt({
      ...dispatch,
      tasks: [
        { taskId: 'implement', hostAgentId: 123, executionId: 'execution-implement' },
        { taskId: 'review', hostAgentId: '123', executionId: 'execution-review' },
      ],
    } as unknown as HostDispatchReceipt, planned.plan, 'run-1').ok,
    false,
  );
  assert.equal(
    validateHostDispatchReceipt({
      ...dispatch,
      runId: 123,
    } as unknown as HostDispatchReceipt, planned.plan, 123 as unknown as string).ok,
    false,
  );

  const receipts = dispatch.tasks.map((task) =>
    mapClaudeCodeHook({
      hook_event_name: 'SubagentStop',
      session_id: 'session-1',
      prompt_id: 'prompt-1',
      agent_id: task.hostAgentId,
      agent_type: task.taskId === 'review'
        ? 'reviewer'
        : 'implementer',
      last_assistant_message:
        'private host transcript',
    }, {
      projectId: 'nous',
      receivedAt: NOW,
    }),
  );
  for (const [index, receipt] of receipts.entries()) {
    assert.equal(receipt.status, 'mapped');
    if (receipt.status !== 'mapped') continue;
    assert.equal(
      receipt.envelopes[0].type,
      'host:agent:run:finished',
    );
    assert.equal(
      receipt.envelopes[0].subject.id,
      dispatch.tasks[index].hostAgentId,
    );
    assert.doesNotMatch(
      JSON.stringify(receipt.envelopes[0]),
      /private host transcript/,
    );
  }
  assert.equal(
    new Set(receipts.flatMap((receipt) =>
      receipt.status === 'mapped'
        ? receipt.envelopes.map((event) =>
            event.idempotencyKey)
        : [],
    )).size,
    planned.plan.tasks.length,
  );

  const result: OrchestrationResult = {
    schemaVersion: '2',
    planId: dispatch.planId,
    planVersion: dispatch.planVersion,
    runId: dispatch.runId,
    generation: 1,
    leaseEpoch: 1,
    results: [
      {
        taskId: 'implement',
        capsuleId: 'capsule-implement',
        capsuleDigest: '0'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: '5'.repeat(64),
        status: 'succeeded',
        output: { summary: 'Implementation complete' },
        evidence: [{
          uri: 'artifact://task-5/implementation-report',
          trust: 'evidence',
          freshness: 'current',
          durable: true,
          maySupportCurrentState: true,
        }],
      },
      {
        taskId: 'review',
        capsuleId: 'capsule-review',
        capsuleDigest: '1'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: '6'.repeat(64),
        status: 'succeeded',
        output: { verdict: 'PASS', findings: 0 },
        evidence: [{
          uri: 'artifact://task-5/review-report',
          trust: 'evidence',
          freshness: 'current',
          durable: true,
          maySupportCurrentState: true,
        }],
      },
    ],
  };
  const persisted = new Map<string, {
    id: string;
    event: LifecycleEventEnvelope;
  }>();
  const append = async (
    event: LifecycleEventEnvelope,
  ): Promise<EventPersistResult> => {
    const existing = persisted.get(event.idempotencyKey);
    if (existing) {
      return {
        ok: true,
        status: 'deduped',
        eventId: existing.id,
      };
    }
    const entry = {
      id: String(persisted.size + 1),
      event,
    };
    persisted.set(event.idempotencyKey, entry);
    return {
      ok: true,
      status: 'success',
      eventId: entry.id,
      event,
    };
  };
  const appendEventsAtomically: SubmitResultDependencies['appendEventsAtomically'] = async ({ events }) => {
    const staged = new Map(persisted);
    const eventIds: string[] = [];
    let deduped = false;
    for (const event of events) {
      const existing = staged.get(event.idempotencyKey);
      if (existing) {
        eventIds.push(existing.id);
        deduped = true;
        continue;
      }
      const entry = { id: String(staged.size + 1), event };
      staged.set(event.idempotencyKey, entry);
      eventIds.push(entry.id);
    }
    persisted.clear();
    for (const [key, entry] of staged) persisted.set(key, entry);
    return { ok: true, status: deduped ? 'deduped' : 'success', eventIds };
  };
  const resolveActiveSubmission = async (): Promise<{
    plan: OrchestrationPlan;
    runId: string;
    generation: number;
    leaseEpoch: number;
    tasks: Array<{
      taskId: string;
      capsuleId: string;
      capsuleDigest: string;
      capsuleGeneration: number;
      dependencyDigest: string;
    }>;
  }> => ({
    plan: planned.plan,
    runId: result.runId,
    generation: 1,
    leaseEpoch: 1,
    tasks: dispatch.tasks.map((task) => ({
      taskId: task.taskId,
      capsuleId: task.capsuleId,
      capsuleDigest: task.capsuleDigest,
      capsuleGeneration: task.capsuleGeneration,
      dependencyDigest: task.dependencyDigest,
    })),
  });
  const submission = {
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result,
  };

  assert.deepEqual(
    await submitOrchestrationResult(submission, {
      resolveActiveSubmission,
      appendEventsAtomically,
    }),
    {
      ok: true,
      status: 'success',
      eventIds: ['1', '2'],
    },
  );
  assert.deepEqual(
    await submitOrchestrationResult(submission, {
      resolveActiveSubmission,
      appendEventsAtomically,
    }),
    {
      ok: true,
      status: 'deduped',
      eventIds: ['1', '2'],
    },
  );
  assert.equal(persisted.size, 2);

  const events = [...persisted.values()].map((entry) =>
    stored(entry.id, entry.event),
  );
  assert.deepEqual(
    events.map((event) => event.eventType),
    [
      'lifecycle:task:updated',
      'lifecycle:task:updated',
    ],
  );
  assert.equal(
    events.some((event) =>
      /achiev|accept|verif/i.test(event.eventType)),
    false,
  );
  const implementationPayload = events[0].payload as
    Record<string, unknown>;
  const reviewPayload = events[1].payload as
    Record<string, unknown>;
  assert.deepEqual(
    implementationPayload.evidence,
    result.results[0].evidence,
  );
  assert.deepEqual(
    reviewPayload.output,
    { verdict: 'PASS', findings: 0 },
  );
  assert.deepEqual(
    reviewPayload.evidence,
    result.results[1].evidence,
  );

  const rerunResult: OrchestrationResult = {
    ...result,
    runId: 'run-2',
    // A rerun executes under the authority's own generation and lease, and the
    // host reports back exactly the fence it ran against.
    generation: 2,
    leaseEpoch: 2,
  };
  const rerunSubmission = await submitOrchestrationResult({
    ...submission,
    result: rerunResult,
  }, {
    resolveActiveSubmission: async () => ({
      plan: planned.plan,
      runId: rerunResult.runId,
      generation: 2,
      leaseEpoch: 2,
      tasks: dispatch.tasks.map((task) => ({
      taskId: task.taskId,
      capsuleId: task.capsuleId,
      capsuleDigest: task.capsuleDigest,
      capsuleGeneration: task.capsuleGeneration,
      dependencyDigest: task.dependencyDigest,
    })),
    }),
    appendEventsAtomically,
  });
  assert.deepEqual(rerunSubmission, {
    ok: true,
    status: 'success',
    eventIds: ['3', '4'],
  });
  assert.equal(persisted.size, 4);

  const projected = projectLifecycleEvents(events);
  assert.equal(projected.ok, true);
  if (!projected.ok) return;
  assert.equal(
    projected.state.tasks.implement?.status,
    'completed',
  );
  assert.equal(
    projected.state.tasks.review?.status,
    'completed',
  );

  assert.deepEqual(
    projectLifecycleEvents(events, projected.state),
    {
      ok: true,
      state: projected.state,
      applied: 0,
    },
  );
});
