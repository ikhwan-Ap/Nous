import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEAD_LETTER_RECALL_DEFAULT_LIMIT,
  DEAD_LETTER_RECALL_MAX_LIMIT,
  DECISION_INVALIDATION_SCHEMA_SQL,
  projectPendingDecisionInvalidations,
  recallDecisionInvalidationDeadLetters,
} from '../decision-invalidation-worker.js';
import {
  PROJECT_ID,
  event,
  ledgerClient,
  ratifiedPayload,
} from './decision-invalidation-worker.fixtures.js';
test('the dead-letter table is created by a forward-only migration, not only code-owned SQL', () => {
  // The dead-letter INSERT in writeBatch targets a real table. Schema authority
  // is the migrations directory: the code-owned constant is a bootstrap
  // convenience with no production caller, so a table defined ONLY there would
  // fail at runtime with `relation does not exist`. The forward-only migration
  // is the deployable definition; 2026-08-14 stays immutable.
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

  const creating = migrations.filter((name) =>
    /CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters/
      .test(readFileSync(join(migrationsDir, name), 'utf8')));
  assert.equal(creating.length, 1, 'exactly one forward-only migration must create the dead-letter table');

  const [migration] = creating;
  assert.ok(migration > '2026-08-25', `migration ${migration} must sort after the last applied migration`);

  const sql = readFileSync(join(migrationsDir, migration), 'utf8');
  assert.match(sql, /PRIMARY KEY \(project_id, event_id\)/, 'PK must match the ON CONFLICT target used by writeBatch');
  assert.match(sql, /event_id BIGINT NOT NULL/, 'event_id must be BIGINT to match nous_events.id');

  // The immutable already-applied migration must not have been edited to add it.
  const original = readFileSync(join(migrationsDir, '2026-08-14_decision_invalidation.sql'), 'utf8');
  assert.equal(
    original.includes('decision_invalidation_dead_letters'),
    false,
    'the applied 2026-08-14 migration is immutable and must not define the dead-letter table',
  );

  // The bootstrap constant stays in sync so schema-bootstrap paths agree.
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_dead_letters'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, event_id)'));
});

test('the invalidation_pending frontier is created by one forward-only migration, not only code-owned SQL', () => {
  // Same law as the dead-letter guard: the frontier INSERT targets a real
  // table, and the code-owned constant is a bootstrap convenience with no
  // production caller. A table defined only there fails at runtime with
  // `relation does not exist` on the first bounded radius.
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

  const creating = migrations.filter((name) =>
    /CREATE TABLE IF NOT EXISTS decision_invalidation_pending/
      .test(readFileSync(join(migrationsDir, name), 'utf8')));
  assert.equal(creating.length, 1, 'exactly one forward-only migration must create the pending table');

  const [migration] = creating;
  assert.ok(migration > '2026-09-11', `migration ${migration} must sort after the last applied migration`);

  const sql = readFileSync(join(migrationsDir, migration), 'utf8');
  assert.match(sql, /project_id TEXT PRIMARY KEY/, 'one open radius per project must be a database invariant');
  assert.match(sql, /event_id BIGINT NOT NULL/, 'event_id must be BIGINT to match nous_events.id');

  // The frontier is NORMALIZED child rows, not bounded id arrays. Arrays would
  // cap the cumulative visited set at a per-pass quantity, which silently caps
  // the total reachable RADIUS — and a project whose graph is legitimately
  // wider than that cap could then never finish invalidating, pinning its
  // cursor forever with no dead letter. Assert the array shape is ABSENT from
  // the EXECUTED sql so the regression cannot return quietly; the prose above
  // it is free to explain why the arrays were rejected.
  const executable = sql.replace(/^--.*$/gm, '');
  assert.doesNotMatch(executable, /pending_decision_ids/, 'the frontier must not be a bounded id array');
  assert.doesNotMatch(executable, /visited_decision_ids/, 'the visited set must not be a bounded id array');

  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS decision_invalidation_pending_nodes/,
    '§6 requires a durable visited identity set, one row per decision',
  );
  assert.match(
    sql,
    /PRIMARY KEY \(project_id, event_id, decision_id\)/,
    'the node key must be the (project, event, decision) identity §6 names',
  );
  assert.match(
    sql,
    /state TEXT NOT NULL DEFAULT 'pending' CHECK \(state IN \('pending', 'visited'\)\)/,
    'pending vs visited must be a database invariant, not a caller convention',
  );
  // The per-node edge keyset that makes the pass budget real.
  assert.match(sql, /cursor_dependent_kind TEXT/);
  assert.match(sql, /cursor_dependent_id TEXT/);
  assert.match(
    sql,
    /CHECK \(\(cursor_dependent_kind IS NULL\) = \(cursor_dependent_id IS NULL\)\)/,
    'a half-set keyset is not a resumable position and must be refused',
  );
  assert.match(
    sql,
    /CHECK \(state <> 'active' OR length\(dependent_id\) BETWEEN 1 AND 160\)/,
    'every active edge must fit the same keyset bound as its persisted cursor',
  );
  assert.match(
    sql,
    /SET state = 'stale_requires_revalidation'[\s\S]*state = 'active'[\s\S]*length\(dependent_id\) NOT BETWEEN 1 AND 160/,
    'legacy out-of-bound edges must become non-current before the active-edge CHECK is added',
  );
  // Closing a radius must not leave orphan frontier rows a later event picks up.
  assert.match(sql, /ON DELETE CASCADE/, 'frontier nodes must not outlive their radius');

  // NO RAW SINK. The frontier is bounded metadata; a body column here would be
  // a durable escape hatch for exactly the data governance forbids.
  assert.doesNotMatch(
    sql.replace(/^--.*$/gm, ''),
    /\b(payload|prompt|transcript|rationale|stdout|stderr|body|content|secret|token)\b/i,
    'the frontier must carry no raw sink column',
  );

  // Already-applied migrations are immutable and must not have grown this table.
  for (const applied of [
    '2026-08-14_decision_invalidation.sql',
    '2026-08-26_decision_invalidation_dead_letters.sql',
    '2026-08-31_decision_invalidation_halt_escalation.sql',
  ]) {
    assert.equal(
      readFileSync(join(migrationsDir, applied), 'utf8').includes('decision_invalidation_pending'),
      false,
      `the applied migration ${applied} is immutable and must not define the pending table`,
    );
  }

  // The bootstrap constant stays in sync so schema-bootstrap paths agree.
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_pending'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_pending_nodes'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, event_id, decision_id)'));
});

test('halt escalation cursor metadata is created by one forward-only migration after 2026-08-30', () => {
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();
  const matching = migrations.filter((name) => {
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    return /ADD COLUMN IF NOT EXISTS halted_event_id BIGINT/.test(sql)
      && /ADD COLUMN IF NOT EXISTS halted_first_seen_at TIMESTAMPTZ/.test(sql)
      && /ADD COLUMN IF NOT EXISTS halted_attempts INTEGER NOT NULL DEFAULT 0/.test(sql);
  });

  assert.deepEqual(matching, ['2026-08-31_decision_invalidation_halt_escalation.sql']);
  const sql = readFileSync(join(migrationsDir, matching[0]), 'utf8');
  assert.match(sql, /ALTER TABLE decision_invalidation_cursor/);
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_event_id BIGINT'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_first_seen_at TIMESTAMPTZ'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_attempts INTEGER NOT NULL DEFAULT 0'));
});

test('recallDecisionInvalidationDeadLetters returns quarantined events with bounded stable codes', async () => {
  // Seed the dead-letter table via the worker, then recall.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', { alsoBad: true }),
  ];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const result = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.deadLetters.length, 2);
  assert.deepEqual(result.deadLetters.map((d) => d.eventId), ['2', '3']);
  assert.ok(result.deadLetters.every((d) => /^invalid_decision_id$/.test(d.reason)));
  assert.equal(result.truncated, false, 'a small result set is not truncated');
  // Raw payload must not leak.
  assert.equal(JSON.stringify(result.deadLetters).includes('notDecision'), false);
  assert.equal(JSON.stringify(result.deadLetters).includes('alsoBad'), false);
});

test('recallDecisionInvalidationDeadLetters fails closed on missing project id', async () => {
  const result = await recallDecisionInvalidationDeadLetters({ projectId: '' });
  assert.deepEqual(result, { ok: false, error: 'missing_project_id' });
});

test('recallDecisionInvalidationDeadLetters caps an unbounded quarantine storm by default', async () => {
  // A poison storm can quarantine an unbounded number of events. The exported
  // read must never stream a whole project's dead-letter history into memory.
  const events = Array.from({ length: DEAD_LETTER_RECALL_MAX_LIMIT + 25 }, (_, index) =>
    event(String(index + 1), { notDecision: true }));
  const client = ledgerClient({ events });
  // Batch limit is capped at 500 per run, so drain in successive runs.
  for (let run = 0; run < 5; run += 1) {
    await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 500 });
  }
  assert.equal(
    (client.deadLetters.get(PROJECT_ID) ?? []).length,
    events.length,
    'every poison event must be quarantined (retention is a parent-E5 ceiling, not this read)',
  );

  const capped = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.equal(capped.ok, true);
  if (!capped.ok) return;
  assert.equal(
    capped.deadLetters.length,
    DEAD_LETTER_RECALL_DEFAULT_LIMIT,
    'the default read must be hard-capped, not unbounded',
  );
  assert.equal(capped.truncated, true, 'truncation must be reported, never silent');
  // Deterministic ordering: the cap always returns the same lowest event ids.
  assert.deepEqual(
    capped.deadLetters.map((d) => d.eventId),
    Array.from({ length: DEAD_LETTER_RECALL_DEFAULT_LIMIT }, (_, index) => String(index + 1)),
    'ordering must be deterministic (event_id ascending) so the cap is stable across calls',
  );

  const again = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.ok(again.ok);
  assert.deepEqual(
    again.deadLetters.map((d) => d.eventId),
    capped.deadLetters.map((d) => d.eventId),
    'repeated capped reads must return identical rows',
  );
});

test('recallDecisionInvalidationDeadLetters validates the requested limit and fails closed', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const explicit = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 1,
  });
  assert.ok(explicit.ok);
  assert.deepEqual(explicit.deadLetters.map((d) => d.eventId), ['1']);
  assert.equal(explicit.truncated, true, 'an explicit cap that hides rows must report truncation');

  for (const limit of [0, -1, 1.5, Number.NaN, DEAD_LETTER_RECALL_MAX_LIMIT + 1]) {
    const rejected = await recallDecisionInvalidationDeadLetters({
      projectId: PROJECT_ID, client: client as any, limit,
    });
    assert.deepEqual(
      rejected,
      { ok: false, error: 'invalid_limit' },
      `limit ${String(limit)} must be rejected, not silently clamped`,
    );
  }
});

test('recallDecisionInvalidationDeadLetters resumes from a keyset cursor without gaps or duplicates', async () => {
  // Quarantine 5 poison events. Paging with limit 2 must walk the whole set in
  // ascending event_id order, using the previous page's nextCursor as afterId.
  const events = Array.from({ length: 5 }, (_, index) => event(String(index + 1), { notDecision: true }));
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const page1 = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any, limit: 2 });
  assert.ok(page1.ok);
  if (!page1.ok) return;
  assert.deepEqual(page1.deadLetters.map((d) => d.eventId), ['1', '2']);
  assert.equal(page1.truncated, true, 'more rows remain, so the page is truncated');
  assert.equal(page1.nextCursor, '2', 'nextCursor is the last returned event id when truncated');

  const page2 = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 2, afterId: page1.nextCursor,
  });
  assert.ok(page2.ok);
  if (!page2.ok) return;
  assert.deepEqual(page2.deadLetters.map((d) => d.eventId), ['3', '4'], 'the cursor excludes the last row of page 1');
  assert.equal(page2.truncated, true);
  assert.equal(page2.nextCursor, '4');

  const page3 = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 2, afterId: page2.nextCursor,
  });
  assert.ok(page3.ok);
  if (!page3.ok) return;
  assert.deepEqual(page3.deadLetters.map((d) => d.eventId), ['5'], 'the final short page holds the remainder');
  assert.equal(page3.truncated, false, 'the last page is not truncated');
  assert.equal(page3.nextCursor, null, 'no nextCursor once the set is exhausted');
});

test('recallDecisionInvalidationDeadLetters omits nextCursor unless the page is truncated', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const full = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.ok(full.ok);
  if (!full.ok) return;
  assert.equal(full.truncated, false);
  assert.equal(full.nextCursor, null, 'a complete page must not hand back a cursor that would re-read nothing');
});

test('recallDecisionInvalidationDeadLetters rejects a malformed keyset cursor and never leaks payload', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  for (const afterId of ['', 'abc', '1.5', '-1', '0x1', ' 1', '1 ']) {
    const rejected = await recallDecisionInvalidationDeadLetters({
      projectId: PROJECT_ID, client: client as any, afterId,
    });
    assert.deepEqual(
      rejected,
      { ok: false, error: 'invalid_cursor' },
      `afterId ${JSON.stringify(afterId)} must be rejected as an unstable cursor`,
    );
  }
});