/**
 * E5 acceptance: commit-visibility safety for the decision invalidation cursor,
 * on disposable PostgreSQL with real concurrent transactions.
 *
 * The defect this suite pins is invisible to any in-memory fake, because it is
 * a property of how PostgreSQL allocates BIGSERIAL ids:
 *
 *   `nous_events.id` defaults to nextval(), which is evaluated during INSERT —
 *   BEFORE the inserting transaction is assigned an xid and long before it
 *   commits. Allocation order and commit order are therefore independent. A
 *   writer can take id 10, stall, and commit after another writer takes id 11
 *   and commits. A worker reading "everything above the cursor" then sees 11,
 *   never 10, and advances the cursor to 11. When 10 finally commits it is
 *   below the cursor and is excluded from the authority graph FOREVER — no
 *   error, no dead letter, no retry. Silent permanent loss.
 *
 * The reachable form of that loss is a supersession whose predecessor is merely
 * not-yet-committed: it is indistinguishable from one whose predecessor does
 * not exist. Quarantining it as `unknown_predecessor` and advancing past it
 * turns transient invisibility into a permanent, auditable-but-wrong verdict —
 * and moves the cursor past the in-flight lower id on the way.
 *
 * What must hold: `unknown_predecessor` is treated as TRANSIENT. The batch
 * stops at that event with the cursor left BELOW it, so a later run reselects
 * it alongside the now-committed predecessor and converges. Deterministic
 * verdicts (malformed payload, cycles, conflicts) stay poison and are
 * dead-lettered so they cannot stall the lane.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  projectPendingDecisionInvalidations,
  recallDecisionInvalidationDeadLetters,
} from '../decision-invalidation-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

const ratified = (decisionId: string, extra: Record<string, unknown> = {}): unknown => ({
  decisionId,
  rationale: 'e5 acceptance',
  dependents: [],
  ...extra,
});

async function insertDecisionEvent(
  client: pg.Client,
  projectId: string,
  payload: unknown,
): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO nous_events (
       project_id, event_type, event_class, source, payload, idempotency_key
     ) VALUES ($1, 'lifecycle:decision:ratified', 'DECISION_EVENT', 'acceptance', $2::jsonb, $3)
     RETURNING id::text AS id`,
    [projectId, JSON.stringify(payload), `${projectId}:${randomUUID()}`],
  );
  return String(rows[0].id);
}

/**
 * Run the worker until it stops making progress.
 *
 * The watermark is observe-then-consume: a run that first sees new events
 * records the watermark and consumes nothing, so a single call is never
 * enough to drain. Looping to quiescence is what a scheduler does anyway.
 * Returns the aggregate so callers can assert on totals.
 */
async function drain(
  projectId: string,
  client: pg.Client,
  maxRuns = 10,
): Promise<{ applied: number; quarantined: number; halted: boolean; runs: number }> {
  let applied = 0;
  let quarantined = 0;
  let halted = false;
  let runs = 0;
  for (; runs < maxRuns; runs += 1) {
    const result = await projectPendingDecisionInvalidations({
      projectId, client: client as never, limit: 100,
    });
    assert.equal(result.ok, true, `worker failed: ${result.ok ? '' : result.error}`);
    if (!result.ok) break;
    applied += result.decisionsApplied;
    quarantined += result.quarantined;
    halted = result.halted;
    // Quiescent: no work done and nothing waiting.
    if (result.eventsProcessed === 0 && !result.halted) break;
  }
  return { applied, quarantined, halted, runs };
}

async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM decision_invalidation_dead_letters WHERE project_id = $1',
    'DELETE FROM decision_dependency_edges WHERE project_id = $1',
    'DELETE FROM decision_authority_store WHERE project_id = $1',
    'DELETE FROM decision_invalidation_cursor WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) {
    await client.query(sql, [projectId]).catch(() => undefined);
  }
}

test('a late-committing predecessor is applied, not lost below an advanced cursor', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-vis-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect(), worker.connect()]);

  try {
    // --- The race, staged deterministically. ---
    // slowWriter takes the LOWER id inside an open transaction and does not
    // commit. DEC-LATE supersedes DEC-EARLY, so the successor cannot be
    // applied while the predecessor is invisible — this is the reachable form
    // of the id/commit-order divergence.
    await slowWriter.query('BEGIN');
    const lowId = await insertDecisionEvent(slowWriter, projectId, ratified('DEC-EARLY'));

    // A second writer then takes a HIGHER id and commits immediately.
    const highId = await insertDecisionEvent(
      observer, projectId, ratified('DEC-LATE', { supersedesId: 'DEC-EARLY' }),
    );
    assert.ok(BigInt(highId) > BigInt(lowId), 'the committed event must have the higher id');

    // The worker runs while DEC-EARLY is allocated-but-invisible. It must not
    // quarantine DEC-LATE, and must not advance the cursor past the in-flight
    // lower id — doing either loses DEC-EARLY forever once it commits.
    const during = await drain(projectId, worker);
    assert.equal(during.quarantined, 0, 'in-flight invisibility is not a semantic verdict');
    assert.equal(during.applied, 0, 'nothing was applicable yet');
    assert.equal(during.halted, true, 'a lane with unconsumed events must not look idle');

    const cursorDuring = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    const advancedTo = cursorDuring.rows[0]?.id ?? '0';
    assert.ok(
      BigInt(advancedTo) < BigInt(lowId),
      `cursor advanced to ${advancedTo}, past in-flight id ${lowId} — the lower event would be lost forever`,
    );

    // --- The in-flight writer finally commits. ---
    await slowWriter.query('COMMIT');
    await drain(projectId, worker);

    const authorities = await observer.query(
      `SELECT decision_id, state, superseded_by_decision_id
         FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC`,
      [projectId],
    );
    assert.deepEqual(
      authorities.rows.map((row) => row.decision_id),
      ['DEC-EARLY', 'DEC-LATE'],
      'both decisions must reach authority — a late-committing lower id must never be silently dropped',
    );
    const early = authorities.rows.find((row) => row.decision_id === 'DEC-EARLY');
    assert.equal(early.state, 'superseded', 'ledger order must be honoured after convergence');
    assert.equal(early.superseded_by_decision_id, 'DEC-LATE');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a transient visibility gap must not produce a dead letter');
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

test('an INDEPENDENT in-flight lower id is not skipped by a committed higher id', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // The general case, and the one a predecessor-reference hold cannot reach.
  // DEC-SOLO does not participate in any supersession — nothing about DEC-AHEAD
  // refers to it, so nothing in the batch can notice it is missing. Without a
  // watermark the worker consumes DEC-AHEAD, advances the cursor past the id
  // DEC-SOLO already holds, and DEC-SOLO is excluded from the graph forever
  // with no error and no dead letter.
  const projectId = `e5-indep-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect(), worker.connect()]);

  try {
    await slowWriter.query('BEGIN');
    const lowId = await insertDecisionEvent(slowWriter, projectId, ratified('DEC-SOLO'));
    const highId = await insertDecisionEvent(observer, projectId, ratified('DEC-AHEAD'));
    assert.ok(BigInt(highId) > BigInt(lowId), 'the committed event must have the higher id');

    // Drain to quiescence: even given every chance to consume, the worker must
    // not cross the in-flight id.
    await drain(projectId, worker);

    // The cursor must not pass the in-flight id. Nothing references DEC-SOLO,
    // so only a watermark can hold this line.
    const cursorDuring = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    const advancedTo = cursorDuring.rows[0]?.id ?? '0';
    assert.ok(
      BigInt(advancedTo) < BigInt(lowId),
      `cursor advanced to ${advancedTo}, past in-flight id ${lowId} — DEC-SOLO would be lost forever`,
    );

    await slowWriter.query('COMMIT');
    await drain(projectId, worker);

    const authorities = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC',
      [projectId],
    );
    assert.deepEqual(
      authorities.rows.map((row) => row.decision_id),
      ['DEC-AHEAD', 'DEC-SOLO'],
      'an unreferenced late-committing event must still reach authority',
    );

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'no quarantine may result from a visibility gap');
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

test('a halted batch commits its completed work and stays visibly stuck', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-part-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    // All three are committed, so the watermark settles over the whole range —
    // the halt here is purely semantic, not a visibility wait. DEC-DEP names a
    // predecessor that does not exist at all, which is what a genuinely broken
    // reference looks like once the watermark has removed the in-flight excuse.
    await insertDecisionEvent(observer, projectId, ratified('DEC-OK'));
    await insertDecisionEvent(observer, projectId, ratified('DEC-DEP', { supersedesId: 'DEC-ABSENT' }));

    const during = await drain(projectId, worker);
    assert.equal(during.halted, true, 'the lane must report itself stuck, not idle');
    assert.equal(during.applied, 1, 'work completed before the halt must not be discarded');
    assert.equal(during.quarantined, 0, 'a halt is not a verdict, so nothing is dead-lettered');

    // DEC-OK is durable even though the batch could not finish, and the cursor
    // sits at it — below the halted event, which stays reselectable.
    const applied = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(applied.rows.map((row) => row.decision_id), ['DEC-OK']);

    // Re-running must not double-apply DEC-OK or invent a verdict for DEC-DEP.
    // This is the ponytail ceiling in the module header: an absent predecessor
    // stalls the lane visibly rather than losing data.
    const again = await drain(projectId, worker);
    assert.equal(again.halted, true, 'the stall persists and stays visible');
    assert.equal(again.applied, 0);
    assert.equal(again.quarantined, 0);

    const final = await observer.query(
      'SELECT decision_id, state FROM decision_authority_store WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(final.rows.map((row) => row.decision_id), ['DEC-OK'], 'no duplicate authority rows');
    assert.equal(final.rows[0].state, 'active');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a stalled lane must not be silently drained into dead letters');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      observer.end().catch(() => undefined),
      worker.end().catch(() => undefined),
    ]);
  }
});

test('an empty stream and a first run are inert, and a restart resumes from the cursor', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-boot-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    // First run against an empty stream: no cursor row exists yet.
    const empty = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100,
    });
    assert.equal(empty.ok, true, `first run failed: ${empty.ok ? '' : empty.error}`);
    if (!empty.ok) return;
    assert.equal(empty.eventsProcessed, 0);
    assert.equal(empty.quarantined, 0);
    assert.equal(empty.halted, false);
    assert.equal(empty.lastEventId, '0', 'an empty first run starts from the beginning');

    const noCursor = await observer.query(
      'SELECT COUNT(*)::int AS count FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.equal(noCursor.rows[0].count, 0, 'an empty run must not write a cursor row');

    // Now a real event, consumed by a "restart" using a fresh connection.
    await insertDecisionEvent(observer, projectId, ratified('DEC-BOOT'));
    const first = await drain(projectId, worker);
    assert.equal(first.applied, 1);

    const restarted = new pg.Client({ connectionString: databaseUrl });
    await restarted.connect();
    try {
      const resumed = await projectPendingDecisionInvalidations({
        projectId, client: restarted as never, limit: 100,
      });
      assert.equal(resumed.ok, true);
      if (!resumed.ok) return;
      assert.equal(resumed.eventsProcessed, 0, 'a restart must resume from the persisted cursor');
      assert.equal(resumed.decisionsApplied, 0, 'replay below the cursor is inert');
    } finally {
      await restarted.end().catch(() => undefined);
    }

    const rows = await observer.query(
      'SELECT COUNT(*)::int AS count FROM decision_authority_store WHERE project_id = $1',
      [projectId],
    );
    assert.equal(rows.rows[0].count, 1, 'idempotent replay must not duplicate authority rows');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('bounded dead-letter recall orders numerically, not lexicographically', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // Only a real server exhibits this: PostgreSQL resolves a bare `ORDER BY
  // event_id` against the OUTPUT column list, so `event_id::text AS event_id`
  // sorted as TEXT — '10' before '2'. Combined with a LIMIT, the capped page
  // returned the WRONG ROWS, not merely a different order. Needs >= 10 rows
  // with mixed digit widths to show up at all.
  const projectId = `e5-ord-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    // The ids must straddle a digit-width boundary or text and numeric order
    // coincide and the bug hides. Advance the sequence FORWARD (never
    // backward, which could collide with existing rows) to just below the next
    // power of ten, so the batch spans e.g. 96..107.
    const { rows: maxRows } = await observer.query(
      "SELECT COALESCE(last_value, 1) AS last FROM nous_events_id_seq",
    );
    let boundary = 10n;
    while (boundary <= BigInt(maxRows[0].last) + 4n) boundary *= 10n;
    await observer.query('SELECT setval($1, $2::bigint)', ['nous_events_id_seq', String(boundary - 5n)]);

    const poisonIds: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      poisonIds.push(await insertDecisionEvent(observer, projectId, { notADecision: index }));
    }
    // Guard the guard: if every id is the same width the assertions below
    // cannot detect a lexicographic sort at all.
    const widths = new Set(poisonIds.map((id) => id.length));
    assert.ok(widths.size > 1, `ids must span a digit-width boundary, got ${poisonIds.join(',')}`);
    // Ledger ids are server-assigned; sort numerically to get the true order.
    const expected = [...poisonIds].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));

    await drain(projectId, worker);

    const full = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(full.ok);
    assert.deepEqual(full.deadLetters.map((d) => d.eventId), expected, 'full read must be in numeric ledger order');

    // The capped page must be the numerically LOWEST ids — under the text sort
    // a double-digit id would displace a single-digit one out of the page.
    const capped = await recallDecisionInvalidationDeadLetters({
      projectId, client: worker as never, limit: 5,
    });
    assert.ok(capped.ok);
    assert.equal(capped.truncated, true);
    assert.deepEqual(
      capped.deadLetters.map((d) => d.eventId),
      expected.slice(0, 5),
      'a capped page must contain the numerically lowest event ids',
    );
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('poison quarantine and cursor advance commit atomically, and replay is inert', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-dl-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    await insertDecisionEvent(observer, projectId, ratified('DEC-A'));
    const poisonId = await insertDecisionEvent(observer, projectId, { notADecision: true });
    await insertDecisionEvent(observer, projectId, ratified('DEC-C'));

    // Drain to the settled watermark.
    const drained = await drain(projectId, worker);
    assert.equal(drained.quarantined, 1, 'exactly the poison event is quarantined');

    // The poison event did not stall its siblings.
    const authorities = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC',
      [projectId],
    );
    assert.deepEqual(authorities.rows.map((row) => row.decision_id), ['DEC-A', 'DEC-C']);

    // Atomicity: the dead-letter row and a cursor past it are both durable.
    const dead = await observer.query(
      'SELECT event_id::text AS event_id, reason FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.equal(dead.rows.length, 1);
    assert.equal(dead.rows[0].event_id, poisonId);
    assert.equal(dead.rows[0].reason, 'invalid_decision_id', 'a bounded stable code, never raw payload');
    assert.equal(dead.rows[0].reason.includes('notADecision'), false, 'raw payload must not leak');

    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(cursor.rows[0].id) >= BigInt(poisonId),
      'the cursor must be committed past the quarantined event in the same transaction',
    );

    // Replay is inert: no duplicate dead letters, no duplicate authority churn.
    const replay = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100,
    });
    assert.equal(replay.ok, true);
    if (!replay.ok) return;
    assert.equal(replay.quarantined, 0, 'replay must not re-quarantine');

    const deadAfter = await observer.query(
      'SELECT COUNT(*)::int AS count FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.equal(deadAfter.rows[0].count, 1, 'dead-letter rows must not duplicate on replay');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});
