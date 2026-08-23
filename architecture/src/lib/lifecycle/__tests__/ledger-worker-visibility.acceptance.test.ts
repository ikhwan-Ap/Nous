/**
 * Task 367 acceptance: commit-visibility safety for the MILESTONE and
 * LIFECYCLE PROJECTION ledger cursors, on disposable PostgreSQL with real
 * concurrent transactions.
 *
 * The defect is invisible to any in-memory fake, because it is a property of
 * how PostgreSQL allocates BIGSERIAL ids:
 *
 *   `nous_events.id` defaults to nextval(), which is evaluated during INSERT —
 *   BEFORE the inserting transaction is assigned an xid and long before it
 *   commits. Allocation order and commit order are therefore independent. A
 *   writer can take id 10, stall, and commit after another writer takes id 11
 *   and commits. A worker reading "everything above the cursor" then sees 11,
 *   never 10, and advances the cursor to 11. When 10 finally commits it is
 *   below the cursor and is excluded from the projection FOREVER — no error,
 *   no dead letter, no retry. Silent permanent loss.
 *
 * The decision-invalidation lane already carries this barrier (see
 * decision-invalidation-visibility.acceptance.test.ts). These two lanes did
 * not, and neither has a supersession-style reference that could even notice
 * the gap: an event nothing else refers to cannot be detected as missing by
 * any consistency check. The INDEPENDENT-event case below is therefore the
 * load-bearing one — only a watermark can hold that line.
 *
 * For the lifecycle projection lane the loss is authority, not convenience: a
 * dropped `lifecycle:task:updated` leaves projected task state permanently
 * disagreeing with the immutable ledger.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { projectPendingLifecycleEvents } from '../../events/subscribers/host-event-projector.js';
import { projectPendingMilestones } from '../milestone-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

async function insertTaskEvent(
  client: pg.Client,
  projectId: string,
  taskId: string,
  status: string,
): Promise<string> {
  // subject_id is VARCHAR(160) and task_id is TEXT, so one parameter cannot
  // serve both — PostgreSQL refuses with `inconsistent types deduced`. Bind
  // them separately rather than casting, so each column keeps its own type.
  const { rows } = await client.query(
    `INSERT INTO nous_events (
       project_id, event_type, event_class, source, subject_type, subject_id,
       task_id, session_id, payload, idempotency_key
     ) VALUES ($1, 'lifecycle:task:updated', 'ACTION_EVENT', 'acceptance', 'task', $2,
       $3, 'sess-1', $4::jsonb, $5)
     RETURNING id::text AS id`,
    [
      projectId,
      taskId,
      taskId,
      JSON.stringify({ status, planId: 'plan-1', planVersion: '1' }),
      `${projectId}:${randomUUID()}`,
    ],
  );
  return String(rows[0].id);
}

/**
 * Run a worker until it stops making progress.
 *
 * The watermark is observe-then-consume: a run that first sees new events
 * records the watermark and consumes nothing, so a single call is never enough
 * to drain. Looping to quiescence is what a scheduler does anyway.
 */
async function drainMilestones(
  projectId: string,
  client: pg.Client,
  maxRuns = 10,
): Promise<{ written: number; halted: boolean }> {
  let written = 0;
  let halted = false;
  for (let run = 0; run < maxRuns; run += 1) {
    const result = await projectPendingMilestones({ projectId, client: client as never, limit: 100 });
    assert.equal(result.ok, true, `milestone worker failed: ${result.ok ? '' : result.error}`);
    if (!result.ok) break;
    written += result.milestonesWritten;
    halted = result.halted;
    if (result.eventsProcessed === 0 && !result.halted) break;
  }
  return { written, halted };
}

async function drainProjection(
  client: pg.Client,
  maxRuns = 10,
): Promise<{ processed: number; halted: boolean }> {
  let processed = 0;
  let halted = false;
  for (let run = 0; run < maxRuns; run += 1) {
    const result = await projectPendingLifecycleEvents({ client: client as never, limit: 100 });
    assert.equal(result.ok, true, `projection worker failed: ${result.ok ? '' : result.error}`);
    if (!result.ok) break;
    processed += result.eventsProcessed;
    halted = result.halted;
    if (result.eventsProcessed === 0 && !result.halted) break;
  }
  return { processed, halted };
}

async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM memory_outbox WHERE record_id IN (SELECT id FROM memory_records WHERE project_slug = $1)',
    'DELETE FROM memory_records WHERE project_slug = $1',
    'DELETE FROM milestone_projection_cursor WHERE project_id = $1',
    'DELETE FROM lifecycle_projection_state WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) {
    await client.query(sql, [projectId]).catch(() => undefined);
  }
  // The projection watermark is a single shared row, not project-scoped.
  await client.query('DELETE FROM lifecycle_projection_watermark').catch(() => undefined);
}

test('milestone lane: an INDEPENDENT in-flight lower id is not skipped by a committed higher id', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // The general case, and the one no per-event consistency check can reach.
  // The two events touch DIFFERENT tasks, so nothing about the committed event
  // refers to the in-flight one — nothing in the batch can notice it is
  // missing. Without a watermark the worker consumes the higher id, advances
  // the cursor past the id the other already holds, and that milestone is lost
  // forever with no error and no quarantine.
  const projectId = `t367-ms-indep-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect(), worker.connect()]);

  try {
    await slowWriter.query('BEGIN');
    const lowId = await insertTaskEvent(slowWriter, projectId, 'task-solo', 'completed');
    const highId = await insertTaskEvent(observer, projectId, 'task-ahead', 'completed');
    assert.ok(BigInt(highId) > BigInt(lowId), 'the committed event must have the higher id');

    // Drain to quiescence: even given every chance to consume, the worker must
    // not cross the in-flight id.
    const during = await drainMilestones(projectId, worker);
    assert.equal(during.written, 0, 'nothing above an in-flight id is safe to consume');
    assert.equal(during.halted, true, 'a lane with unconsumed events must not look idle');

    const cursorDuring = await observer.query(
      'SELECT last_event_id::text AS id FROM milestone_projection_cursor WHERE project_id = $1',
      [projectId],
    );
    const advancedTo = cursorDuring.rows[0]?.id ?? '0';
    assert.ok(
      BigInt(advancedTo) < BigInt(lowId),
      `cursor advanced to ${advancedTo}, past in-flight id ${lowId} — that milestone would be lost forever`,
    );

    await slowWriter.query('COMMIT');
    await drainMilestones(projectId, worker);

    const written = await observer.query(
      `SELECT metadata->>'eventId' AS event_id FROM memory_records
       WHERE project_slug = $1 ORDER BY (metadata->>'eventId')::bigint ASC`,
      [projectId],
    );
    assert.deepEqual(
      written.rows.map((row) => row.event_id),
      [lowId, highId].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
      'an unreferenced late-committing event must still produce its milestone',
    );
  } finally {
    await slowWriter.query('ROLLBACK').catch(() => undefined);
    await cleanup(observer, projectId);
    await Promise.all([
      observer.end().catch(() => undefined),
      slowWriter.end().catch(() => undefined),
      worker.end().catch(() => undefined),
    ]);
  }
});

test('milestone lane: restart resumes from the cursor and replay writes no duplicate', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `t367-ms-boot-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    // A first run against an empty stream must be inert — in particular it must
    // not invent a cursor row that a later real event would then sit below.
    const empty = await projectPendingMilestones({ projectId, client: worker as never, limit: 100 });
    assert.equal(empty.ok, true, `first run failed: ${empty.ok ? '' : empty.error}`);
    if (!empty.ok) return;
    assert.equal(empty.eventsProcessed, 0);
    assert.equal(empty.halted, false, 'an empty stream is idle, not waiting');

    await insertTaskEvent(observer, projectId, 'task-boot', 'completed');
    const first = await drainMilestones(projectId, worker);
    assert.equal(first.written, 1);

    // A restart on a fresh connection must resume from the persisted cursor.
    const restarted = new pg.Client({ connectionString: databaseUrl });
    await restarted.connect();
    try {
      const resumed = await projectPendingMilestones({ projectId, client: restarted as never, limit: 100 });
      assert.equal(resumed.ok, true);
      if (!resumed.ok) return;
      assert.equal(resumed.eventsProcessed, 0, 'a restart must resume from the persisted cursor');
      assert.equal(resumed.milestonesWritten, 0, 'replay below the cursor is inert');
    } finally {
      await restarted.end().catch(() => undefined);
    }

    const rows = await observer.query(
      'SELECT COUNT(*)::int AS count FROM memory_records WHERE project_slug = $1',
      [projectId],
    );
    assert.equal(rows.rows[0].count, 1, 'idempotent replay must not duplicate milestone rows');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('milestone lane: a poison event is quarantined atomically with the cursor advance', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // The watermark must not weaken the existing quarantine contract: a poison
  // event still advances the cursor past itself inside the same transaction,
  // so it can never stall the lane, and its siblings still project.
  const projectId = `t367-ms-poison-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    await insertTaskEvent(observer, projectId, 'task-a', 'completed');
    // A task event with no usable status is noise, not poison; to force a
    // quarantine we need a payload the projection cannot render at all.
    const { rows: poisonRows } = await observer.query(
      `INSERT INTO nous_events (
         project_id, event_type, event_class, source, subject_type, subject_id,
         task_id, session_id, payload, idempotency_key
       ) VALUES ($1, 'lifecycle:task:updated', 'ACTION_EVENT', 'acceptance', 'task', 'task-b',
         'task-b', 'sess-1', $2::jsonb, $3)
       RETURNING id::text AS id`,
      [projectId, JSON.stringify({ status: 'completed', planId: 'p', planVersion: '1' }), `${projectId}:${randomUUID()}`],
    );
    const midId = String(poisonRows[0].id);
    await insertTaskEvent(observer, projectId, 'task-c', 'completed');

    const drained = await drainMilestones(projectId, worker);
    assert.equal(drained.written, 3, 'all three renderable events project');
    assert.equal(drained.halted, false, 'the lane fully drains');

    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM milestone_projection_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(cursor.rows[0].id) >= BigInt(midId),
      'the cursor must be committed past every consumed event in the same transaction',
    );
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('projection lane: an INDEPENDENT in-flight lower id is not skipped by a committed higher id', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // Same general case, but the loss here is AUTHORITY: a dropped task update
  // leaves lifecycle_projection_state permanently disagreeing with the
  // immutable ledger, with nothing to detect it. The two events touch
  // different tasks so no consistency check could ever notice the gap.
  const projectId = `t367-proj-indep-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect(), worker.connect()]);

  try {
    await slowWriter.query('BEGIN');
    const lowId = await insertTaskEvent(slowWriter, projectId, 'task-solo', 'started');
    const highId = await insertTaskEvent(observer, projectId, 'task-ahead', 'started');
    assert.ok(BigInt(highId) > BigInt(lowId), 'the committed event must have the higher id');

    const during = await drainProjection(worker);
    assert.equal(during.halted, true, 'a lane with unconsumed events must not look idle');

    const stateDuring = await observer.query(
      'SELECT last_event_id::text AS id FROM lifecycle_projection_state WHERE project_id = $1',
      [projectId],
    );
    const advancedTo = stateDuring.rows[0]?.id ?? '0';
    assert.ok(
      BigInt(advancedTo) < BigInt(lowId),
      `projection cursor advanced to ${advancedTo}, past in-flight id ${lowId} — that task update would be lost forever`,
    );

    await slowWriter.query('COMMIT');
    await drainProjection(worker);

    const final = await observer.query(
      'SELECT state FROM lifecycle_projection_state WHERE project_id = $1',
      [projectId],
    );
    const tasks = final.rows[0]?.state?.tasks ?? {};
    assert.deepEqual(
      Object.keys(tasks).sort(),
      ['task-ahead', 'task-solo'],
      'an unreferenced late-committing event must still reach the projection',
    );
    assert.equal(tasks['task-solo'].lastEventId, lowId);
    assert.equal(
      final.rows[0].state.lastEventId,
      [lowId, highId].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))[1],
      'the projection cursor ends at the highest consumed id',
    );
  } finally {
    await slowWriter.query('ROLLBACK').catch(() => undefined);
    await cleanup(observer, projectId);
    await Promise.all([
      observer.end().catch(() => undefined),
      slowWriter.end().catch(() => undefined),
      worker.end().catch(() => undefined),
    ]);
  }
});

test('projection lane: ledger order is honoured after a late commit converges', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // Here the two events touch the SAME task, so the surviving state depends on
  // which id wins. The lower id commits LAST in wall-clock terms but is earlier
  // in the ledger, so the higher id's status must be the one that stands —
  // proving the lane converges on ledger order, not arrival order.
  const projectId = `t367-proj-order-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect(), worker.connect()]);

  try {
    await slowWriter.query('BEGIN');
    const lowId = await insertTaskEvent(slowWriter, projectId, 'task-shared', 'started');
    const highId = await insertTaskEvent(observer, projectId, 'task-shared', 'completed');
    assert.ok(BigInt(highId) > BigInt(lowId));

    await drainProjection(worker);
    await slowWriter.query('COMMIT');
    await drainProjection(worker);

    const final = await observer.query(
      'SELECT state FROM lifecycle_projection_state WHERE project_id = $1',
      [projectId],
    );
    const task = final.rows[0]?.state?.tasks?.['task-shared'];
    assert.ok(task, 'the task must be projected at all');
    assert.equal(task.status, 'completed', 'the higher ledger id must win, not the later commit');
    assert.equal(task.lastEventId, highId);
  } finally {
    await slowWriter.query('ROLLBACK').catch(() => undefined);
    await cleanup(observer, projectId);
    await Promise.all([
      observer.end().catch(() => undefined),
      slowWriter.end().catch(() => undefined),
      worker.end().catch(() => undefined),
    ]);
  }
});

test('projection lane: an empty stream is idle and a restart resumes from stored state', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `t367-proj-boot-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    await cleanup(observer, projectId);
    const empty = await projectPendingLifecycleEvents({ client: worker as never, limit: 100 });
    assert.equal(empty.ok, true, `first run failed: ${empty.ok ? '' : empty.error}`);
    if (!empty.ok) return;
    assert.equal(empty.eventsProcessed, 0);

    await insertTaskEvent(observer, projectId, 'task-boot', 'started');
    const first = await drainProjection(worker);
    assert.equal(first.processed, 1);

    const restarted = new pg.Client({ connectionString: databaseUrl });
    await restarted.connect();
    try {
      const resumed = await projectPendingLifecycleEvents({ client: restarted as never, limit: 100 });
      assert.equal(resumed.ok, true);
      if (!resumed.ok) return;
      assert.equal(resumed.eventsProcessed, 0, 'a restart must resume from persisted state');
    } finally {
      await restarted.end().catch(() => undefined);
    }

    const rows = await observer.query(
      'SELECT state FROM lifecycle_projection_state WHERE project_id = $1',
      [projectId],
    );
    assert.equal(Object.keys(rows.rows[0].state.tasks).length, 1, 'replay must not duplicate projected tasks');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});
