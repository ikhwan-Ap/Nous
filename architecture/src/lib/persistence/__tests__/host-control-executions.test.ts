import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanonicalExecutionResolver } from '../host-control-executions.js';

type Captured = { sql: string; params: unknown[] };

function client(rows: Array<Record<string, unknown>>, captured: Captured[] = []) {
  return {
    async query(sql: string, params: unknown[] = []) {
      captured.push({ sql, params });
      return { rows };
    },
  };
}

const storedRow = {
  project_id: 'nous',
  plan_id: 'plan-1',
  run_id: 'run-1',
  task_id: 'task-1',
  execution_id: 'execution-1',
  parent_execution_id: null,
  state: 'dispatched',
  capsule_id: 'capsule-task-1',
  capsule_digest: 'a'.repeat(64),
  capsule_generation: 1,
  dependency_digest: 'b'.repeat(64),
  // The submission binding's generation, NOT the capsule's: the join pins it to
  // the active submission, and the compiled-context cache keys on it.
  generation: 1,
};

/**
 * Slug-shaped project identity is the CORRECT identity for this seam.
 *
 * A recurring review instinct is that `project_id` "should" be the
 * `projects.id` UUID. It must not be, and this test exists to stop that
 * refactor from being applied without changing the schema first:
 *
 *   * `2026-08-29_orchestration_execution_identity.sql` declares
 *     `orchestration_executions.project_id TEXT NOT NULL`, and
 *     `2026-08-15_orchestration_submissions.sql` declares the parent
 *     `orchestration_submissions.project_id TEXT NOT NULL`. Neither carries a
 *     `REFERENCES projects(id)` foreign key.
 *   * `registerActiveSubmission` writes `record.projectId` verbatim into that
 *     TEXT column — no UUID lookup happens on the write path.
 *   * the guarded PostgreSQL acceptance suite registers and resolves ids
 *     shaped like `acc-<label>-project-<suffix>`, which are not UUIDs.
 *
 * So the resolver must compare like for like against what the ledger actually
 * stores. Switching it to a `projects.id` UUID would make every currently
 * admitted execution unresolvable while the schema stays TEXT. If a UUID key
 * is ever wanted, the migration and the dispatch writer change FIRST and this
 * test changes with them.
 */
test('resolves slug-shaped project identity, matching the TEXT ledger column', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });

  // A non-UUID, slug-shaped project id resolves — this is the normal case.
  const resolved = await resolve('nous', 'execution-1');
  assert.equal(resolved.found, true);
  assert.equal(resolved.found === true ? resolved.execution.projectId : '', 'nous');
  // The value bound into SQL is the slug itself, not a UUID translated from it.
  assert.deepEqual(captured[0].params, ['execution-1', 'nous']);
  assert.doesNotMatch(captured[0].sql, /FROM projects|JOIN projects/i,
    'the resolver must not translate a slug through the projects table');
});

test('resolves an acceptance-shaped non-default project id without UUID translation', async () => {
  // Mirrors the guarded PG acceptance fixture shape exactly.
  const acceptanceProjectId = 'acc-registered-project-9f2c1d77';
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, project_id: acceptanceProjectId }], captured),
  });

  const resolved = await resolve(acceptanceProjectId, 'execution-1');
  assert.equal(resolved.found, true);
  assert.equal(
    resolved.found === true ? resolved.execution.projectId : '',
    acceptanceProjectId,
    'a registered non-default project resolves under its own stored id',
  );
  assert.deepEqual(captured[0].params, ['execution-1', acceptanceProjectId]);
});

test('resolves a dispatched execution of the active submission as admitted canonical work', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });

  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: true,
    execution: {
      projectId: 'nous',
      sessionId: 'session-server-owned',
      executionId: 'execution-1',
      taskId: 'task-1',
      taskContextIdentity: {
        planId: 'plan-1',
        runId: 'run-1',
        capsuleId: 'capsule-task-1',
        capsuleDigest: 'a'.repeat(64),
        capsuleGeneration: 1,
        dependencyDigest: 'b'.repeat(64),
        bindingGeneration: 1,
      },
      state: 'admitted',
    },
  });

  // Only the active submission's identity rows may be controlled: a superseded
  // generation must not be reachable through the host-control seam.
  assert.equal(captured.length, 1);
  assert.match(captured[0].sql, /FROM orchestration_executions/);
  assert.match(captured[0].sql, /JOIN orchestration_submissions/);
  assert.match(captured[0].sql, /status = 'active'/);
  assert.match(captured[0].sql, /s\.generation = e\.generation/);

  // RESOLVE_SQL must never select or filter prohibited native details
  // (pid/native/host_url/command/cwd).
  assert.doesNotMatch(
    captured[0].sql,
    /\b(pid|native|host_url|command|cwd)\b/i,
    'the resolver SQL must not select or filter prohibited native host details',
  );
});

/**
 * The compiled-context cache keys on a `bindingGeneration` that had no live
 * producer anywhere in the tree, so `deriveTaskCacheKeyInputs` could never key a
 * real compile. The value was never missing from the database — it is
 * `orchestration_executions.generation`, which RESOLVE_SQL already JOINs on to
 * pin the ACTIVE submission and then discarded.
 *
 * Surfacing it here rather than inventing it upstream is what keeps the key
 * honest: the generation this seam returns is, by the join, the same generation
 * whose submission is currently active. A defaulted or caller-supplied binding
 * would silently merge pre- and post-rebinding compiles under one key.
 */
test('surfaces the active submission generation as the binding generation', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, generation: 7 }], captured),
  });

  const resolved = await resolve('nous', 'execution-1');
  assert.equal(resolved.found, true);
  assert.equal(
    resolved.found && resolved.execution.taskContextIdentity?.bindingGeneration,
    7,
    'the generation the join already pinned must reach the caller',
  );
  // Read from the row, never recomputed or defaulted here.
  assert.match(captured[0].sql, /e\.generation/, 'the column must actually be selected');
});

test('a row whose generation is missing or malformed is corrupt, not defaulted', async () => {
  // A zero or absent generation would key every compile identically. The
  // durable column is NOT NULL and submissions start at 1, so anything else is
  // a corrupt row — refusing beats serving a cache key that means nothing.
  for (const generation of [undefined, null, 0, -1, 1.5, '7', Number.MAX_SAFE_INTEGER]) {
    const resolve = createCanonicalExecutionResolver({
      sessionId: 'session-server-owned',
      client: client([{ ...storedRow, generation }]),
    });
    assert.deepEqual(
      await resolve('nous', 'execution-1'),
      { found: false, reason: 'unknown_execution' },
      `generation=${String(generation)} must not be admitted`,
    );
  }
});

test('binds project_id in SQL WHERE so another project cannot collide on execution_id', async () => {
  // The composite PK is (project_id, plan_id, run_id, generation, execution_id).
  // execution_id is only project-scoped, so the resolver must bind project_id
  // in SQL rather than joining then filtering in TypeScript; otherwise a
  // same-named execution from another project could be returned under LIMIT 1.
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow }], captured),
  });
  await resolve('nous', 'execution-1');

  // The requested project is bound into the query so a row in that project
  // always wins LIMIT 1. It must NOT be a bare WHERE filter: that would hide a
  // genuinely foreign execution and degrade cross_project to unknown_execution,
  // which the guarded PostgreSQL acceptance proves against live rows.
  assert.match(
    captured[0].sql,
    /ORDER BY\s*\(\s*e\.project_id\s*=\s*\$2\s*\)\s*DESC/i,
    'the requested project must decide which row wins a same-id collision',
  );
  assert.doesNotMatch(
    captured[0].sql,
    /WHERE[\s\S]*\bAND\s+e\.project_id\s*=\s*\$2/i,
    'a bare project filter would erase the cross_project signal',
  );
  assert.deepEqual(
    captured[0].params,
    ['execution-1', 'nous'],
    'SQL params must carry execution_id then project_id',
  );
});

test('reports cross_project when the execution belongs to a different project', async () => {
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, project_id: 'other-project' }]),
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'cross_project',
  });
});

test('reports unknown_execution for unregistered, superseded, or malformed identity rows', async () => {
  const unknown = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([]),
  });
  assert.deepEqual(await unknown('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });

  // A row that fails the persistence identity validator is corrupt, not admitted.
  const corrupt = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, state: 'finished' }]),
  });
  assert.deepEqual(await corrupt('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });

  const selfParented = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, parent_execution_id: 'execution-1' }]),
  });
  assert.deepEqual(await selfParented('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });

  for (const malformed of [
    { capsule_id: null },
    { capsule_digest: null },
    { capsule_digest: 'A'.repeat(64) },
    { capsule_generation: null },
    { capsule_generation: 0 },
    { capsule_generation: '1' },
    { dependency_digest: null },
    { dependency_digest: 'not-a-digest' },
  ]) {
    const resolver = createCanonicalExecutionResolver({
      sessionId: 'session-server-owned',
      client: client([{ ...storedRow, ...malformed }]),
    });
    assert.deepEqual(await resolver('nous', 'execution-1'), {
      found: false,
      reason: 'unknown_execution',
    });
  }
});

test('fails closed without leaking database errors to the control seam', async () => {
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: {
      async query() {
        throw new Error('connection terminated unexpectedly at 10.0.0.4:5432');
      },
    },
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
});

test('rejects invalid canonical identity before touching the database', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });
  assert.deepEqual(await resolve('nous', 'not a valid id'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.deepEqual(await resolve('', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.equal(captured.length, 0);
});

test('refuses to resolve when the server has no bound session scope', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: '',
    client: client([storedRow], captured),
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.equal(captured.length, 0);
});
