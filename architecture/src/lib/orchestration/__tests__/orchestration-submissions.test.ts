import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { type OrchestrationPlan } from '../../lifecycle/contracts.js';
import {
  validateHostDispatchReceipt,
  type HostDispatchReceipt,
} from '../host-dispatch-receipt.js';
import { submitOrchestrationResult } from '../submit-result.js';
import type { LifecycleEventEnvelope } from '../../lifecycle/contracts.js';
import {
  acquireCoordinatorLease,
  createAppendSubmissionEventsAtomically,
  createResolveActiveSubmission,
  registerActiveSubmission as registerSubmission,
  releaseCoordinatorLease,
  renewCoordinatorLease,
  toSubmissionRecord,
  validateStoredExecutionIdentity,
  validateStoredOrchestrationAuthority,
} from '../../persistence/orchestration-submissions.js';

// SQL fixture for the floor tables shared by registration tests. The production
// registration function still derives, validates and writes every attestation.
async function registerActiveSubmission(
  input: Parameters<typeof registerSubmission>[0],
  opts: Parameters<typeof registerSubmission>[1] = {},
) {
  if (!opts?.client) return registerSubmission(input, opts);
  const inner = opts.client;
  let sequence = 0;
  return registerSubmission(input, { ...opts, client: {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('mandatory_context_project_locks')) {
        return { rows: sql.startsWith('SELECT') ? [{ project_id: params[0] }] : [] };
      }
      if (sql.includes('task_mandatory_context_')) {
        return { rows: sql.includes('RETURNING event_sequence') ? [{ event_sequence: String(++sequence) }] : [] };
      }
      const result = await inner.query(sql, params);
      if (sql.includes('FROM orchestration_submissions') || sql.includes('INSERT INTO orchestration_submissions')) {
        return { ...result, rows: result.rows.map((row) => ({
          ...row, created_at: row.created_at ?? '2026-08-16T12:00:00.000Z',
        })) };
      }
      return result;
    },
  } });
}

function plan(prompt = 'Implement the bounded task.'): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [{
      taskId: 'task-1',
      role: 'implementer',
      prompt,
      dependsOn: [],
      capabilityRequirements: ['read', 'test'],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  };
}

function receipt(runId = 'run-1'): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId: 'plan-1',
    planVersion: 'v1',
    runId,
    tasks: [{
      taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'execution-1',
      capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64),
    }],
  };
}

function taskContext(taskId: string) {
  return {
    taskId,
    capsuleId: taskId === 'task-1' ? 'capsule-task-1' : `capsule-${taskId}`,
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  };
}

function lifecycleEvent(
  taskId: string,
  generation = 1,
): LifecycleEventEnvelope {
  return {
    schemaVersion: '1',
    idempotencyKey: `submit-result:${taskId}`,
    projectId: 'nous',
    sessionId: 'session-1',
    taskId,
    runId: 'run-1',
    hostEventId: `submit-result:${taskId}`,
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: 'lifecycle:task:updated',
    subject: { type: 'lifecycle_task', id: taskId },
    generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: 'run-1',
    occurredAt: '2026-08-15T08:00:00.000Z',
    receivedAt: '2026-08-15T08:00:00.000Z',
    payload: { planId: 'plan-1', planVersion: 'v1', status: 'completed' },
  };
}

test('dispatch receipt v2 scopes task-context identity without changing plan v1', () => {
  assert.deepEqual(validateHostDispatchReceipt(receipt(), plan(), 'run-1'), { ok: true });
  assert.equal(plan().schemaVersion, '1');
  assert.equal(validateHostDispatchReceipt(
    { ...receipt(), schemaVersion: '1' } as unknown as HostDispatchReceipt,
    plan(),
    'run-1',
  ).ok, false);
});

test('dispatch receipt binds bounded host-supplied task capsule identity', () => {
  const capsule = {
    capsuleId: 'capsule-task-1',
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  };
  const admitted = {
    ...receipt(),
    tasks: [{ ...receipt().tasks[0], ...capsule }],
  } as HostDispatchReceipt;

  assert.deepEqual(validateHostDispatchReceipt(admitted, plan(), 'run-1'), { ok: true });
  for (const field of Object.keys(capsule)) {
    const missing = structuredClone(admitted) as unknown as { tasks: Array<Record<string, unknown>> };
    delete missing.tasks[0][field];
    assert.equal(
      validateHostDispatchReceipt(missing as unknown as HostDispatchReceipt, plan(), 'run-1').ok,
      false,
      `missing ${field} must fail closed`,
    );
  }
  assert.equal(JSON.stringify(admitted).includes('Implement the bounded task.'), false);
});

test('dispatch receipt accepts canonical execution identity and explicit parent fact', () => {
  const child = {
    ...receipt(),
    tasks: [{
      ...receipt().tasks[0],
      hostAgentId: 'agent-native-1',
      executionId: 'execution-1',
      parentExecutionId: 'execution-parent-1',
    }],
  };

  assert.deepEqual(validateHostDispatchReceipt(child, plan(), 'run-1'), { ok: true });
  assert.equal(child.tasks[0].executionId === child.tasks[0].taskId, false);
  assert.equal(child.tasks[0].executionId === child.runId, false);
});

test('dispatch receipt rejects missing, native-alias, and malformed parent execution facts', () => {
  for (const task of [
    { taskId: 'task-1', hostAgentId: 'agent-1' },
    { taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'task-1' },
    { taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'run-1' },
    { taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'execution-1', parentExecutionId: 'execution-1' },
    { taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'execution-1', parentExecutionId: 123 },
  ]) {
    assert.equal(validateHostDispatchReceipt({ ...receipt(), tasks: [task] } as HostDispatchReceipt, plan(), 'run-1').ok, false);
  }
  const twoTaskPlan = { ...plan(), tasks: [...plan().tasks, { ...plan().tasks[0], taskId: 'task-2' }] };
  assert.equal(validateHostDispatchReceipt({
    ...receipt(),
    tasks: [
      { ...receipt().tasks[0], hostAgentId: 'agent-1', executionId: 'agent-2' },
      { ...receipt().tasks[0], taskId: 'task-2', hostAgentId: 'agent-2', executionId: 'execution-2' },
    ],
  }, twoTaskPlan, 'run-1').ok, false);
});

test('submission record rejects a receipt whose run differs from the supplied run', () => {
  assert.throws(
    () => toSubmissionRecord('nous', plan(), receipt('run-host'), 'run-envelope'),
    /LCE_DISPATCH_RUN_MISMATCH/,
  );
  // The supplied run is the one that gets stored, and only after equality holds.
  assert.equal(toSubmissionRecord('nous', plan(), receipt('run-1'), 'run-1').runId, 'run-1');
});

test('submission record rejects a missing or non-string supplied run', () => {
  for (const expected of [undefined, null, 123, 'run 1', ''] as unknown[]) {
    assert.throws(
      () => toSubmissionRecord('nous', plan(), receipt('run-1'), expected as string),
      /LCE_DISPATCH_RUN_MISMATCH/,
    );
  }
});

test('submission record replaces prompts with validation-only digests', () => {
  const original = plan('private dispatch prompt');
  const record = toSubmissionRecord('nous', original, receipt(), 'run-1');
  const serialized = JSON.stringify(record);

  assert.equal(serialized.includes('private dispatch prompt'), false);
  assert.match(record.tasks[0].promptDigest, /^[a-f0-9]{64}$/);
  assert.equal(record.tasks[0].promptByteCount, Buffer.byteLength('private dispatch prompt', 'utf8'));
  assert.match(record.planDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(validateStoredOrchestrationAuthority(record), { ok: true });
  assert.equal('prompt' in record.tasks[0], false);
});

test('submission registration persists only host-derived canonical execution metadata', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql, params });
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) return { rows: [] };
      if (sql.includes('COALESCE(MAX(generation), 0) + 1')) return { rows: [{ generation: 1 }] };
      if (sql.includes('INSERT INTO orchestration_submissions')) {
        return { rows: [{ lease_epoch: 1, lease_expires_at: '2026-08-16T12:05:00.000Z' }] };
      }
      // Registration now announces each dispatch on this same transaction, so
      // the ledger append must return an id the way a live one does. Returning
      // no row is how a REJECTED append looks, and that must abort the
      // registration rather than commit a silent dispatch.
      if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
      return { rows: [] };
    },
  };
  const registered = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-1',
    plan: plan(),
    receipt: receipt(),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client });

  assert.equal(registered.ok, true);
  const insert = calls.find(({ sql }) => sql.includes('INSERT INTO orchestration_executions'));
  assert.ok(insert);
  assert.deepEqual(insert.params, [
    'nous', 'plan-1', 1, 'run-1', ['task-1'], ['execution-1'], [null], ['dispatched'],
    ['capsule-task-1'], ['a'.repeat(64)], [1], ['b'.repeat(64)],
  ]);
  assert.doesNotMatch(insert.sql, /lease_epoch/);
  assert.equal(JSON.stringify(insert).match(/prompt|transcript|command|env|cwd|model|provider|account|stdout|stderr|secret/i), null);
});

test('registration writes the maximum task batch in one bounded statement', async () => {
  const size = 100; // validateStoredOrchestrationAuthority caps tasks at 100.
  const tasks = Array.from({ length: size }, (_, index) => ({
    ...plan().tasks[0],
    taskId: `task-${index}`,
  }));
  // Each task's parent is the previous one, so the chain is at maximum depth
  // and the insert order must still place every parent before its child.
  const receiptTasks = Array.from({ length: size }, (_, index) => ({
    taskId: `task-${index}`,
    hostAgentId: `agent-${index}`,
    executionId: `execution-${index}`,
    capsuleId: `capsule-task-${index}`,
    capsuleDigest: index.toString(16).padStart(64, '0'),
    capsuleGeneration: 1,
    dependencyDigest: (index + 100).toString(16).padStart(64, '0'),
    ...(index === 0 ? {} : { parentExecutionId: `execution-${index - 1}` }),
  }));
  const inserts: Array<{ sql: string; params?: unknown[] }> = [];
  const registered = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-1',
    plan: { ...plan(), tasks },
    receipt: { ...receipt(), tasks: receiptTasks },
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, {
    client: {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO orchestration_executions')) inserts.push({ sql, params });
        if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) return { rows: [] };
        if (sql.includes('COALESCE(MAX(generation), 0) + 1')) return { rows: [{ generation: 1 }] };
        if (sql.includes('INSERT INTO orchestration_submissions')) {
          return { rows: [{ lease_epoch: 1, lease_expires_at: '2026-08-16T12:05:00.000Z' }] };
        }
        if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
        return { rows: [] };
      },
    },
  });

  assert.equal(registered.ok, true, JSON.stringify(registered));
  // The whole batch is ONE round trip, not 100 sequential awaits under the
  // global advisory lock.
  assert.equal(inserts.length, 1);
  const [taskIds, executionIds, parents] = inserts[0].params!.slice(4) as string[][];
  assert.equal(taskIds.length, size);
  assert.equal(executionIds.length, size);
  // Parents precede children in the emitted order, which is what the self-FK
  // requires within a single statement.
  for (const [index, parent] of parents.entries()) {
    if (parent === null) continue;
    assert.ok(
      executionIds.indexOf(parent) < index,
      `parent ${parent} must be inserted before its child at ${index}`,
    );
  }
  // Values stay parameterized; nothing is interpolated into the SQL text.
  assert.equal(/execution-\d/.test(inserts[0].sql), false);
});

test('submission registration rejects unknown and cyclic host parent execution facts before SQL', async () => {
  for (const tasks of [
    [{ ...receipt().tasks[0], parentExecutionId: 'execution-missing' }],
    [
      { ...receipt().tasks[0], parentExecutionId: 'execution-2' },
      {
        ...receipt().tasks[0], taskId: 'task-2', hostAgentId: 'agent-2', executionId: 'execution-2',
        capsuleId: 'capsule-task-2', capsuleDigest: 'c'.repeat(64),
        dependencyDigest: 'd'.repeat(64), parentExecutionId: 'execution-1',
      },
    ],
  ]) {
    let queries = 0;
    const submitted = await registerActiveSubmission({
      projectId: 'nous',
      runId: 'run-1',
      plan: tasks.length === 1 ? plan() : { ...plan(), tasks: [...plan().tasks, { ...plan().tasks[0], taskId: 'task-2' }] },
      receipt: { ...receipt(), tasks },
      coordinatorHolderId: 'coordinator-a',
      leaseTtlMs: 300_000,
    }, { client: { query: async () => { queries += 1; return { rows: [] }; } } });
    assert.deepEqual(submitted, { ok: false, error: 'invalid_execution_parentage' });
    assert.equal(queries, 0);
  }
});

test('registration dedupes an exact retry after a lease takeover bumped the epoch', async () => {
  const record = toSubmissionRecord('nous', plan(), receipt(), 'run-1');
  // Dispatched at epoch 1; the lease was then released and re-acquired, so the
  // submission row now carries epoch 2 while the identity rows still describe
  // the same run and generation. Execution identity is run/generation metadata,
  // so an exact retry must dedupe rather than conflict.
  const stored = [{
    task_id: 'task-1',
    execution_id: 'execution-1',
    parent_execution_id: null,
    state: 'dispatched',
    generation: 1,
    lease_epoch: 1,
    capsule_id: 'capsule-task-1',
    capsule_digest: 'a'.repeat(64),
    capsule_generation: 1,
    dependency_digest: 'b'.repeat(64),
  }];
  const registered = await registerActiveSubmission({
    projectId: 'nous', runId: 'run-1', plan: plan(), receipt: receipt(),
    coordinatorHolderId: 'coordinator-b', leaseTtlMs: 300_000,
  }, {
    client: {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('FROM orchestration_executions')) {
          // Faithful filter: every identity column the query actually binds.
          return {
            rows: stored.filter((row) => Number(params[3]) === row.generation
              && (params.length < 5 || Number(params[4]) === row.lease_epoch)),
          };
        }
        if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
          return { rows: [{
            plan_version: record.planVersion,
            plan_digest: record.planDigest,
            generation: 1,
            lease_holder_id: 'coordinator-b',
            lease_epoch: 2,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
            lease_live: true,
            status: 'active',
          }] };
        }
        return { rows: [] };
      },
    },
  });

  assert.deepEqual(registered, {
    ok: true,
    status: 'deduped',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 2,
    leaseExpiresAt: '2026-08-16T12:05:00.000Z',
  });
});

test('registration rejects a conflicting replay before committing', async () => {
  const record = toSubmissionRecord('nous', plan(), receipt(), 'run-1');
  const registered = await registerActiveSubmission({
    projectId: 'nous', runId: 'run-1', plan: plan(), receipt: receipt(),
    coordinatorHolderId: 'coordinator-a', leaseTtlMs: 300_000,
  }, {
    client: {
      async query(sql: string) {
        if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
          return { rows: [{
            plan_version: record.planVersion, plan_digest: record.planDigest,
            generation: 1, lease_holder_id: 'coordinator-a', lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:05:00.000Z', lease_live: true, status: 'active',
          }] };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return { rows: [{
            task_id: 'task-1', execution_id: 'execution-conflict', parent_execution_id: null, state: 'dispatched',
          }] };
        }
        return { rows: [] };
      },
    },
  });
  assert.deepEqual(registered, { ok: false, error: 'submission_run_conflict' });
});

test('stored execution identity accepts capsule fence and rejects missing or raw metadata', () => {
  const identity = {
    executionId: 'execution-1', parentExecutionId: null, state: 'dispatched',
    capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  };
  assert.deepEqual(validateStoredExecutionIdentity(identity), { ok: true });
  for (const field of ['capsuleId', 'capsuleDigest', 'capsuleGeneration', 'dependencyDigest']) {
    const missing = { ...identity } as Record<string, unknown>;
    delete missing[field];
    assert.deepEqual(validateStoredExecutionIdentity(missing), {
      ok: false, error: 'corrupt_orchestration_execution',
    });
  }
  assert.deepEqual(validateStoredExecutionIdentity({ ...identity, prompt: 'forbidden' }), {
    ok: false, error: 'corrupt_orchestration_execution',
  });
});

test('stored execution identity rejects self-parenting and disallowed metadata', () => {
  for (const execution of [
    { executionId: 'execution-1', parentExecutionId: 'execution-1', state: 'dispatched' },
    { executionId: 'execution-1', parentExecutionId: null, state: 'completed' },
    { executionId: 'execution-1', parentExecutionId: null, state: 'dispatched', prompt: 'forbidden' },
  ]) {
    assert.deepEqual(validateStoredExecutionIdentity(execution), {
      ok: false,
      error: 'corrupt_orchestration_execution',
    });
  }
});

test('stored authority rejects legacy task rows containing raw prompts', () => {
  const record = toSubmissionRecord('nous', plan(), receipt(), 'run-1');
  const legacy = {
    ...record,
    tasks: [{ ...record.tasks[0], prompt: 'private legacy prompt' }],
  };
  const validation = validateStoredOrchestrationAuthority(legacy);
  assert.equal(validation.ok, false);
  if (!validation.ok) assert.match(validation.error, /raw_prompt|legacy/);
});

test('stored authority rejects tampered capabilities, dependencies, and plan digest', () => {
  const record = toSubmissionRecord('nous', plan(), receipt(), 'run-1');
  for (const tampered of [
    { ...record, tasks: [{ ...record.tasks[0], capabilityRequirements: ['write'] }] },
    { ...record, tasks: [{ ...record.tasks[0], dependsOn: ['missing-task'] }] },
    { ...record, planDigest: '0'.repeat(64) },
  ]) {
    assert.deepEqual(validateStoredOrchestrationAuthority(tampered), {
      ok: false,
      error: 'corrupt_orchestration_submission',
    });
  }
});

test('registration validates receipt then atomically supersedes the active run', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql, params });
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')
        && !sql.includes('FROM orchestration_executions')) {
        return { rows: [] };
      }
      if (sql.includes('COALESCE(MAX(generation), 0) + 1')) {
        return { rows: [{ generation: '2' }] };
      }
      if (sql.includes('INSERT INTO orchestration_submissions')) {
        return {
          rows: [{
            lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
          }],
        };
      }
      if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
      return { rows: [] };
    },
  };

  const registered = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-2',
    plan: plan(),
    receipt: receipt('run-2'),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client });

  assert.deepEqual(registered, {
    ok: true,
    status: 'registered',
    runId: 'run-2',
    generation: 2,
    leaseEpoch: 1,
    leaseExpiresAt: '2026-08-16T12:05:00.000Z',
  });
  assert.deepEqual(calls.map(({ sql }) => sql.trim().split(/\s+/).slice(0, 3).join(' ')), [
    'BEGIN',
    "SELECT pg_advisory_xact_lock(hashtext('nous:orchestration-submissions:v1'), hashtext($1))",
    'SELECT plan_version, plan_digest,',
    'SELECT COALESCE(MAX(generation), 0)',
    'UPDATE orchestration_submissions SET',
    'INSERT INTO orchestration_submissions',
    'INSERT INTO orchestration_executions',
    // The dispatch announcement lands on this same transaction, BEFORE COMMIT:
    // appended after, a crash between the two would leave dispatched work that
    // no consumer ever sees as running.
    'INSERT INTO nous_events',
    'COMMIT',
  ]);
  assert.deepEqual(calls[1].params, ['nous']);
  const insert = calls.find(({ sql }) => sql.includes('INSERT INTO orchestration_submissions'));
  assert.ok(insert);
  assert.equal(JSON.stringify(insert.params).includes('Implement the bounded task.'), false);
});

test('registration is idempotent for the same active run and rejects invalid receipts before SQL', async () => {
  const record = toSubmissionRecord('nous', plan(), receipt(), 'run-1');
  let queryCount = 0;
  const client = {
    async query(sql: string) {
      queryCount += 1;
      if (sql.includes('FROM orchestration_executions')) {
        return { rows: [{
          task_id: 'task-1', execution_id: 'execution-1', parent_execution_id: null, state: 'dispatched',
          capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64), capsule_generation: 1,
          dependency_digest: 'b'.repeat(64),
        }] };
      }
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
        return {
          rows: [{
            plan_version: record.planVersion,
            plan_digest: record.planDigest,
            generation: 4,
            lease_holder_id: 'coordinator-a',
            lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
            lease_live: true,
            status: 'active',
          }],
        };
      }
      return { rows: [] };
    },
  };

  assert.deepEqual(await registerActiveSubmission({
    projectId: 'nous', runId: 'run-1', plan: plan(), receipt: receipt(),
    coordinatorHolderId: 'coordinator-a', leaseTtlMs: 300_000,
  }, { client }), {
    ok: true,
    status: 'deduped',
    runId: 'run-1',
    generation: 4,
    leaseEpoch: 1,
    leaseExpiresAt: '2026-08-16T12:05:00.000Z',
  });

  let invalidQueries = 0;
  const invalid = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-1',
    plan: plan(),
    receipt: { ...receipt(), tasks: [] },
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client: { query: async () => { invalidQueries += 1; return { rows: [] }; } } });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /LCE_DISPATCH_TASK_MISSING/);
  assert.equal(invalidQueries, 0);
  assert.equal(queryCount, 5);
});

test('registration rejects a receipt run that differs from the supplied run before any SQL', async () => {
  let queries = 0;
  const client = { query: async () => { queries += 1; return { rows: [] }; } };

  const mismatched = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-caller',
    plan: plan(),
    receipt: receipt('run-host'),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client });
  assert.equal(mismatched.ok, false);
  if (!mismatched.ok) assert.match(mismatched.error, /LCE_DISPATCH_RUN_MISMATCH/);

  // A missing top-level run is an identity failure, not a regex coercion.
  const absent = await registerActiveSubmission({
    projectId: 'nous',
    plan: plan(),
    receipt: receipt('run-1'),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  } as unknown as Parameters<typeof registerActiveSubmission>[0], { client });
  assert.equal(absent.ok, false);
  if (!absent.ok) assert.equal(absent.error, 'invalid_lease_identity');

  assert.equal(queries, 0);
});

test('resolver returns stored active authority rather than echoing the requested run', async () => {
  const record = { ...toSubmissionRecord('nous', plan(), receipt('run-current'), 'run-current'), generation: 7 };
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const resolve = createResolveActiveSubmission({
    client: {
      async query(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (sql.includes('FROM orchestration_executions')) {
          return { rows: [{
            task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64),
            capsule_generation: 1, dependency_digest: 'b'.repeat(64),
          }] };
        }
        return {
          rows: [{
            project_id: record.projectId,
            plan_id: record.planId,
            plan_version: record.planVersion,
            run_id: record.runId,
            generation: record.generation,
            lease_holder_id: 'coordinator-a',
            lease_epoch: 9,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
            lease_live: true,
            status: 'active',
            schema_version: record.schemaVersion,
            plan_digest: record.planDigest,
            capability_requirements: record.capabilityRequirements,
            isolation_mode: record.isolationMode,
            review_policy: record.reviewPolicy,
            stop_conditions: record.stopConditions,
            task_graph: record.tasks,
          }],
        };
      },
    },
  });

  const authority = await resolve({
    projectId: 'nous',
    planId: 'plan-1',
    runId: 'run-stale',
  });

  assert.equal(authority?.runId, 'run-current');
  assert.equal(authority?.generation, 7);
  assert.equal(authority?.leaseEpoch, 9);
  assert.equal(authority?.plan.planId, 'plan-1');
  assert.deepEqual(queries[0].params, ['nous', 'plan-1']);
});

test('resolver rejects an invalid supplied runId before querying the database', async () => {
  let queries = 0;
  const resolve = createResolveActiveSubmission({
    client: { query: async () => { queries += 1; return { rows: [] }; } },
  });
  for (const runId of ['', 'run 1', 'run/1', 'r'.repeat(161), 123 as unknown as string]) {
    await assert.rejects(
      resolve({ projectId: 'nous', planId: 'plan-1', runId }),
      /invalid_submission_identity/,
    );
  }
  assert.equal(queries, 0);
});

test('resolver fails closed for missing rows and corrupt stored authority', async () => {
  const missing = createResolveActiveSubmission({
    client: { query: async () => ({ rows: [] }) },
  });
  assert.equal(await missing({ projectId: 'nous', planId: 'plan-1', runId: 'run-1' }), null);

  const corrupt = createResolveActiveSubmission({
    client: { query: async () => ({ rows: [{ generation: -1 }] }) },
  });
  await assert.rejects(
    corrupt({ projectId: 'nous', planId: 'plan-1', runId: 'run-1' }),
    /submission_resolution_failed/,
  );
});

test('submission authority never falls through to the developer database', async () => {
  const previous = process.env.NOUS_DATABASE_URL;
  process.env.NOUS_DATABASE_URL = 'postgres://127.0.0.1:1/must-not-connect';
  try {
    const registered = await registerActiveSubmission({
      projectId: 'nous',
      runId: 'run-1',
      plan: plan(),
      receipt: receipt(),
      coordinatorHolderId: 'coordinator-a',
      leaseTtlMs: 300_000,
    }, { databaseUrl: '' });
    assert.deepEqual(registered, { ok: false, error: 'no_database_url' });

    const resolve = createResolveActiveSubmission({ databaseUrl: '' });
    await assert.rejects(
      resolve({ projectId: 'nous', planId: 'plan-1', runId: 'run-1' }),
      /submission_resolution_failed/,
    );
  } finally {
    if (previous === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = previous;
  }
});

test('submission schema and migrations preserve authority and coordinator lease constraints', () => {
  const authorityMigration = readFileSync(
    new URL('../../../../db/migrations/2026-08-15_orchestration_submissions.sql', import.meta.url),
    'utf8',
  );
  const leaseMigration = readFileSync(
    new URL('../../../../db/migrations/2026-08-16_coordinator_lease.sql', import.meta.url),
    'utf8',
  );
  const executionMigration = readFileSync(
    new URL('../../../../db/migrations/2026-08-29_orchestration_execution_identity.sql', import.meta.url),
    'utf8',
  );
  const contextMigration = readFileSync(
    new URL('../../../../db/migrations/2026-09-08_task_context_identity.sql', import.meta.url),
    'utf8',
  );
  // The migrations are the sole authority for this table's DDL. Static text
  // checks are a cheap first line; the real proof that these objects EXIST is
  // the applied-schema readback in orchestration-submissions.acceptance.test.ts.
  for (const pattern of [
    /CREATE TABLE IF NOT EXISTS orchestration_submissions/,
    /UNIQUE \(project_id, plan_id, run_id\)/,
    /CREATE UNIQUE INDEX IF NOT EXISTS idx_orchestration_submissions_active/,
    /WHERE status = 'active'/,
    /plan_digest CHAR\(64\) NOT NULL/,
    /task_graph JSONB NOT NULL/,
  ]) {
    assert.match(authorityMigration, pattern);
  }
  for (const pattern of [
    /lease_holder_id VARCHAR\(160\)/,
    /lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK \(lease_epoch >= 0\)/,
    /lease_expires_at TIMESTAMPTZ/,
  ]) {
    assert.match(leaseMigration, pattern);
  }
  assert.match(executionMigration, /CREATE TABLE orchestration_executions/);
  assert.match(executionMigration, /FOREIGN KEY \(project_id, plan_id, run_id, generation, parent_execution_id\)/);
  assert.match(executionMigration, /CHECK \(parent_execution_id IS NULL OR parent_execution_id <> execution_id\)/);
  assert.match(executionMigration, /state VARCHAR\(20\) NOT NULL CHECK \(state = 'dispatched'\)/);
  // Execution identity is run/generation metadata. A lease epoch in the key
  // would make an exact retry conflict after any lease takeover.
  assert.doesNotMatch(executionMigration, /lease_epoch/);
  // There is no applied-migrations table in this repo, so every migration must
  // be reapply-safe. Creation and the one-time legacy supersede are guarded
  // TOGETHER by first install: an unguarded supersede paired with idempotent
  // DDL would let a reapply kill healthy post-migration active runs.
  assert.match(executionMigration, /IF to_regclass\('public\.orchestration_executions'\) IS NOT NULL THEN\s+RETURN;/);
  const guard = /DO \$\$[\s\S]*CREATE TABLE orchestration_executions[\s\S]*UPDATE orchestration_submissions[\s\S]*SET status = 'superseded'[\s\S]*WHERE status = 'active';[\s\S]*END \$\$;/;
  assert.match(executionMigration, guard);
  // The supersede must live INSIDE the first-install guard, never after it.
  assert.equal(
    executionMigration.indexOf('END $$;') > executionMigration.indexOf("SET status = 'superseded'"),
    true,
    'legacy supersede must be inside the first-install guard',
  );
  assert.doesNotMatch(authorityMigration, /^\s*prompt\w*\s+/mi);
  assert.doesNotMatch(leaseMigration, /^\s*prompt\w*\s+/mi);
  assert.doesNotMatch(executionMigration, /^\s*(prompt|transcript|source|command|env|cwd|model|provider|account|stdout|stderr|secret|evidence|check|achievement)[a-z_]*\s+(TEXT|VARCHAR|JSONB)/mi);

  const guardIndex = contextMigration.indexOf("column_name = 'capsule_id'");
  const supersedeIndex = contextMigration.indexOf("SET status = 'superseded'");
  const endIndex = contextMigration.indexOf('END $$;');
  assert.ok(guardIndex >= 0 && guardIndex < supersedeIndex, 'first-install guard must precede supersession');
  assert.ok(supersedeIndex < endIndex, 'first-application supersession must stay inside the guard');
  assert.match(contextMigration, /ADD CONSTRAINT orchestration_executions_task_context_check[\s\S]*NOT VALID/);
  assert.doesNotMatch(contextMigration, /VALIDATE CONSTRAINT/);
  assert.doesNotMatch(contextMigration, /^\s*(prompt|transcript|source|command|env|cwd|model|provider|account|stdout|stderr|secret|evidence|check|achievement|capsule_body)[a-z_]*\s+(TEXT|VARCHAR|JSONB)/mi);

  const repairUrl = new URL('../../../../db/migrations/2026-09-10_task_context_identity_reapply_repair.sql', import.meta.url);
  assert.equal(existsSync(repairUrl), true, 'forward-only repair migration must follow 2026-09-08 task-context migration');
  const repairMigration = readFileSync(repairUrl, 'utf8');
  for (const column of ['capsule_id', 'capsule_digest', 'capsule_generation', 'dependency_digest']) {
    assert.match(
      repairMigration,
      new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`),
      `${column} must be repaired independently`,
    );
  }
  assert.doesNotMatch(repairMigration, /IF[\s\S]{0,180}column_name = 'capsule_id'[\s\S]{0,80}RETURN;/);
  // ONE semantic witness. `conbin::text` embeds parse locations on PG16, and
  // `pg_get_constraintdef` appends the NOT VALID marker, so either would report
  // a genuinely identical VALIDATED law as different and destroy it. Only
  // `pg_get_expr(conbin, conrelid)` deparses the expression alone, identically
  // across server versions and independent of validation state.
  // Comments explain WHY the rejected witnesses are wrong, so scan executable
  // SQL only — prose naming them is documentation, not behaviour.
  const repairCode = repairMigration
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');
  assert.match(repairCode, /pg_get_expr\(conbin, conrelid\)/);
  assert.doesNotMatch(repairCode, /conbin::text/, 'parse-location-bearing witness must not decide law identity');
  assert.doesNotMatch(repairCode, /pg_get_constraintdef/, 'NOT VALID marker must not decide law identity');
  assert.match(repairMigration, /convalidated/);
  assert.match(repairMigration, /DROP CONSTRAINT(?: IF EXISTS)? orchestration_executions_task_context_check/);
  assert.match(repairMigration, /ADD CONSTRAINT orchestration_executions_task_context_repair_check[\s\S]*NOT VALID/);
  assert.match(repairMigration, /RENAME CONSTRAINT orchestration_executions_task_context_repair_check[\s\S]*TO orchestration_executions_task_context_check/);
  assert.match(repairMigration, /SET status = 'superseded'[\s\S]*WHERE status = 'active'/);
  // Every DDL and DML target is schema-qualified. An unqualified name resolves
  // through search_path and could adopt another schema's namesake table.
  for (const statement of repairMigration.match(/ALTER TABLE\s+\S+/g) ?? []) {
    assert.match(statement, /ALTER TABLE public\.orchestration_executions/, statement);
  }
  assert.match(repairMigration, /UPDATE public\.orchestration_submissions/);
  assert.doesNotMatch(
    repairMigration,
    /(ALTER TABLE|UPDATE|FROM)\s+orchestration_(executions|submissions)\b/,
    'every relation reference must be schema-qualified',
  );
  assert.match(repairMigration, /RAISE EXCEPTION 'task_context_check_unexpected_validated_law'/);
  // Shape verification reads the live catalog and fails closed on drift. Column
  // NAMES alone are what APPLIED_SCHEMA_MANIFEST checks, so a mis-typed column
  // that ADD COLUMN IF NOT EXISTS silently accepted would otherwise pass every
  // existing guard and only surface as a runtime write failure.
  assert.match(
    repairMigration,
    /information_schema\.columns[\s\S]*RAISE EXCEPTION 'task_context_check_column_type_mismatch/,
  );
  for (const expected of ['varchar(160)', 'char(64)', 'integer']) {
    assert.ok(
      repairMigration.includes(`'${expected}'`),
      `repair must name the exact expected shape ${expected}`,
    );
  }
  // The type fence must precede the supersede: an incompatible column must
  // never cost a database its active work before the migration gives up.
  assert.ok(
    repairMigration.indexOf('task_context_check_column_type_mismatch')
      < repairMigration.indexOf("SET status = 'superseded'"),
    'type verification must fail closed before any supersede',
  );
  assert.doesNotMatch(repairMigration, /ALTER COLUMN[\s\S]*TYPE/, 'repair must never rewrite a drifted column');
  // The intended relation must exist before anything is altered, and the shape
  // lookup must resolve to exactly one row per column: a zero-row or duplicate
  // catalog answer is drift, not a pass.
  assert.match(repairMigration, /to_regclass\('public\.orchestration_executions'\)/);
  assert.match(repairMigration, /task_context_check_missing_relation/);
  assert.match(repairMigration, /task_context_check_column_lookup_ambiguous/);
  assert.doesNotMatch(repairMigration, /^\s*(prompt|transcript|source|command|env|cwd|model|provider|account|stdout|stderr|secret|evidence|check|achievement|capsule_body)[a-z_]*\s+(TEXT|VARCHAR|JSONB)/mi);
});

function leaseIdentity() {
  return {
    projectId: 'nous',
    planId: 'plan-1',
    runId: 'run-1',
    generation: 1,
  };
}

test('coordinator lease rejects non-string holder identity before SQL', async () => {
  let queries = 0;
  const client = {
    async query() {
      queries += 1;
      return { rows: [] };
    },
  };
  assert.deepEqual(await acquireCoordinatorLease({
    ...leaseIdentity(),
    holderId: 12345 as unknown as string,
    ttlMs: 60_000,
  }, { client }), { ok: false, error: 'invalid_lease_identity' });
  assert.deepEqual(await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-1',
    plan: plan(),
    receipt: receipt(),
    coordinatorHolderId: 12345 as unknown as string,
    leaseTtlMs: 60_000,
  }, { client }), { ok: false, error: 'invalid_lease_identity' });
  assert.equal(queries, 0);
});

test('coordinator lease and registration sanitize database errors', async () => {
  const secret = 'password authentication failed for nous_prod at 10.0.0.5';
  const client = {
    async query(sql: string) {
      if (sql.trim() === 'ROLLBACK') return { rows: [] };
      throw new Error(secret);
    },
  };
  const acquired = await acquireCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-a', ttlMs: 60_000,
  }, { client });
  const registered = await registerActiveSubmission({
    projectId: 'nous', runId: 'run-1', plan: plan(), receipt: receipt(),
    coordinatorHolderId: 'coordinator-a', leaseTtlMs: 60_000,
  }, { client });
  assert.deepEqual(acquired, { ok: false, error: 'lease_operation_failed' });
  assert.deepEqual(registered, { ok: false, error: 'submission_registration_failed' });
  assert.equal(JSON.stringify([acquired, registered]).includes('nous_prod'), false);
});

test('coordinator lease acquire is retry-idempotent and expired takeover increments epoch', async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  let selected = {
    project_id: 'nous', plan_id: 'plan-1', run_id: 'run-1', generation: 1,
    lease_holder_id: null as string | null, lease_epoch: 0,
    lease_expires_at: null as string | null, lease_live: false,
  };
  const client = {
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql: sql.trim(), params });
      if (sql.includes('FOR UPDATE')) return { rows: [selected] };
      if (sql.includes('UPDATE orchestration_submissions')) {
        selected = {
          ...selected,
          lease_holder_id: String(params?.[0]),
          lease_epoch: selected.lease_epoch + 1,
          lease_expires_at: '2026-08-16T12:05:00.000Z',
          lease_live: true,
        };
        return { rows: [selected] };
      }
      return { rows: [] };
    },
  };
  const input = { ...leaseIdentity(), holderId: 'coordinator-a', ttlMs: 300_000 };

  const first = await acquireCoordinatorLease(input, { client });
  const retried = await acquireCoordinatorLease(input, { client });
  selected = { ...selected, lease_expires_at: '2026-08-16T11:59:00.000Z', lease_live: false };
  const takeover = await acquireCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-b', ttlMs: 300_000,
  }, { client });

  assert.deepEqual(first, {
    ok: true,
    status: 'acquired',
    lease: {
      holderId: 'coordinator-a', leaseEpoch: 1,
      expiresAt: '2026-08-16T12:05:00.000Z',
    },
  });
  assert.deepEqual(retried, {
    ok: true,
    status: 'deduped',
    lease: {
      holderId: 'coordinator-a', leaseEpoch: 1,
      expiresAt: '2026-08-16T12:05:00.000Z',
    },
  });
  assert.deepEqual(takeover, {
    ok: true,
    status: 'acquired',
    lease: {
      holderId: 'coordinator-b', leaseEpoch: 2,
      expiresAt: '2026-08-16T12:05:00.000Z',
    },
  });
  assert.equal(calls.filter(({ sql }) => sql === 'BEGIN').length, 3);
  assert.equal(calls.filter(({ sql }) => sql === 'COMMIT').length, 3);
  assert.equal(calls.filter(({ sql }) => sql.includes('UPDATE orchestration_submissions')).length, 2);
  assert.equal(calls.some(({ sql }) => sql.includes('clock_timestamp()')), true);
});

test('coordinator lease blocks competing acquire and stale renew or release', async () => {
  const calls: string[] = [];
  const selected = {
    project_id: 'nous', plan_id: 'plan-1', run_id: 'run-1', generation: 1,
    lease_holder_id: 'coordinator-a', lease_epoch: 4,
    lease_expires_at: '2026-08-16T12:05:00.000Z', lease_live: true,
  };
  const client = {
    async query(sql: string) {
      calls.push(sql.trim());
      if (sql.includes('FOR UPDATE')) return { rows: [selected] };
      if (sql.includes('UPDATE orchestration_submissions')) return { rows: [] };
      return { rows: [] };
    },
  };

  assert.deepEqual(await acquireCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-b', ttlMs: 60_000,
  }, { client }), { ok: false, error: 'lease_held' });
  assert.deepEqual(await renewCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-b', leaseEpoch: 4, ttlMs: 60_000,
  }, { client }), { ok: false, error: 'lease_stale' });
  assert.deepEqual(await renewCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-a', leaseEpoch: 3, ttlMs: 60_000,
  }, { client }), { ok: false, error: 'lease_stale' });
  assert.deepEqual(await releaseCoordinatorLease({
    ...leaseIdentity(), holderId: 'coordinator-b', leaseEpoch: 4,
  }, { client }), { ok: false, error: 'lease_stale' });
  assert.equal(calls.some((sql) => sql.includes("status = 'active'")), true);
  assert.equal(calls.some((sql) => sql.includes('lease_expires_at > clock_timestamp()')), true);
  assert.equal(calls.some((sql) => sql.includes('INSERT INTO')), false);
});

test('batch appender rejects stale or expired coordinator lease before event mutation', async () => {
  for (const current of [
    {
      project_id: 'nous', plan_id: 'plan-1', plan_version: 'v1',
      run_id: 'run-1', generation: 1, lease_epoch: 8, lease_live: true,
    },
    {
      project_id: 'nous', plan_id: 'plan-1', plan_version: 'v1',
      run_id: 'run-1', generation: 1, lease_epoch: 9, lease_live: false,
    },
  ]) {
    const calls: string[] = [];
    const append = createAppendSubmissionEventsAtomically({
      client: {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
            return { rows: [current] };
          }
          return { rows: [] };
        },
      },
    });

    assert.deepEqual(await append({
      projectId: 'nous', planId: 'plan-1', planVersion: 'v1',
      runId: 'run-1', generation: 1, leaseEpoch: 9,
      taskContexts: [taskContext('task-1')],
      events: [lifecycleEvent('task-1')],
    }), {
      ok: false,
      status: 'failed',
      error: 'submission_authority_changed',
    });
    assert.equal(calls.some((sql) => sql.includes('INSERT INTO nous_events')), false);
    assert.equal(calls.includes('ROLLBACK'), true);
  }
});

test('batch appender refuses task contexts that do not fence the same event tasks', async () => {
  const calls: string[] = [];
  const append = createAppendSubmissionEventsAtomically({
    client: {
      async query(sql: string) {
        calls.push(sql.trim());
        if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              project_id: 'nous', plan_id: 'plan-1', plan_version: 'v1',
              run_id: 'run-1', generation: 1, lease_epoch: 1, lease_live: true,
            }],
          };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return { rows: [{
            task_id: 'task-2', capsule_id: 'capsule-task-2', capsule_digest: 'a'.repeat(64),
            capsule_generation: 1, dependency_digest: 'b'.repeat(64),
          }] };
        }
        if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: 1 }] };
        return { rows: [] };
      },
    },
  });

  assert.deepEqual(await append({
    projectId: 'nous', planId: 'plan-1', planVersion: 'v1',
    runId: 'run-1', generation: 1, leaseEpoch: 1,
    taskContexts: [taskContext('task-2')],
    events: [lifecycleEvent('task-1')],
  }), {
    ok: false,
    status: 'failed',
    error: 'task_context_changed',
  });
  assert.equal(calls.some((sql) => sql.includes('INSERT INTO nous_events')), false);
  assert.equal(calls.includes('ROLLBACK'), true);
});

test('batch appender locks current authority and commits every event atomically', async () => {
  const calls: string[] = [];
  let eventId = 0;
  const append = createAppendSubmissionEventsAtomically({
    client: {
      async query(sql: string) {
        calls.push(sql.trim());
        if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              project_id: 'nous',
              plan_id: 'plan-1',
              plan_version: 'v1',
              run_id: 'run-1',
              generation: 1,
              lease_epoch: 1,
              lease_live: true,
            }],
          };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return { rows: [
            { task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64), capsule_generation: 1, dependency_digest: 'b'.repeat(64) },
            { task_id: 'task-2', capsule_id: 'capsule-task-2', capsule_digest: 'a'.repeat(64), capsule_generation: 1, dependency_digest: 'b'.repeat(64) },
          ] };
        }
        if (sql.includes('INSERT INTO nous_events')) {
          eventId += 1;
          return { rows: [{ id: eventId }] };
        }
        return { rows: [] };
      },
    },
  });

  assert.deepEqual(await append({
    projectId: 'nous',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 1,
    taskContexts: [taskContext('task-1'), taskContext('task-2')],
    events: [lifecycleEvent('task-1'), lifecycleEvent('task-2')],
  }), {
    ok: true,
    status: 'success',
    eventIds: ['1', '2'],
  });
  assert.equal(calls[0], 'BEGIN');
  assert.match(calls[1], /pg_advisory_xact_lock/);
  assert.match(calls[2], /FOR UPDATE/);
  assert.equal(calls.at(-1), 'COMMIT');
  assert.equal(calls.includes('ROLLBACK'), false);
});

test('batch appender rolls back the whole batch when a later append fails', async () => {
  const calls: string[] = [];
  let insertCount = 0;
  const append = createAppendSubmissionEventsAtomically({
    client: {
      async query(sql: string) {
        calls.push(sql.trim());
        if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              project_id: 'nous', plan_id: 'plan-1', plan_version: 'v1',
              run_id: 'run-1', generation: 1, lease_epoch: 1, lease_live: true,
            }],
          };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return { rows: [
            { task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64), capsule_generation: 1, dependency_digest: 'b'.repeat(64) },
            { task_id: 'task-2', capsule_id: 'capsule-task-2', capsule_digest: 'a'.repeat(64), capsule_generation: 1, dependency_digest: 'b'.repeat(64) },
          ] };
        }
        if (sql.includes('INSERT INTO nous_events')) {
          insertCount += 1;
          if (insertCount === 2) throw new Error('secret database detail');
          return { rows: [{ id: 1 }] };
        }
        return { rows: [] };
      },
    },
  });

  assert.deepEqual(await append({
    projectId: 'nous', planId: 'plan-1', planVersion: 'v1',
    runId: 'run-1', generation: 1, leaseEpoch: 1,
    taskContexts: [taskContext('task-1'), taskContext('task-2')],
    events: [lifecycleEvent('task-1'), lifecycleEvent('task-2')],
  }), {
    ok: false,
    status: 'failed',
    error: 'event_append_failed',
    failedTaskId: 'task-2',
  });
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('batch appender rejects superseded generation before event mutation', async () => {
  const calls: string[] = [];
  const append = createAppendSubmissionEventsAtomically({
    client: {
      async query(sql: string) {
        calls.push(sql.trim());
        if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              project_id: 'nous', plan_id: 'plan-1', plan_version: 'v2',
              run_id: 'run-2', generation: 2,
            }],
          };
        }
        return { rows: [] };
      },
    },
  });

  assert.deepEqual(await append({
    projectId: 'nous', planId: 'plan-1', planVersion: 'v1',
    runId: 'run-1', generation: 1, leaseEpoch: 1,
    taskContexts: [taskContext('task-1')],
    events: [lifecycleEvent('task-1')],
  }), {
    ok: false,
    status: 'failed',
    error: 'submission_authority_changed',
  });
  assert.equal(calls.some((sql) => sql.includes('INSERT INTO nous_events')), false);
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('registered authority drives submit_result without persisting host prompts', async () => {
  let row: Record<string, unknown> | undefined;
  const persistedSql: string[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      persistedSql.push(`${sql}\0${JSON.stringify(params)}`);
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')
        && !sql.includes('FROM orchestration_executions')) {
        return { rows: [] };
      }
      if (sql.includes('COALESCE(MAX(generation), 0) + 1')) {
        return { rows: [{ generation: 1 }] };
      }
      if (sql.includes('INSERT INTO orchestration_submissions')) {
        row = {
          project_id: params[0],
          plan_id: params[1],
          plan_version: params[2],
          run_id: params[3],
          generation: params[4],
          lease_holder_id: params[12],
          lease_epoch: 1,
          lease_expires_at: '2026-08-16T12:05:00.000Z',
          lease_live: true,
          status: 'active',
          schema_version: params[5],
          plan_digest: params[6],
          capability_requirements: JSON.parse(String(params[7])),
          isolation_mode: params[8],
          review_policy: JSON.parse(String(params[9])),
          stop_conditions: JSON.parse(String(params[10])),
          task_graph: JSON.parse(String(params[11])),
        };
        return {
          rows: [{
            lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
          }],
        };
      }
      if (sql.includes("WHERE project_id = $1 AND plan_id = $2 AND status = 'active'")) {
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('FROM orchestration_executions')) {
        return { rows: [{
          task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64),
          capsule_generation: 1, dependency_digest: 'b'.repeat(64),
        }] };
      }
      if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
      return { rows: [] };
    },
  };

  const registered = await registerActiveSubmission({
    projectId: 'nous',
    runId: 'run-1',
    plan: plan('private dispatch prompt'),
    receipt: receipt(),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client });
  assert.deepEqual(registered, {
    ok: true,
    status: 'registered',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 1,
    leaseExpiresAt: '2026-08-16T12:05:00.000Z',
  });

  const events: LifecycleEventEnvelope[] = [];
  const submitted = await submitOrchestrationResult({
    projectId: 'nous',
    sessionId: 'session-1',
    receivedAt: '2026-08-15T08:00:00.000Z',
    result: {
      schemaVersion: '2',
      planId: 'plan-1',
      planVersion: 'v1',
      runId: 'run-1',
      generation: 1,
      leaseEpoch: 1,
      results: [{
        taskId: 'task-1',
        capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1,
        dependencyDigest: 'b'.repeat(64),
        status: 'succeeded',
        output: { summary: 'done' },
        evidence: [],
      }],
    },
  }, {
    resolveActiveSubmission: createResolveActiveSubmission({ client }),
    appendEventsAtomically: async ({ events: batch }) => {
      events.push(...batch);
      return { ok: true, status: 'success', eventIds: ['event-1'] };
    },
  });

  assert.deepEqual(submitted, {
    ok: true,
    status: 'success',
    eventIds: ['event-1'],
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].generation, 1);
  assert.equal(JSON.stringify(row).includes('private dispatch prompt'), false);
  assert.equal(JSON.stringify(events).includes('private dispatch prompt'), false);
  assert.equal(persistedSql.join('\n').includes('private dispatch prompt'), false);
});

const EXPECTED_PROJECT_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext('nous:orchestration-submissions:v1'), hashtext($1))";

test('REL-04: all three advisory-lock paths use 2-arg project-scoped pg_advisory_xact_lock', async () => {
  const submissionsSource = readFileSync(
    new URL('../../persistence/orchestration-submissions.ts', import.meta.url),
    'utf8',
  );
  const leasesSource = readFileSync(
    new URL('../../persistence/coordinator-leases.ts', import.meta.url),
    'utf8',
  );
  const validationSource = readFileSync(
    new URL('../../persistence/orchestration-authority-validation.ts', import.meta.url),
    'utf8',
  );
  // No 1-arg global advisory lock may remain anywhere in the split modules.
  for (const [label, source] of [
    ['orchestration-submissions.ts', submissionsSource],
    ['coordinator-leases.ts', leasesSource],
    ['orchestration-authority-validation.ts', validationSource],
  ] as const) {
    assert.doesNotMatch(
      source,
      /pg_advisory_xact_lock\(\s*hashtext\([^)]+\)\s*\)/,
      `global 1-arg pg_advisory_xact_lock must be replaced with 2-arg project-scoped lock (${label})`,
    );
  }
  assert.ok(
    leasesSource.includes(EXPECTED_PROJECT_LOCK_SQL),
    'coordinator-leases.ts must declare the 2-arg project-scoped advisory lock SQL',
  );
  assert.match(
    submissionsSource,
    /PROJECT_SUBMISSIONS_LOCK_SQL/,
    'orchestration-submissions.ts must reuse PROJECT_SUBMISSIONS_LOCK_SQL',
  );

  // 1. withCoordinatorLease (acquire, renew, release)
  const leaseLocks: Array<{ sql: string; params?: unknown[] }> = [];
  const leaseClient = {
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('pg_advisory_xact_lock')) leaseLocks.push({ sql: sql.trim(), params });
      if (sql.includes('FOR UPDATE')) {
        return {
          rows: [{
            project_id: 'proj-lease',
            plan_id: 'plan-1',
            run_id: 'run-1',
            generation: 1,
            lease_holder_id: 'coordinator-a',
            lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:05:00.000Z',
            lease_live: true,
          }],
        };
      }
      if (sql.includes('UPDATE orchestration_submissions')) {
        return {
          rows: [{
            lease_holder_id: 'coordinator-a',
            lease_epoch: 1,
            lease_expires_at: '2026-08-16T12:10:00.000Z',
          }],
        };
      }
      return { rows: [] };
    },
  };
  const acquireRes = await acquireCoordinatorLease({
    projectId: 'proj-lease', planId: 'plan-1', runId: 'run-1', generation: 1,
    holderId: 'coordinator-a', ttlMs: 60_000,
  }, { client: leaseClient });
  const renewRes = await renewCoordinatorLease({
    projectId: 'proj-lease', planId: 'plan-1', runId: 'run-1', generation: 1,
    holderId: 'coordinator-a', leaseEpoch: 1, ttlMs: 60_000,
  }, { client: leaseClient });
  const releaseRes = await releaseCoordinatorLease({
    projectId: 'proj-lease', planId: 'plan-1', runId: 'run-1', generation: 1,
    holderId: 'coordinator-a', leaseEpoch: 1,
  }, { client: leaseClient });
  assert.equal(acquireRes.ok, true);
  assert.equal(renewRes.ok, true);
  assert.equal(releaseRes.ok, true);
  assert.equal(leaseLocks.length, 3);
  for (const call of leaseLocks) {
    assert.equal(call.sql, EXPECTED_PROJECT_LOCK_SQL);
    assert.deepEqual(call.params, ['proj-lease']);
  }

  // 2. registerActiveSubmission
  const regLocks: Array<{ sql: string; params?: unknown[] }> = [];
  const regRes = await registerActiveSubmission({
    projectId: 'proj-register',
    runId: 'run-1',
    plan: plan(),
    receipt: receipt(),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, {
    client: {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('pg_advisory_xact_lock')) regLocks.push({ sql: sql.trim(), params });
        if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) return { rows: [] };
        if (sql.includes('COALESCE(MAX(generation), 0) + 1')) return { rows: [{ generation: 1 }] };
        if (sql.includes('INSERT INTO orchestration_submissions')) {
          return { rows: [{ lease_epoch: 1, lease_expires_at: '2026-08-16T12:05:00.000Z' }] };
        }
        if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
        return { rows: [] };
      },
    },
  });
  assert.equal(regRes.ok, true);
  assert.deepEqual(regLocks, [{ sql: EXPECTED_PROJECT_LOCK_SQL, params: ['proj-register'] }]);

  // 3. createAppendSubmissionEventsAtomically
  const appendLocks: Array<{ sql: string; params?: unknown[] }> = [];
  const append = createAppendSubmissionEventsAtomically({
    client: {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('pg_advisory_xact_lock')) appendLocks.push({ sql: sql.trim(), params });
        if (sql.includes("status = 'active'") && sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              project_id: 'proj-append', plan_id: 'plan-1', plan_version: 'v1',
              run_id: 'run-1', generation: 1, lease_epoch: 1, lease_live: true,
            }],
          };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return {
            rows: [{
              task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64),
              capsule_generation: 1, dependency_digest: 'b'.repeat(64),
            }],
          };
        }
        if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
        return { rows: [] };
      },
    },
  });
  const appendRes = await append({
    projectId: 'proj-append',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 1,
    taskContexts: [taskContext('task-1')],
    events: [{ ...lifecycleEvent('task-1'), projectId: 'proj-append' }],
  });
  assert.equal(appendRes.ok, true);
  assert.deepEqual(appendLocks, [{ sql: EXPECTED_PROJECT_LOCK_SQL, params: ['proj-append'] }]);
});

test('REL-04: unrelated projects do not serialize on the same advisory lock while same-project transactions do', async () => {
  // Simulates PostgreSQL 2-arg pg_advisory_xact_lock(key1, key2):
  // distinct (namespace, projectId) pairs run concurrently without blocking;
  // identical pairs serialize until COMMIT/ROLLBACK.
  const heldLocks = new Map<string, Array<() => void>>();

  const acquireLock = async (lockKey: string): Promise<void> => {
    const waiters = heldLocks.get(lockKey);
    if (!waiters) {
      heldLocks.set(lockKey, []);
      return;
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
  };

  const releaseLock = (lockKey: string): void => {
    const waiters = heldLocks.get(lockKey);
    if (!waiters) return;
    const next = waiters.shift();
    if (next) next();
    else heldLocks.delete(lockKey);
  };

  const makeLockingClient = (
    projectId: string,
    opts: { onSelect?: () => Promise<void> } = {},
  ) => {
    let heldKey: string | null = null;
    return {
      async query(sql: string, params: unknown[] = []) {
        const trimmed = sql.trim();
        if (trimmed === EXPECTED_PROJECT_LOCK_SQL) {
          assert.equal(params.length, 1);
          const key = `nous:orchestration-submissions:v1::${String(params[0])}`;
          await acquireLock(key);
          heldKey = key;
          return { rows: [] };
        }
        if (trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
          if (heldKey) {
            const key = heldKey;
            heldKey = null;
            releaseLock(key);
          }
          return { rows: [] };
        }
        if (sql.includes('FROM orchestration_executions')) {
          return {
            rows: [{
              task_id: 'task-1', capsule_id: 'capsule-task-1', capsule_digest: 'a'.repeat(64),
              capsule_generation: 1, dependency_digest: 'b'.repeat(64),
            }],
          };
        }
        if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
          return { rows: [] };
        }
        if (sql.includes('COALESCE(MAX(generation), 0) + 1')) {
          return { rows: [{ generation: 1 }] };
        }
        if (sql.includes('INSERT INTO orchestration_submissions')) {
          return { rows: [{ lease_epoch: 1, lease_expires_at: '2026-08-16T12:05:00.000Z' }] };
        }
        if (sql.includes('FOR UPDATE')) {
          if (opts.onSelect) await opts.onSelect();
          return {
            rows: [{
              project_id: projectId,
              plan_id: 'plan-1',
              plan_version: 'v1',
              run_id: 'run-1',
              generation: 1,
              lease_holder_id: 'coordinator-a',
              lease_epoch: 1,
              lease_expires_at: '2026-08-16T12:05:00.000Z',
              lease_live: true,
            }],
          };
        }
        if (sql.includes('UPDATE orchestration_submissions')) {
          return {
            rows: [{
              lease_holder_id: 'coordinator-a',
              lease_epoch: 1,
              lease_expires_at: '2026-08-16T12:10:00.000Z',
            }],
          };
        }
        if (sql.includes('INSERT INTO nous_events')) return { rows: [{ id: '1' }] };
        return { rows: [] };
      },
    };
  };

  let alphaInsideTx!: () => void;
  const alphaInsideTxPromise = new Promise<void>((resolve) => { alphaInsideTx = resolve; });
  let releaseAlphaTx!: () => void;
  const releaseAlphaTxPromise = new Promise<void>((resolve) => { releaseAlphaTx = resolve; });

  // Hold project-alpha's transaction open while holding its project advisory lock.
  const alphaTx1 = renewCoordinatorLease({
    projectId: 'project-alpha',
    planId: 'plan-1',
    runId: 'run-1',
    generation: 1,
    holderId: 'coordinator-a',
    leaseEpoch: 1,
    ttlMs: 60_000,
  }, {
    client: makeLockingClient('project-alpha', {
      onSelect: async () => {
        alphaInsideTx();
        await releaseAlphaTxPromise;
      },
    }),
  });

  await alphaInsideTxPromise;

  // A second transaction on the SAME project (project-alpha) must wait on alpha's lock.
  let alphaTx2EnteredSelect = false;
  const alphaTx2 = renewCoordinatorLease({
    projectId: 'project-alpha',
    planId: 'plan-1',
    runId: 'run-1',
    generation: 1,
    holderId: 'coordinator-a',
    leaseEpoch: 1,
    ttlMs: 60_000,
  }, {
    client: makeLockingClient('project-alpha', {
      onSelect: async () => {
        alphaTx2EnteredSelect = true;
      },
    }),
  });

  // Unrelated project-beta must complete registration, lease renew, and atomic
  // event append IMMEDIATELY without blocking on project-alpha's open transaction.
  const betaRegister = await registerActiveSubmission({
    projectId: 'project-beta',
    runId: 'run-1',
    plan: plan(),
    receipt: receipt(),
    coordinatorHolderId: 'coordinator-a',
    leaseTtlMs: 300_000,
  }, { client: makeLockingClient('project-beta') });

  const betaLease = await renewCoordinatorLease({
    projectId: 'project-beta',
    planId: 'plan-1',
    runId: 'run-1',
    generation: 1,
    holderId: 'coordinator-a',
    leaseEpoch: 1,
    ttlMs: 60_000,
  }, { client: makeLockingClient('project-beta') });

  const betaAppend = await createAppendSubmissionEventsAtomically({
    client: makeLockingClient('project-beta'),
  })({
    projectId: 'project-beta',
    planId: 'plan-1',
    planVersion: 'v1',
    runId: 'run-1',
    generation: 1,
    leaseEpoch: 1,
    taskContexts: [taskContext('task-1')],
    events: [{ ...lifecycleEvent('task-1'), projectId: 'project-beta' }],
  });

  assert.equal(betaRegister.ok, true);
  assert.equal(betaLease.ok, true);
  assert.equal(betaAppend.ok, true);
  assert.equal(alphaTx2EnteredSelect, false, 'same-project tx2 must remain serialized behind alpha tx1');

  // Once project-alpha tx1 commits, project-alpha tx2 proceeds and completes.
  releaseAlphaTx();
  const [res1, res2] = await Promise.all([alphaTx1, alphaTx2]);
  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);
  assert.equal(alphaTx2EnteredSelect, true);
});
