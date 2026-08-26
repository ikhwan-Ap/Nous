import assert from 'node:assert/strict';
import test from 'node:test';
import type { RegisterSubmissionResult } from '../../lib/persistence/orchestration-submissions.js';
import { runOrchestrationDispatchCli } from '../orchestration-dispatch.js';

const input = {
  projectId: 'nous',
  runId: 'run-1',
  plan: {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: [],
    tasks: [{
      taskId: 'task-1',
      role: 'implementer',
      prompt: 'private host dispatch prompt',
      dependsOn: [],
      capabilityRequirements: [],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'none' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  },
  receipt: {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    tasks: [{ taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'execution-1', capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64) }],
  },
  coordinatorHolderId: 'coordinator-a',
  leaseTtlMs: 300_000,
};

test('dispatch CLI registers authority and returns only bounded identity', async () => {
  let received: unknown;
  const output = await runOrchestrationDispatchCli(JSON.stringify(input), {
    databaseUrl: 'postgres://isolated-test',
    register: async (value): Promise<RegisterSubmissionResult> => {
      received = value;
      return {
        ok: true,
        status: 'registered',
        runId: 'run-1',
        generation: 1,
        leaseEpoch: 1,
        leaseExpiresAt: '2026-08-16T12:05:00.000Z',
      };
    },
    closePool: async () => undefined,
  });

  assert.deepEqual(received, input);
  assert.deepEqual(output, {
    exitCode: 0,
    stdout: '{"ok":true,"status":"registered","runId":"run-1","generation":1,"leaseEpoch":1,"leaseExpiresAt":"2026-08-16T12:05:00.000Z"}\n',
    stderr: '',
  });
  assert.equal(output.stdout.includes('private host dispatch prompt'), false);
});

test('dispatch CLI fails loudly without database authority or with malformed input', async () => {
  let called = false;
  const register = async (): Promise<RegisterSubmissionResult> => {
    called = true;
    return { ok: false, error: 'must_not_run' };
  };

  assert.deepEqual(await runOrchestrationDispatchCli(JSON.stringify(input), {
    databaseUrl: '',
    register,
    closePool: async () => undefined,
  }), {
    exitCode: 1,
    stdout: '',
    stderr: 'orchestration_dispatch_failed:no_database_url\n',
  });
  assert.equal(called, false);

  assert.deepEqual(await runOrchestrationDispatchCli('{private invalid json', {
    databaseUrl: 'postgres://isolated-test',
    register,
    closePool: async () => undefined,
  }), {
    exitCode: 1,
    stdout: '',
    stderr: 'orchestration_dispatch_failed:invalid_input\n',
  });
  assert.equal(called, false);
});

test('dispatch CLI rejects a missing top-level run and an envelope/receipt run mismatch before register', async () => {
  let called = false;
  const register = async (): Promise<RegisterSubmissionResult> => {
    called = true;
    return { ok: false, error: 'must_not_run' };
  };
  const run = (value: unknown) => runOrchestrationDispatchCli(JSON.stringify(value), {
    databaseUrl: 'postgres://isolated-test',
    register,
    closePool: async () => undefined,
  });

  // Absent / non-string runId must fail invalid_input, not be coerced by a regex.
  for (const runId of [undefined, null, 123, '', 'run 1']) {
    const { runId: _drop, ...rest } = input;
    assert.deepEqual(
      await run(runId === undefined ? rest : { ...rest, runId }),
      {
        exitCode: 1,
        stdout: '',
        stderr: 'orchestration_dispatch_failed:invalid_input\n',
      },
    );
  }

  // Envelope run and host receipt run must agree before anything is registered.
  assert.deepEqual(await run({ ...input, runId: 'run-envelope' }), {
    exitCode: 1,
    stdout: '',
    stderr: 'orchestration_dispatch_failed:invalid_input\n',
  });
  assert.equal(called, false);
});

test('dispatch CLI reports stable registration failure and always closes the pool', async () => {
  let closed = 0;
  const output = await runOrchestrationDispatchCli(JSON.stringify(input), {
    databaseUrl: 'postgres://isolated-test',
    register: async () => ({ ok: false, error: 'submission_run_conflict' }),
    closePool: async () => { closed += 1; },
  });

  assert.deepEqual(output, {
    exitCode: 1,
    stdout: '',
    stderr: 'orchestration_dispatch_failed:submission_run_conflict\n',
  });
  assert.equal(closed, 1);
  assert.equal(output.stderr.includes('private host dispatch prompt'), false);
});
