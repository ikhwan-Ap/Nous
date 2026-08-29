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
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import {
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  projectPendingDecisionInvalidations,
  recallDecisionInvalidationDeadLetters,
} from '../decision-invalidation-worker.js';
import { parseRatifiedDecisionPayload } from '../invalidation.js';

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
  maxRuns = 12,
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
    'DELETE FROM decision_invalidation_pending WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) {
    await client.query(sql, [projectId]).catch(() => undefined);
  }
}

/**
 * E5 §6 resumable `invalidation_pending`, against a real server.
 *
 * The sibling logic suite drives the same continuation over a fake client, so
 * it proves the state machine. Only a live cluster can prove the two claims
 * that are properties of the DATABASE rather than of the code: that the
 * frontier and the edge marks it describes commit ATOMICALLY (so a crash cannot
 * leave dependents marked with the frontier that produced them lost, nor a
 * frontier pointing at marks that rolled back), and that the bounded TEXT[]
 * columns actually hold and return the visited identity set §6 requires.
 */
test('a bounded blast radius resumes across passes and closes exactly once', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-pending-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  try {
    // A 3-hop chain: DEC-A -> DEC-B -> DEC-C -> plan-1. Superseding DEC-A must
    // eventually mark all three, but a bound of 1 cannot do it in one pass.
    for (const decisionId of ['DEC-A', 'DEC-B', 'DEC-C']) {
      await insertDecisionEvent(worker, projectId, ratified(decisionId));
    }
    await drain(projectId, worker);
    for (const [decisionId, kind, dependentId] of [
      ['DEC-A', 'decision', 'DEC-B'],
      ['DEC-B', 'decision', 'DEC-C'],
      ['DEC-C', 'plan', 'plan-1'],
    ]) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, $2, $3, $4, 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, kind, dependentId, decisionId],
      );
    }

    const supersedingId = await insertDecisionEvent(
      worker, projectId, ratified('DEC-D', { supersedesId: 'DEC-A' }),
    );

    // Drive bounded passes to quiescence. Observe-then-consume means a run may
    // do nothing but record a watermark, so loop rather than assuming a count.
    let passes = 0;
    let sawPending = false;
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: 1,
    });
    assert.equal(last.ok, true, `pass failed: ${last.ok ? '' : last.error}`);
    while (last.ok && passes < 20) {
      if (last.invalidationPending) {
        sawPending = true;
        // While a radius is open the frontier is DURABLE — a restart resumes it.
        const row = await observer.query(
          `SELECT event_id::text AS event_id
             FROM decision_invalidation_pending WHERE project_id = $1`,
          [projectId],
        );
        assert.equal(row.rows.length, 1, 'an open radius must persist exactly one root row');
        assert.equal(row.rows[0].event_id, supersedingId, 'the frontier must name its own event');

        // §6's visited identity set, as normalized rows rather than a packed
        // array — the shape that lets the radius exceed one pass budget.
        const nodes = await observer.query(
          `SELECT state, COUNT(*)::int AS n
             FROM decision_invalidation_pending_nodes
            WHERE project_id = $1 AND event_id = $2::bigint
            GROUP BY state`,
          [projectId, supersedingId],
        );
        const byState = new Map(nodes.rows.map((r) => [r.state, r.n]));
        assert.ok(
          (byState.get('pending') ?? 0) > 0,
          'an open radius must leave frontier work recorded, or it could not resume',
        );

        // The cursor must not pass an event whose radius is still open.
        const cursor = await observer.query(
          'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
          [projectId],
        );
        assert.ok(
          BigInt(cursor.rows[0]?.id ?? '0') < BigInt(supersedingId),
          'an open radius must not release the cursor past its event',
        );
      }
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      const next = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: 1,
      });
      assert.equal(next.ok, true, `pass failed: ${next.ok ? '' : next.error}`);
      last = next;
      passes += 1;
    }

    assert.ok(sawPending, 'a 3-hop radius under a bound of 1 must genuinely go pending');
    assert.ok(last.ok && !last.invalidationPending, 'continuation must close the radius');

    // COMPLETE RADIUS on live data: every reachable dependent is non-current.
    const edges = await observer.query(
      `SELECT dependent_id, state FROM decision_dependency_edges
        WHERE project_id = $1 ORDER BY dependent_id ASC`,
      [projectId],
    );
    for (const dependentId of ['DEC-B', 'DEC-C', 'plan-1']) {
      assert.equal(
        edges.rows.find((row) => row.dependent_id === dependentId)?.state,
        'stale_requires_revalidation',
        `${dependentId} must be non-current once the radius closes`,
      );
    }

    // Closing the radius clears the frontier and releases the cursor.
    const cleared = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(cleared.rows.length, 0, 'a closed radius must clear its frontier');
    const finalCursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(finalCursor.rows[0]?.id ?? '0') >= BigInt(supersedingId),
      'a closed radius releases the cursor past its event',
    );

    // A further pass is inert: no new marks, no reopened frontier, no dead letter.
    const idempotent = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: 1,
    });
    assert.equal(idempotent.ok, true);
    if (!idempotent.ok) return;
    assert.equal(idempotent.invalidationPending, false);
    assert.equal(idempotent.invalidated, 0, 'an idempotent pass must mark nothing new');
    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a bounded resumable radius is not a poison event');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * §6 bounds a traversal "per batch"; it does not bound the RADIUS. A blast
 * radius wider than one pass is the normal case the resumable frontier exists
 * for, so a project whose graph is legitimately deeper than one pass budget
 * must still converge.
 *
 * The failure this pins is terminal rather than slow: if the cumulative visited
 * identity set is capped at a per-pass quantity, the pass that first exceeds it
 * refuses, the transaction rolls back, and the cursor stays pinned below the
 * event FOREVER — no dead letter, no escalation, and every later event in the
 * project is blocked behind it. A bounded worker that cannot finish a finite
 * graph is worse than an unbounded one.
 */
test('a chain deeper than one pass budget still converges instead of pinning the cursor', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-deep-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  /** Deeper than any single pass budget this lane will accept. */
  const CHAIN = 205;

  try {
    await insertDecisionEvent(worker, projectId, ratified('DEC-000'));
    await drain(projectId, worker);

    // DEC-000 -> DEC-001 -> ... -> DEC-205. Only the root needs an authority
    // row: traversal walks edges, and the chain nodes are pure dependents.
    const chainId = (index: number): string => `DEC-${String(index).padStart(3, '0')}`;
    for (let index = 0; index < CHAIN; index += 1) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'decision', $2, $3, 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, chainId(index + 1), chainId(index)],
      );
    }

    const supersedingId = await insertDecisionEvent(
      worker, projectId, ratified('DEC-NEW', { supersedesId: 'DEC-000' }),
    );

    // A budget of 50 cannot cover 205 in one pass; five-plus bounded passes must.
    // Loop generously — the assertion is convergence, not a pass count.
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: 50,
    });
    let passes = 0;
    while (passes < 60) {
      assert.equal(
        last.ok,
        true,
        `a legitimate radius of ${CHAIN} must never refuse: ${last.ok ? '' : last.error}`,
      );
      if (!last.ok) return;
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      last = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: 50,
      });
      passes += 1;
    }

    // Every dependent in the chain is non-current — the radius closed WHOLE.
    const stale = await observer.query(
      `SELECT COUNT(*)::int AS n FROM decision_dependency_edges
        WHERE project_id = $1 AND state = 'stale_requires_revalidation'`,
      [projectId],
    );
    assert.equal(stale.rows[0].n, CHAIN, 'every reachable dependent must end non-current');

    const openRows = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(openRows.rows.length, 0, 'a converged radius must leave no open frontier');

    // The cursor is released, so the project is not blocked forever.
    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(cursor.rows[0]?.id ?? '0') >= BigInt(supersedingId),
      'a converged radius must release the cursor past its event',
    );

    // ...and the NEXT event still processes, which is the property an operator
    // actually cares about: the lane recovered rather than being wedged.
    await insertDecisionEvent(worker, projectId, ratified('DEC-AFTER'));
    await drain(projectId, worker);
    const after = await observer.query(
      'SELECT state FROM decision_authority_store WHERE project_id = $1 AND decision_id = $2',
      [projectId, 'DEC-AFTER'],
    );
    assert.equal(after.rows[0]?.state, 'active', 'a later event must still be consumable');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a wide but legitimate radius is not a poison event');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * The pass budget must bound the WRITE SET, not merely the count of frontier
 * nodes a pass starts.
 *
 * `decision_dependency_edges` accumulates across payloads and other producers
 * insert dependents for a decision independently, so one decision's adjacency
 * has no relation to what any single payload declared. A pass that starts one
 * node and then writes its entire adjacency holds the advisory lock for an
 * unbounded transaction — the exact resource failure the bound exists to stop.
 * Resuming mid-adjacency is what makes the bound real.
 */
test('one pass never writes more than its declared budget, even on a single wide node', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-wide-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  /** Far past any per-payload cap: these edges did not come from one payload. */
  const WIDTH = 500;
  const BUDGET = 25;

  try {
    await insertDecisionEvent(worker, projectId, ratified('DEC-WIDE'));
    await drain(projectId, worker);

    for (let index = 0; index < WIDTH; index += 1) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-WIDE', 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, `ev-${String(index).padStart(4, '0')}`],
      );
    }

    await insertDecisionEvent(worker, projectId, ratified('DEC-W2', { supersedesId: 'DEC-WIDE' }));

    let passes = 0;
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    while (passes < 200) {
      assert.equal(last.ok, true, `pass failed: ${last.ok ? '' : last.error}`);
      if (!last.ok) return;
      // THE bound: a declared budget that a single wide node can overrun is not
      // a budget. Measured on the worker's own reported write count.
      assert.ok(
        last.invalidated <= BUDGET,
        `pass ${passes} wrote ${last.invalidated} edges under a declared budget of ${BUDGET}`,
      );
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      last = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
      });
      passes += 1;
    }

    // Bounded per pass, complete overall: mid-adjacency resumption loses nothing.
    const stale = await observer.query(
      `SELECT COUNT(*)::int AS n FROM decision_dependency_edges
        WHERE project_id = $1 AND state = 'stale_requires_revalidation'`,
      [projectId],
    );
    assert.equal(stale.rows[0].n, WIDTH, 'every dependent of the wide node must end non-current');
    const openRows = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(openRows.rows.length, 0, 'a converged radius must leave no open frontier');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * A LEGACY durable edge must not be poison.
 *
 * The base revision’s ingest bounded a dependent id by LENGTH ALONE, and
 * `decision_dependency_edges.dependent_id` has no CHECK at all, so rows
 * carrying TAB, newline, or any other PostgreSQL-storable control character
 * could be written by that ingest or by any out-of-band producer. Such rows are
 * durable today and no migration removes them.
 *
 * A traversal validator that refuses them is the SAME fail-stuck bug as the
 * capped visited set and the charset mismatch before it, one axis further out:
 * the row cannot be read, so the radius cannot close, the transaction rolls
 * back, and the cursor pins at 0 with every later event blocked forever - no
 * dead letter and no halt escalation, because neither path is ever reached.
 *
 * The fixture is inserted DIRECTLY rather than through ingest, precisely so that
 * tightening or loosening the ingest rule can never make this test vacuous:
 * these rows model state that already exists in a real database.
 */
test('an over-budget radius converges over legacy control-character dependent ids', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-legacy-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  const BUDGET = 4;
  // Every control character PostgreSQL TEXT can actually hold. NUL is absent
  // because the encoding layer refuses it (22021), so no such row can exist.
  const legacy = [
    'legacy\tid',
    'legacy\nid',
    'legacy\u000bid',
    'legacy\rid',
    'legacy\u001fid',
    'legacy\u007fid',
  ];

  try {
    await insertDecisionEvent(worker, projectId, ratified('DEC-LEG'));
    await drain(projectId, worker);

    // Enough plain edges to push the radius past the pass budget, so the
    // RESUMABLE path is the one that reads these rows.
    for (let index = 0; index < 10; index += 1) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-LEG', 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, `ev-${String(index).padStart(3, '0')}`],
      );
    }
    // The legacy rows themselves, written straight to the durable table.
    for (const dependentId of legacy) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-LEG', 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, dependentId],
      );
    }
    // They really are durable - otherwise this test would prove nothing.
    const stored = await observer.query(
      `SELECT COUNT(*)::int AS n FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_id ~ '[\\x01-\\x1f\\x7f]'`,
      [projectId],
    );
    assert.equal(
      stored.rows[0].n,
      legacy.length,
      'the legacy control-character rows must be durably stored for this test to be meaningful',
    );
    const total = 10 + legacy.length;

    const supersedingId = await insertDecisionEvent(
      worker, projectId, ratified('DEC-LEG2', { supersedesId: 'DEC-LEG' }),
    );

    let passes = 0;
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    while (passes < 60) {
      assert.equal(
        last.ok,
        true,
        `a legacy durable dependent id must never wedge the lane: ${last.ok ? '' : last.error}`,
      );
      if (!last.ok) return;
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      last = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
      });
      passes += 1;
    }

    // Every dependent ends non-current, including the legacy ones: they are
    // ordinary dependents, not corrupt rows to be skipped.
    const stale = await observer.query(
      `SELECT dependent_id FROM decision_dependency_edges
        WHERE project_id = $1 AND state = 'stale_requires_revalidation'`,
      [projectId],
    );
    assert.equal(stale.rows.length, total, 'every reachable dependent must end non-current');
    const staleIds = new Set(stale.rows.map((row) => row.dependent_id));
    for (const dependentId of legacy) {
      assert.ok(
        staleIds.has(dependentId),
        `${JSON.stringify(dependentId)} must be invalidated, not skipped`,
      );
    }

    // The radius closed and released its cursor rather than pinning it at 0.
    const openRows = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(openRows.rows.length, 0, 'a converged radius must leave no open frontier');
    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(cursor.rows[0]?.id ?? '0') >= BigInt(supersedingId),
      'a converged radius must release the cursor past its event',
    );

    // The lane is not wedged: a later event still processes.
    await insertDecisionEvent(worker, projectId, ratified('DEC-LEG-AFTER'));
    await drain(projectId, worker);
    const after = await observer.query(
      'SELECT state FROM decision_authority_store WHERE project_id = $1 AND decision_id = $2',
      [projectId, 'DEC-LEG-AFTER'],
    );
    assert.equal(after.rows[0]?.state, 'active', 'a later event must still be consumable');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a legacy durable row is not a poison event');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * A legacy id outside the current 160-character contract must be non-current,
 * not poison that makes every later event unconsumable.
 *
 * PostgreSQL `length(text)` counts Unicode code points while JavaScript's
 * `.length` counts UTF-16 units. The astral id below is 90 database characters
 * but 180 UTF-16 units and therefore pins that both layers enforce the SAME
 * contract. The 200-character ASCII id is genuinely outside it: migration 43
 * preserves that historical row as stale and prevents it becoming active, while
 * the resumable page omits it because there is nothing left to invalidate.
 */
test('migration 43 preserves a legacy overlong edge as non-current and applies its active guard', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-backfill-${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const overlong = 'legacy-'.repeat(30);
  const migrationPath = new URL('../../../../db/migrations/2026-09-12_decision_invalidation_pending.sql', import.meta.url);
  const migrationSql = readFileSync(migrationPath, 'utf8');

  try {
    // Recreate the exact pre-migration state without deleting or rewriting the
    // row: remove only the new guard, then insert the historical active edge.
    await client.query(
      'ALTER TABLE decision_dependency_edges DROP CONSTRAINT IF EXISTS chk_decision_dependency_edges_active_dependent_id',
    );
    await client.query(
      `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
       VALUES ($1, 'evidence', $2, 'DEC-BACKFILL', 'active')`,
      [projectId, overlong],
    );

    await client.query(migrationSql);
    // Reapply is intentional: all migration statements are guarded/idempotent.
    await client.query(migrationSql);

    const preserved = await client.query(
      `SELECT dependent_id, state, length(dependent_id)::int AS code_points
         FROM decision_dependency_edges WHERE project_id = $1`,
      [projectId],
    );
    assert.deepEqual(preserved.rows, [{
      dependent_id: overlong,
      state: 'stale_requires_revalidation',
      code_points: overlong.length,
    }], 'migration preserves the identity and changes only its currentness');

    let activeCode: string | null = null;
    try {
      await client.query(
        `UPDATE decision_dependency_edges SET state = 'active'
          WHERE project_id = $1 AND dependent_id = $2`,
        [projectId, overlong],
      );
    } catch (error) {
      activeCode = (error as { code?: string }).code ?? 'error';
    }
    assert.equal(activeCode, '23514', 'the migrated row cannot be resurrected outside the bound');
  } finally {
    await cleanup(client, projectId);
    await client.end().catch(() => undefined);
  }
});

test('an over-budget radius converges across bounded astral and quarantined overlong ids', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-length-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  const BUDGET = 4;
  const astral = String.fromCodePoint(0x1d11e).repeat(90);
  const overlong = 'z'.repeat(200);

  try {
    await insertDecisionEvent(worker, projectId, ratified('DEC-LENGTH'));
    await drain(projectId, worker);

    for (let index = 0; index < 10; index += 1) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-LENGTH', 'active')`,
        [projectId, `ev-${String(index).padStart(3, '0')}`],
      );
    }
    await worker.query(
      `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
       VALUES ($1, 'evidence', $2, 'DEC-LENGTH', 'active')`,
      [projectId, astral],
    );
    let activeOverlongCode: string | null = null;
    try {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-LENGTH', 'active')`,
        [projectId, overlong],
      );
    } catch (error) {
      activeOverlongCode = (error as { code?: string }).code ?? 'error';
    }
    assert.equal(
      activeOverlongCode,
      '23514',
      'storage must refuse an out-of-contract id becoming active',
    );

    // Models the byte-preserved result of migration 43's legacy-row quarantine.
    await worker.query(
      `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
       VALUES ($1, 'evidence', $2, 'DEC-LENGTH', 'stale_requires_revalidation')`,
      [projectId, overlong],
    );

    const stored = await observer.query(
      `SELECT dependent_id, length(dependent_id)::int AS code_points, state
         FROM decision_dependency_edges
        WHERE project_id = $1 AND dependent_id IN ($2, $3)
        ORDER BY code_points`,
      [projectId, astral, overlong],
    );
    assert.deepEqual(
      stored.rows.map((row) => ({ codePoints: row.code_points, state: row.state })),
      [
        { codePoints: 90, state: 'active' },
        { codePoints: 200, state: 'stale_requires_revalidation' },
      ],
      'the fixture must contain one currently valid astral edge and one preserved legacy row',
    );

    const supersedingId = await insertDecisionEvent(
      worker, projectId, ratified('DEC-LENGTH2', { supersedesId: 'DEC-LENGTH' }),
    );

    let passes = 0;
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    while (passes < 60) {
      assert.equal(
        last.ok,
        true,
        `a bounded Unicode id or quarantined legacy row must never wedge the lane: ${last.ok ? '' : last.error}`,
      );
      if (!last.ok) return;
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      last = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
      });
      passes += 1;
    }

    const states = await observer.query(
      `SELECT dependent_id, state FROM decision_dependency_edges WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(states.rows.length, 12);
    assert.equal(
      states.rows.every((row) => row.state === 'stale_requires_revalidation'),
      true,
      'all current dependents end non-current and the historical row stays non-current',
    );
    const openRows = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(openRows.rows.length, 0, 'the radius must close rather than pin its frontier');
    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(BigInt(cursor.rows[0]?.id ?? '0') >= BigInt(supersedingId));

    await insertDecisionEvent(worker, projectId, ratified('DEC-LENGTH-AFTER'));
    await drain(projectId, worker);
    const after = await observer.query(
      'SELECT state FROM decision_authority_store WHERE project_id = $1 AND decision_id = $2',
      [projectId, 'DEC-LENGTH-AFTER'],
    );
    assert.equal(after.rows[0]?.state, 'active', 'a later event remains consumable');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * A dependent id the INGEST path accepts must not wedge the RESUMABLE path.
 *
 * `parseRatifiedDecisionPayload` validates a dependent id by length alone
 * (1..160), and `decision_dependency_edges.dependent_id` carries no charset
 * CHECK, so ids like `docs/reports/q3.md`, ids with spaces, and non-ASCII ids
 * are legitimately storable TODAY and plenty of them already describe real
 * artifacts. The exhaustive planner never charset-checks them, so small radii
 * work fine and the mismatch stays invisible.
 *
 * It becomes visible exactly when a radius exceeds the pass budget: the
 * resumable path reads the same durable rows through a stricter validator,
 * refuses, the worker throws, the transaction rolls back — and the committed
 * frontier root survives, so every later run re-reads the same row and throws
 * again. Cursor pinned, every later event unconsumable, no dead letter and no
 * halt escalation, because none of those paths is reached.
 *
 * That is a refusal nothing can recover from, which is fail-STUCK, not
 * fail-closed. This is the same failure shape as the capped visited set, on a
 * different axis: a validator that is stricter than what the system durably
 * admits.
 */
test('an over-budget radius converges over dependent ids the ingest path admits', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-idspace-${randomUUID().slice(0, 8)}`;
  const worker = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([worker.connect(), observer.connect()]);

  const BUDGET = 5;
  // Ordinary identifiers a real project produces, none of which match the
  // decision-id charset. All are within the ingest length bound.
  const awkward = [
    'docs/reports/q3.md',
    'design notes v2',
    'spec#section-4',
    'rapport-trimestriel-café',
    'a/b/c d/e#f',
  ];

  try {
    await insertDecisionEvent(worker, projectId, ratified('DEC-ID'));
    await drain(projectId, worker);

    // Prove the ingest path really does admit these ids rather than assuming
    // it: if a future change tightens ingest, this test must fail loudly here
    // instead of silently testing an impossible state.
    for (const dependentId of awkward) {
      const parsed = parseRatifiedDecisionPayload({
        decisionId: 'DEC-ID',
        rationale: 'ingest admits this id',
        dependents: [{ kind: 'evidence', id: dependentId }],
      });
      assert.equal(
        parsed.ok,
        true,
        `ingest must admit ${JSON.stringify(dependentId)} for this test to be meaningful`,
      );
    }

    // Enough edges to force the radius over the pass budget, so the RESUMABLE
    // path — not the exhaustive planner — is the one that reads them.
    for (let index = 0; index < 12; index += 1) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-ID', 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, `ev-${String(index).padStart(3, '0')}`],
      );
    }
    for (const dependentId of awkward) {
      await worker.query(
        `INSERT INTO decision_dependency_edges (project_id, dependent_kind, dependent_id, decision_id, state)
         VALUES ($1, 'evidence', $2, 'DEC-ID', 'active')
         ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO NOTHING`,
        [projectId, dependentId],
      );
    }
    const total = 12 + awkward.length;

    const supersedingId = await insertDecisionEvent(
      worker, projectId, ratified('DEC-ID2', { supersedesId: 'DEC-ID' }),
    );

    let passes = 0;
    let last = await projectPendingDecisionInvalidations({
      projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    while (passes < 60) {
      assert.equal(
        last.ok,
        true,
        `a durably-storable dependent id must never wedge the lane: ${last.ok ? '' : last.error}`,
      );
      if (!last.ok) return;
      assert.ok(
        last.invalidated <= BUDGET,
        `pass ${passes} wrote ${last.invalidated} edges under a declared budget of ${BUDGET}`,
      );
      if (!last.invalidationPending && last.eventsProcessed === 0 && !last.halted) break;
      last = await projectPendingDecisionInvalidations({
        projectId, client: worker as never, limit: 100, maxInvalidationsPerPass: BUDGET,
      });
      passes += 1;
    }

    // Every dependent is non-current, including the awkward ones — they are
    // ordinary dependents, not corrupt rows to be skipped.
    const stale = await observer.query(
      `SELECT dependent_id FROM decision_dependency_edges
        WHERE project_id = $1 AND state = 'stale_requires_revalidation'`,
      [projectId],
    );
    assert.equal(stale.rows.length, total, 'every reachable dependent must end non-current');
    const staleIds = new Set(stale.rows.map((row) => row.dependent_id));
    for (const dependentId of awkward) {
      assert.ok(staleIds.has(dependentId), `${JSON.stringify(dependentId)} must be invalidated, not skipped`);
    }

    // The radius closed and released its cursor rather than pinning it.
    const openRows = await observer.query(
      'SELECT 1 FROM decision_invalidation_pending WHERE project_id = $1',
      [projectId],
    );
    assert.equal(openRows.rows.length, 0, 'a converged radius must leave no open frontier');
    const cursor = await observer.query(
      'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.ok(
      BigInt(cursor.rows[0]?.id ?? '0') >= BigInt(supersedingId),
      'a converged radius must release the cursor past its event',
    );

    // The lane is not wedged: a later event still processes.
    await insertDecisionEvent(worker, projectId, ratified('DEC-ID-AFTER'));
    await drain(projectId, worker);
    const after = await observer.query(
      'SELECT state FROM decision_authority_store WHERE project_id = $1 AND decision_id = $2',
      [projectId, 'DEC-ID-AFTER'],
    );
    assert.equal(after.rows[0]?.state, 'active', 'a later event must still be consumable');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a legitimate dependent id is not a poison event');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      worker.end().catch(() => undefined),
      observer.end().catch(() => undefined),
    ]);
  }
});

/**
 * The database, not the caller, is the last line of defence on the frontier's
 * shape. A worker bug that tried to persist malformed frontier state must be
 * REFUSED rather than stored and then failed closed only on read.
 *
 * Normalizing the frontier removed the array-element CHECK gymnastics the
 * array shape needed (a comma-joined regex could not witness its own separator
 * being forged), because each identifier is now an ordinary column value with
 * an ordinary CHECK. What remains worth pinning in the database is the state
 * vocabulary, the identifier charset, and the keyset's all-or-nothing rule.
 */
test('the durable frontier refuses malformed node state at the database boundary', { skip }, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-pending-guard-${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(
      `INSERT INTO decision_invalidation_pending (project_id, event_id, decision_id)
       VALUES ($1::text, 1::bigint, 'DEC-A')
       ON CONFLICT (project_id) DO NOTHING`,
      [projectId],
    );

    const insertNode = async (
      decisionId: string,
      state: string,
      cursorKind: string | null,
      cursorId: string | null,
    ): Promise<string | null> => {
      try {
        await client.query(
          `INSERT INTO decision_invalidation_pending_nodes
             (project_id, event_id, decision_id, state, cursor_dependent_kind, cursor_dependent_id)
           VALUES ($1::text, 1::bigint, $2::text, $3::text, $4::text, $5::text)
           ON CONFLICT (project_id, event_id, decision_id) DO UPDATE SET
             state = EXCLUDED.state,
             cursor_dependent_kind = EXCLUDED.cursor_dependent_kind,
             cursor_dependent_id = EXCLUDED.cursor_dependent_id`,
          [projectId, decisionId, state, cursorKind, cursorId],
        );
        return null;
      } catch (error) {
        return (error as { code?: string }).code ?? 'error';
      }
    };

    assert.equal(await insertNode('DEC-B', 'pending', null, null), null, 'a well-formed frontier node is admitted');
    assert.equal(
      await insertNode('DEC-B', 'visited', 'evidence', 'ev-1'),
      null,
      'a node resumed mid-adjacency carries a complete keyset',
    );

    // A HALF-SET keyset is not a position. Admitting one would let a resumed
    // pass restart from a forged boundary and silently skip every edge between
    // the real position and the forged one.
    assert.equal(await insertNode('DEC-C', 'pending', 'evidence', null), '23514', 'a half-set keyset must be refused');
    assert.equal(await insertNode('DEC-C', 'pending', null, 'ev-1'), '23514', 'a half-set keyset must be refused');

    // A state outside the closed vocabulary would read as neither frontier nor
    // visited, so the node would be silently dropped from the traversal.
    assert.equal(await insertNode('DEC-D', 'made_up', null, null), '23514', 'an unknown traversal state is refused');

    // A DECISION id is an identifier Nous mints, so it keeps the strict charset
    // every table storing one pins.
    for (const malformed of ['a b', '', 'a'.repeat(161), 'docs/q3.md']) {
      assert.equal(
        await insertNode(malformed, 'pending', null, null),
        '23514',
        `decision id ${JSON.stringify(malformed)} must be refused by CHECK`,
      );
    }

    // A DEPENDENT id is bound by the INGEST rule instead: length only. These
    // name things that already exist elsewhere, and `dependent_id` carries no
    // charset CHECK, so the keyset must be able to record a position on them.
    // Pinning the decision-id charset here would make a legitimate mid-adjacency
    // stop unstorable and wedge the radius — fail-stuck, not fail-closed.
    for (const ordinary of ['docs/reports/q3.md', 'design notes v2', 'spec#4', 'rapport-café']) {
      assert.equal(
        await insertNode('DEC-KEYSET', 'pending', 'evidence', ordinary),
        null,
        `cursor id ${JSON.stringify(ordinary)} is durably storable and must be admitted`,
      );
    }
    // But its bounds still hold, so the frontier stays bounded metadata.
    for (const malformed of ['', 'a'.repeat(161)]) {
      assert.equal(
        await insertNode('DEC-E', 'pending', 'evidence', malformed),
        '23514',
        `cursor id ${JSON.stringify(malformed)} must be refused by CHECK`,
      );
    }
    // Control characters are ADMITTED, and this is the residual fail-stuck axis
    // this suite closes. Base ingest bounded dependent ids by length alone and
    // `decision_dependency_edges.dependent_id` carries no charset CHECK, so
    // edges holding TAB or newline are already durable. A narrower rule here
    // could not delete those rows, only make the keyset position of the pass
    // that reads them unstorable — wedging the radius rather than closing it.
    for (const control of ['legacy\tid', 'legacy\nid', 'legacy\u000bid', 'legacy\rid', 'legacy\u001fid', 'legacy\u007fid']) {
      assert.equal(
        await insertNode('DEC-KEYSET', 'pending', 'evidence', control),
        null,
        `a legacy control-character cursor id must be storable: ${JSON.stringify(control)}`,
      );
    }

    // NUL is the one exclusion, and STORAGE is the reason rather than policy:
    // PostgreSQL cannot represent NUL in a text value at all, so it is refused
    // one layer earlier than any CHECK, by UTF8 decoding (22021). That is what
    // makes it safe for this lane to join composite keys on NUL — no storable
    // edge can carry the separator, so two distinct edges can never collide
    // into a single key and silently drop a dependent from the radius.
    for (const nul of [
      '\u0000',
      'a\u0000b',
      'legacy\tid\u0000x',
    ]) {
      assert.equal(
        await insertNode('DEC-E', 'pending', 'evidence', nul),
        '22021',
        `a NUL cursor id is unrepresentable in TEXT: ${JSON.stringify(nul)}`,
      );
    }

    // The same holds for the EDGE table the traversal reads, which is what
    // makes the NUL-joined dedupe key injective over every durable edge.
    let edgeNulCode: string | null = null;
    try {
      await client.query(
        `INSERT INTO decision_dependency_edges (project_id, decision_id, dependent_kind, dependent_id)
         VALUES ($1::text, 'DEC-A', 'evidence', $2::text)
         ON CONFLICT DO NOTHING`,
        [projectId, 'a\u0000b'],
      );
    } catch (error) {
      edgeNulCode = (error as { code?: string }).code ?? 'error';
    }
    assert.equal(edgeNulCode, '22021', 'no durable edge can contain the composite-key separator');
    // An edge kind outside the dependency vocabulary cannot name a real keyset
    // position, so it could only resume from nowhere.
    assert.equal(
      await insertNode('DEC-F', 'pending', 'not-a-kind', 'ev-1'),
      '23514',
      'a cursor kind outside the edge vocabulary must be refused',
    );

    // Closing a radius must not leave orphan frontier rows behind for a later
    // event's traversal to pick up as if they were its own.
    await client.query('DELETE FROM decision_invalidation_pending WHERE project_id = $1', [projectId]);
    const orphans = await client.query(
      'SELECT COUNT(*)::int AS n FROM decision_invalidation_pending_nodes WHERE project_id = $1',
      [projectId],
    );
    assert.equal(orphans.rows[0].n, 0, 'deleting the radius root must cascade its frontier nodes away');
  } finally {
    await client.query('DELETE FROM decision_invalidation_pending WHERE project_id = $1', [projectId])
      .catch(() => undefined);
    await client.end().catch(() => undefined);
  }
});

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

test('a sub-threshold halt commits completed work and remains transient before escalation', {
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
    //
    // Task 410 makes this halt bounded: after a bounded age OR attempt count it
    // escalates to a terminal dead letter. This test pins the BEFORE-escalation
    // behaviour — the first halt commits completed work and stays transient
    // (no verdict, no dead letter) — while the escalation itself is proven by
    // the dedicated bounded-escalation tests below. One worker run only, so the
    // attempt counter cannot reach the threshold here.
    await insertDecisionEvent(observer, projectId, ratified('DEC-OK'));
    await insertDecisionEvent(observer, projectId, ratified('DEC-DEP', { supersedesId: 'DEC-ABSENT' }));

    // Observe-then-consume: the first call records the watermark, the second
    // consumes DEC-OK and halts on DEC-DEP with attempts = 1 (< threshold).
    await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    const during = await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    assert.ok(during.ok);
    if (!during.ok) return;
    assert.equal(during.halted, true, 'the first halt reports itself stuck, not idle');
    assert.equal(during.decisionsApplied, 1, 'work completed before the halt must not be discarded');
    assert.equal(during.quarantined, 0, 'a first halt is not a verdict, so nothing is dead-lettered');

    // DEC-OK is durable even though the batch could not finish, and the cursor
    // sits at it — below the halted event, which stays reselectable. The halt
    // is persisted restart-safely on the cursor row.
    const applied = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(applied.rows.map((row) => row.decision_id), ['DEC-OK']);
    const haltRow = await observer.query(
      `SELECT halted_event_id::text AS halted_id, halted_attempts,
              halted_first_seen_at IS NOT NULL AS has_first_seen
         FROM decision_invalidation_cursor WHERE project_id = $1`,
      [projectId],
    );
    assert.ok(haltRow.rows[0].halted_id, 'the stuck event id is recorded on the cursor row');
    assert.equal(Number(haltRow.rows[0].halted_attempts), 1, 'the first halt records attempt 1, below the threshold');
    assert.equal(haltRow.rows[0].has_first_seen, true, 'a DB first-seen timestamp anchors the age clock');

    const final = await observer.query(
      'SELECT decision_id, state FROM decision_authority_store WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(final.rows.map((row) => row.decision_id), ['DEC-OK'], 'no duplicate authority rows');
    assert.equal(final.rows[0].state, 'active');

    const dead = await recallDecisionInvalidationDeadLetters({ projectId, client: worker as never });
    assert.ok(dead.ok);
    assert.deepEqual(dead.deadLetters, [], 'a sub-threshold halt must not be drained into dead letters');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([
      observer.end().catch(() => undefined),
      worker.end().catch(() => undefined),
    ]);
  }
});

test('a genuinely absent predecessor escalates to a bounded terminal dead letter and unblocks the lane', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-halt-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    // All committed, so the watermark settles over the whole range: the halt is
    // purely semantic. DEC-STUCK names a predecessor that will never commit, so
    // no run can converge — exactly the indefinite stall Task 410 bounds. A
    // later valid event must proceed once the stuck event is dead-lettered.
    await insertDecisionEvent(observer, projectId, ratified('DEC-OK'));
    await insertDecisionEvent(observer, projectId, ratified('DEC-STUCK', { supersedesId: 'DEC-GONE' }));
    await insertDecisionEvent(observer, projectId, ratified('DEC-AFTER'));

    // Drive discrete runs so the DB-authoritative attempt counter is exercised.
    // Each drain() loops to quiescence but the halt state persists between them.
    let terminalRun = -1;
    let deadLettered = 0;
    for (let run = 0; run < UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS + 2; run += 1) {
      const outcome = await drain(projectId, worker, 3);
      deadLettered += outcome.quarantined;
      if (outcome.quarantined > 0) { terminalRun = run; break; }
      assert.equal(outcome.halted, true, `run ${run} must stay halted until escalation fires`);

      const cursorRow = await observer.query(
        `SELECT last_event_id::text AS id, halted_event_id::text AS halted_id, halted_attempts,
                halted_first_seen_at IS NOT NULL AS has_first_seen
           FROM decision_invalidation_cursor WHERE project_id = $1`,
        [projectId],
      );
      assert.ok(cursorRow.rows[0], 'the halt must be persisted on the cursor row');
      assert.ok(cursorRow.rows[0].halted_id, 'the stuck event id is recorded restart-safely');
      assert.equal(cursorRow.rows[0].has_first_seen, true, 'a DB first-seen timestamp anchors the age clock');
      assert.ok(Number(cursorRow.rows[0].halted_attempts) >= 1);
    }

    assert.equal(deadLettered, 1, 'exactly the stuck event is escalated');
    assert.ok(terminalRun >= 1, 'escalation is bounded but not immediate');

    // The dead letter carries the bounded terminal reason, no raw text.
    const dead = await observer.query(
      'SELECT event_id::text AS event_id, reason FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.equal(dead.rows.length, 1);
    assert.equal(dead.rows[0].reason, 'unknown_predecessor_halt_expired');

    // The lane advanced past the stuck event and cleared its halt metadata.
    const cleared = await observer.query(
      'SELECT halted_event_id, halted_attempts FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.equal(cleared.rows[0].halted_event_id, null, 'halt metadata clears on terminal advance');
    assert.equal(Number(cleared.rows[0].halted_attempts), 0);

    // DEC-AFTER now applies — the lane is no longer blocked.
    await drain(projectId, worker);
    const authorities = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC',
      [projectId],
    );
    assert.deepEqual(
      authorities.rows.map((row) => row.decision_id),
      ['DEC-AFTER', 'DEC-OK'],
      'work below and above the escalated event both reach authority',
    );

    // Replay is inert: no duplicate dead letters.
    const replay = await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    assert.ok(replay.ok);
    if (!replay.ok) return;
    assert.equal(replay.quarantined, 0, 'replay must not re-escalate');
    const deadAfter = await observer.query(
      'SELECT COUNT(*)::int AS count FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.equal(deadAfter.rows[0].count, 1, 'terminal dead letter must not duplicate');
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('a backlog larger than the batch limit never rewinds the cursor and still escalates', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // The regression: with a backlog below the stuck event larger than one batch,
  // the stuck event becomes the FIRST event of its own batch, so the planner
  // consumes nothing and reports lastEventId '0'. Persisting that verbatim
  // rewinds the cursor to the start of the stream, reprocesses already-applied
  // events, and resets the halt clock on every run — escalation never fires.
  const projectId = `e5-halt-batch-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    const firstId = await insertDecisionEvent(observer, projectId, ratified('DEC-ONE'));
    await insertDecisionEvent(observer, projectId, ratified('DEC-TWO'));
    const stuckId = await insertDecisionEvent(observer, projectId, ratified('DEC-STUCK', { supersedesId: 'DEC-GONE' }));
    await insertDecisionEvent(observer, projectId, ratified('DEC-TAIL'));

    const cursorNow = async (): Promise<string> => {
      const rows = await observer.query(
        'SELECT last_event_id::text AS id FROM decision_invalidation_cursor WHERE project_id = $1',
        [projectId],
      );
      return rows.rows[0]?.id ?? '0';
    };

    // Batch limit 1: consume the two applicable events one run at a time.
    for (let run = 0; run < 3; run += 1) {
      await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 1 });
    }
    const beforeHalt = await cursorNow();
    assert.ok(
      BigInt(beforeHalt) >= BigInt(firstId),
      `cursor ${beforeHalt} must have consumed the applicable backlog`,
    );

    // Every subsequent run selects only the stuck event and halts on it.
    let escalated = false;
    for (let run = 0; run < 8; run += 1) {
      const outcome = await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 1 });
      assert.ok(outcome.ok);
      if (!outcome.ok) return;

      const observedCursor = await cursorNow();
      assert.ok(
        BigInt(observedCursor) >= BigInt(beforeHalt),
        `run ${run} rewound the cursor from ${beforeHalt} to ${observedCursor} — consumed events would be reprocessed and the halt clock reset`,
      );

      if (outcome.quarantined > 0) { escalated = true; break; }
      assert.equal(outcome.halted, true, `run ${run} must stay halted on the stuck event`);
      assert.equal(outcome.decisionsApplied, 0, 'already-applied events must not be reprocessed');
    }

    assert.equal(escalated, true, 'escalation must fire even when the backlog exceeds the batch limit');
    const dead = await observer.query(
      'SELECT event_id::text AS event_id, reason FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(dead.rows.map((row) => row.event_id), [stuckId]);
    assert.deepEqual(dead.rows.map((row) => row.reason), ['unknown_predecessor_halt_expired']);

    // Authority rows are not duplicated by any reprocessing.
    const authorities = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC',
      [projectId],
    );
    assert.deepEqual(authorities.rows.map((row) => row.decision_id), ['DEC-ONE', 'DEC-TWO']);

    // The lane is unblocked: the trailing event applies.
    await drain(projectId, worker);
    const afterTail = await observer.query(
      'SELECT decision_id FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id ASC',
      [projectId],
    );
    assert.deepEqual(
      afterTail.rows.map((row) => row.decision_id),
      ['DEC-ONE', 'DEC-TAIL', 'DEC-TWO'],
      'the event after the escalated one proceeds',
    );
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
  }
});

test('an elapsed DB-clock halt age escalates before the bounded attempt fallback', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const projectId = `e5-halt-age-${randomUUID().slice(0, 8)}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  const worker = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), worker.connect()]);

  try {
    await insertDecisionEvent(observer, projectId, ratified('DEC-STUCK', { supersedesId: 'DEC-GONE' }));

    // Observe then process: the second call records the first halt with attempts
    // = 1. The timestamp comes from the worker SQL now(), never the test clock.
    await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    const firstHalt = await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    assert.ok(firstHalt.ok);
    if (!firstHalt.ok) return;
    assert.equal(firstHalt.halted, true);

    const persisted = await observer.query(
      `SELECT halted_event_id::text AS halted_id, halted_attempts,
              halted_first_seen_at IS NOT NULL AS has_first_seen
         FROM decision_invalidation_cursor WHERE project_id = $1`,
      [projectId],
    );
    assert.equal(persisted.rows[0].halted_id !== null, true);
    assert.equal(Number(persisted.rows[0].halted_attempts), 1);
    assert.equal(persisted.rows[0].has_first_seen, true);

    // Advance only the DATABASE timestamp past the worker's bounded age. This
    // uses PostgreSQL now(), so the test never supplies a caller wall-clock.
    await observer.query(
      `UPDATE decision_invalidation_cursor
       SET halted_first_seen_at = now() - interval '1 day'
       WHERE project_id = $1`,
      [projectId],
    );

    // Attempt 2 is below the fallback (max 3); the elapsed DB age must fire.
    const expired = await projectPendingDecisionInvalidations({ projectId, client: worker as never, limit: 100 });
    assert.ok(expired.ok);
    if (!expired.ok) return;
    assert.equal(expired.halted, false);
    assert.equal(expired.quarantined, 1);
    assert.equal(expired.lastEventId !== '0', true);

    const dead = await observer.query(
      'SELECT reason FROM decision_invalidation_dead_letters WHERE project_id = $1',
      [projectId],
    );
    assert.deepEqual(dead.rows.map((row) => row.reason), ['unknown_predecessor_halt_expired']);
    const cleared = await observer.query(
      'SELECT halted_event_id, halted_first_seen_at, halted_attempts FROM decision_invalidation_cursor WHERE project_id = $1',
      [projectId],
    );
    assert.equal(cleared.rows[0].halted_event_id, null);
    assert.equal(cleared.rows[0].halted_first_seen_at, null);
    assert.equal(Number(cleared.rows[0].halted_attempts), 0);
  } finally {
    await cleanup(observer, projectId);
    await Promise.all([observer.end().catch(() => undefined), worker.end().catch(() => undefined)]);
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
