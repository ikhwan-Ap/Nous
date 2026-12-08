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
  releaseCoordinatorLease,
  renewCoordinatorLease,
  toSubmissionRecord,
  validateStoredExecutionIdentity,
  validateStoredOrchestrationAuthority,
} from '../../persistence/orchestration-submissions.js';
import {
  leaseIdentity,
  lifecycleEvent,
  plan,
  receipt,
  registerActiveSubmission,
  taskContext,
} from './orchestration-submissions.fixtures.js';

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
