/**
 * Real-PostgreSQL acceptance proof for orchestration submission authority.
 *
 * The sibling `orchestration-submissions.test.ts` proves the same logic against
 * fake clients: it asserts SQL text and hand-built rows. It cannot prove what
 * only a real server decides. This file proves exactly that much and no more:
 *   * two concurrent lease acquisitions against one live row elect one winner;
 *   * generation/lease-epoch fencing rejects stale authority on real data;
 *   * a rejected batch leaves the ledger and the submission row unchanged;
 *   * the APPLIED migration and indexes match the code's expectations.
 * It does NOT prove concurrent registration or partial-unique-index election:
 * no test here races two registrations, so that claim is not made.
 *
 * This file only ever talks to the disposable acceptance cluster
 * (127.0.0.1:55433/nous_acceptance, enforced by scripts/acceptance/guard.ts) and
 * skips entirely when NOUS_ACCEPTANCE_DATABASE_URL is unset, so `npm test`
 * stays database-free.
 *
 * Ceiling: submission/lease/generation persistence only. Host spawning, hooks,
 * and capsule identity are NOT proven here — task #319 owns real host proof.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import type { LifecycleEventEnvelope, OrchestrationPlan } from '../../lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../host-dispatch-receipt.js';
import { submitOrchestrationResult } from '../submit-result.js';
import { closeNousEventPool } from '../../events/store.js';
import {
  acquireCoordinatorLease,
  createAppendSubmissionEventsAtomically,
  createResolveActiveSubmission,
  registerActiveSubmission,
  releaseCoordinatorLease,
} from '../../persistence/orchestration-submissions.js';
import { APPLIED_SCHEMA_MANIFEST } from '../../../../../scripts/acceptance/run-acceptance.js';
import { validateAcceptanceDatabaseUrl } from '../../../../../scripts/acceptance/guard.js';
import { resolveMandatoryTaskContextSnapshot } from '../../context/mandatory-context-store.js';
import { compileTaskContext } from '../../context/task-context-compiler.js';
import { buildMandatoryOrientationRecords } from '../../context/mandatory-orientation-records.js';
import { readRecentWork } from '../../lifecycle/recent-work.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

/** Generic explicit fixture identity — never a real project/provider/domain. */
function ids(label: string) {
  const suffix = randomUUID().slice(0, 8);
  return {
    projectId: `acc-${label}-project-${suffix}`,
    planId: `acc-${label}-plan-${suffix}`,
    runId: `acc-${label}-run-${suffix}`,
    taskId: `acc-${label}-task-${suffix}`,
    holderA: `acc-${label}-coordinator-a-${suffix}`,
    holderB: `acc-${label}-coordinator-b-${suffix}`,
  };
}

function plan(planId: string, taskId: string, prompt: string): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId,
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [{
      taskId,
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

function receipt(planId: string, runId: string, taskId: string): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId,
    planVersion: 'v1',
    runId,
    tasks: [{
      taskId,
      hostAgentId: `acc-agent-${taskId}`,
      executionId: `acc-execution-${taskId}`,
      ...capsule(taskId),
    }],
  };
}

/**
 * Host-supplied task-context identity. Bounded identifiers and digests only —
 * the capsule body, its prompt, and everything the host used to build it stay
 * host-owned and never reach this fixture, let alone PostgreSQL.
 */
function capsule(taskId: string, digest = 'a', dependency = 'b') {
  return {
    capsuleId: `acc-capsule-${taskId}`,
    capsuleDigest: digest.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: dependency.repeat(64),
  };
}

/** The same identity, in the shape the durable appender fences against. */
function contextFor(taskId: string, digest = 'a', dependency = 'b') {
  return { taskId, ...capsule(taskId, digest, dependency) };
}

function envelope(
  projectId: string,
  planId: string,
  runId: string,
  taskId: string,
  generation: number,
  payload: Record<string, unknown> = { planId, planVersion: 'v1', status: 'completed' },
): LifecycleEventEnvelope {
  const key = `acc-append-${taskId}`;
  return {
    schemaVersion: '1',
    idempotencyKey: key,
    projectId,
    sessionId: `acc-session-${runId}`,
    taskId,
    runId,
    hostEventId: key,
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: 'lifecycle:task:updated',
    subject: { type: 'lifecycle_task', id: taskId },
    generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: runId,
    occurredAt: '2026-08-21T08:00:00.000Z',
    receivedAt: '2026-08-21T08:00:00.000Z',
    payload,
  };
}

async function observerFor(projectIds: string[]): Promise<{
  client: pg.Client;
  close: () => Promise<void>;
}> {
  const target = validateAcceptanceDatabaseUrl({ acceptanceUrl: databaseUrl });
  assert.equal(target.ok, true, 'refuse anything except the disposable acceptance target');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return {
    client,
    // Cleanup failures are surfaced, never swallowed: a silent failure here
    // leaves rows that could make a later run pass for the wrong reason. The
    // connection is always closed, then any errors are rethrown together.
    close: async () => {
      const errors: unknown[] = [];
      for (const sql of [
        'DELETE FROM task_mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM task_mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_project_locks WHERE project_id = ANY($1::text[])',
        'DELETE FROM nous_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_executions WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_submissions WHERE project_id = ANY($1::text[])',
      ]) {
        await client.query(sql, [projectIds]).catch((err) => errors.push(err));
      }
      await client.end().catch((err) => errors.push(err));
      if (errors.length > 0) {
        throw new AggregateError(errors, 'acceptance cleanup failed; rows may be left behind');
      }
    },
  };
}

test('real PostgreSQL: a dispatched task exposes only its exact active execution in recent work', { skip }, async () => {
  const id = ids('desktop');
  const foreignProject = `${id.projectId}-foreign`;
  const { client, close } = await observerFor([id.projectId, foreignProject]);
  const input = {
    projectId: id.projectId, runId: id.runId,
    plan: plan(id.planId, id.taskId, 'bounded desktop read'),
    receipt: receipt(id.planId, id.runId, id.taskId),
    coordinatorHolderId: id.holderA, leaseTtlMs: 300_000,
  };
  const read = () => readRecentWork({ projectSlug: id.projectId }, {
    databaseUrl, resolveProjectId: () => id.projectId,
  });
  try {
    assert.equal((await registerActiveSubmission(input, { databaseUrl })).ok, true);
    // Same plan/run/task in another project must neither replace nor duplicate
    // this row's execution. The admission read remains a separate launch gate.
    const foreignReceipt = structuredClone(input.receipt);
    foreignReceipt.tasks[0].executionId += '-foreign';
    assert.equal((await registerActiveSubmission({ ...input,
      projectId: foreignProject, receipt: foreignReceipt,
    }, { databaseUrl })).ok, true);
    const first = await read();
    assert.equal(first.state, 'ready');
    const started = first.entries.filter((row) => row.taskId === id.taskId && row.status === 'started');
    assert.equal(started.length, 1);
    assert.equal(started[0].executionId, input.receipt.tasks[0].executionId);
    const eventId = started[0].id;
    // One event stays one entry. The join reads identity, so a second matching
    // execution would have to widen the capped window to be seen at all.
    const stored = (await client.query(
      'SELECT count(*)::int AS n FROM nous_events WHERE project_id=$1', [id.projectId])).rows[0].n;
    assert.equal(first.entries.length, Math.min(stored, 50));
    const original = (await client.query('SELECT * FROM nous_events WHERE id=$1', [eventId])).rows[0];
    // Incomplete, stale, or caller-shaped events never acquire a current
    // execution merely because a task id happens to match.
    for (const patch of [
      { generation: 2 }, { run_id: `${id.runId}-other` }, { task_id: `${id.taskId}-other` },
      { subject_id: `${id.taskId}-other` }, { subject_type: 'artifact' },
      { event_type: 'host:tool:completed' }, { source: 'claude-code-hook' },
      ...[{ planId: 'other' }, { planVersion: 'v2' }, { status: 'completed' },
        { capsuleId: 'other' }, { capsuleDigest: 'c'.repeat(64) },
        { capsuleGeneration: 2 }, { dependencyDigest: 'c'.repeat(64) },
      ].map((payload) => ({ payload: { ...original.payload, ...payload } })),
    ]) {
      const row = { ...original, ...patch };
      await client.query(`UPDATE nous_events SET generation=$2, run_id=$3, task_id=$4,
        subject_id=$5, subject_type=$6, event_type=$7, source=$8, payload=$9 WHERE id=$1`,
      [eventId, row.generation, row.run_id, row.task_id, row.subject_id,
        row.subject_type, row.event_type, row.source, JSON.stringify(row.payload)]);
      const result = await read();
      assert.equal(result.state, 'ready');
      assert.equal(result.entries.find((entry) => entry.id === eventId)?.executionId, null, JSON.stringify(patch));
    }
    await client.query(`UPDATE nous_events SET generation=$2, run_id=$3, task_id=$4,
      subject_id=$5, subject_type=$6, event_type=$7, source=$8, payload=$9 WHERE id=$1`,
    [eventId, original.generation, original.run_id, original.task_id, original.subject_id,
      original.subject_type, original.event_type, original.source, JSON.stringify(original.payload)]);
    await client.query("UPDATE orchestration_submissions SET status='superseded' WHERE project_id=$1", [id.projectId]);
    assert.equal((await read()).entries.find((entry) => entry.id === eventId)?.executionId, null);
  } finally {
    await close();
    await closeNousEventPool();
  }
});

test('real PostgreSQL: scoped floor compiles, replays, rebuilds, and refuses a superseded run', { skip }, async () => {
  const id = ids('floor');
  const { client, close } = await observerFor([id.projectId]);
  const input = {
    projectId: id.projectId, runId: id.runId,
    plan: plan(id.planId, id.taskId, 'bounded acceptance task'),
    receipt: receipt(id.planId, id.runId, id.taskId),
    coordinatorHolderId: id.holderA, leaseTtlMs: 300_000,
  };
  const identity = { projectId: id.projectId, planId: id.planId, runId: id.runId,
    generation: 1, taskId: id.taskId, ...capsule(id.taskId) };
  try {
    assert.equal((await resolveMandatoryTaskContextSnapshot(identity, { databaseUrl })).ok, false);
    const registered = await registerActiveSubmission(input, { databaseUrl });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    const first = await resolveMandatoryTaskContextSnapshot(identity, { databaseUrl });
    assert.ok(first.ok, JSON.stringify(first));
    assert.equal(first.sources.length, 4);
    assert.ok(first.sources.every((source) => source.availability === 'current' && source.version === 1));
    const mandatory = buildMandatoryOrientationRecords({ projectId: id.projectId,
      sources: first.sources, sourceStateDigest: first.sourceStateDigest });
    assert.ok(mandatory.ok);
    const compiled = compileTaskContext({ projectId: id.projectId, taskId: id.taskId,
      capsuleId: identity.capsuleId, capsuleGeneration: identity.capsuleGeneration,
      dependencyDigest: identity.dependencyDigest, sourceStateDigest: first.sourceStateDigest,
      records: mandatory.value.records.map((record) => ({ ...record, state: 'current' as const })) });
    assert.ok(compiled.ok, JSON.stringify(compiled));
    assert.equal(compiled.value.records.filter((record) => record.priority === 'P0').length, 4);

    const replay = await registerActiveSubmission(input, { databaseUrl });
    assert.ok(replay.ok);
    assert.equal(replay.status, 'deduped');
    assert.deepEqual(await resolveMandatoryTaskContextSnapshot(identity, { databaseUrl }), first);
    await client.query('DELETE FROM task_mandatory_context_heads WHERE project_id=$1', [id.projectId]);
    assert.equal((await registerActiveSubmission(input, { databaseUrl })).ok, true);
    assert.deepEqual(await resolveMandatoryTaskContextSnapshot(identity, { databaseUrl }), first);
    for (const changed of [{ capsuleDigest: 'f'.repeat(64) }, { dependencyDigest: 'f'.repeat(64) },
      { taskId: 'foreign-task' }, { projectId: 'foreign-project' }]) {
      assert.equal((await resolveMandatoryTaskContextSnapshot({ ...identity, ...changed }, { databaseUrl })).ok, false);
    }

    const nextRun = `${id.runId}-next`;
    const moved = await registerActiveSubmission({
      ...input, runId: nextRun,
      plan: { ...input.plan, stopConditions: ['blocked', 'acceptance_met'] },
      receipt: receipt(id.planId, nextRun, id.taskId),
    }, { databaseUrl });
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const second = await resolveMandatoryTaskContextSnapshot({ ...identity, runId: nextRun, generation: 2 }, { databaseUrl });
    assert.ok(second.ok, JSON.stringify(second));
    assert.equal(second.sources.length, 4);
    assert.equal((await resolveMandatoryTaskContextSnapshot(identity, { databaseUrl })).ok, false);
    assert.notEqual(second.sourceStateDigest, first.sourceStateDigest);
    assert.equal((await client.query('SELECT count(*)::int AS n FROM task_mandatory_context_events WHERE project_id=$1', [id.projectId])).rows[0].n, 8);
  } finally { await close(); }
});

test('real PostgreSQL: scoped floor migration reapplies inertly and refuses missing digest law', { skip }, async () => {
  const { client, close } = await observerFor([]);
  const migration = readFileSync(new URL('../../../../db/migrations/2026-09-15_task_mandatory_context.sql', import.meta.url), 'utf8');
  try {
    await client.query(migration);
    await client.query('BEGIN');
    await client.query('ALTER TABLE task_mandatory_context_events DROP CONSTRAINT task_mandatory_context_events_digest_check');
    await assert.rejects(client.query(migration), /incompatible task mandatory/, 'a same-shaped table without its digest law is not valid');
  } finally {
    await client.query('ROLLBACK');
    await close();
  }
});

test('task-scoped authority tables are required by acceptance schema readback', () => {
  assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes('task_mandatory_context_events'));
  assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes('task_mandatory_context_heads'));
});

test('real PostgreSQL: two active plans in one project register without competing for a project floor', { skip }, async () => {
  const id = ids('floor-plans');
  const { client, close } = await observerFor([id.projectId]);
  try {
    for (const suffix of ['a', 'b']) {
      const planId = `${id.planId}-${suffix}`;
      const taskId = `${id.taskId}-${suffix}`;
      const runId = `${id.runId}-${suffix}`;
      const registered = await registerActiveSubmission({
        projectId: id.projectId, runId,
        plan: plan(planId, taskId, 'bounded acceptance task'),
        receipt: receipt(planId, runId, taskId),
        coordinatorHolderId: id.holderA, leaseTtlMs: 300_000,
      }, { databaseUrl });
      assert.equal(registered.ok, true, `${suffix}: ${JSON.stringify(registered)}`);
    }
    assert.equal((await client.query("SELECT count(*)::int AS n FROM orchestration_submissions WHERE project_id=$1 AND status='active'", [id.projectId])).rows[0].n, 2);
  } finally { await close(); }
});

test('real PostgreSQL: a late floor write failure rolls back submission and all prior floor events', { skip }, async () => {
  const id = ids('floor-rollback');
  const { client, close } = await observerFor([id.projectId]);
  let writes = 0;
  try {
    const registered = await registerActiveSubmission({
      projectId: id.projectId, runId: id.runId,
      plan: plan(id.planId, id.taskId, 'bounded acceptance task'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA, leaseTtlMs: 300_000,
    }, { client: {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO public.task_mandatory_context_events') && ++writes === 3) {
          throw new Error('injected late floor failure');
        }
        return client.query(sql, params);
      },
    } });
    assert.equal(registered.ok, false);
    assert.equal(writes, 3, 'failure is after two real floor writes');
    for (const table of ['orchestration_submissions', 'orchestration_executions', 'task_mandatory_context_events', 'task_mandatory_context_heads', 'nous_events']) {
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE project_id=$1`, [id.projectId])).rows[0].n, 0, table);
    }
  } finally { await close(); }
});

test('real PostgreSQL: register to resolve to submit persists one durable task event and an exact retry is idempotent', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('submit');
  const secretPrompt = `ACC_RAW_PROMPT_SENTINEL_${id.runId}`;
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, secretPrompt),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;
    assert.equal(registered.status, 'registered');
    assert.equal(registered.generation, 1);
    assert.equal(registered.leaseEpoch, 1);

    const deps = {
      resolveActiveSubmission: createResolveActiveSubmission({ databaseUrl }),
      appendEventsAtomically: createAppendSubmissionEventsAtomically({ databaseUrl }),
    };

    const resolved = await deps.resolveActiveSubmission({
      projectId: id.projectId,
      planId: id.planId,
      runId: id.runId,
    });
    assert.ok(resolved, 'active submission must resolve from real PostgreSQL');
    assert.equal(resolved.runId, id.runId);
    assert.equal(resolved.generation, 1);
    assert.equal(resolved.leaseEpoch, 1);

    const executions = await observer.query(
      `SELECT execution_id, parent_execution_id, state, task_id
         FROM orchestration_executions
        WHERE project_id = $1 AND plan_id = $2 AND run_id = $3`,
      [id.projectId, id.planId, id.runId],
    );
    assert.deepEqual(executions.rows, [{
      execution_id: `acc-execution-${id.taskId}`,
      parent_execution_id: null,
      state: 'dispatched',
      task_id: id.taskId,
    }]);

    const input: Parameters<typeof submitOrchestrationResult>[0] = {
      projectId: id.projectId,
      sessionId: `acc-session-${id.runId}`,
      receivedAt: '2026-08-21T08:00:00.000Z',
      result: {
        schemaVersion: '2',
        planId: id.planId,
        planVersion: 'v1',
        runId: id.runId,
        generation: registered.generation,
        leaseEpoch: registered.leaseEpoch,
        results: [{
          taskId: id.taskId,
          ...capsule(id.taskId),
          status: 'succeeded' as const,
          output: { summary: 'bounded task complete' },
          evidence: [],
        }],
      },
    };

    const first = await submitOrchestrationResult(input, deps);
    assert.equal(first.ok, true, JSON.stringify(first));
    if (!first.ok) return;
    assert.equal(first.status, 'success');
    assert.equal(first.eventIds.length, 1);

    const durable = await observer.query(
      `SELECT id, event_type, event_class, project_id, run_id, task_id, generation, payload
         FROM nous_events WHERE project_id = $1 AND run_id = $2
         ORDER BY id`,
      [id.projectId, id.runId],
    );
    // Two events, and the pair is the point: registration announces the task
    // going live and the submission announces it finishing. Before the started
    // producer existed a task was only ever unborn or terminal, which is why
    // task authority could never resolve for live work.
    assert.equal(durable.rows.length, 2, 'a dispatched-then-completed task is two durable events');
    assert.deepEqual(
      durable.rows.map((row) => row.payload.status),
      ['started', 'completed'],
    );
    assert.equal(durable.rows.every((row) => row.event_type === 'lifecycle:task:updated'), true);
    assert.equal(durable.rows.every((row) => row.task_id === id.taskId), true);
    assert.equal(durable.rows.every((row) => Number(row.generation) === 1), true);
    // The start carries only bounded identity — the same containment the result
    // event is held to.
    assert.equal(/prompt|transcript|stdout|stderr|secret/i.test(JSON.stringify(durable.rows[0].payload)), false);

    // Coordinator liveness may move while the logical task result does not. Release
    // and reacquire the SAME run/generation lease so the retry must carry the new
    // current epoch while preserving the original logical-work idempotency key.
    const leaseIdentity = {
      projectId: id.projectId,
      planId: id.planId,
      runId: id.runId,
      generation: registered.generation,
    };
    assert.equal((await releaseCoordinatorLease({
      ...leaseIdentity,
      holderId: id.holderA,
      leaseEpoch: registered.leaseEpoch,
    }, { databaseUrl })).ok, true);
    const reacquired = await acquireCoordinatorLease({
      ...leaseIdentity,
      holderId: id.holderB,
      ttlMs: 300_000,
    }, { databaseUrl });
    assert.equal(reacquired.ok, true, JSON.stringify(reacquired));
    if (!reacquired.ok) return;
    assert.equal(reacquired.lease.leaseEpoch, registered.leaseEpoch + 1);
    input.result.leaseEpoch = reacquired.lease.leaseEpoch;

    // Exact retry must dedupe on logical work identity, not lease liveness.
    const retry = await submitOrchestrationResult(input, deps);
    assert.equal(retry.ok, true);
    if (!retry.ok) return;
    assert.equal(retry.status, 'deduped');
    assert.deepEqual(retry.eventIds, first.eventIds);

    const afterRetry = await observer.query(
      'SELECT COUNT(*)::int AS count FROM nous_events WHERE project_id = $1 AND run_id = $2',
      [id.projectId, id.runId],
    );
    assert.equal(afterRetry.rows[0].count, 2, 'exact retry must not duplicate durable state');

    // Host prompts stay host-owned: only digests reach PostgreSQL.
    const stored = await observer.query(
      'SELECT task_graph, plan_digest FROM orchestration_submissions WHERE project_id = $1',
      [id.projectId],
    );
    const durableJson = JSON.stringify({
      submission: stored.rows[0],
      events: durable.rows.map((row) => row.payload),
    });
    assert.equal(durableJson.includes(secretPrompt), false, 'raw prompt must never reach durable state');
    assert.match(String(stored.rows[0].plan_digest), /^[a-f0-9]{64}$/);
  } finally {
    await close();
  }
});

test('real PostgreSQL: the admitted task context fences every result append', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('context');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'context dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    if (!registered.ok) return;

    // The admitted context is persisted beside execution identity, as bounded
    // identifiers and digests only.
    const admitted = await observer.query(
      `SELECT task_id, capsule_id, capsule_digest, capsule_generation, dependency_digest
         FROM orchestration_executions
        WHERE project_id = $1 AND plan_id = $2 AND run_id = $3`,
      [id.projectId, id.planId, id.runId],
    );
    assert.deepEqual(admitted.rows, [{
      task_id: id.taskId,
      capsule_id: `acc-capsule-${id.taskId}`,
      capsule_digest: 'a'.repeat(64),
      capsule_generation: 1,
      dependency_digest: 'b'.repeat(64),
    }]);

    const deps = {
      resolveActiveSubmission: createResolveActiveSubmission({ databaseUrl }),
      appendEventsAtomically: createAppendSubmissionEventsAtomically({ databaseUrl }),
    };
    const base: Parameters<typeof submitOrchestrationResult>[0] = {
      projectId: id.projectId,
      sessionId: `acc-session-${id.runId}`,
      receivedAt: '2026-08-21T08:00:00.000Z',
      result: {
        schemaVersion: '2',
        planId: id.planId,
        planVersion: 'v1',
        runId: id.runId,
        generation: registered.generation,
        leaseEpoch: registered.leaseEpoch,
        results: [{
          taskId: id.taskId,
          ...capsule(id.taskId),
          status: 'succeeded' as const,
          output: { summary: 'context bound' },
          evidence: [],
        }],
      },
    };

    // The transaction fence must bind the admitted context to the SAME task as
    // the event. Matching counts and a valid context for another task are not
    // sufficient authority to append.
    assert.deepEqual(await deps.appendEventsAtomically({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: registered.generation,
      leaseEpoch: registered.leaseEpoch,
      taskContexts: [contextFor(id.taskId)],
      events: [envelope(
        id.projectId,
        id.planId,
        id.runId,
        `${id.taskId}-unfenced`,
        registered.generation,
      )],
    }), { ok: false, status: 'failed', error: 'task_context_changed' });

    // A changed dependency digest is a different context, refused before append.
    const changedDependency = await submitOrchestrationResult({
      ...base,
      result: {
        ...base.result,
        results: [{ ...base.result.results[0], dependencyDigest: 'f'.repeat(64) }],
      },
    }, deps);
    assert.deepEqual(changedDependency, {
      ok: false, status: 'failed', error: 'task_context_changed',
    });

    // A changed capsule digest under the same capsule id is equally refused.
    const changedCapsule = await submitOrchestrationResult({
      ...base,
      result: {
        ...base.result,
        results: [{ ...base.result.results[0], capsuleDigest: 'e'.repeat(64) }],
      },
    }, deps);
    assert.deepEqual(changedCapsule, {
      ok: false, status: 'failed', error: 'task_context_changed',
    });

    // A stale capsule generation is refused.
    const staleCapsuleGeneration = await submitOrchestrationResult({
      ...base,
      result: {
        ...base.result,
        results: [{ ...base.result.results[0], capsuleGeneration: 2 }],
      },
    }, deps);
    assert.deepEqual(staleCapsuleGeneration, {
      ok: false, status: 'failed', error: 'task_context_changed',
    });

    // A task that was never admitted has no context to fence against.
    const unknownTask = await submitOrchestrationResult({
      ...base,
      result: {
        ...base.result,
        results: [{ ...base.result.results[0], taskId: `${id.taskId}-ghost` }],
      },
    }, deps);
    assert.equal(unknownTask.ok, false);
    if (unknownTask.ok) return;
    assert.equal(unknownTask.status, 'failed');

    // Registration legitimately announced this task going live, so "nothing
    // persisted" is scoped to RESULT events: a fenced result must add none.
    const rejected = await observer.query(
      `SELECT COUNT(*)::int AS count FROM nous_events
        WHERE project_id = $1 AND payload->>'status' <> 'started'`,
      [id.projectId],
    );
    assert.equal(rejected.rows[0].count, 0, 'a fenced result must persist nothing');

    // The exact admitted context commits, and an exact retry stays idempotent.
    const accepted = await submitOrchestrationResult(base, deps);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    if (!accepted.ok) return;
    assert.equal(accepted.status, 'success');
    const retry = await submitOrchestrationResult(base, deps);
    assert.deepEqual(retry, { ok: true, status: 'deduped', eventIds: accepted.eventIds });

    const durable = await observer.query(
      `SELECT payload FROM nous_events
        WHERE project_id = $1 AND payload->>'status' <> 'started'`,
      [id.projectId],
    );
    assert.equal(durable.rows.length, 1, 'exact retry must not duplicate durable state');
    // The fence is identity, not content: no capsule body reaches the ledger.
    const serialized = JSON.stringify(durable.rows[0].payload);
    assert.doesNotMatch(serialized, /prompt|transcript|command|cwd|model|provider|apiKey|secret/i);
  } finally {
    await close();
  }
});

test('real PostgreSQL: a superseded generation and a stale lease epoch are rejected before any event mutation', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('stale');
  const secondRunId = `${id.runId}-b`;
  const secondTaskId = `${id.taskId}-b`;
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const first = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'first dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    // AUTHORIZED TAKEOVER, asserted deliberately: holderB registers a new run
    // while holderA's lease is still LIVE (300s TTL, just granted), and this
    // succeeds. That is the contract, not a hole. NOUS_DEFINITION_OF_DONE D3
    // scopes ownership as "one coordinator lease owns (project, plan, run,
    // generation)" — a new generation is a NEW lease scope, so a live lease on
    // generation N never blocks generation N+1. Safety comes from FENCING the
    // old holder out afterwards (asserted below), not from blocking the
    // registration. Within a single run the holder IS enforced: the dedupe path
    // rejects a mismatched lease_holder_id with submission_run_conflict.
    const second = await registerActiveSubmission({
      runId: secondRunId,
      projectId: id.projectId,
      plan: plan(id.planId, secondTaskId, 'second dispatch'),
      receipt: receipt(id.planId, secondRunId, secondTaskId),
      coordinatorHolderId: id.holderB,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.generation, 2, 'generation must advance monotonically');
    // The load-bearing invariant, pinned exactly: the fence is the COMPOSITE
    // (generation, lease_epoch). lease_epoch is NOT globally monotonic — a new
    // generation INSERTs a fresh row with lease_epoch = 1, so generation 2 holds
    // epoch 1 again. Epoch monotonicity holds only WITHIN one generation.
    assert.equal(second.leaseEpoch, 1, 'a new generation resets lease_epoch to 1');
    assert.equal(first.leaseEpoch, 1);
    assert.ok(second.generation > first.generation);

    const statuses = await observer.query(
      'SELECT run_id, generation, status FROM orchestration_submissions WHERE project_id = $1 ORDER BY generation',
      [id.projectId],
    );
    assert.deepEqual(
      statuses.rows.map((row) => [row.run_id, Number(row.generation), row.status]),
      [[id.runId, 1, 'superseded'], [secondRunId, 2, 'active']],
    );

    // The other half of the semantic: WITHIN the current run, a different
    // coordinator cannot re-register over the live holder. Same run, same plan
    // digest, foreign holder → refused. This is what makes the takeover above
    // "generation-scoped" rather than "unowned".
    const foreignSameRun = await registerActiveSubmission({
      runId: secondRunId,
      projectId: id.projectId,
      plan: plan(id.planId, secondTaskId, 'second dispatch'),
      receipt: receipt(id.planId, secondRunId, secondTaskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.deepEqual(foreignSameRun, { ok: false, error: 'submission_run_conflict' });

    const append = createAppendSubmissionEventsAtomically({ databaseUrl });

    // Stale generation (the superseded run) is refused.
    assert.deepEqual(await append({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: first.generation,
      leaseEpoch: first.leaseEpoch,
      taskContexts: [contextFor(id.taskId)],
      events: [envelope(id.projectId, id.planId, id.runId, id.taskId, first.generation)],
    }), { ok: false, status: 'failed', error: 'submission_authority_changed' });

    // Current generation but a MISMATCHED (here: future) lease epoch is refused.
    // Not "stale": epoch 1 is the live epoch for generation 2. The genuine
    // stale-epoch case is proven in the concurrent-lease test below, where the
    // loser's superseded epoch is replayed against a live takeover.
    assert.deepEqual(await append({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: secondRunId,
      generation: second.generation,
      leaseEpoch: second.leaseEpoch + 1,
      taskContexts: [contextFor(secondTaskId)],
      events: [envelope(id.projectId, id.planId, secondRunId, secondTaskId, second.generation)],
    }), { ok: false, status: 'failed', error: 'submission_authority_changed' });

    const events = await observer.query(
      `SELECT COUNT(*)::int AS count FROM nous_events
        WHERE project_id = $1 AND payload->>'status' <> 'started'`,
      [id.projectId],
    );
    // Both registrations announced their own dispatch; the claim under test is
    // that a REJECTED authority appends no result event.
    assert.equal(events.rows[0].count, 0, 'rejected authority must mutate no events');

    // The stale run is no longer submittable through the public entry point.
    const staleSubmit = await submitOrchestrationResult({
      projectId: id.projectId,
      sessionId: `acc-session-${id.runId}`,
      receivedAt: '2026-08-21T08:00:00.000Z',
      result: {
        schemaVersion: '2',
        planId: id.planId,
        planVersion: 'v1',
        runId: id.runId,
        generation: first.generation,
        leaseEpoch: first.leaseEpoch,
        results: [{ taskId: id.taskId, ...capsule(id.taskId), status: 'succeeded' as const, output: { summary: 'stale' }, evidence: [] }],
      },
    }, {
      resolveActiveSubmission: createResolveActiveSubmission({ databaseUrl }),
      appendEventsAtomically: append,
    });
    assert.deepEqual(staleSubmit, { ok: false, status: 'failed', error: 'run_not_current' });
  } finally {
    await close();
  }
});

test('real PostgreSQL: an exact retry still dedupes after a lease release and takeover bumped the epoch', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('epoch-retry');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const dispatch = {
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'epoch retry dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    };
    const registered = await registerActiveSubmission(dispatch, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;
    assert.equal(registered.leaseEpoch, 1);

    const identity = {
      projectId: id.projectId,
      planId: id.planId,
      runId: id.runId,
      generation: registered.generation,
    };
    assert.equal((await releaseCoordinatorLease(
      { ...identity, holderId: id.holderA, leaseEpoch: registered.leaseEpoch },
      { databaseUrl },
    )).ok, true);
    const reacquired = await acquireCoordinatorLease(
      { ...identity, holderId: id.holderA, ttlMs: 300_000 },
      { databaseUrl },
    );
    assert.equal(reacquired.ok, true);
    if (!reacquired.ok) return;
    assert.equal(reacquired.lease.leaseEpoch, 2, 'takeover must bump the submission epoch');

    // The identity rows still describe the same run/generation, so the exact
    // retry must dedupe. A lease epoch in the execution key would conflict here.
    const retried = await registerActiveSubmission(dispatch, { databaseUrl });
    assert.deepEqual(
      retried.ok === true
        ? { ok: true, status: retried.status, generation: retried.generation, leaseEpoch: retried.leaseEpoch }
        : retried,
      { ok: true, status: 'deduped', generation: registered.generation, leaseEpoch: 2 },
    );

    const rows = await observer.query(
      `SELECT COUNT(*)::int AS count FROM orchestration_executions
        WHERE project_id = $1 AND plan_id = $2 AND run_id = $3`,
      [id.projectId, id.planId, id.runId],
    );
    assert.equal(rows.rows[0].count, 1, 'a deduped retry must not duplicate identity rows');
  } finally {
    await close();
  }
});

test('real PostgreSQL: one bulk insert persists a parent-child execution batch and rejects an unknown parent', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('lineage');
  const childTaskId = `${id.taskId}-child`;
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const twoTaskPlan: OrchestrationPlan = {
      ...plan(id.planId, id.taskId, 'parent dispatch'),
      tasks: [
        plan(id.planId, id.taskId, 'parent dispatch').tasks[0],
        { ...plan(id.planId, id.taskId, 'parent dispatch').tasks[0], taskId: childTaskId },
      ],
    };
    // Child listed FIRST: the self-FK is satisfied only because registration
    // orders parents before children, not because the receipt happened to.
    const lineageReceipt: HostDispatchReceipt = {
      ...receipt(id.planId, id.runId, id.taskId),
      tasks: [
        {
          taskId: childTaskId,
          hostAgentId: `acc-agent-${childTaskId}`,
          executionId: `acc-execution-${childTaskId}`,
          parentExecutionId: `acc-execution-${id.taskId}`,
          ...capsule(childTaskId, 'c', 'd'),
        },
        {
          taskId: id.taskId,
          hostAgentId: `acc-agent-${id.taskId}`,
          executionId: `acc-execution-${id.taskId}`,
          ...capsule(id.taskId),
        },
      ],
    };

    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: twoTaskPlan,
      receipt: lineageReceipt,
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    if (!registered.ok) return;

    const rows = await observer.query(
      `SELECT task_id, execution_id, parent_execution_id
         FROM orchestration_executions
        WHERE project_id = $1 ORDER BY task_id`,
      [id.projectId],
    );
    assert.deepEqual(rows.rows, [
      { task_id: id.taskId, execution_id: `acc-execution-${id.taskId}`, parent_execution_id: null },
      {
        task_id: childTaskId,
        execution_id: `acc-execution-${childTaskId}`,
        parent_execution_id: `acc-execution-${id.taskId}`,
      },
    ]);

    // A parent outside the batch is refused before any SQL, so the bulk insert
    // can never write a dangling lineage row.
    const orphan = await registerActiveSubmission({
      runId: `${id.runId}-orphan`,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'orphan dispatch'),
      receipt: {
        ...receipt(id.planId, `${id.runId}-orphan`, id.taskId),
        tasks: [{
          taskId: id.taskId,
          hostAgentId: `acc-agent-${id.taskId}`,
          executionId: `acc-execution-orphan-${id.taskId}`,
          parentExecutionId: `acc-execution-${id.taskId}`,
          ...capsule(id.taskId),
        }],
      },
      coordinatorHolderId: id.holderB,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.deepEqual(orphan, { ok: false, error: 'invalid_execution_parentage' });

    const after = await observer.query(
      'SELECT COUNT(*)::int AS count FROM orchestration_executions WHERE project_id = $1',
      [id.projectId],
    );
    assert.equal(after.rows[0].count, 2, 'a refused dispatch must persist no identity rows');
  } finally {
    await close();
  }
});

test('real PostgreSQL: reapplying the migration is inert and never supersedes post-migration active runs', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('reapply');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    // A healthy POST-migration active run, with its identity rows.
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'reapply dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    if (!registered.ok) return;

    const before = await observer.query(
      `SELECT status, updated_at FROM orchestration_submissions
        WHERE project_id = $1 AND run_id = $2`,
      [id.projectId, id.runId],
    );
    assert.equal(before.rows[0].status, 'active');

    // Reapply the migration file verbatim, exactly as the runner would. The
    // table already exists, so the whole first-install block must no-op.
    const migrationSql = readFileSync(
      new URL('../../../../db/migrations/2026-08-29_orchestration_execution_identity.sql', import.meta.url),
      'utf8',
    );
    await observer.query(migrationSql);

    const after = await observer.query(
      `SELECT status, updated_at FROM orchestration_submissions
        WHERE project_id = $1 AND run_id = $2`,
      [id.projectId, id.runId],
    );
    assert.equal(after.rows[0].status, 'active', 'a reapply must not supersede a healthy active run');
    assert.deepEqual(after.rows, before.rows, 'a reapply must not touch the submission row at all');

    // And the run is still usable: authority resolves and submit still works.
    const resolved = await createResolveActiveSubmission({ databaseUrl })({
      projectId: id.projectId,
      planId: id.planId,
      runId: id.runId,
    });
    assert.ok(resolved, 'the active run must survive a migration reapply');
    assert.equal(resolved.runId, id.runId);
  } finally {
    await close();
  }
});

test('real PostgreSQL: a pre-migration active submission is superseded rather than adopted or silently conflicted', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('legacy');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    // A row exactly as it would exist from BEFORE this migration: active
    // authority with no identity rows, because the migration creates none.
    await observer.query(
      `INSERT INTO orchestration_submissions (
         project_id, plan_id, plan_version, run_id, generation, status,
         schema_version, plan_digest, capability_requirements, isolation_mode,
         review_policy, stop_conditions, task_graph,
         lease_holder_id, lease_epoch, lease_expires_at
       ) VALUES (
         $1,$2,'v1',$3,1,'active','1',$4,'[]'::jsonb,'worktree',
         '{"requireReview":true,"judgeMode":"heuristic"}'::jsonb,
         '["blocked"]'::jsonb,'[]'::jsonb,
         $5,1,clock_timestamp() + interval '300 seconds'
       )`,
      [id.projectId, id.planId, id.runId, 'a'.repeat(64), id.holderA],
    );

    // The migration's rollout statement, replayed against this legacy row.
    await observer.query(
      "UPDATE orchestration_submissions SET status = 'superseded', updated_at = NOW() WHERE status = 'active' AND project_id = $1",
      [id.projectId],
    );
    const legacy = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1 AND run_id = $2',
      [id.projectId, id.runId],
    );
    assert.equal(legacy.rows[0].status, 'superseded', 'legacy active runs must be superseded, never adopted');

    // No identity rows were invented for it: adoption would have to infer
    // execution IDs, which is exactly what the rollout refuses to do.
    const adopted = await observer.query(
      'SELECT COUNT(*)::int AS count FROM orchestration_executions WHERE project_id = $1',
      [id.projectId],
    );
    assert.equal(adopted.rows[0].count, 0, 'rollout must never infer execution identity');

    // A fresh dispatch for the same plan then registers cleanly at the next
    // generation, so the fail-closed policy is recoverable, not a dead end.
    const registered = await registerActiveSubmission({
      runId: `${id.runId}-next`,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'post-migration dispatch'),
      receipt: receipt(id.planId, `${id.runId}-next`, id.taskId),
      coordinatorHolderId: id.holderB,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true, JSON.stringify(registered));
    if (!registered.ok) return;
    assert.equal(registered.status, 'registered');
    assert.equal(registered.generation, 2);
  } finally {
    await close();
  }
});

test('real PostgreSQL: first application survives legacy execution rows that predate capsule identity', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('premig');
  // A dedicated connection: this test rewinds the table to its PRE-migration
  // shape inside one transaction and always rolls back, so no other suite ever
  // observes the rewound schema.
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();

  try {
    await observer.query('BEGIN');
    // Rewind to the pre-migration shape and plant a legacy execution row: one
    // that was admitted before capsule identity existed and therefore has none.
    // Inventing identity for it is forbidden, so the migration must add its
    // columns WITHOUT rewriting history and WITHOUT failing the rollout.
    await observer.query(`ALTER TABLE orchestration_executions
        DROP COLUMN capsule_id, DROP COLUMN capsule_digest,
        DROP COLUMN capsule_generation, DROP COLUMN dependency_digest`);
    await observer.query(
      `INSERT INTO orchestration_submissions (
         project_id, plan_id, plan_version, run_id, generation, status,
         schema_version, plan_digest, capability_requirements, isolation_mode,
         review_policy, stop_conditions, task_graph,
         lease_holder_id, lease_epoch, lease_expires_at
       ) VALUES (
         $1,$2,'v1',$3,1,'active','1',$4,'[]'::jsonb,'worktree',
         '{"requireReview":true,"judgeMode":"heuristic"}'::jsonb,
         '["blocked"]'::jsonb,'[]'::jsonb,
         $5,1,clock_timestamp() + interval '300 seconds'
       )`,
      [id.projectId, id.planId, id.runId, 'a'.repeat(64), id.holderA],
    );
    await observer.query(
      `INSERT INTO orchestration_executions
         (project_id, plan_id, run_id, generation, task_id, execution_id, parent_execution_id, state)
       VALUES ($1,$2,$3,1,$4,$5,NULL,'dispatched')`,
      [id.projectId, id.planId, id.runId, id.taskId, `acc-execution-${id.taskId}`],
    );

    const migrationSql = readFileSync(
      new URL('../../../../db/migrations/2026-09-08_task_context_identity.sql', import.meta.url),
      'utf8',
    );
    await observer.query(migrationSql);

    // The legacy row survives untouched, with NO invented identity.
    const legacy = await observer.query(
      `SELECT capsule_id, capsule_digest, capsule_generation, dependency_digest
         FROM orchestration_executions WHERE project_id = $1`,
      [id.projectId],
    );
    assert.deepEqual(legacy.rows, [{
      capsule_id: null,
      capsule_digest: null,
      capsule_generation: null,
      dependency_digest: null,
    }], 'a legacy row must never be assigned a fabricated capsule identity');

    // Its authority is superseded, so it names no current work.
    const status = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1',
      [id.projectId],
    );
    assert.equal(status.rows[0].status, 'superseded');

    // Forward writes are still fenced: a NEW row without capsule identity is
    // refused by the database, not merely by TypeScript.
    await observer.query('SAVEPOINT forward_write');
    await assert.rejects(
      observer.query(
        `INSERT INTO orchestration_executions
           (project_id, plan_id, run_id, generation, task_id, execution_id, parent_execution_id, state)
         VALUES ($1,$2,$3,1,$4,$5,NULL,'dispatched')`,
        [id.projectId, id.planId, id.runId, `${id.taskId}-b`, `acc-execution-${id.taskId}-b`],
      ),
      'a post-migration insert without capsule identity must be refused',
    );
    await observer.query('ROLLBACK TO SAVEPOINT forward_write');
  } finally {
    await observer.query('ROLLBACK').catch(() => undefined);
    await observer.end();
  }
});

test('real PostgreSQL: repair converges capsule-id-only and all-columns-without-law states, then reapplies safely', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const repairSql = readFileSync(
    new URL('../../../../db/migrations/2026-09-10_task_context_identity_reapply_repair.sql', import.meta.url),
    'utf8',
  );

  async function plantActive(label: string) {
    const id = ids(label);
    await observer.query(
      `INSERT INTO orchestration_submissions (
         project_id, plan_id, plan_version, run_id, generation, status,
         schema_version, plan_digest, capability_requirements, isolation_mode,
         review_policy, stop_conditions, task_graph,
         lease_holder_id, lease_epoch, lease_expires_at
       ) VALUES (
         $1,$2,'v1',$3,1,'active','1',$4,'[]'::jsonb,'worktree',
         '{"requireReview":true,"judgeMode":"heuristic"}'::jsonb,
         '["blocked"]'::jsonb,'[]'::jsonb,$5,1,clock_timestamp() + interval '300 seconds'
       )`,
      [id.projectId, id.planId, id.runId, 'a'.repeat(64), id.holderA],
    );
    return id;
  }

  try {
    await observer.query('BEGIN');

    // Exact complete law that has since been VALIDATEd. This is the case the
    // rejected witnesses would get wrong: pg_get_constraintdef omits the NOT
    // VALID marker here and so differs from the repair's own constraint, and
    // conbin::text carries parse locations on PG16. Identity must be decided by
    // the deparsed expression alone, so a matching validated law is recognized
    // and keeps convalidated = true rather than being dropped and weakened.
    await observer.query(
      'ALTER TABLE public.orchestration_executions VALIDATE CONSTRAINT orchestration_executions_task_context_check',
    );
    const complete = await plantActive('repair-complete');
    await observer.query(repairSql);
    await observer.query(repairSql);
    let status = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1',
      [complete.projectId],
    );
    assert.equal(status.rows[0].status, 'active', 'complete schema reapply must not supersede current work');
    let law = await observer.query(
      `SELECT convalidated FROM pg_constraint
        WHERE conrelid = 'public.orchestration_executions'::regclass
          AND conname = 'orchestration_executions_task_context_check'`,
    );
    assert.equal(law.rows[0].convalidated, true, 'repair must preserve stronger validated law');
    // No leftover scaffolding: the temporary constraint must never survive.
    const leftover = await observer.query(
      `SELECT count(*)::int AS count FROM pg_constraint
        WHERE conrelid = 'public.orchestration_executions'::regclass
          AND conname = 'orchestration_executions_task_context_repair_check'`,
    );
    assert.equal(leftover.rows[0].count, 0, 'temporary repair constraint must not leak');

    // Rewind to capsule_id-only state created by the original early return.
    await observer.query(`ALTER TABLE orchestration_executions
      DROP CONSTRAINT orchestration_executions_task_context_check,
      DROP COLUMN capsule_digest,
      DROP COLUMN capsule_generation,
      DROP COLUMN dependency_digest`);
    const capsuleOnly = await plantActive('repair-capsule-only');
    await observer.query(repairSql);
    status = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1',
      [capsuleOnly.projectId],
    );
    assert.equal(status.rows[0].status, 'superseded');

    const columns = await observer.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orchestration_executions'
          AND column_name IN ('capsule_id','capsule_digest','capsule_generation','dependency_digest')
        ORDER BY column_name`,
    );
    assert.deepEqual(columns.rows.map((row) => row.column_name), [
      'capsule_digest', 'capsule_generation', 'capsule_id', 'dependency_digest',
    ]);

    // All columns but no law is another partial state. It must supersede once,
    // install exact law, permit valid runtime writes, then become a no-op.
    await observer.query('ALTER TABLE orchestration_executions DROP CONSTRAINT orchestration_executions_task_context_check');
    const noLaw = await plantActive('repair-no-law');
    await observer.query(repairSql);
    status = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1',
      [noLaw.projectId],
    );
    assert.equal(status.rows[0].status, 'superseded');

    const fresh = await plantActive('repair-runtime');
    await observer.query(
      `INSERT INTO orchestration_executions (
         project_id, plan_id, run_id, generation, task_id, execution_id,
         parent_execution_id, state, capsule_id, capsule_digest,
         capsule_generation, dependency_digest
       ) VALUES ($1,$2,$3,1,$4,$5,NULL,'dispatched',$6,$7,1,$8)`,
      [fresh.projectId, fresh.planId, fresh.runId, fresh.taskId,
        `acc-execution-${fresh.taskId}`, `acc-capsule-${fresh.taskId}`,
        'b'.repeat(64), 'c'.repeat(64)],
    );
    const runtime = await observer.query(
      `SELECT capsule_id, capsule_digest, capsule_generation, dependency_digest
         FROM orchestration_executions WHERE project_id = $1`,
      [fresh.projectId],
    );
    assert.deepEqual(runtime.rows, [{
      capsule_id: `acc-capsule-${fresh.taskId}`,
      capsule_digest: 'b'.repeat(64),
      capsule_generation: 1,
      dependency_digest: 'c'.repeat(64),
    }]);

    await observer.query(repairSql);
    status = await observer.query(
      'SELECT status FROM orchestration_submissions WHERE project_id = $1',
      [fresh.projectId],
    );
    assert.equal(status.rows[0].status, 'active', 'repeat repair must not supersede valid runtime work');

    law = await observer.query(
      `SELECT convalidated, pg_get_constraintdef(oid, false) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.orchestration_executions'::regclass
          AND conname = 'orchestration_executions_task_context_check'`,
    );
    assert.equal(law.rows.length, 1);
    assert.equal(law.rows[0].convalidated, false);
    assert.match(law.rows[0].definition, /capsule_generation >= 1/);

    // A VALIDATED but different law under the canonical name is schema the
    // repair does not own. Replacing it with a NOT VALID fence would weaken an
    // already-complete database, so the repair must refuse rather than guess.
    await observer.query('SAVEPOINT foreign_law');
    await observer.query(`ALTER TABLE orchestration_executions
      DROP CONSTRAINT orchestration_executions_task_context_check,
      ADD CONSTRAINT orchestration_executions_task_context_check
        CHECK (capsule_generation IS NULL OR capsule_generation >= 1)`);
    await assert.rejects(
      observer.query(repairSql),
      /task_context_check_unexpected_validated_law/,
      'repair must never silently weaken a validated constraint it does not recognize',
    );
    await observer.query('ROLLBACK TO SAVEPOINT foreign_law');

    // Every incompatible column shape must fail closed: the migration raises,
    // and because it raises, NOTHING it attempted is committed — no rewrite, no
    // guessed cast, no supersede. What this proves is atomicity of the refusal,
    // which is exactly what a caller observes. That the type fence sits BEFORE
    // the supersede in execution order is a source-order property, asserted
    // statically in orchestration-submissions.test.ts; a rolled-back transaction
    // cannot distinguish "never ran" from "ran and was undone", so this test
    // does not claim to.
    // Each drift case rewinds one column to a wrong type on a healthy base.
    const typeDrift: Array<[column: string, drift: string, expected: string]> = [
      ['capsule_id', 'varchar(40)', 'varchar(160)'],
      ['capsule_digest', 'varchar(64)', 'char(64)'],
      ['capsule_generation', 'bigint', 'integer'],
      ['dependency_digest', 'char(32)', 'char(64)'],
    ];
    for (const [column, drift, expected] of typeDrift) {
      await observer.query('SAVEPOINT type_drift');
      const drifted = await plantActive(`drift-${column}`);
      // Drift is a schema fact, not a data fact: clear execution rows first so
      // the narrowing ALTER models a wrongly-created column rather than failing
      // on existing values. The submission stays active — that is what the
      // refusal must protect.
      await observer.query('DELETE FROM orchestration_executions');
      await observer.query(
        `ALTER TABLE orchestration_executions ALTER COLUMN ${column} TYPE ${drift}`,
      );
      const escaped = (value: string) => value.replace(/[()]/g, (char) => `\\${char}`);
      // The raise aborts the transaction, so the readback happens after
      // releasing the inner savepoint the refusal poisoned.
      await observer.query('SAVEPOINT type_drift_attempt');
      await assert.rejects(
        observer.query(repairSql),
        new RegExp(
          `task_context_check_column_type_mismatch: ${column} has type ${escaped(drift)} but expected ${escaped(expected)}`,
        ),
        `${column} drifted to ${drift} must be refused`,
      );
      await observer.query('ROLLBACK TO SAVEPOINT type_drift_attempt');

      status = await observer.query(
        'SELECT status FROM orchestration_submissions WHERE project_id = $1',
        [drifted.projectId],
      );
      assert.equal(
        status.rows[0].status,
        'active',
        `${column} type refusal must leave no committed supersede`,
      );
      const after = await observer.query(
        `SELECT data_type, character_maximum_length FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'orchestration_executions'
            AND column_name = $1`,
        [column],
      );
      // The drifted column is left exactly as found: no committed rewrite, no cast.
      const actual = after.rows[0].character_maximum_length === null
        ? after.rows[0].data_type
        : `${after.rows[0].data_type}(${after.rows[0].character_maximum_length})`;
      const readback = actual
        .replace('character varying', 'varchar')
        .replace(/^character\(/, 'char(');
      assert.equal(readback, drift, `${column} must be left exactly as found by the refusal`);
      await observer.query('ROLLBACK TO SAVEPOINT type_drift');
    }

    // A namesake table in another schema must never absorb this repair. With a
    // non-public search_path the migration still resolves public explicitly:
    // the decoy keeps its own (wrong) shape and gains no constraint, while the
    // real public table is the one repaired.
    await observer.query('SAVEPOINT search_path_decoy');
    await observer.query('CREATE SCHEMA decoy');
    await observer.query(`CREATE TABLE decoy.orchestration_executions (
      project_id VARCHAR(160), capsule_id VARCHAR(40), capsule_digest VARCHAR(64),
      capsule_generation BIGINT, dependency_digest CHAR(32))`);
    await observer.query('CREATE TABLE decoy.orchestration_submissions (status VARCHAR(20))');
    await observer.query("INSERT INTO decoy.orchestration_submissions (status) VALUES ('active')");
    await observer.query('SET LOCAL search_path = decoy, public');
    // Remove public's law so the repair must genuinely act on public.
    await observer.query(
      'ALTER TABLE public.orchestration_executions DROP CONSTRAINT orchestration_executions_task_context_check',
    );
    await observer.query(repairSql);

    const decoyShape = await observer.query(
      `SELECT column_name, data_type, character_maximum_length
         FROM information_schema.columns
        WHERE table_schema = 'decoy' AND table_name = 'orchestration_executions'
          AND column_name = 'capsule_id'`,
    );
    assert.equal(
      decoyShape.rows[0].character_maximum_length,
      40,
      'the decoy schema table must not be altered by the repair',
    );
    const decoyLaw = await observer.query(
      `SELECT count(*)::int AS count FROM pg_constraint
        WHERE conrelid = 'decoy.orchestration_executions'::regclass AND contype = 'c'`,
    );
    assert.equal(decoyLaw.rows[0].count, 0, 'no constraint may be installed on the decoy table');
    const decoyStatus = await observer.query('SELECT status FROM decoy.orchestration_submissions');
    assert.equal(
      decoyStatus.rows[0].status,
      'active',
      'the decoy submissions table must never be superseded',
    );
    const publicLaw = await observer.query(
      `SELECT count(*)::int AS count FROM pg_constraint
        WHERE conrelid = 'public.orchestration_executions'::regclass
          AND conname = 'orchestration_executions_task_context_check'`,
    );
    assert.equal(publicLaw.rows[0].count, 1, 'the public table is the one that must be repaired');
    await observer.query('ROLLBACK TO SAVEPOINT search_path_decoy');
  } finally {
    await observer.query('ROLLBACK').catch(() => undefined);
    await observer.end();
  }
});

test('real PostgreSQL: two concurrent coordinator lease acquisitions elect exactly one winner with a monotonic epoch', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('lease');
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'lease dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;
    assert.equal(registered.leaseEpoch, 1);

    const identity = {
      projectId: id.projectId,
      planId: id.planId,
      runId: id.runId,
      generation: registered.generation,
    };

    // Free the lease so both coordinators race for a genuinely available lease.
    const released = await releaseCoordinatorLease(
      { ...identity, holderId: id.holderA, leaseEpoch: registered.leaseEpoch },
      { databaseUrl },
    );
    assert.equal(released.ok, true);

    const [a, b] = await Promise.all([
      acquireCoordinatorLease({ ...identity, holderId: id.holderA, ttlMs: 300_000 }, { databaseUrl }),
      acquireCoordinatorLease({ ...identity, holderId: id.holderB, ttlMs: 300_000 }, { databaseUrl }),
    ]);

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    assert.equal(winners.length, 1, `exactly one winner, got ${JSON.stringify([a, b])}`);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].ok === false && losers[0].error, 'lease_held');

    const winner = winners[0];
    assert.ok(winner.ok);
    if (!winner.ok) return;
    assert.equal(winner.status, 'acquired');
    // Within ONE generation the epoch strictly increases on takeover and is
    // never reused: registration granted epoch 1, so this takeover is 2.
    assert.equal(winner.lease.leaseEpoch, registered.leaseEpoch + 1);
    assert.equal(winner.lease.leaseEpoch, 2);

    const row = await observer.query(
      'SELECT lease_holder_id, lease_epoch FROM orchestration_submissions WHERE project_id = $1 AND status = $2',
      [id.projectId, 'active'],
    );
    assert.equal(row.rows[0].lease_holder_id, winner.lease.holderId);
    assert.equal(Number(row.rows[0].lease_epoch), 2);

    // The loser's epoch is now stale for durable appends.
    const append = createAppendSubmissionEventsAtomically({ databaseUrl });
    assert.deepEqual(await append({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: registered.generation,
      leaseEpoch: 1,
      taskContexts: [contextFor(id.taskId)],
      events: [envelope(id.projectId, id.planId, id.runId, id.taskId, registered.generation)],
    }), { ok: false, status: 'failed', error: 'submission_authority_changed' });

    // The winner's current epoch does commit.
    const accepted = await append({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: registered.generation,
      leaseEpoch: winner.lease.leaseEpoch,
      taskContexts: [contextFor(id.taskId)],
      events: [envelope(id.projectId, id.planId, id.runId, id.taskId, registered.generation)],
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
  } finally {
    await close();
  }
});

test('real PostgreSQL: another project cannot resolve or submit against this authority', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('isolation');
  const other = ids('isolation-other');
  const { client: observer, close } = await observerFor([id.projectId, other.projectId]);

  try {
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: plan(id.planId, id.taskId, 'owned dispatch'),
      receipt: receipt(id.planId, id.runId, id.taskId),
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;

    const resolve = createResolveActiveSubmission({ databaseUrl });
    const append = createAppendSubmissionEventsAtomically({ databaseUrl });

    // A different project sees no authority for the same plan id.
    assert.equal(
      await resolve({ projectId: other.projectId, planId: id.planId, runId: id.runId }),
      null,
    );
    // A different plan under the owning project is equally invisible.
    assert.equal(
      await resolve({ projectId: id.projectId, planId: other.planId, runId: id.runId }),
      null,
    );

    // A foreign project cannot append against the owner's run/generation/epoch.
    assert.deepEqual(await append({
      projectId: other.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: registered.generation,
      leaseEpoch: registered.leaseEpoch,
      taskContexts: [contextFor(id.taskId)],
      events: [envelope(other.projectId, id.planId, id.runId, id.taskId, registered.generation)],
    }), { ok: false, status: 'failed', error: 'submission_authority_changed' });

    const foreignSubmit = await submitOrchestrationResult({
      projectId: other.projectId,
      sessionId: `acc-session-${id.runId}`,
      receivedAt: '2026-08-21T08:00:00.000Z',
      result: {
        schemaVersion: '2',
        planId: id.planId,
        planVersion: 'v1',
        runId: id.runId,
        generation: registered.generation,
        leaseEpoch: registered.leaseEpoch,
        results: [{ taskId: id.taskId, ...capsule(id.taskId), status: 'succeeded' as const, output: { summary: 'foreign' }, evidence: [] }],
      },
    }, { resolveActiveSubmission: resolve, appendEventsAtomically: append });
    assert.deepEqual(foreignSubmit, { ok: false, status: 'failed', error: 'submission_not_found' });

    // Each project's own registration announced its own dispatch; what must
    // never appear is a RESULT event from the cross-project attempt.
    const leaked = await observer.query(
      `SELECT COUNT(*)::int AS count FROM nous_events
        WHERE project_id = ANY($1::text[]) AND payload->>'status' <> 'started'`,
      [[id.projectId, other.projectId]],
    );
    assert.equal(leaked.rows[0].count, 0, 'cross-project attempts must persist nothing');
  } finally {
    await close();
  }
});

test('real PostgreSQL: a failed event rolls the whole submission batch back with no partial row', { skip }, async () => {
  assert.ok(databaseUrl);
  const id = ids('rollback');
  const secondTaskId = `${id.taskId}-b`;
  const { client: observer, close } = await observerFor([id.projectId]);

  try {
    // Both tasks are admitted: the rollback under test is the one the oversized
    // payload causes, not an unadmitted-task rejection before any INSERT.
    const basePlan = plan(id.planId, id.taskId, 'rollback dispatch');
    const rollbackPlan: OrchestrationPlan = {
      ...basePlan,
      tasks: [basePlan.tasks[0], { ...basePlan.tasks[0], taskId: secondTaskId }],
    };
    const baseReceipt = receipt(id.planId, id.runId, id.taskId);
    const rollbackReceipt: HostDispatchReceipt = {
      ...baseReceipt,
      tasks: [
        baseReceipt.tasks[0],
        {
          taskId: secondTaskId,
          hostAgentId: `acc-agent-${secondTaskId}`,
          executionId: `acc-execution-${secondTaskId}`,
          ...capsule(secondTaskId, 'c', 'd'),
        },
      ],
    };
    const registered = await registerActiveSubmission({
      runId: id.runId,
      projectId: id.projectId,
      plan: rollbackPlan,
      receipt: rollbackReceipt,
      coordinatorHolderId: id.holderA,
      leaseTtlMs: 300_000,
    }, { databaseUrl });
    assert.equal(registered.ok, true);
    if (!registered.ok) return;

    // Stable pre-image of the authority row: the failed batch must not touch it.
    const snapshotSql = `SELECT run_id, generation, status, lease_holder_id,
              lease_epoch, plan_digest, updated_at
         FROM orchestration_submissions WHERE project_id = $1 AND status = 'active'`;
    const before = await observer.query(snapshotSql, [id.projectId]);
    assert.equal(before.rows.length, 1);

    const append = createAppendSubmissionEventsAtomically({ databaseUrl });
    // Confirmed failure path (probed, not assumed): the second envelope's payload
    // exceeds the 10 KiB lifecycle cap, so appendNousEvent rejects it at contract
    // validation BEFORE issuing any SQL for it. The first event's INSERT has
    // already run inside the open transaction, so the batch's ROLLBACK is what
    // removes it — that is the atomicity actually under test here.
    const oversized = envelope(
      id.projectId, id.planId, id.runId, secondTaskId, registered.generation,
      { planId: id.planId, planVersion: 'v1', status: 'completed', summary: 'x'.repeat(11 * 1024) },
    );

    const failed = await append({
      projectId: id.projectId,
      planId: id.planId,
      planVersion: 'v1',
      runId: id.runId,
      generation: registered.generation,
      leaseEpoch: registered.leaseEpoch,
      taskContexts: [contextFor(id.taskId), contextFor(secondTaskId, 'c', 'd')],
      events: [envelope(id.projectId, id.planId, id.runId, id.taskId, registered.generation), oversized],
    });
    assert.equal(failed.ok, false);
    if (failed.ok) return;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failedTaskId, secondTaskId);

    const rows = await observer.query(
      `SELECT COUNT(*)::int AS count FROM nous_events
        WHERE project_id = $1 AND payload->>'status' <> 'started'`,
      [id.projectId],
    );
    // Scoped past the dispatch announcements, which committed with their own
    // transaction: what must not survive is the first RESULT event of the batch
    // the oversized payload aborted.
    assert.equal(rows.rows[0].count, 0, 'the first event must be rolled back with the batch');

    // The submission row itself must be byte-identical across the failed batch:
    // no epoch bump, no status change, not even an updated_at touch.
    const after = await observer.query(snapshotSql, [id.projectId]);
    assert.deepEqual(after.rows, before.rows, 'a failed batch must not mutate the authority row');
  } finally {
    await close();
  }
});

test('real PostgreSQL: applied migration provides the submission/lease/idempotency objects the harness manifest guards', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();

  try {
    // The table exists because a migration applied it here — not because a file
    // exists on disk. Load-bearing columns for submission/lease/idempotency.
    const columns = await observer.query(
      `SELECT column_name, is_nullable, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orchestration_submissions'`,
    );
    assert.ok(columns.rows.length > 0, 'orchestration_submissions must be applied by migration');
    const applied = new Map(columns.rows.map((row) => [row.column_name, row]));
    for (const column of [
      'project_id', 'plan_id', 'plan_version', 'run_id', 'generation', 'status',
      'plan_digest', 'task_graph', 'lease_holder_id', 'lease_epoch', 'lease_expires_at',
    ]) {
      assert.ok(applied.has(column), `applied schema is missing ${column}`);
    }
    assert.equal(applied.get('lease_epoch').is_nullable, 'NO');
    assert.equal(applied.get('generation').is_nullable, 'NO');
    // Raw host prompts have no column at all.
    assert.equal([...applied.keys()].some((name) => /prompt/i.test(name)), false);

    const executionColumns = await observer.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orchestration_executions'`,
    );
    const executionNames = executionColumns.rows.map((row) => row.column_name);
    for (const column of [
      'project_id', 'plan_id', 'run_id', 'generation',
      'task_id', 'execution_id', 'parent_execution_id', 'state',
    ]) assert.ok(executionNames.includes(column), `execution table is missing ${column}`);
    // Execution identity is run/generation metadata, never lease ownership.
    assert.equal(executionNames.includes('lease_epoch'), false);
    assert.equal(executionNames.some((name) => /prompt|transcript|source|command|env|cwd|model|provider|account|stdout|stderr|secret|evidence|check|achievement/i.test(name)), false);

    const indexes = await observer.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'orchestration_submissions'",
    );
    const byName = new Map(indexes.rows.map((row) => [row.indexname, row.indexdef]));
    const active = byName.get('idx_orchestration_submissions_active');
    assert.ok(active, 'single-active-authority index must be applied');
    assert.match(active, /UNIQUE/);
    // PostgreSQL normalizes the VARCHAR predicate to ((status)::text = 'active'::text).
    assert.match(active, /status\)?::text = 'active'/);
    assert.match(active, /\(project_id, plan_id\)/);
    assert.ok(byName.has('idx_orchestration_submissions_run'));
    // UNIQUE (project_id, plan_id, run_id) backs exact-retry idempotency.
    assert.ok(
      [...byName.values()].some((def) => /UNIQUE/.test(def) && /project_id, plan_id, run_id/.test(def)),
      'run identity uniqueness must be applied',
    );

    // The idempotency index the durable exact-retry proof depends on.
    const eventIndexes = await observer.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'nous_events' AND indexname = 'idx_nous_events_idempotency'",
    );
    assert.equal(eventIndexes.rows.length, 1);
    assert.match(eventIndexes.rows[0].indexdef, /UNIQUE/);

    // The harness manifest must actually guard these objects, otherwise a
    // silently no-op conditional ALTER still reports a passing run.
    assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes('orchestration_submissions'));
    assert.ok(APPLIED_SCHEMA_MANIFEST.tables.includes('orchestration_executions'));
    const manifestColumns = APPLIED_SCHEMA_MANIFEST.columns.map((c) => `${c.table}.${c.column}`);
    for (const column of ['lease_holder_id', 'lease_epoch', 'lease_expires_at']) {
      assert.ok(
        manifestColumns.includes(`orchestration_submissions.${column}`),
        `manifest must guard conditional ALTER column ${column}`,
      );
    }
  } finally {
    await observer.end().catch(() => undefined);
  }
});

test.after(async () => {
  await closeNousEventPool().catch(() => undefined);
});
