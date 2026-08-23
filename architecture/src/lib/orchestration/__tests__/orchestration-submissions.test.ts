import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { type OrchestrationPlan } from '../../lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../host-dispatch-receipt.js';
import { submitOrchestrationResult } from '../submit-result.js';
import type { LifecycleEventEnvelope } from '../../lifecycle/contracts.js';
import {
  acquireCoordinatorLease,
  createAppendSubmissionEventsAtomically,
  createResolveActiveSubmission,
  registerActiveSubmission,
  releaseCoordinatorLease,
  renewCoordinatorLease,
  toSubmissionRecord,
  validateStoredOrchestrationAuthority,
} from '../../persistence/orchestration-submissions.js';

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
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    runId,
    tasks: [{ taskId: 'task-1', hostAgentId: 'agent-1' }],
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
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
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
    'SELECT pg_advisory_xact_lock(hashtext(\'nous:orchestration-submissions:v1\'))',
    'SELECT plan_version, plan_digest,',
    'SELECT COALESCE(MAX(generation), 0)',
    'UPDATE orchestration_submissions SET',
    'INSERT INTO orchestration_submissions',
    'COMMIT',
  ]);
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
  assert.equal(queryCount, 4);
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
  assert.doesNotMatch(authorityMigration, /^\s*prompt\w*\s+/mi);
  assert.doesNotMatch(leaseMigration, /^\s*prompt\w*\s+/mi);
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
      if (sql.includes('WHERE project_id = $1 AND plan_id = $2 AND run_id = $3')) {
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
      schemaVersion: '1',
      planId: 'plan-1',
      planVersion: 'v1',
      runId: 'run-1',
      results: [{
        taskId: 'task-1',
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
