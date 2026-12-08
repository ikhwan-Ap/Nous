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

import {
  cleanup,
  drain,
  insertDecisionEvent,
  ratified,
} from './decision-invalidation-visibility.acceptance.fixtures.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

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
