import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnnotationAuthorityResolution } from '../lifecycle/graph-annotations.js';
import {
  RECONCILE_ADVISORY_LOCK,
  RECONCILE_BATCH_LIMIT,
  RECONCILE_CORE_MUST_ROLLBACK,
  ReconcileCoreError,
  reconcileCore,
  validateReconcileInput,
} from '../lifecycle/graph-annotation-reconcile-core.js';
import { reconcileToNewDigest } from '../lifecycle/graph-annotation-store.js';

const PROJECT_ID = 'hermes';
const OLD_DIGEST = 'a'.repeat(64);
const NEW_DIGEST = 'b'.repeat(64);

const activeResolver = (): AnnotationAuthorityResolution => ({ resolvable: true, state: 'active' });

type CoreRow = {
  id: number;
  project_id: string;
  graph_digest: string;
  node_id: string;
  tag_type: string;
  authority_ref: string;
  authority_kind: string;
  metadata: string;
  status: string;
  created_at: string;
  updated_at: string;
};

let nextFakeId = 1;
function coreRow(overrides: Partial<CoreRow> = {}): CoreRow {
  return {
    id: nextFakeId++,
    project_id: PROJECT_ID,
    graph_digest: OLD_DIGEST,
    node_id: 'src/graph.ts',
    tag_type: 'task_link',
    authority_ref: 'task-1',
    authority_kind: 'task',
    metadata: '{"layer":"graph"}',
    status: 'active',
    created_at: '2026-08-16T10:00:00.000Z',
    updated_at: '2026-08-16T10:00:00.000Z',
    ...overrides,
  };
}

const isAnnotationSelect = (sql: string): boolean =>
  /^SELECT\b[\s\S]*\bFROM\s+graph_lifecycle_annotations\b/i.test(sql);
const isAnnotationInsert = (sql: string): boolean =>
  /^INSERT\s+INTO\s+graph_lifecycle_annotations\b/i.test(sql);
const isAnnotationUpdate = (sql: string): boolean =>
  /^UPDATE\s+graph_lifecycle_annotations\b/i.test(sql);

/**
 * Core-mode fake client: models the statement shapes reconcileCore issues —
 * SET LOCAL lock_timeout, advisory lock, keyset SELECT, DO NOTHING copy
 * INSERT, and transition-only stale UPDATE — but has NO transaction-boundary
 * modelling. Any BEGIN/COMMIT/ROLLBACK that leaks out of the core is recorded
 * harmlessly so the no-boundary tests can assert their ABSENCE.
 */
function makeCoreClient(options: {
  rows?: CoreRow[];
  /** When set, the advisory-lock query throws with this message. */
  failLockWith?: string;
  /** When true, the advisory-lock query resolves with ZERO rows (broken client: real pg always returns exactly one row). */
  zeroRowLock?: boolean;
  /** When set, the transaction-presence probe (SAVEPOINT) throws with this message. */
  failProbeWith?: string;
  /** Throw on the Nth annotation INSERT (1-based) to force a mid-page partial-write failure. */
  failInsertNumber?: number;
  failOn?: RegExp;
} = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows: CoreRow[] = (options.rows ?? []).map((row) => ({ ...row }));
  const key = (row: Pick<CoreRow, 'project_id' | 'graph_digest' | 'node_id' | 'tag_type' | 'authority_ref'>) =>
    [row.project_id, row.graph_digest, row.node_id, row.tag_type, row.authority_ref].join('\0');
  let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  let insertAttempts = 0;

  const client = {
    async query(sql: string, params: unknown[] = []): Promise<{ rows: any[] }> {
      const trimmed = sql.trim();
      calls.push({ sql: trimmed, params });
      // Transaction-presence probe: real pg ERRORS on SAVEPOINT outside a
      // transaction block (SQLSTATE 25P01) and accepts it inside one.
      if (options.failProbeWith !== undefined && /^SAVEPOINT /.test(trimmed)) {
        throw new Error(options.failProbeWith);
      }
      if (/^(SAVEPOINT|RELEASE SAVEPOINT) /.test(trimmed)) return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) {
        if (options.failLockWith !== undefined) throw new Error(options.failLockWith);
        // Real pg ALWAYS returns exactly one row for pg_advisory_xact_lock
        // (it blocks until acquired or errors); zeroRowLock models a broken
        // client response the core must refuse as an unverified lock.
        return { rows: options.zeroRowLock ? [] : [{ pg_advisory_xact_lock: null }] };
      }
      if (options.failOn?.test(trimmed)) throw new Error('fake core client failure');

      if (isAnnotationSelect(trimmed)) {
        const [projectId, digest, cursor, limit] = params as [string, string, string, number];
        const matched = rows
          .filter((row) => row.project_id === projectId && row.graph_digest === digest
            && row.status === 'active' && row.id > Number(cursor))
          .sort((l, r) => l.id - r.id);
        return { rows: matched.slice(0, Number(limit)).map((row) => ({ ...row })) };
      }

      if (isAnnotationInsert(trimmed)) {
        const [projectId, digest, nodeId, tagType, authorityRef, authorityKind, metadata, status] =
          params as [string, string, string, string, string, string, string, string];
        const metadataValue = typeof metadata === 'string' ? metadata : JSON.stringify(metadata);
        const existing = rows.find((row) =>
          key(row) === [projectId, digest, nodeId, tagType, authorityRef].join('\0'));
        // reconcileCore's copy is ALWAYS DO NOTHING: an existing destination
        // (stale OR active) is never modified; only a brand-new destination is
        // created, as active. RETURNING yields a row only for a genuine insert.
        if (existing) {
          if (/ON CONFLICT[^;]*DO NOTHING/i.test(trimmed)) return { rows: [] };
          throw new Error('core must only use DO NOTHING copy SQL');
        }
        insertAttempts += 1;
        if (options.failInsertNumber !== undefined && insertAttempts === options.failInsertNumber) {
          throw new Error('fake core client failure (second write)');
        }
        const inserted: CoreRow = {
          id: nextId++, project_id: projectId, graph_digest: digest, node_id: nodeId,
          tag_type: tagType, authority_ref: authorityRef, authority_kind: authorityKind,
          metadata: metadataValue, status,
          created_at: '2026-08-16T11:00:00.000Z', updated_at: '2026-08-16T11:00:00.000Z',
        };
        rows.push(inserted);
        return { rows: [{ id: inserted.id }] };
      }

      if (isAnnotationUpdate(trimmed)) {
        const [projectId, digest, nodeId, tagType, authorityRef] = params as [string, string, string, string, string];
        const row = rows.find((candidate) =>
          key(candidate) === [projectId, digest, nodeId, tagType, authorityRef].join('\0'));
        if (!row || row.status !== 'active') return { rows: [] };
        row.status = 'stale_requires_revalidation';
        row.updated_at = '2026-08-16T12:00:00.000Z';
        return { rows: [{ id: row.id }] };
      }

      // BEGIN / COMMIT / ROLLBACK or any other statement: pass through.
      // The no-boundary test asserts these never appear in the call log.
      return { rows: [] };
    },
  };

  return { client, calls, rows };
}

const coreArgs = (overrides: Record<string, unknown> = {}) => ({
  projectId: PROJECT_ID,
  oldDigest: OLD_DIGEST,
  newDigest: NEW_DIGEST,
  newNodeIds: new Set(['src/graph.ts']),
  resolveAuthority: activeResolver,
  ...overrides,
});

// ---------------------------------------------------------------------------
// RED contract: caller-owned transaction — the core is transaction-boundary-free
// ---------------------------------------------------------------------------

test('reconcileCore emits NO transaction boundary: zero BEGIN/COMMIT/ROLLBACK calls', async () => {
  const fake = makeCoreClient({ rows: [coreRow()] });
  const result = await reconcileCore(fake.client, coreArgs());
  assert.equal(result.copied, 1);
  assert.equal(result.staled, 0);
  assert.equal(result.examined, 1);
  assert.equal(result.truncated, false);
  assert.equal(result.nextCursor, null);
  const boundaryCalls = fake.calls.filter((call) =>
    call.sql === 'BEGIN' || call.sql === 'COMMIT' || call.sql === 'ROLLBACK');
  assert.equal(boundaryCalls.length, 0,
    `core must not issue transaction boundaries, got: ${JSON.stringify(boundaryCalls.map((c) => c.sql))}`);
});

test('reconcileCore acquires the advisory lock exactly once, after probe+lock_timeout and BEFORE any SELECT/work', async () => {
  const fake = makeCoreClient({ rows: [coreRow({ node_id: 'src/gone.ts' })] });
  const result = await reconcileCore(fake.client, coreArgs());
  assert.equal(result.staled, 1);
  const sqls = fake.calls.map((call) => call.sql);
  const savepoint = sqls.findIndex((sql) => /^SAVEPOINT /.test(sql));
  const release = sqls.findIndex((sql) => /^RELEASE SAVEPOINT /.test(sql));
  const lockTimeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lockIndexes = sqls
    .map((sql, index) => (/^SELECT pg_advisory_xact_lock/.test(sql) ? index : -1))
    .filter((index) => index >= 0);
  assert.ok(savepoint >= 0, 'transaction-presence probe savepoint must fire first');
  assert.ok(release > savepoint, 'probe savepoint is released before work continues');
  assert.ok(lockTimeout > release, 'lock timeout must follow the released probe');
  assert.equal(lockIndexes.length, 1, 'advisory lock must be acquired exactly once');
  const lockIndex = lockIndexes[0];
  assert.ok(sqls[lockIndex].includes(RECONCILE_ADVISORY_LOCK), `lock must be ${RECONCILE_ADVISORY_LOCK}`);
  assert.ok(lockIndex > lockTimeout, 'lock must be acquired after the lock timeout');
  const firstWork = sqls.findIndex((sql) => isAnnotationSelect(sql) || isAnnotationInsert(sql) || isAnnotationUpdate(sql));
  assert.ok(firstWork > lockIndex, 'SELECT/work must happen only after the lock is acquired');
});

test('reconcileCore fails closed with mustRollback when the lock query fails BEFORE any SELECT/work (no silent unlocked core)', async () => {
  const fake = makeCoreClient({ rows: [coreRow()], failLockWith: 'lock timeout exceeded' });
  await assert.rejects(
    () => reconcileCore(fake.client, coreArgs()),
    (error: unknown) => {
      assert.ok(error instanceof ReconcileCoreError, `expected ReconcileCoreError, got ${String(error)}`);
      assert.equal(error.code, RECONCILE_CORE_MUST_ROLLBACK);
      assert.equal(error.mustRollback, true, 'lock acquisition failure must force a rollback contract');
      assert.equal(error.message.includes('lock timeout exceeded'), false, 'raw lock error must not leak');
      assert.equal(fake.calls.some((call) => isAnnotationSelect(call.sql)), false,
        'no SELECT/work may be issued when the lock acquisition failed');
      return true;
    },
  );
});

test('reconcileCore fails closed when the advisory lock query resolves ZERO rows — an unverified lock is refused, never trusted', async () => {
  // Real pg always returns exactly one row for pg_advisory_xact_lock; a
  // zero-row resolution is a broken client response, and the core must treat
  // it as "lock NOT verifiably acquired" per its binding contract text.
  const fake = makeCoreClient({ rows: [coreRow()], zeroRowLock: true });
  await assert.rejects(
    () => reconcileCore(fake.client, coreArgs()),
    (error: unknown) => {
      assert.ok(error instanceof ReconcileCoreError, `expected ReconcileCoreError, got ${String(error)}`);
      assert.equal(error.code, RECONCILE_CORE_MUST_ROLLBACK);
      assert.equal(error.mustRollback, true);
      assert.equal(fake.calls.some((call) => isAnnotationSelect(call.sql)), false,
        'a zero-row lock response must refuse BEFORE any SELECT/work');
      assert.equal(fake.rows.length, 1, 'nothing may be written');
      return true;
    },
  );
});

test('reconcileCore probes transaction presence with a core-owned SAVEPOINT/RELEASE and fails closed BEFORE lock/read/write outside a transaction', async () => {
  // Real pg ERRORS on SAVEPOINT outside a transaction block (SQLSTATE 25P01).
  // The probe is core-owned, stays inside the caller's transaction, and is
  // never a transaction boundary — so the no-boundary contract still holds.
  const fake = makeCoreClient({ rows: [coreRow()], failProbeWith: 'SAVEPOINT can only be used in transaction blocks' });
  await assert.rejects(
    () => reconcileCore(fake.client, coreArgs()),
    (error: unknown) => {
      assert.ok(error instanceof ReconcileCoreError, `expected ReconcileCoreError, got ${String(error)}`);
      assert.equal(error.code, RECONCILE_CORE_MUST_ROLLBACK);
      assert.equal(error.mustRollback, true);
      assert.equal(error.message.includes('transaction blocks'), false, 'raw probe error must not leak');
      assert.equal(fake.calls.some((call) => /^SELECT pg_advisory_xact_lock/.test(call.sql)), false,
        'no advisory lock may be taken outside a transaction');
      assert.equal(fake.calls.some((call) => isAnnotationSelect(call.sql)), false, 'no read outside a transaction');
      assert.equal(fake.calls.some((call) => isAnnotationInsert(call.sql) || isAnnotationUpdate(call.sql)), false,
        'no write outside a transaction');
      return true;
    },
  );
});

test('reconcileCore releases its probe savepoint on the success path (no dangling savepoint in the caller transaction)', async () => {
  const fake = makeCoreClient({ rows: [coreRow()] });
  const result = await reconcileCore(fake.client, coreArgs());
  assert.equal(result.copied, 1);
  const savepoints = fake.calls.filter((call) => /^SAVEPOINT /.test(call.sql));
  const releases = fake.calls.filter((call) => /^RELEASE SAVEPOINT /.test(call.sql));
  assert.equal(savepoints.length, 1, 'exactly one probe savepoint');
  assert.equal(releases.length, 1, 'exactly one release');
  assert.ok(fake.calls.findIndex((call) => /^RELEASE SAVEPOINT /.test(call.sql))
    < fake.calls.findIndex((call) => /^SELECT pg_advisory_xact_lock/.test(call.sql)),
    'probe savepoint is released before the lock is taken');
});

test('wrapper second-write failure: first copy is applied, then ROLLBACK restores pre-transaction state (no partial commit possible)', async () => {
  // Partial-write rollback regression: TWO copyable rows, the SECOND INSERT
  // fails. The first write genuinely landed before the failure, so only the
  // caller-owned ROLLBACK can prevent a partial reconcile from surviving.
  const fake = makeWrapperClient({
    rows: [
      coreRow({ node_id: 'src/graph.ts', authority_ref: 'task-1' }),
      coreRow({ node_id: 'src/second.ts', authority_ref: 'task-2' }),
    ],
    failInsertNumber: 2,
  });
  const result = await reconcileToNewDigest(fake.client, {
    ...coreArgs({ newNodeIds: new Set(['src/graph.ts', 'src/second.ts']) }),
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'graph_annotation_store_failed');
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[sqls.length - 1], 'ROLLBACK', 'failure must end in ROLLBACK');
  assert.equal(sqls.includes('COMMIT'), false, 'failed wrapper must never COMMIT');
  assert.equal(sqls.filter((sql) => sql === 'INSERT INTO graph_lifecycle_annotations' || isAnnotationInsert(sql)).length >= 1, true,
    'at least one copy INSERT genuinely executed before the failure');
  assert.equal(fake.rows.filter((row) => row.graph_digest === NEW_DIGEST).length, 0,
    'the already-applied first copy is GONE after ROLLBACK — no partial page survives');
});

test('reconcileCore wraps a mid-work DB failure in a stable ReconcileCoreError (mustRollback), never a success-shaped value', async () => {
  const fake = makeCoreClient({ rows: [coreRow()], failOn: /INSERT INTO graph_lifecycle_annotations/ });
  await assert.rejects(
    () => reconcileCore(fake.client, coreArgs()),
    (error: unknown) => {
      assert.ok(error instanceof ReconcileCoreError, 'core failure must THROW, not return {ok:false}');
      assert.equal(error.code, RECONCILE_CORE_MUST_ROLLBACK);
      assert.equal(error.mustRollback, true, 'caller must be forced to roll back');
      assert.equal(error.message.includes('fake core client failure'), false, 'raw driver error must not leak');
      return true;
    },
  );
});

test('reconcileCore wraps a throwing authority resolver in a stable ReconcileCoreError (mustRollback)', async () => {
  const fake = makeCoreClient({ rows: [coreRow()] });
  await assert.rejects(
    () => reconcileCore(fake.client, coreArgs({
      resolveAuthority: () => { throw new Error('resolver blew up'); },
    })),
    (error: unknown) => {
      assert.ok(error instanceof ReconcileCoreError);
      assert.equal(error.code, RECONCILE_CORE_MUST_ROLLBACK);
      assert.equal(error.mustRollback, true);
      assert.equal(error.message.includes('resolver blew up'), false, 'resolver error text must not leak');
      return true;
    },
  );
});

test('reconcileCore performs copy/stale work with RETURNING-derived counters and the bounded page result', async () => {
  const fake = makeCoreClient({
    rows: [
      coreRow({ node_id: 'src/keep.ts', authority_ref: 'task-keep' }),
      coreRow({ node_id: 'src/gone.ts', authority_ref: 'task-gone' }),
    ],
  });
  const result = await reconcileCore(fake.client, coreArgs({
    newNodeIds: new Set(['src/keep.ts']),
  }));
  assert.equal(result.copied, 1, 'present node + active authority → copied');
  assert.equal(result.staled, 1, 'absent node → staled on old row');
  assert.equal(result.examined, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.nextCursor, null);
  assert.equal(fake.rows.find((row) => row.authority_ref === 'task-gone')?.status, 'stale_requires_revalidation');
});

test('reconcileCore keyset-paginates with LIMIT+1 and returns the last-processed-id cursor', async () => {
  const count = RECONCILE_BATCH_LIMIT + 1;
  const rows = Array.from({ length: count }, (_, i) =>
    coreRow({ node_id: `src/file-${i}.ts`, authority_ref: `task-${i}` }));
  const fake = makeCoreClient({ rows });
  const result = await reconcileCore(fake.client, coreArgs({
    newNodeIds: new Set(['src/graph.ts']), // every node absent → all staled
  }));
  assert.equal(result.examined, RECONCILE_BATCH_LIMIT, 'processes the limit, not the lookahead row');
  assert.equal(result.truncated, true);
  assert.equal(result.nextCursor, String([...rows].sort((l, r) => l.id - r.id)[RECONCILE_BATCH_LIMIT - 1].id));
  const select = fake.calls.find((call) => isAnnotationSelect(call.sql));
  assert.ok(select);
  assert.equal(select.params[3], RECONCILE_BATCH_LIMIT + 1, 'SELECT fetches limit+1 for the lookahead');
});

test('validateReconcileInput refuses invalid/unreadable/absent-resolver cases with the bounded wrapper codes', () => {
  const base = {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  };
  assert.equal(validateReconcileInput({ ...base, projectId: '' } as never).ok, false);
  assert.deepEqual(validateReconcileInput({ ...base, projectId: '' } as never), { ok: false, error: 'invalid_project_id' });
  assert.deepEqual(validateReconcileInput({ ...base, oldDigest: 'nope' } as never), { ok: false, error: 'invalid_old_digest' });
  assert.deepEqual(validateReconcileInput({ ...base, newDigest: 'nope' } as never), { ok: false, error: 'invalid_new_digest' });
  assert.deepEqual(validateReconcileInput({ ...base, afterId: 'not-a-cursor' } as never), { ok: false, error: 'invalid_cursor' });
  assert.deepEqual(validateReconcileInput({ ...base, newNodeIds: new Set<string>() } as never), { ok: false, error: 'graph_unreadable' });
  const missingResolver = { ...base } as Record<string, unknown>;
  delete missingResolver.resolveAuthority;
  assert.deepEqual(validateReconcileInput(missingResolver as never), { ok: false, error: 'authority_resolver_required' });
});

// ---------------------------------------------------------------------------
// Wrapper contract: BEGIN → core(lock/read/work) → COMMIT; core error → ROLLBACK
// ---------------------------------------------------------------------------

function makeWrapperClient(options: { rows?: CoreRow[]; failOn?: RegExp; failInsertNumber?: number } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows: CoreRow[] = (options.rows ?? [coreRow({ node_id: 'src/graph.ts' })]).map((row) => ({ ...row }));
  let insertAttempts = 0;
  // Snapshot/restore so a mid-page failure through ROLLBACK restores pre-tx state
  // (mirrors the accepted store suite's BEGIN-snapshot semantics).
  let snapshot: CoreRow[] | null = null;
  const client = {
    async query(sql: string, params: unknown[] = []): Promise<{ rows: any[] }> {
      const trimmed = sql.trim();
      calls.push({ sql: trimmed, params });
      if (trimmed === 'BEGIN') {
        snapshot = rows.map((row) => ({ ...row }));
        return { rows: [] };
      }
      if (trimmed === 'COMMIT') {
        snapshot = null;
        return { rows: [] };
      }
      if (trimmed === 'ROLLBACK') {
        if (snapshot) rows.splice(0, rows.length, ...snapshot.map((row) => ({ ...row })));
        snapshot = null;
        return { rows: [] };
      }
      if (/^(SAVEPOINT|RELEASE SAVEPOINT) /.test(trimmed)) return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [{ pg_advisory_xact_lock: null }] };
      if (options.failOn?.test(trimmed)) throw new Error('fake wrapper client failure');
      if (isAnnotationSelect(trimmed)) {
        return { rows: rows.filter((row) => row.graph_digest === params[1] && row.status === 'active')
          .slice(0, Number(params[3])).map((row) => ({ ...row })) };
      }
      if (isAnnotationInsert(trimmed)) {
        insertAttempts += 1;
        if (options.failInsertNumber !== undefined && insertAttempts === options.failInsertNumber) {
          throw new Error('fake wrapper client failure (second write)');
        }
        // Persist so a subsequent failure can prove partial-write state existed
        // before ROLLBACK restores the snapshot.
        const inserted: CoreRow = {
          id: 9000 + insertAttempts, project_id: PROJECT_ID, graph_digest: NEW_DIGEST,
          node_id: String(params[2]), tag_type: String(params[3]),
          authority_ref: String(params[4]), authority_kind: String(params[5]),
          metadata: String(params[6]), status: 'active',
          created_at: '2026-08-16T11:00:00.000Z', updated_at: '2026-08-16T11:00:00.000Z',
        };
        rows.push(inserted);
        return { rows: [{ id: inserted.id }] };
      }
      if (isAnnotationUpdate(trimmed)) return { rows: [{ id: 9002 }] };
      return { rows: [] };
    },
  };
  return { client, calls, rows };
}

test('wrapper executes BEGIN → core(lock/read/work) → COMMIT in order', async () => {
  const fake = makeWrapperClient();
  const result = await reconcileToNewDigest(fake.client, coreArgs());
  assert.equal(result.ok, true);
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[0], 'BEGIN', 'wrapper must open the transaction');
  assert.equal(sqls[sqls.length - 1], 'COMMIT', 'wrapper must commit last');
  const lock = sqls.findIndex((sql) => /^SELECT pg_advisory_xact_lock/.test(sql));
  assert.ok(lock > 0, 'core must lock inside the wrapper transaction');
  const select = sqls.findIndex((sql) => isAnnotationSelect(sql));
  assert.ok(select > lock, 'core must read only after locking');
});

test('wrapper catches a core failure: ROLLBACK issued, COMMIT never issued, bounded STORE_FAILED returned', async () => {
  const fake = makeWrapperClient({ failOn: /INSERT INTO graph_lifecycle_annotations/ });
  const result = await reconcileToNewDigest(fake.client, coreArgs());
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'graph_annotation_store_failed');
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[sqls.length - 1], 'ROLLBACK', 'core failure must trigger ROLLBACK');
  assert.equal(sqls.includes('COMMIT'), false, 'failed wrapper must never COMMIT');
});
