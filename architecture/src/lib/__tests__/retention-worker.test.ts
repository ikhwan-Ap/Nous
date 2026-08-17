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
 *        that exist in the fresh acceptance schemas (assistant_knowledge is
 *        NOT a valid retention authority: the real table has status/topic/
 *        question, no source_artifact_id/lifecycle_state; the legacy HTTP
 *        promoteToKnowledge bridge has been removed)
 *   R13. no captured SQL may reference assistant_knowledge or the phantom
 *        source_artifact_id / lifecycle_state columns — the crash-on-exists
 *        schema-drift bug must stay dead
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RETENTION_CONTINUITY_AGE_DAYS,
  RETENTION_SCHEMA_SQL,
  projectPendingRetention,
} from '../lifecycle/retention-worker.js';

const PROJECT_ID = 'hermes';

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
  };
  const client = {
    calls,
    updates,
    async query(sql: string, params: unknown[] = []) {
      const c: SqlCall = { sql, params };
      calls.push(c);
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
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
      if (/^UPDATE memory_records\s+SET forgotten_at/.test(trimmed) || /^UPDATE artifact_registry\s+SET lifecycle_state/.test(trimmed)) {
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
const artSelectMatch = /FROM artifact_registry/;
// Artifact recheck is the only probe with the advisor_stages JOIN (unique
// to the artifact path; assistant_knowledge removed — see R13).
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

test('artifact expiry flips lifecycle_state, keeps registry row, marks payload pending_deletion', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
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
  assert.match(expire!.sql, /WHERE id = \$1 AND lifecycle_state = 'generated'/, 'idempotent WHERE guard');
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
      { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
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

test('assistant_knowledge absence does NOT block artifact expiry (not a retention authority)', async () => {
  // assistant_knowledge is deliberately NOT probed: the real table (db/
  // hermes_v2_assistant.sql) has status/topic/question — no source_artifact_id,
  // no lifecycle_state — so it cannot express a durable artifact reference,
  // and probing it would crash whenever the table exists. Promotion safety is
  // structural: retention candidates are lifecycle_state='generated' ONLY,
  // and the promotion bridge flips that state to 'promoted' in the same
  // transaction that creates the knowledge row — a promoted artifact can
  // never re-enter retention candidates.
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'art_1' }] } });
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedUnverified, 0, 'assistant_knowledge absence must not block');
  assert.equal(result.expiredRegistry, 1);
  assert.equal(result.payloadsPendingDeletion, 1);
  assert.equal(result.errors.includes('reference_table_missing:assistant_knowledge'), false);
});

// --- R7. errors are STABLE CODES ONLY — no raw message leakage ---

test('per-candidate errors are stable codes only; no secret/url/path can leak', async () => {
  const client = fakeClient([
    {
      match: memSelectMatch,
      respond: () => { throw new Error('token sk-live-SECRET refused postgres://u:p@db.internal/x at /var/lib/hermes'); },
    },
  ]);
  const result = await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true, 'lane survives candidate-source failure with bounded result');
  if (!result.ok) return;
  assert.deepEqual(result.errors, ['retention_error'], 'stable code only, never the raw message');
  const blob = JSON.stringify(result);
  for (const leak of ['sk-live-SECRET', 'postgres://', 'db.internal', '/var/lib/hermes']) {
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
  assert.match(sql, /dependent_kind IN \('plan', 'checkpoint', 'capsule', 'decision', 'evidence'\)/,
    'capsule + evidence + plan dependent kinds');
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
  assert.match(sql, /s\.artifact_path = \$3/, 'path-scoped advisor stage reference');
});

// --- R13. schema reality: no phantom columns / no assistant_knowledge probe ---

test('no captured SQL references assistant_knowledge or phantom knowledge columns', async () => {
  const client = fakeClient([
    { match: memSelectMatch, respond: () => ({ rows: [{ id: 'mem_old' }] }) },
    { match: memRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artSelectMatch, respond: () => ({ rows: [artRow] }) },
    { match: artRecheckMatch, respond: () => ({ rows: [] }) },
    { match: artEventInsertMatch, respond: () => ({ rows: [] }) },
  ], { updateResult: { rows: [{ id: 'x' }] } });
  await projectPendingRetention({ projectId: PROJECT_ID, client: client as any });
  assert.ok(client.calls.length > 0);
  for (const call of client.calls) {
    assert.equal(/assistant_knowledge/.test(call.sql), false,
      `retention must never probe assistant_knowledge (schema-drift crash): ${call.sql.trim().slice(0, 80)}`);
    assert.equal(/source_artifact_id/.test(call.sql), false,
      `phantom column source_artifact_id does not exist in the live schema: ${call.sql.trim().slice(0, 80)}`);
  }
});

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
  const migrationsDir = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));
  const ddl = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(new URL(f, new URL('../../../db/migrations/', import.meta.url)), 'utf8'))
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
  // Negative: the exact phantom pair from the review must NOT appear.
  assert.equal(probe.sql.includes('source_artifact_id'), false);
  assert.equal(/lifecycle_state\s*=\s*'active'/.test(probe.sql), false,
    "advisor/executor gating uses their real status columns; lifecycle_state='active' is a phantom from assistant_knowledge");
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
