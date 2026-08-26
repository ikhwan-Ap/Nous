import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ORCHESTRATE_TOOL,
  SUBMIT_RESULT_TOOL,
  createOrchestrateHandler,
  createSubmitResultHandler,
} from '../facades/orchestration-facades.js';
import { ISOLATION_MODES } from '../../lib/lifecycle/contracts.js';
import { createToolRegistry } from '../tool-registry.js';
import {
  orchestratePlan,
  type OrchestratePlanInput,
} from '../../lib/orchestration/plan-provider.js';
import {
  submitOrchestrationResult,
  type SubmitResultDependencies,
  type SubmitResultInput,
} from '../../lib/orchestration/submit-result.js';

function planInput(): OrchestratePlanInput {
  return {
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read'],
    tasks: [{
      taskId: 'task-1',
      role: 'implementer',
      prompt: 'Implement and return evidence.',
      dependsOn: [],
      capabilityRequirements: ['read'],
      outputSchemaVersion: 'result-v1',
    }],
    isolationMode: 'none',
    reviewPolicy: { requireReview: false, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  };
}

test('orchestrate facade delegates exact planning-only contract', async () => {
  const input = planInput();
  assert.deepEqual(
    await createOrchestrateHandler()(input),
    orchestratePlan(input),
  );
});

test('submit_result facade delegates only through injected authority and append seams', async () => {
  const planned = orchestratePlan(planInput());
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  const input: SubmitResultInput = {
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: '2026-08-15T12:00:00.000Z',
    result: {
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
        output: { summary: 'done' },
        evidence: [],
      }],
    },
  };
  let appended = 0;
  const deps: SubmitResultDependencies = {
    resolveActiveSubmission: async () => ({
      plan: planned.plan,
      runId: 'run-1',
      generation: 1,
      leaseEpoch: 1,
      tasks: [{
        taskId: 'task-1',
        capsuleId: 'capsule-task-1',
        capsuleDigest: 'a'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: 'b'.repeat(64),
      }],
    }),
    appendEventsAtomically: async ({ events }) => ({
      ok: true,
      status: 'success',
      eventIds: events.map(() => String(++appended)),
    }),
  };

  assert.deepEqual(
    await createSubmitResultHandler(deps)(input),
    await submitOrchestrationResult(input, {
      ...deps,
      appendEventsAtomically: async ({ events }) => ({
        ok: true,
        status: 'success',
        eventIds: events.map(() => '1'),
      }),
    }),
  );
  assert.equal(appended, 1);
});

test('orchestrate publishes exactly the isolation modes the validator accepts', () => {
  const published = [
    ...(ORCHESTRATE_TOOL.inputSchema.properties.isolationMode.enum as readonly string[]),
  ];
  assert.deepEqual(published, [...ISOLATION_MODES]);
  for (const mode of published) {
    const planned = orchestratePlan({ ...planInput(), isolationMode: mode });
    assert.equal(planned.ok, true, `published isolation mode rejected: ${mode}`);
  }
  const rejected = orchestratePlan({
    ...planInput(),
    isolationMode: 'shared' as never,
  });
  assert.equal(rejected.ok, false);
  assert.equal(
    rejected.ok === false
      && rejected.errors.some((e) => e.code === 'LCE_ISOLATION_MODE_INVALID'),
    true,
  );
});

test('orchestration facade registry is valid', () => {
  const noopDeps = {} as SubmitResultDependencies;
  const registry = createToolRegistry(
    [ORCHESTRATE_TOOL, SUBMIT_RESULT_TOOL],
    {
      orchestrate: createOrchestrateHandler(),
      submit_result: createSubmitResultHandler(noopDeps),
    },
  );
  assert.deepEqual(Object.keys(registry), ['orchestrate', 'submit_result']);
});
