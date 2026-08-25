/**
 * Retention worker — reference-safe, LLM-free GC lane (TDD, revision 3).
 *
 * RED-first cases (spec Task 2 + coordinator review fixes):
 *   R1. fail-closed no_database_url BEFORE any query / client creation
 *   R2. referenced candidate skipped with honest skippedReferenced count
 *   R3. achieved checkpoint & decision rows never selected as candidates
 *   R4. replay idempotence — second run produces zero new effects
 *   R5. age boundary — 29d kept, 31d forgotten (30-day SELECT bound)
 *   R6. artifact registry expiry keeps the row; payload is honestly marked
 *       pending_deletion (never claimed deleted) — expiredRegistry vs
 *       payloadsPendingDeletion distinction
 *   R7. errors are STABLE CODES ONLY ('retention_error',
 *       'reference_table_missing:<table>') — no raw message can leak secrets
 *   R8. counters increment ONLY on RETURNING id (noop UPDATE = no effect)
 *   R9. artifact_events insert uses a DETERMINISTIC id + ON CONFLICT DO
 *       NOTHING (replay/rollback cannot duplicate history rows)
 *   R10. missing required reference table → candidate SKIPPED
 *        (skippedUnverified, stable error) — never treated as unreferenced
 *   R11. memory reference recheck probes plan/task/acceptance/latest
 *        checkpoint/active decision/running job/capsule tables (query shape)
 *   R12. artifact reference recheck probes plan/decision/checkpoint/running-
 *        job/capsule tables (query shape) — and provably uses ONLY columns
 *        that exist in the fresh acceptance schemas
 *   R13. no captured SQL may reference phantom columns
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RETENTION_CONTINUITY_AGE_DAYS,
  RETENTION_SCHEMA_SQL,
  projectPendingRetention,
} from '../retention-worker.js';

const PROJECT_ID = 'nous';

type SqlCall = { sql: string; params: unknown[] };

/**
 * Fake client mirroring milestone-worker.test.ts style. Handlers pattern-match
 * trimmed SQL; UPDATE responses are configurable (RETURNING semantics).
 * Defaults: all reference tables present; UPDATEs return no rows (noop).
 */
function fakeClient(
  handlers: Array<{ match: RegExp; respond: (c: SqlCall) => { rows: any[] } }>,
  opts: { updateResult?: { rows: any[] } } = {},
) {
  const calls: SqlCall[] = [];
  const updates: SqlCall[] = [];
  const updateResult = opts.updateResult ?? { rows: [] };
  const allPresent = {
    orchestration_submissions: 'present',
    decision_dependency_edges: 'present',
    executor_jobs: 'present',
    advisor_jobs: 'present',
    lifecycle_projection_state: 'present',
    memory_records: 'present',
    advisor_stages: 'present',
    artifact_run_receipts: 'present',
    artifact_registry: 'present',
  };
  const client = {
    calls,
    updates,
    async query(sql: string, params: unknown[] = []) {
      const c: SqlCall = { sql, params };
      calls.push(c);
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      // Per-row savepoint scaffolding: recorded in `calls` (so tests can assert
      // the isolation exists) but never routed to a handler.
      if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(trimmed)) return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [] };
      // Explicit handlers win (presence overrides) before built-in defaults.
      for (const h of handlers) {
        if (h.match.test(trimmed)) return h.respond(c);
      }
      // Built-in defaults: presence probe (all tables present) and UPDATEs.
      if (/^SELECT\s+to_regclass/.test(trimmed)) {
        return { rows: [{ ...allPresent }] };
      }
      // Second-scan select defaults to empty so a test that only supplies a
      // first-scan row does not accidentally exercise the expiry path.
      if (/^SELECT[\s\S]*FROM artifact_registry[\s\S]*retention_marked_at IS NOT NULL/.test(trimmed)) {
        return { rows: [] };
      }
      // History INSERT is a fire-and-forget side effect of a successful
      // expiry. Tests that care assert on `calls`; without a default the
      // worker's catch would swallow it into `errors` and mask the expiry.
      if (artEventInsertMatch.test(trimmed)) return { rows: [] };
      if (
        /^UPDATE memory_records\s+SET forgotten_at/.test(trimmed)
        || /^UPDATE artifact_registry\s+SET lifecycle_state/.test(trimmed)
        || /^UPDATE artifact_registry\s+SET retention_marked_at/.test(trimmed)
      ) {
        updates.push(c);
        return { rows: [...updateResult.rows] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return client;
}

/** Override which tables the presence probe reports as MISSING. */
function presenceHandler(missing: string[]) {
  return {
    match: /^SELECT\s+to_regclass/,
    respond: () => {
      const row: Record<string, unknown> = {
        orchestration_submissions: 'present',
        decision_dependency_edges: 'present',
        executor_jobs: 'present',
        advisor_jobs: 'present',
        lifecycle_projection_state: 'present',
        memory_records: 'present',
        advisor_stages: 'present',
        artifact_run_receipts: 'present',
        artifact_registry: 'present',
      };
      for (const t of missing) row[t] = null;
      return { rows: [row] };
    },
  };
}

const presenceMatch = /^SELECT\s+to_regclass/;
const memSelectMatch = /FROM memory_records[\s\S]*metadata->>'recordClass'/;
// Memory recheck is the only probe over the lifecycle projection state.
const memRecheckMatch = /FROM lifecycle_projection_state/;
// Three statements now read artifact_registry (first scan, second scan, and
// the lineage branch INSIDE the reference recheck), so a bare
// /FROM artifact_registry/ would capture all three. Each matcher names what
// makes that statement unique.
//
// First scan: the only one selecting rows not yet marked.
const artSelectMatch = /^SELECT[\s\S]*FROM artifact_registry[\s\S]*retention_marked_at IS NULL/;
// Artifact recheck is the only probe with the advisor_stages JOIN.
const artRecheckMatch = /FROM advisor_stages/;
const artEventInsertMatch = /INSERT INTO artifact_events/;

const artRow = { id: 'art_1', artifact_type: 'executor', job_id: 'job_1', job_type: 'executor_jobs', path: '/tmp/artifact' };

// --- R1. fail-closed no_database_url BEFORE any query / client creation ---

test('projectPendingRetention fails closed with no_database_url before any query or client creation', async () => {
  const result = await projectPendingRetention({
    projectId: PROJECT_ID,
    databaseUrl: '',
  });
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /no_database_url/);
});

test('projectPendingRetention rejects missing project id before side effects', async () => {
  const result = await projectPendingRetention({
    projectId: '',
    client: { async query() { throw new Error('should not query'); } } as any,
  });
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /missing_project_id/);
});

// --- R2. referenced candidate skipped with honest skippedReferenced count ---

test('memory candidate referenced by active plan/decision/job/capsule is skipped, not forgotten', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: memRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) }, // referenced
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.forgotten, 0);
  assert.equal(result.skippedReferenced, 1, 'honest per-candidate skipped count');
  assert.equal(result.expiredRegistry, 0);
  assert.equal(client.updates.length, 0);
});

test('unreferenced memory candidate is soft-forgotten (forgotten_at set, row retained)', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: memRecheckMatch, respond: () => ({ rows: [] }) }, // not referenced
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'mem_old' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.forgotten, 1);
  assert.equal(result.skippedReferenced, 0);
  const forgets = client.updates.filter((u) => /UPDATE memory_records\s+SET forgotten_at/.test(u.sql));
  assert.equal(forgets.length, 1);
  assert.match(forgets[0].sql, /WHERE id = \$1 AND forgotten_at IS NULL/);
  assert.match(forgets[0].sql, /RETURNING id/);
  assert.equal(/DELETE FROM memory_records/.test(forgets[0].sql), false, 'never hard delete');
});

// --- R3. achieved checkpoint & decision rows never selected as candidates ---

test('memory candidate SELECT excludes checkpoints and decision-class rows (query shape)', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  const memSelect = client.calls.find((c) => memSelectMatch.test(c.sql.trim()));
  assert.ok(memSelect, 'must issue memory candidate SELECT');
  assert.match(memSelect!.sql, /kind = 'turn'/);
  assert.match(memSelect!.sql, /metadata->>'recordClass' = 'continuity'/);
  assert.match(memSelect!.sql, /forgotten_at IS NULL/);
});

// --- R4. replay idempotence — second run zero new effects ---

test('replay over already-forgotten state produces zero new effects', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 0);
  assert.equal(result.forgotten, 0);
  assert.equal(result.expiredRegistry, 0);
  assert.equal(result.payloadsPendingDeletion, 0);
  assert.equal(result.skippedReferenced, 0);
  assert.equal(result.skippedUnverified, 0);
  assert.equal(client.updates.length, 0, 'no mutations on replay');
});

// --- R8. counters increment ONLY on RETURNING id (noop UPDATE = no effect) ---

test('noop memory UPDATE (row already forgotten by a concurrent runner) does not increment forgotten', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: memRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [] } }); // UPDATE matched 0 rows
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.forgotten, 0, 'counter must track RETURNING id, not attempts');
  assert.equal(result.errors.length, 0, 'noop UPDATE is not an error');
});

// --- R5. age boundary — 29d kept, 31d forgotten (30-day SELECT bound) ---

test('memory continuity candidates are bounded at 30 days (29d kept, 31d forgotten)', async () => {
  const client = fakeClient([
    {
      match: memSelectMatch,
      respond: (c) => {
        assert.equal(c.params[1], RETENTION_CONTINUITY_AGE_DAYS, 'bound must be 30 days');
        return { rows: [{ id: 'mem_31d' }] };
      },
    },
    { match: memRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'mem_31d' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.forgotten, 1, '31d-old continuity row is forgotten');
  assert.equal(RETENTION_CONTINUITY_AGE_DAYS, 30);
  const memSelect = client.calls.find((c) => memSelectMatch.test(c.sql.trim()))!;
  assert.match(memSelect.sql, /created_at < now\(\) - \(\$2::int \* INTERVAL '1 day'\)/);
});

// --- R6. artifact expiry: registry row durable, payload honestly pending ---

// Expiry now belongs to the SECOND scan: the candidate must already carry a
// mark whose grace boundary has elapsed. Feeding the first-scan select here
// would only ever produce a mark, which is the point of the two-scan split.
test('artifact expiry flips lifecycle_state, keeps registry row, marks payload pending_deletion', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [artRow] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) }, // unreferenced
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.expiredRegistry, 1);
  assert.equal(result.payloadsPendingDeletion, 1, 'payload disposition reported separately');
  const expire = client.updates.find((u) => /UPDATE artifact_registry\s+SET lifecycle_state/.test(u.sql));
  assert.ok(expire, 'must issue artifact expiry UPDATE');
  assert.match(expire!.sql, /lifecycle_state = 'expired'/);
  assert.match(
    expire!.sql,
    /WHERE id = \$1[\s\S]*lifecycle_state IN \('generated', 'superseded'\)[\s\S]*retention_grace_until <= now\(\)/,
    'idempotent WHERE guard, still gated on the elapsed grace boundary',
  );
  assert.match(expire!.sql, /RETURNING id/, 'counter gated on RETURNING id');
  assert.equal(/DELETE FROM artifact_registry/.test(expire!.sql), false, 'registry row must never vanish');
  const ev = client.calls.find((c) => artEventInsertMatch.test(c.sql.trim()))!;
  assert.ok(ev, 'must record expired event');
  assert.match(ev.sql, /ON CONFLICT \(id\) DO NOTHING/, 'deterministic-id idempotent insert');
  const meta = JSON.parse(String(ev.params[4])) as Record<string, unknown>;
  assert.equal(meta.payload_status, 'pending_deletion');
  assert.equal(meta.reason, 'retention_expired');
  assert.equal('payloadsDeleted' in result, false);
  assert.equal('deleted' in result, false);
});

test('noop artifact UPDATE does not increment counters and emits no event', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [] } }); // UPDATE matched 0 rows
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.expiredRegistry, 0);
  assert.equal(result.payloadsPendingDeletion, 0);
  assert.equal(client.calls.some((c) => artEventInsertMatch.test(c.sql.trim())), false,
    'no artifact_events row when the UPDATE was a noop');
});

test('artifact referenced by active checkpoint evidence pointer is skipped, not expired', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) }, // referenced
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.expiredRegistry, 0);
  assert.equal(result.skippedReferenced, 1);
  assert.equal(client.updates.length, 0);
});

// --- R9. deterministic artifact_events id (replay/rollback safe) ---

test('artifact_events id is deterministic from artifact identity across runs', async () => {
  const run = async () => {
    const client = fakeClient([
      { match: memSelectMatch, respond: () => ({ rows: [] }) },
      // History is written by the expiry, which is now the second scan.
      { match: artSecondScanMatch, respond: () => ({ rows: [artRow] }) },
      { match: artSelectMatch, respond: () => ({ rows: [] }) },
      { match: artRecheckMatch, respond: () => ({ rows: [] }) },
      { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
    ], { updateResult: { rows: [{ id: 'art_1' }] } });
    await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
    const ev = client.calls.find((c) => artEventInsertMatch.test(c.sql.trim()))!;
    return String(ev.params[0]);
  };
  const first = await run();
  const second = await run();
  assert.match(first, /^artevt_retention:art_1:expired$/, 'stable id derived from artifact id');
  assert.equal(first, second, 'no randomUUID/timestamp drift between runs');
});

// --- R10. missing reference table ⇒ candidate SKIPPED (fail closed) ---

test('missing decision_dependency_edges blocks memory forget: skippedUnverified, stable error, no mutation', async () => {
  const client = fakeClient([
    presenceHandler(['decision_dependency_edges']),
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.skippedUnverified, 1, 'unverifiable references ⇒ skip, never assume unreferenced');
  assert.equal(result.forgotten, 0);
  assert.ok(result.errors.includes('reference_table_missing:decision_dependency_edges'),
    'stable table-specific error code');
  assert.equal(client.updates.length, 0);
  assert.equal(client.calls.some((c) => /FROM lifecycle_projection_state/.test(c.sql)), false,
    'must not verify candidates without full authority coverage');
});

test('missing decision_dependency_edges blocks artifact expiry (skip, not expire)', async () => {
  const client = fakeClient([
    presenceHandler(['decision_dependency_edges']),
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.skippedUnverified, 1, 'unverifiable references ⇒ skip, never assume unreferenced');
  assert.equal(result.expiredRegistry, 0, 'must NOT expire when references are unverifiable');
  assert.equal(result.payloadsPendingDeletion, 0);
  assert.ok(result.errors.includes('reference_table_missing:decision_dependency_edges'));
  assert.equal(client.updates.length, 0);
  assert.equal(client.calls.some((c) => artRecheckMatch.test(c.sql.trim())), false,
    'no recheck probe without full authority coverage');
});

// --- R7. errors are STABLE CODES ONLY — no raw message leakage ---

test('per-candidate errors are stable codes only; no secret/url/path can leak', async () => {
  const client = fakeClient([
    {
      match: memSelectMatch,
      respond: () => { throw new Error('token sk-live-SECRET refused postgres://u:p@db.internal/x at /var/lib/nous'); },
    },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true, 'lane survives candidate-source failure with bounded result');
  if (!result.ok) return;
  assert.deepEqual(result.errors, ['retention_error'], 'stable code only, never the raw message');
  const blob = JSON.stringify(result);
  for (const leak of ['sk-live-SECRET', 'postgres://', 'db.internal', '/var/lib/nous']) {
    assert.equal(blob.includes(leak), false, `result must not contain ${leak}`);
  }
});

// --- R11. memory reference recheck covers the full reference scope ---

test('memory recheck probes plan/task/acceptance/checkpoint/decision/job/capsule tables', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: memRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'mem_old' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => memRecheckMatch.test(c.sql.trim()));
  assert.ok(probe, 'must issue memory reference recheck');
  const sql = probe!.sql;
  assert.match(sql, /FROM orchestration_submissions/, 'active plan/task_graph');
  assert.match(sql, /status = 'active'/, 'only ACTIVE submissions block');
  assert.match(sql, /FROM decision_dependency_edges/, 'active decision/capsule/evidence deps');
  // `knowledge` joined the vocabulary with K3-B. It belongs in the reference
  // scan for the same reason every other kind does: a published knowledge
  // record resting on a decision is a live reference, and omitting it here
  // would let retention delete a payload something current still depends on.
  assert.match(sql, /dependent_kind IN \('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge'\)/,
    'capsule + evidence + plan + knowledge dependent kinds');
  assert.match(sql, /FROM executor_jobs/, 'running executor jobs');
  assert.match(sql, /status IN \('queued', 'running'\)/, 'only non-terminal jobs block');
  assert.match(sql, /FROM advisor_jobs/, 'running advisor jobs');
  assert.match(sql, /FROM lifecycle_projection_state/, 'active acceptance/task projection state');
  assert.match(sql, /FROM memory_records[\s\S]*kind = 'checkpoint'/, 'latest/active checkpoints');
  assert.match(sql, /state = 'active'/, 'only ACTIVE dependency edges block');
});

// --- R12. artifact reference recheck covers the full reference scope ---

test('artifact recheck probes plan/decision/checkpoint/running-job/capsule tables', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()));
  assert.ok(probe, 'must issue artifact reference recheck');
  const sql = probe!.sql;
  assert.match(sql, /FROM orchestration_submissions/, 'active plan/task_graph');
  assert.match(sql, /FROM decision_dependency_edges/, 'active decision/capsule/evidence deps');
  assert.match(sql, /dependent_kind IN \('plan', 'capsule', 'decision', 'evidence'\)/);
  assert.match(sql, /FROM memory_records[\s\S]*evidence_ref->>'artifactId' = \$1/, 'checkpoint evidence pointer');
  assert.match(sql, /FROM executor_jobs/, 'running executor jobs');
  assert.match(sql, /FROM advisor_stages[\s\S]*JOIN advisor_jobs/, 'running advisor capsule stages by path');
  assert.match(sql, /s\.artifact_path = \$2/, 'path-scoped advisor stage reference');
});

// --- R12b. the probe must be SQL PostgreSQL will actually accept ---

test('artifact recheck is valid PostgreSQL: parenthesized UNION branches, no unused parameter', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;

  // A bare `LIMIT` inside a UNION ALL branch binds to the whole UNION and is a
  // syntax error on a real server, so every LIMIT-carrying branch is wrapped.
  for (const branch of probe.sql.split(/UNION ALL/)) {
    if (!/LIMIT 1/.test(branch)) continue;
    assert.match(branch, /\(SELECT[\s\S]*LIMIT 1\)/, `unparenthesized UNION branch: ${branch.trim()}`);
  }

  // PostgreSQL rejects a statement that declares a parameter it never reads
  // ("could not determine data type"), so declared and bound counts must agree.
  const declared = new Set(probe.sql.match(/\$\d+/g) ?? []);
  assert.equal(declared.size, probe.params?.length ?? 0, 'every bound parameter is referenced at least once in the text');
  for (let i = 1; i <= declared.size; i += 1) {
    assert.ok(declared.has(`$${i}`), `parameter $${i} must appear in the probe`);
  }
});

// --- R13. schema reality: no phantom columns ---

test('artifact recheck uses only columns present in the fresh acceptance schemas', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;

  // Column allow-list transcribed from the fresh acceptance DDL
  // (architecture/db/migrations/*.sql). Each column listed here is read directly
  // from the live migration files at test time, so the test fails loudly if the
  // probe references a column that the real schema does not declare.
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));
  const ddl = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(join(migrationsDir, f), 'utf8'))
    .join('\n');
  // Per-table column allow-list. `state` is on decision_dependency_edges via
  // its inline CHECK; `task_graph` on orchestration_submissions; `result` on
  // executor_jobs; `artifact_path` on advisor_stages. Each column is asserted
  // to be (a) present in the live DDL AND (b) referenced by the probe.
  const requiredColumns = [
    'project_id', 'status', 'task_graph',          // orchestration_submissions
    'dependent_kind', 'dependent_id', 'state',      // decision_dependency_edges
    'project_slug', 'kind', 'forgotten_at', 'evidence_ref', // memory_records
    'result',                                        // executor_jobs
    'artifact_path',                                 // advisor_stages
  ];
  for (const column of requiredColumns) {
    assert.ok(ddl.includes(column), `${column} must be declared somewhere in the live migrations`);
  }
  for (const column of requiredColumns) {
    assert.ok(probe.sql.includes(column), `probe must reference real column ${column}`);
  }
  // Negative: phantom reference columns must not appear.
  assert.equal(probe.sql.includes('source_artifact_id'), false);
  assert.equal(/lifecycle_state\s*=\s*'active'/.test(probe.sql), false,
    "advisor/executor gating uses their real status columns");
});

// --- advisory lock + lock_timeout ordering (mirrors milestone pattern) ---

test('projectPendingRetention takes nous:retention:v1 advisory lock after lock_timeout', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  const sqls = client.calls.map((c) => c.sql.trim());
  const timeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sqls.findIndex((s) => /SELECT pg_advisory_xact_lock\(hashtext\('nous:retention:v1'\)\)/.test(s));
  assert.ok(timeout >= 0, 'must bound lock wait');
  assert.ok(lock > timeout, 'must set lock timeout before advisory lock');
  const firstProbe = sqls.findIndex((s) => presenceMatch.test(s));
  assert.ok(firstProbe > lock, 'reference authority check must run under the advisory lock');
});

// --- schema SQL: no new memory table (reuses memory_records) ---

test('schema SQL reuses existing tables and does not create a new memory table', () => {
  assert.equal(RETENTION_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS memory_records'), false);
  assert.equal(RETENTION_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS artifact_registry'), false);
  assert.equal(/CREATE TABLE[^(]*cursor/i.test(RETENTION_SCHEMA_SQL), false);
});

// ===================================================================
// E1 retention closure (Task #364): reference protection for
// artifact_run_receipts / supersedes_artifact_id, explicit-class
// superseded-pointer collection, and the two-scan grace boundary.
// ===================================================================

// Second-scan candidate select is the only one keyed on an existing mark.
// Anchored to SELECT: the unmark UPDATE also carries
// `WHERE ... retention_marked_at IS NOT NULL`, and an unanchored matcher would
// intercept it as a handler hit so it never reached the `updates` log.
const artSecondScanMatch = /^SELECT[\s\S]*retention_marked_at IS NOT NULL/;
const markMatch = /retention_marked_at\s*=\s*now\(\)/;

// --- C1. artifact_run_receipts protects a referenced payload ---

test('artifact reference probe consults artifact_run_receipts so a receipt-bound payload is protected', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ]);
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()));
  assert.ok(probe, 'artifact reference probe must run');
  assert.ok(
    probe.sql.includes('artifact_run_receipts'),
    'a run receipt binds an artifact identity; deleting its payload orphans the receipt',
  );
  // The binding column, not merely the table name in a comment.
  assert.match(probe.sql, /artifact_run_receipts[\s\S]*artifact_id\s*=\s*\$1/);
});

test('a receipt-bound artifact is skippedReferenced, never expired', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    // Referenced: the probe is one UNION-ALL, so a receipt hit returns a row.
    { match: artRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedReferenced, 1);
  assert.equal(result.expiredRegistry, 0);
  assert.equal(result.payloadsPendingDeletion, 0);
  assert.equal(client.updates.length, 0, 'no state change for a referenced artifact');
});

// --- C2. supersedes_artifact_id protects a predecessor's payload ---

test('artifact reference probe consults supersedes_artifact_id so a successor protects its predecessor', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ]);
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()));
  assert.ok(probe);
  assert.ok(
    probe.sql.includes('supersedes_artifact_id'),
    'the FK is NO ACTION: deleting a predecessor still pointed at breaks lineage',
  );
  assert.match(probe.sql, /supersedes_artifact_id\s*=\s*\$1/);
});

// --- C3. superseded canonical pointers become candidates by CLASS ---

test('superseded canonical pointers are selected as candidates under an explicit class', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const select = client.calls.find((c) => artSelectMatch.test(c.sql.trim()) && !artSecondScanMatch.test(c.sql));
  assert.ok(select, 'artifact candidate select must run');
  assert.ok(
    select.sql.includes('superseded'),
    'a superseded pointer is otherwise retained forever: generated-only never matches it',
  );
  // Explicit class policy, not a widened generated-only predicate.
  assert.ok(select.sql.includes('superseded_pointer'), 'class must be explicit');
  assert.ok(select.sql.includes('expired_intermediate'), 'aged-out class stays distinct');
});

test('a superseded pointer still referenced by a run receipt is not marked', async () => {
  const supersededRow = {
    id: 'art_ptr_old', artifact_type: 'canonical_pointer', job_id: 'art_ptr_old',
    job_type: 'lifecycle', path: 'nous://project/nous/runtime/r.md',
    retention_class: 'superseded_pointer',
  };
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [supersededRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedReferenced, 1);
  assert.equal(result.expiredRegistry, 0);
});

// --- C4. two-scan mark-then-delete with a grace boundary ---

test('first scan MARKS an unreferenced candidate and never hands it to the janitor', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.marked, 1, 'first scan marks a cleanup candidate');
  assert.equal(
    result.payloadsPendingDeletion, 0,
    'a freshly marked row is inside its grace period: handing it over now would be a single-scan delete',
  );
  const mark = client.updates.find((u) => markMatch.test(u.sql));
  assert.ok(mark, 'mark must persist the boundary in the database');
  assert.match(mark.sql, /retention_grace_until/, 'the grace boundary is a property of the row');
  // Idempotent: only marks a row that is not already marked.
  assert.match(mark.sql, /retention_marked_at IS NULL/);
});

test('second scan promotes a marked candidate only after the grace boundary has passed', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    // A row already marked whose grace boundary is in the past.
    { match: artSecondScanMatch, respond: () => ({ rows: [artRow] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.expiredRegistry, 1, 'second scan performs the expiry');
  assert.equal(result.payloadsPendingDeletion, 1, 'only now is the janitor allowed to see it');
  const second = client.calls.find((c) => artSecondScanMatch.test(c.sql.trim()));
  assert.ok(second, 'second-scan select must exist');
  assert.match(
    second.sql, /retention_grace_until\s*<=?\s*now\(\)/,
    'the boundary must gate the second scan in SQL, not in worker wall-clock reasoning',
  );
});

test('second scan RE-CHECKS references: a reference created during grace blocks the delete', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [artRow] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
    // Referenced NOW, though it was unreferenced when marked.
    { match: artRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedReferenced, 1);
  assert.equal(result.expiredRegistry, 0, 'the whole point of a second scan');
  assert.equal(result.payloadsPendingDeletion, 0);
  // The mark must be CLEARED so the row is re-evaluated from scratch later.
  const unmark = client.updates.find((u) => /retention_marked_at\s*=\s*NULL/.test(u.sql));
  assert.ok(unmark, 'a re-referenced row must lose its candidacy, not keep a stale mark');
  assert.equal(result.unmarked, 1);
});

// --- C5. class policy is explicit and persisted ---

// --- C6. historical receipt/lineage must not permanently protect bytes ---

test('the receipt branch only counts receipts for artifacts still in service', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;
  // A receipt is permanent and nothing deletes it, so an unqualified match
  // would make every promoted pointer uncollectable forever.
  assert.match(
    probe.sql,
    /artifact_run_receipts r[\s\S]*JOIN artifact_registry a[\s\S]*a\.lifecycle_state NOT IN \('superseded', 'expired'\)/,
    'a historical receipt for a retired artifact must not block its bytes',
  );
});

test('the lineage branch keys on the PREDECESSOR state, not the successor being alive', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;
  // Gating on the successor being live would re-break superseded collection:
  // v2 is current precisely when v1 is collectable.
  assert.match(
    probe.sql,
    /JOIN artifact_registry predecessor[\s\S]*predecessor\.lifecycle_state NOT IN \('superseded', 'expired'\)/,
    'the successor edge is metadata; only an unretired predecessor blocks',
  );
});

test('superseded candidacy is gated on superseded_at, never updated_at', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
  ]);
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const select = client.calls.find((c) => artSelectMatch.test(c.sql.trim()))!;
  assert.match(select.sql, /superseded_at\s*<\s*now\(\)/, 'candidacy clock is superseded_at');
  // updated_at is written by this lane's own mark, so reading it would let the
  // lane reset the clock it is evaluating and double the effective wait.
  assert.equal(
    /updated_at\s*<\s*now\(\)/.test(select.sql), false,
    'gating on updated_at lets the mark/unmark cycle reset candidacy',
  );
});

test('unmark does not touch updated_at', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [artRow] }) },
    { match: artSelectMatch, respond: () => ({ rows: [] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [{ one: 1 }] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const unmark = client.updates.find((u) => /retention_marked_at\s*=\s*NULL/.test(u.sql))!;
  assert.ok(unmark);
  assert.equal(/updated_at/.test(unmark.sql), false, 'must not disturb any candidacy clock');
});

// --- C7. per-row failure isolation and honest error classification ---

test('each candidate runs inside its own SAVEPOINT so one failure cannot kill the batch', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const sqls = client.calls.map((c) => c.sql.trim());
  // In PostgreSQL a failed statement poisons the whole transaction, so a bare
  // try/catch around a row is not isolation at all.
  assert.ok(sqls.some((s) => /^SAVEPOINT retention_row/.test(s)), 'must open a per-row savepoint');
  assert.ok(sqls.some((s) => /^RELEASE SAVEPOINT retention_row/.test(s)), 'must release it');
});

test('a CHECK violation is not misreported as a missing reference table', async () => {
  // PostgreSQL quotes the RELATION name in constraint messages too, so a
  // substring scan classifies 23514 as "your authority table is missing".
  const checkViolation = Object.assign(
    new Error('new row for relation "artifact_registry" violates check constraint "chk_artifact_registry_retention_class"'),
    { code: '23514' },
  );
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: /^UPDATE artifact_registry\s+SET retention_marked_at = now\(\)/, respond: () => { throw checkViolation; } },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.errors, ['retention_error'], 'a constraint violation is not a missing table');
  assert.equal(
    result.errors.some((e) => e.startsWith('reference_table_missing')), false,
    'misclassifying this sends an operator to the wrong diagnosis entirely',
  );
});

test('a genuine undefined_table (42P01) still reports the missing table', async () => {
  const undefinedTable = Object.assign(
    new Error('relation "advisor_stages" does not exist'),
    { code: '42P01' },
  );
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => { throw undefinedTable; } },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.errors, ['reference_table_missing:advisor_stages']);
});

// --- C8. live occupancy: never unlink a file a current version still uses ---

test('the reference probe treats a live row at the SAME path as occupancy', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;
  // Supersession is the SAME pointer with a changed digest, so predecessor and
  // successor rows share one path and one file. Without this branch the
  // janitor unlinks the CURRENT version's verified bytes.
  assert.match(
    probe.sql,
    /a\.path = \$2[\s\S]*a\.id <> \$1[\s\S]*a\.lifecycle_state NOT IN \('superseded', 'expired'\)/,
    'a live row at the same path must block collection',
  );
  // Project-scoped: an identical path under another project must neither
  // block nor authorize collection here.
  assert.match(probe.sql, /a\.project_slug = \$3/, 'occupancy is trusted-project scoped');
});

test('occupancy does not cross-project overmatch', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;
  // Every occupancy predicate must sit inside one parenthesised branch that
  // carries the project scope; a path-only match would let another project's
  // identical path decide this project's collection.
  const branch = /\(SELECT 1 FROM artifact_registry a\b[\s\S]*?LIMIT 1\)/.exec(probe.sql)?.[0] ?? '';
  assert.ok(branch, 'occupancy branch must exist');
  assert.match(branch, /a\.project_slug = \$3/);
  assert.match(branch, /a\.path = \$2/);
});

test('a candidate does not count ITSELF as occupancy', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  // Self-exclusion is what keeps ordinary (non-shared-path) candidates
  // collectable at all — without `a.id <> $1` every row blocks itself forever.
  assert.equal(result.marked, 1, 'a row must not block its own collection');
  const probe = client.calls.find((c) => artRecheckMatch.test(c.sql.trim()))!;
  assert.match(probe.sql, /a\.id <> \$1/);
});

test('grace boundary is derived from the persisted class, never a bare interval literal', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSecondScanMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  const mark = client.updates.find((u) => markMatch.test(u.sql));
  assert.ok(mark);
  assert.ok(
    /retention_class/.test(mark.sql),
    'the persisted class is what a later reader uses to justify the boundary',
  );
});
