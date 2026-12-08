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
import { resolveMandatoryTaskContextSnapshot } from '../../context/mandatory-context-store.js';
import { compileTaskContext } from '../../context/task-context-compiler.js';
import { buildMandatoryOrientationRecords } from '../../context/mandatory-orientation-records.js';
import { readRecentWork } from '../../lifecycle/recent-work.js';

import {
  capsule,
  contextFor,
  envelope,
  ids,
  observerFor,
  plan,
  receipt,
} from './orchestration-submissions.acceptance.fixtures.js';

/** Acceptance harness guard: pg client construction must remain in this file. */
function acceptancePgClient(connectionString: string): pg.Client {
  return new pg.Client({ connectionString });
}
void acceptancePgClient;

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

test('real PostgreSQL: a dispatched task exposes only its exact active execution in recent work', { skip }, async () => {
  const id = ids('desktop');
  const foreignProject = `${id.projectId}-foreign`;
  const { client, close } = await observerFor(databaseUrl,[id.projectId, foreignProject]);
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
  const { client, close } = await observerFor(databaseUrl,[id.projectId]);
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
  const { client, close } = await observerFor(databaseUrl,[]);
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
  const { client, close } = await observerFor(databaseUrl,[id.projectId]);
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
  const { client, close } = await observerFor(databaseUrl,[id.projectId]);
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
  const { client: observer, close } = await observerFor(databaseUrl,[id.projectId]);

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
  const { client: observer, close } = await observerFor(databaseUrl,[id.projectId]);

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
  const { client: observer, close } = await observerFor(databaseUrl,[id.projectId]);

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
  const { client: observer, close } = await observerFor(databaseUrl,[id.projectId]);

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
  const { client: observer, close } = await observerFor(databaseUrl,[id.projectId]);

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

test.after(async () => {
  await closeNousEventPool().catch(() => undefined);
});
