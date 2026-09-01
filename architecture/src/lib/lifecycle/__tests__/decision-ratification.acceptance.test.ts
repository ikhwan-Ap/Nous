/**
 * Task 558 acceptance: a PM ratification becomes live decision authority.
 *
 * WHAT THIS PROVES THAT THE UNIT SUITES CANNOT. The builder's suite proves the
 * envelope is well-formed and the CLI's suite proves the argv path, but both
 * inject their append. Neither can show that the event, once actually stored,
 * is one the consuming worker selects, parses, and turns into an authority row
 * — and that end-to-end gap is precisely where this lane was broken: three
 * consumers, no producer, and a `decision_authority_store` that stayed empty
 * for every real project.
 *
 * So this walks the whole path on live PostgreSQL:
 *
 *   CLI argv → buildDecisionRatificationEvent → appendNousEvent → nous_events
 *            → projectPendingDecisionInvalidations → decision_authority_store
 *
 * The worker consumes behind a SETTLED xid8 watermark (see `ledger-watermark.ts`
 * and task 556), which is observe-then-consume: the first pass observes a
 * watermark and consumes nothing, the second consumes up to it. So every case
 * here drains in a bounded loop rather than calling the worker once — a single
 * call asserting zero rows would "pass" against a lane that never works.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { runDecisionRatifyCli } from '../../../cli/decision-ratify.js';
import { projectPendingDecisionInvalidations } from '../decision-invalidation-worker.js';

// Only ever the acceptance URL, with no fallback to NOUS_DATABASE_URL. This
// suite WRITES — ratifications, authority rows, dependency edges — and then
// deletes what it wrote. A fallback would point that at whatever database the
// developer environment happens to name.
const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

async function withClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Drain the observe-then-consume worker until it stops making progress. */
async function drain(projectId: string, passes = 4): Promise<void> {
  for (let pass = 0; pass < passes; pass += 1) {
    const result = await projectPendingDecisionInvalidations({ projectId, databaseUrl });
    if (!result.ok) throw new Error(`worker_failed:${result.error}`);
    if (result.eventsProcessed === 0 && result.halted === false) return;
  }
}

async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM decision_dependency_edges WHERE project_id = $1',
    'DELETE FROM decision_authority_store WHERE project_id = $1',
    'DELETE FROM decision_invalidation_cursor WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) await client.query(sql, [projectId]).catch(() => undefined);
}

test('a ratification typed at the CLI becomes an active authority row', { skip }, async () => {
  const projectId = `t558-${randomUUID().slice(0, 8)}`;
  await withClient(async (client) => {
    try {
      // The state this lane was stuck in: an empty store for a real project.
      const before = await client.query(
        'SELECT count(*)::int AS n FROM decision_authority_store WHERE project_id = $1',
        [projectId],
      );
      assert.equal(before.rows[0].n, 0);

      const ratified = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          '--decision=D-DEC-001',
          '--rationale=Tenant-owned PaymentMethod and gateway entitlement.',
        ],
        { databaseUrl },
      );
      assert.equal(ratified.exitCode, 0, ratified.stderr);
      assert.equal(JSON.parse(ratified.stdout).status, 'DECISION_RATIFIED');

      // The event must actually be in the ledger with the two properties the
      // worker selects on. A mismatch here stores an event nothing ever reads.
      const stored = await client.query(
        `SELECT event_type, event_class, source, trust_level
           FROM nous_events WHERE project_id = $1`,
        [projectId],
      );
      assert.equal(stored.rows.length, 1);
      assert.equal(stored.rows[0].event_type, 'lifecycle:decision:ratified');
      assert.equal(stored.rows[0].event_class, 'DECISION_EVENT');
      assert.equal(stored.rows[0].source, 'pm-controller');
      assert.equal(stored.rows[0].trust_level, 'canonical');

      await drain(projectId);

      const authority = await client.query(
        `SELECT decision_id, state, rationale, supersedes_decision_id
           FROM decision_authority_store WHERE project_id = $1`,
        [projectId],
      );
      assert.equal(authority.rows.length, 1, 'the ratification must produce exactly one authority');
      assert.equal(authority.rows[0].decision_id, 'D-DEC-001');
      assert.equal(authority.rows[0].state, 'active');
      assert.equal(
        authority.rows[0].rationale,
        'Tenant-owned PaymentMethod and gateway entitlement.',
        'the rationale must survive the round trip, or the authority is unauditable',
      );
      assert.equal(authority.rows[0].supersedes_decision_id, null);
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('supersession transfers authority and marks the predecessor', { skip }, async () => {
  const projectId = `t558-sup-${randomUUID().slice(0, 8)}`;
  await withClient(async (client) => {
    try {
      const first = await runDecisionRatifyCli(
        [`--project=${projectId}`, '--decision=D-DEC-001', '--rationale=First choice'],
        { databaseUrl },
      );
      assert.equal(first.exitCode, 0, first.stderr);
      await drain(projectId);

      const second = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          '--decision=D-DEC-002',
          '--rationale=Replaces the first',
          '--supersedes=D-DEC-001',
        ],
        { databaseUrl },
      );
      assert.equal(second.exitCode, 0, second.stderr);
      await drain(projectId);

      const rows = await client.query(
        `SELECT decision_id, state, superseded_by_decision_id, supersedes_decision_id
           FROM decision_authority_store WHERE project_id = $1 ORDER BY decision_id`,
        [projectId],
      );
      assert.equal(rows.rows.length, 2);

      // The predecessor is preserved, not deleted: recall must be able to serve
      // an auditable chain rather than only the current answer.
      assert.equal(rows.rows[0].decision_id, 'D-DEC-001');
      assert.equal(rows.rows[0].state, 'superseded');
      assert.equal(rows.rows[0].superseded_by_decision_id, 'D-DEC-002');

      assert.equal(rows.rows[1].decision_id, 'D-DEC-002');
      assert.equal(rows.rows[1].state, 'active');
      assert.equal(rows.rows[1].supersedes_decision_id, 'D-DEC-001');
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('declared dependents become traversable dependency edges', { skip }, async () => {
  const projectId = `t558-dep-${randomUUID().slice(0, 8)}`;
  await withClient(async (client) => {
    try {
      const ratified = await runDecisionRatifyCli(
        [
          `--project=${projectId}`,
          '--decision=D-DEC-010',
          '--rationale=Governs the plan and one knowledge record',
          '--dependents=plan:PLAN-7,knowledge:K-42',
        ],
        { databaseUrl },
      );
      assert.equal(ratified.exitCode, 0, ratified.stderr);
      await drain(projectId);

      // Edges are what make invalidation possible at all: without them a
      // superseded decision has no blast radius and dependents stay readable
      // as current forever.
      const edges = await client.query(
        `SELECT dependent_kind, dependent_id, state
           FROM decision_dependency_edges WHERE project_id = $1 AND decision_id = $2
          ORDER BY dependent_id`,
        [projectId, 'D-DEC-010'],
      );
      assert.equal(edges.rows.length, 2);
      assert.deepEqual(
        edges.rows.map((row) => [row.dependent_kind, row.dependent_id, row.state]),
        [['knowledge', 'K-42', 'active'], ['plan', 'PLAN-7', 'active']],
      );
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('re-running an identical ratification writes no second authority', { skip }, async () => {
  const projectId = `t558-idem-${randomUUID().slice(0, 8)}`;
  await withClient(async (client) => {
    try {
      const argv = [
        `--project=${projectId}`,
        '--decision=D-DEC-001',
        '--rationale=Exactly the same reason',
      ];
      const first = await runDecisionRatifyCli(argv, { databaseUrl });
      assert.equal(first.exitCode, 0, first.stderr);
      assert.equal(JSON.parse(first.stdout).status, 'DECISION_RATIFIED');

      // An operator re-running the command must not silently create a second
      // authority, and must be told which of the two happened.
      const second = await runDecisionRatifyCli(argv, { databaseUrl });
      assert.equal(second.exitCode, 0, second.stderr);
      assert.equal(JSON.parse(second.stdout).status, 'DECISION_RATIFICATION_DEDUPED');
      assert.equal(JSON.parse(second.stdout).eventId, JSON.parse(first.stdout).eventId);

      const events = await client.query(
        'SELECT count(*)::int AS n FROM nous_events WHERE project_id = $1',
        [projectId],
      );
      assert.equal(events.rows[0].n, 1, 'the ledger must hold one event, not two');

      await drain(projectId);
      const authority = await client.query(
        'SELECT count(*)::int AS n FROM decision_authority_store WHERE project_id = $1',
        [projectId],
      );
      assert.equal(authority.rows[0].n, 1);
    } finally {
      await cleanup(client, projectId);
    }
  });
});

test('a corrected rationale is a new ratification, not a swallowed duplicate', { skip }, async () => {
  const projectId = `t558-corr-${randomUUID().slice(0, 8)}`;
  await withClient(async (client) => {
    try {
      const base = [`--project=${projectId}`, '--decision=D-DEC-001'];
      const first = await runDecisionRatifyCli([...base, '--rationale=Original wording'], { databaseUrl });
      assert.equal(first.exitCode, 0, first.stderr);

      // Identity includes the rationale precisely so this is not a no-op. If it
      // deduped, a PM correcting the stated reason would believe it landed when
      // the ledger still held the old text.
      const corrected = await runDecisionRatifyCli([...base, '--rationale=Corrected wording'], { databaseUrl });
      assert.equal(corrected.exitCode, 0, corrected.stderr);
      assert.equal(JSON.parse(corrected.stdout).status, 'DECISION_RATIFIED');

      const events = await client.query(
        'SELECT count(*)::int AS n FROM nous_events WHERE project_id = $1',
        [projectId],
      );
      assert.equal(events.rows[0].n, 2, 'a different rationale must be a distinct event');
    } finally {
      await cleanup(client, projectId);
    }
  });
});
