import assert from 'node:assert/strict';
import test from 'node:test';
import type { EventPersistResult } from '../../events/types.js';
import {
  submitOrchestrationResult,
  type SubmitResultDependencies,
} from '../submit-result.js';
import type {
  LifecycleEventEnvelope,
  OrchestrationPlan,
  OrchestrationResult,
} from '../../lifecycle/contracts.js';

const NOW = '2026-08-15T08:00:00.000Z';

function plan(): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: [],
    tasks: [{
      taskId: 'task-1',
      role: 'implementer',
      prompt: 'Implement the bounded task.',
      dependsOn: [],
      capabilityRequirements: [],
      outputSchemaVersion: '1',
    }],
    isolation: { owner: 'host', mode: 'none' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  };
}

function result(): OrchestrationResult {
  return {
    schemaVersion: '2',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 1,
    results: [{
      taskId: 'task-1',
      capsuleId: 'capsule-task-1',
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
      status: 'succeeded',
      output: { summary: 'Tests passed', checks: 3 },
      evidence: [{
        uri: 'artifact://task-1/report',
        trust: 'evidence',
        freshness: 'current',
        durable: true,
        maySupportCurrentState: true,
      }],
    }],
  };
}

function taskContexts() {
  return [{
    taskId: 'task-1',
    capsuleId: 'capsule-task-1',
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  }];
}

function dependencies(
  overrides: Partial<SubmitResultDependencies> & {
    appendEvent?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
  } = {},
): {
  deps: SubmitResultDependencies;
  appended: LifecycleEventEnvelope[];
} {
  const appended: LifecycleEventEnvelope[] = [];
  const appendEvent = overrides.appendEvent ?? (async (event): Promise<EventPersistResult> => {
    appended.push(event);
    return {
      ok: true,
      status: 'success',
      eventId: String(appended.length),
      event,
    };
  });
  const { appendEvent: _appendEvent, ...dependencyOverrides } = overrides;
  const deps: SubmitResultDependencies = {
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(),
      runId,
      generation: 1,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
    appendEventsAtomically: async ({ events }) => {
      const eventIds: string[] = [];
      let deduped = false;
      for (const event of events) {
        let result: EventPersistResult;
        try {
          result = await appendEvent(event);
        } catch {
          return {
            ok: false,
            status: 'failed',
            error: 'event_append_failed',
            failedTaskId: event.taskId ?? undefined,
          };
        }
        if (!result.ok) {
          return {
            ok: false,
            status: result.status,
            error: result.error,
            failedTaskId: event.taskId ?? undefined,
          };
        }
        eventIds.push(result.eventId);
        deduped ||= result.status === 'deduped';
      }
      return { ok: true, status: deduped ? 'deduped' : 'success', eventIds };
    },
    ...dependencyOverrides,
  };
  return { deps, appended };
}

test('submit_result requires exact task capsule, dependency, and generation fence', async () => {
  const exact = result();
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(), runId, generation: 1, leaseEpoch: 1,
      tasks: [{
        taskId: 'task-1', capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64),
        capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64),
      }],
    }),
  });

  for (const mutate of [
    (value: typeof exact) => { value.generation = 2; },
    (value: typeof exact) => { value.results[0].capsuleId = 'capsule-other'; },
    (value: typeof exact) => { value.results[0].capsuleDigest = 'c'.repeat(64); },
    (value: typeof exact) => { value.results[0].capsuleGeneration = 2; },
    (value: typeof exact) => { value.results[0].dependencyDigest = 'd'.repeat(64); },
  ]) {
    const changed = structuredClone(exact);
    mutate(changed);
    const submitted = await submitOrchestrationResult({
      projectId: 'nous', sessionId: 'session-1', receivedAt: NOW, result: changed,
    }, deps);
    assert.equal(submitted.ok, false);
  }
  assert.deepEqual(appended, []);
});

test('submit_result rejects authority without durable task contexts before appending', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(), runId, generation: 1, leaseEpoch: 1,
    }) as Awaited<ReturnType<SubmitResultDependencies['resolveActiveSubmission']>>,
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous', sessionId: 'session-1', receivedAt: NOW, result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'task_context_not_found',
  });
  assert.deepEqual(appended, []);
});

test('submit_result resolves trusted plan and appends one bounded task event', async () => {
  const { deps, appended } = dependencies();
  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: true,
    status: 'success',
    eventIds: ['1'],
  });
  assert.equal(appended.length, 1);
  assert.equal(appended[0].type, 'lifecycle:task:updated');
  assert.equal(appended[0].source, 'nous-mcp');
  assert.equal(appended[0].trustLevel, 'high');
  assert.equal(appended[0].taskId, 'task-1');
  assert.equal(appended[0].runId, 'run-1');
  assert.deepEqual(appended[0].payload, {
    planId: 'plan-1',
    planVersion: 'v1',
    status: 'completed',
    resultStatus: 'succeeded',
    output: { summary: 'Tests passed', checks: 3 },
    evidence: result().results[0].evidence,
  });
  assert.equal(JSON.stringify(appended).includes('Implement the bounded task.'), false);
});

test('submit_result rejects a superseded plan version before appending', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: { ...plan(), planVersion: 'v2' },
      runId,
      generation: 1,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
  });
  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.match(submitted.error, /LCE_RESULT_PLAN_VERSION_MISMATCH/);
  assert.deepEqual(appended, []);
});

test('submit_result rejects a run that trusted authority does not bind', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async () => ({
      plan: plan(),
      runId: 'run-current',
      generation: 2,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'run_not_current',
  });
  assert.deepEqual(appended, []);
});

test('submit_result rejects a stale result lease epoch before appending', async () => {
  let appended = false;
  const { deps } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(),
      runId,
      generation: 7,
      leaseEpoch: 9,
      tasks: taskContexts(),
    }),
    appendEventsAtomically: async () => {
      appended = true;
      return { ok: true, status: 'success', eventIds: ['1'] };
    },
  });
  const stale = result();
  stale.generation = 7;
  stale.leaseEpoch = 1;

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: stale,
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'submission_authority_changed',
  });
  assert.equal(appended, false);
});

test('submit_result uses trusted run generation for lifecycle events', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(),
      runId,
      generation: 7,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
  });

  const currentResult = result();
  currentResult.generation = 7;
  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: currentResult,
  }, deps);

  assert.equal(submitted.ok, true);
  assert.equal(appended[0].generation, 7);
});

test('submit_result rejects an invalid trusted run generation', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(),
      runId,
      generation: -1,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'invalid_run_generation',
  });
  assert.deepEqual(appended, []);
});

test('submit_result rejects a malformed authority plan without throwing', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: { planId: 'plan-1', planVersion: 'v1' } as OrchestrationPlan,
      runId,
      generation: 1,
      leaseEpoch: 1,
      tasks: taskContexts(),
    }),
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.match(submitted.error, /LCE_PLAN_/);
  assert.deepEqual(appended, []);
});

test('submit_result rejects a deeply nested payload without throwing', async () => {
  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 4_000; depth += 1) nested = [nested];
  const deep = result();
  deep.results[0].output = { nested };
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: deep,
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.match(submitted.error, /LCE_PAYLOAD_TOO_DEEP/);
  assert.deepEqual(appended, []);
});

test('submit_result rejects malformed input before resolving authority', async () => {
  let resolved = false;
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => {
      resolved = true;
      return { plan: plan(), runId, generation: 1, leaseEpoch: 1, tasks: taskContexts() };
    },
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: null as unknown as OrchestrationResult,
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'LCE_RESULT_INVALID',
  });
  assert.equal(resolved, false);
  assert.deepEqual(appended, []);
});

test('submit_result rejects empty submissions before resolving authority', async () => {
  let resolved = false;
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async ({ runId }) => {
      resolved = true;
      return { plan: plan(), runId, generation: 1, leaseEpoch: 1, tasks: taskContexts() };
    },
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: { ...result(), results: [] },
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.equal(submitted.error, 'LCE_RESULTS_EMPTY');
  assert.equal(resolved, false);
  assert.deepEqual(appended, []);
});

test('submit_result rejects forbidden raw output keys before appending', async () => {
  const { deps, appended } = dependencies();
  const unsafe = result();
  unsafe.results[0].output = { stdout: 'raw output must not persist' };

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: unsafe,
  }, deps);

  assert.deepEqual(submitted, { ok: false, status: 'failed', error: 'forbidden_result_payload' });
  assert.deepEqual(appended, []);
});

test('submit_result accepts shared output references without treating them as cycles', async () => {
  const shared = { checks: 3 };
  const safe = result();
  safe.results[0].output = { first: shared, second: shared };
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: safe,
  }, deps);

  assert.equal(submitted.ok, true);
  assert.equal(appended.length, 1);
});

test('submit_result redacts secret values before invoking the injected appender', async () => {
  const unsafe = result();
  unsafe.results[0].output = {
    summary: 'used ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
    endpoint: 'postgres://user:s3cretpass@localhost/db',
  };
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: unsafe,
  }, deps);

  assert.equal(submitted.ok, true);
  const serialized = JSON.stringify(appended);
  assert.equal(serialized.includes('ghp_'), false);
  assert.equal(serialized.includes('s3cretpass'), false);
  assert.match(serialized, /REDACTED/);
});

test('submit_result applies the payload bound before secret redaction', async () => {
  const oversized = result();
  oversized.results[0].output = {
    summary: `ghp_${'A'.repeat(11 * 1024)}`,
  };
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: oversized,
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.match(submitted.error, /LCE_PAYLOAD_TOO_LARGE/);
  assert.deepEqual(appended, []);
});

test('submit_result rechecks the payload bound after secret redaction', async () => {
  const expanding = result();
  expanding.results[0].output = {
    values: Array.from({ length: 335 }, () => 'postgres://u:p@h/d'),
    padding: 'x'.repeat(2_500),
  };
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: expanding,
  }, deps);

  assert.equal(submitted.ok, false);
  if (!submitted.ok) assert.match(submitted.error, /LCE_PAYLOAD_TOO_LARGE/);
  assert.deepEqual(appended, []);
});

test('submit_result preserves host cancellation without manufacturing failure', async () => {
  const cancelled = result();
  cancelled.results[0].status = 'cancelled';
  const { deps, appended } = dependencies();

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: cancelled,
  }, deps);

  assert.equal(submitted.ok, true);
  assert.equal(appended[0].payload.status, 'cancelled');
  assert.equal(appended[0].payload.resultStatus, 'cancelled');
});

test('submit_result keeps logical work identity stable across a lease takeover', async () => {
  let leaseEpoch = 1;
  const observed: LifecycleEventEnvelope[] = [];
  const { deps } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: plan(),
      runId,
      generation: 1,
      leaseEpoch,
      tasks: [{
        taskId: 'task-1', capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64),
        capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64),
      }],
    }),
    appendEventsAtomically: async ({ events }) => {
      observed.push(...events);
      return { ok: true, status: 'success', eventIds: [String(observed.length)] };
    },
  });

  const first = result();
  assert.equal((await submitOrchestrationResult({
    projectId: 'nous', sessionId: 'session-1', receivedAt: NOW, result: first,
  }, deps)).ok, true);

  leaseEpoch = 2;
  const retry = result();
  retry.leaseEpoch = leaseEpoch;
  assert.equal((await submitOrchestrationResult({
    projectId: 'nous', sessionId: 'session-1', receivedAt: NOW, result: retry,
  }, deps)).ok, true);

  assert.equal(observed.length, 2);
  assert.equal(
    observed[1].idempotencyKey,
    observed[0].idempotencyKey,
    'coordinator liveness metadata must not change logical work identity',
  );
});

test('submit_result reports replay as deduped without marking achievement', async () => {
  const { deps, appended } = dependencies({
    appendEvent: async (event) => {
      appended.push(event);
      return { ok: true, status: 'deduped', eventId: 'existing-1' };
    },
  });
  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: true,
    status: 'deduped',
    eventIds: ['existing-1'],
  });
  assert.equal(appended.some((event) => /achiev|accept|verif/i.test(event.type)), false);
});

test('submit_result converts a thrown authority dependency into a stable failure', async () => {
  const { deps, appended } = dependencies({
    resolveActiveSubmission: async () => {
      throw new Error('connection secret must not escape');
    },
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: result(),
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'submission_resolution_failed',
  });
  assert.deepEqual(appended, []);
});

test('submit_result exposes no partial event ids when a batch append throws', async () => {
  const twoPlan: OrchestrationPlan = {
    ...plan(),
    tasks: [
      plan().tasks[0],
      { ...plan().tasks[0], taskId: 'task-2' },
    ],
  };
  const twoResult: OrchestrationResult = {
    ...result(),
    results: [
      result().results[0],
      { ...result().results[0], taskId: 'task-2', capsuleId: 'capsule-task-2' },
    ],
  };
  let calls = 0;
  const { deps } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: twoPlan,
      runId,
      generation: 1,
      leaseEpoch: 1,
      tasks: [
        ...taskContexts(),
        { ...taskContexts()[0], taskId: 'task-2', capsuleId: 'capsule-task-2' },
      ],
    }),
    appendEvent: async (event) => {
      calls += 1;
      if (calls === 2) throw new Error('database credential must not escape');
      return {
        ok: true,
        status: 'success',
        eventId: 'event-1',
        event,
      };
    },
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: twoResult,
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'failed',
    error: 'event_append_failed',
    failedTaskId: 'task-2',
  });
});

test('submit_result exposes no partial event ids on a structured batch failure', async () => {
  const twoPlan: OrchestrationPlan = {
    ...plan(),
    tasks: [
      plan().tasks[0],
      { ...plan().tasks[0], taskId: 'task-2' },
    ],
  };
  const twoResult: OrchestrationResult = {
    ...result(),
    results: [
      result().results[0],
      { ...result().results[0], taskId: 'task-2', capsuleId: 'capsule-task-2' },
    ],
  };
  let calls = 0;
  const { deps } = dependencies({
    resolveActiveSubmission: async ({ runId }) => ({
      plan: twoPlan,
      runId,
      generation: 1,
      leaseEpoch: 1,
      tasks: [
        ...taskContexts(),
        { ...taskContexts()[0], taskId: 'task-2', capsuleId: 'capsule-task-2' },
      ],
    }),
    appendEvent: async (event) => {
      calls += 1;
      return calls === 1
        ? { ok: true, status: 'success', eventId: 'event-1', event }
        : { ok: false, status: 'degraded', error: 'append_degraded' };
    },
  });

  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: NOW,
    result: twoResult,
  }, deps);

  assert.deepEqual(submitted, {
    ok: false,
    status: 'degraded',
    error: 'append_degraded',
    failedTaskId: 'task-2',
  });
});
