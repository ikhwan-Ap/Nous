import assert from 'node:assert/strict';
import test from 'node:test';
import {
  orchestratePlan,
  type OrchestratePlanInput,
} from '../orchestration/plan-provider.js';

function input(): OrchestratePlanInput {
  return {
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [
      {
        taskId: 'implement',
        role: 'implementer',
        prompt: 'Implement the bounded task.',
        dependsOn: [],
        capabilityRequirements: ['read', 'test'],
        outputSchemaVersion: 'result-v1',
      },
      {
        taskId: 'review',
        role: 'reviewer',
        prompt: 'Review the bounded result.',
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
  };
}

test('planning-only orchestrate returns a validated host-owned plan', () => {
  assert.deepEqual(orchestratePlan(input()), {
    ok: true,
    plan: {
      schemaVersion: '1',
      planId: 'plan-1',
      planVersion: 'v1',
      capabilityRequirements: ['read', 'test'],
      tasks: input().tasks,
      isolation: { owner: 'host', mode: 'worktree' },
      reviewPolicy: {
        requireReview: true,
        judgeMode: 'heuristic',
      },
      stopConditions: ['blocked', 'approval_required'],
    },
  });
});

test('planning-only orchestrate returns contract errors for an invalid DAG', () => {
  const invalid = input();
  invalid.tasks[0].dependsOn = ['review'];

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.some((error) => error.code === 'LCE_PLAN_CYCLE'));
  }
});

test('planning-only orchestrate rejects unbounded prompts and invalid capabilities', () => {
  const invalid = input();
  invalid.capabilityRequirements = [''];
  invalid.tasks[0].prompt = 'x'.repeat(32 * 1024 + 1);
  invalid.tasks[0].capabilityRequirements = [42 as unknown as string];

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes('LCE_TASK_PROMPT_TOO_LARGE'));
    assert.ok(codes.includes('LCE_CAPABILITY_INVALID'));
  }
});

test('planning-only orchestrate rejects malformed review and isolation policy', () => {
  const invalid = input();
  invalid.reviewPolicy = {
    requireReview: 'yes' as unknown as boolean,
    judgeMode: 'unknown' as 'heuristic',
  };
  invalid.isolationMode = 'nested' as 'worktree';

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes('LCE_REVIEW_POLICY_INVALID'));
    assert.ok(codes.includes('LCE_ISOLATION_MODE_INVALID'));
  }
});

test('planning-only orchestrate rejects malformed runtime input without throwing', () => {
  assert.deepEqual(
    orchestratePlan(null as unknown as OrchestratePlanInput),
    {
      ok: false,
      status: 'failed',
      errors: [{
        code: 'LCE_PLAN_INPUT_INVALID',
        message: 'orchestration input must be an object',
      }],
    },
  );
});

test('planning-only orchestrate requires a bounded non-empty task DAG', () => {
  const empty = input();
  empty.tasks = [];
  const emptyResult = orchestratePlan(empty);
  assert.equal(emptyResult.ok, false);
  if (!emptyResult.ok) {
    assert.ok(emptyResult.errors.some((error) => error.code === 'LCE_PLAN_TASKS_EMPTY'));
  }

  const oversized = input();
  oversized.tasks = Array.from({ length: 101 }, (_, index) => ({
    ...input().tasks[0],
    taskId: `task-${index}`,
  }));
  const oversizedResult = orchestratePlan(oversized);
  assert.equal(oversizedResult.ok, false);
  if (!oversizedResult.ok) {
    assert.ok(oversizedResult.errors.some((error) => error.code === 'LCE_PLAN_TASKS_TOO_MANY'));
  }
});

test('planning-only orchestrate rejects duplicate and unknown task dependencies', () => {
  const invalid = input();
  invalid.tasks[1] = {
    ...invalid.tasks[1],
    taskId: 'implement',
    dependsOn: ['missing'],
  };

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes('LCE_PLAN_DUPLICATE_TASK'));
    assert.ok(codes.includes('LCE_PLAN_DEPENDENCY_UNKNOWN'));
  }
});

test('planning-only orchestrate validates task roles, output schemas, and stop conditions', () => {
  const invalid = input();
  invalid.tasks[0].role = '';
  invalid.tasks[0].outputSchemaVersion = 42 as unknown as string;
  invalid.stopConditions = [null as unknown as string];

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes('LCE_TASK_ROLE_INVALID'));
    assert.ok(codes.includes('LCE_OUTPUT_SCHEMA_REQUIRED'));
    assert.ok(codes.includes('LCE_STOP_CONDITIONS_INVALID'));
  }
});

test('planning-only orchestrate fails closed before walking an oversized dependency chain', () => {
  const invalid = input();
  invalid.tasks = Array.from({ length: 20_000 }, (_, index) => ({
    ...input().tasks[0],
    taskId: `task-${index}`,
    dependsOn: index === 19_999 ? [] : [`task-${index + 1}`],
  }));

  assert.deepEqual(orchestratePlan(invalid), {
    ok: false,
    status: 'failed',
    errors: [{
      code: 'LCE_PLAN_TASKS_TOO_MANY',
      field: 'tasks',
      message: 'orchestration task DAG exceeds 100 tasks',
    }],
  });
});

test('planning-only orchestrate converts throwing nested accessors to a structured failure', () => {
  const invalid = input();
  Object.defineProperty(invalid.tasks[0], 'prompt', {
    get() {
      throw new Error('private accessor failure');
    },
  });

  assert.deepEqual(orchestratePlan(invalid), {
    ok: false,
    status: 'failed',
    errors: [{
      code: 'LCE_PLAN_INPUT_INVALID',
      message: 'orchestration input must be an object',
    }],
  });
});

test('planning-only orchestrate returns a detached exact-field plan', () => {
  const source = input();
  (source.tasks[0] as typeof source.tasks[0] & { stdout: string }).stdout = 'raw output';
  (source.reviewPolicy as typeof source.reviewPolicy & {
    stdout: string;
    nested: { mutable: boolean };
  }).stdout = 'raw review output';
  (source.reviewPolicy as typeof source.reviewPolicy & {
    nested: { mutable: boolean };
  }).nested = { mutable: true };
  const result = orchestratePlan(source);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  source.tasks[0].prompt = 'mutated';
  source.tasks[0].dependsOn.push('later');
  source.tasks.push({ ...source.tasks[0], taskId: 'later' });
  source.capabilityRequirements.push('write');
  source.stopConditions.push('later');
  source.reviewPolicy.requireReview = false;
  (source.reviewPolicy as typeof source.reviewPolicy & {
    nested: { mutable: boolean };
  }).nested.mutable = false;

  assert.equal(result.plan.tasks.length, 2);
  assert.equal(result.plan.tasks[0].prompt, 'Implement the bounded task.');
  assert.deepEqual(result.plan.tasks[0].dependsOn, []);
  assert.deepEqual(result.plan.capabilityRequirements, ['read', 'test']);
  assert.deepEqual(result.plan.stopConditions, ['blocked', 'approval_required']);
  assert.equal(result.plan.reviewPolicy.requireReview, true);
  assert.equal('stdout' in result.plan.tasks[0], false);
  assert.equal('stdout' in result.plan.reviewPolicy, false);
  assert.equal('nested' in result.plan.reviewPolicy, false);
});

test('planning-only orchestrate rejects task capabilities the plan never declares', () => {
  const invalid = input();
  invalid.tasks[0].capabilityRequirements = ['read', 'test', 'shell'];

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const undeclared = result.errors.filter(
      (error) => error.code === 'LCE_TASK_CAPABILITY_UNDECLARED',
    );
    assert.ok(undeclared.length >= 1);
    assert.deepEqual(
      undeclared.map((error) => error.field),
      ['implement'],
    );
  }

  const union = input();
  union.capabilityRequirements = ['read', 'test', 'shell'];
  assert.equal(orchestratePlan(union).ok, true);
});

test('planning-only orchestrate measures the prompt ceiling in UTF-8 bytes', () => {
  const invalid = input();
  invalid.tasks[0].prompt = 'é'.repeat(17_000);

  const result = orchestratePlan(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.some((error) => error.code === 'LCE_TASK_PROMPT_TOO_LARGE'));
  }
});
