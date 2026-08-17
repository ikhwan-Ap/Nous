import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnnotationAuthorityResolution, AnnotationWriteInput } from '../lifecycle/graph-annotations.js';
import {
  MAX_REPORTED_REJECTIONS,
  RECONCILE_ADVISORY_LOCK,
  RECONCILE_BATCH_LIMIT,
  reconcileToNewDigest,
  upsertAnnotations,
  type AnnotationUpsertItem,
} from '../lifecycle/graph-annotation-store.js';

const PROJECT_ID = 'hermes';
const OLD_DIGEST = 'a'.repeat(64);
const NEW_DIGEST = 'b'.repeat(64);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function activeAuthority(): AnnotationAuthorityResolution {
  return { resolvable: true, state: 'active' };
}

/** REQUIRED reconcile resolver: every authority still active (happy path). */
const activeResolver = (): AnnotationAuthorityResolution => ({ resolvable: true, state: 'active' });

function annotationInput(overrides: Partial<AnnotationWriteInput> = {}): AnnotationWriteInput {
  return {
    projectId: PROJECT_ID,
    graphDigest: OLD_DIGEST,
    nodeId: 'src/graph.ts',
    tagType: 'task_link',
    authorityRef: 'task-1',
    authorityKind: 'task',
    metadata: { layer: 'graph', note: 'links node to task authority' },
    status: 'active',
    ...overrides,
  };
}

function item(
  inputOverrides: Partial<AnnotationWriteInput> = {},
  ctxOverrides: Partial<Pick<AnnotationUpsertItem, 'computedDigest' | 'nodeIds' | 'authority'>> = {},
): AnnotationUpsertItem {
  return {
    input: annotationInput(inputOverrides),
    computedDigest: ctxOverrides.computedDigest ?? OLD_DIGEST,
    nodeIds: ctxOverrides.nodeIds ?? new Set(['src/graph.ts', 'docs/plan.md']),
    authority: ctxOverrides.authority ?? activeAuthority(),
  };
}

type FakeRow = {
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

function fakeRow(overrides: Partial<FakeRow> = {}): FakeRow {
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

/** Statement-shape predicates: exact prefixes + a whitespace-agnostic FROM
 * match, so multi-line SQL with newlines between clauses still classifies. */
const isAnnotationSelect = (sql: string): boolean =>
  /^SELECT\b[\s\S]*\bFROM\s+graph_lifecycle_annotations\b/i.test(sql);
const isAnnotationInsert = (sql: string): boolean =>
  /^INSERT\s+INTO\s+graph_lifecycle_annotations\b/i.test(sql);
const isAnnotationUpdate = (sql: string): boolean =>
  /^UPDATE\s+graph_lifecycle_annotations\b/i.test(sql);

/**
 * In-memory pg-like client (style of the milestone/decision worker tests).
 * Captures every SQL + params call and implements the three statement shapes
 * the store issues, INCLUDING their row-affecting predicates:
 *  - INSERT ... ON CONFLICT ... DO UPDATE ... WHERE IS DISTINCT FROM ... RETURNING id
 *    → returns a row only for a brand-new insert or a genuinely changed row;
 *  - UPDATE ... WHERE status='active' ... RETURNING id
 *    → returns a row only when a row actually transitioned;
 *  - SELECT ... WHERE status='active' AND id > cursor ORDER BY id LIMIT n
 *    → keyset pagination over active rows.
 * BEGIN snapshots in-memory rows and ROLLBACK restores them, so atomic-batch
 * and replay-inertness assertions run against real state, not just strings.
 */
function makeFakeClient(options: {
  rows?: FakeRow[];
  failOn?: RegExp;
  /** Hostile-client mode: SELECT ignores its own status='active' filter. */
  leakStaleRowsInSelect?: boolean;
} = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows: FakeRow[] = (options.rows ?? []).map((row) => ({ ...row }));
  const key = (row: Pick<FakeRow, 'project_id' | 'graph_digest' | 'node_id' | 'tag_type' | 'authority_ref'>) =>
    [row.project_id, row.graph_digest, row.node_id, row.tag_type, row.authority_ref].join('\0');
  let snapshot: FakeRow[] | null = null;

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
      // Transaction-presence probe issued by reconcileCore: real pg accepts
      // SAVEPOINT/RELEASE inside an open transaction and ERRORS outside one.
      if (/^(SAVEPOINT|RELEASE SAVEPOINT) /.test(trimmed)) return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      // Real pg always returns exactly one row for pg_advisory_xact_lock.
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [{ pg_advisory_xact_lock: null }] };
      if (options.failOn?.test(trimmed)) throw new Error('fake client failure');

      if (isAnnotationSelect(trimmed)) {
        const [projectId, digest, cursor, limit] = params as [string, string, string, number];
        let matched = rows.filter((row) =>
          row.project_id === projectId && row.graph_digest === digest && row.id > Number(cursor));
        if (!options.leakStaleRowsInSelect) matched = matched.filter((row) => row.status === 'active');
        matched.sort((l, r) => l.id - r.id);
        return { rows: matched.slice(0, Number(limit)).map((row) => ({ ...row })) };
      }

      if (isAnnotationInsert(trimmed)) {
        const [projectId, digest, nodeId, tagType, authorityRef, authorityKind, metadata, status] =
          params as [string, string, string, string, string, string, string, string];
        const metadataValue = typeof metadata === 'string' ? metadata : JSON.stringify(metadata);
        const existing = rows.find((row) =>
          key(row) === [projectId, digest, nodeId, tagType, authorityRef].join('\0'));
        // Two conflict strategies are modeled faithfully:
        //  - reconcile copy (DO NOTHING): an existing destination — stale OR
        //    active — is never modified; RETURNING yields no row.
        //  - worker upsert (DO UPDATE ... IS DISTINCT FROM): an identical
        //    write updates nothing; a genuinely different one (including a
        //    stale destination being re-asserted) updates and RETURNINGs.
        if (existing) {
          if (/ON CONFLICT[^;]*DO NOTHING/i.test(trimmed)) return { rows: [] };
          const changed = existing.authority_kind !== authorityKind
            || existing.metadata !== metadataValue
            || existing.status !== status;
          if (!changed) return { rows: [] };
          existing.authority_kind = authorityKind;
          existing.metadata = metadataValue;
          existing.status = status;
          existing.updated_at = '2026-08-16T12:00:00.000Z';
          return { rows: [{ id: existing.id }] };
        }
        const inserted: FakeRow = {
          id: nextFakeId++, project_id: projectId, graph_digest: digest, node_id: nodeId,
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
        // RETURNING id only when the UPDATE actually transitioned a row.
        if (!row || row.status !== 'active') return { rows: [] };
        row.status = 'stale_requires_revalidation';
        row.updated_at = '2026-08-16T12:00:00.000Z';
        return { rows: [{ id: row.id }] };
      }

      throw new Error(`unexpected query: ${trimmed}`);
    },
  };

  return { client, calls, rows };
}

// ---------------------------------------------------------------------------
// upsertAnnotations
// ---------------------------------------------------------------------------

test('upsertAnnotations issues an INSERT with ON CONFLICT, IS DISTINCT FROM guard, and RETURNING id', async () => {
  const fake = makeFakeClient();
  const result = await upsertAnnotations(fake.client, [item()]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.upserted, 1);
  assert.equal(result.skippedInvalid, 0);
  assert.equal(result.rejections.length, 0);
  const insert = fake.calls.find((call) => isAnnotationInsert(call.sql));
  assert.ok(insert, 'must issue INSERT');
  assert.match(insert.sql, /ON CONFLICT \(project_id, graph_digest, node_id, tag_type, authority_ref\)/);
  assert.match(insert.sql, /DO UPDATE SET/);
  assert.match(insert.sql, /IS DISTINCT FROM/, 'identical writes must update nothing');
  assert.match(insert.sql, /RETURNING id/, 'effects must be counted from RETURNING');
  assert.deepEqual(insert.params.slice(0, 5), [PROJECT_ID, OLD_DIGEST, 'src/graph.ts', 'task_link', 'task-1']);
  assert.equal(insert.params[7], 'active');
});

test('duplicate identical write is inert: one row, second upserted=0, updated_at untouched', async () => {
  const fake = makeFakeClient();
  const first = await upsertAnnotations(fake.client, [item()]);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.upserted, 1, 'brand-new insert RETURNINGs → counted');
  const updatedAtIndex = fake.rows[0].updated_at;
  const second = await upsertAnnotations(fake.client, [item()]);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.upserted, 0, 'identical replay must be counted as ZERO new effects');
  assert.equal(fake.rows.length, 1, 'duplicate write must not create a second row');
  assert.equal(fake.rows[0].updated_at, updatedAtIndex, 'identical replay must not bump updated_at');
});

test('a genuinely changed annotation re-upsert is counted as an effect', async () => {
  const fake = makeFakeClient();
  await upsertAnnotations(fake.client, [item()]);
  const changed = await upsertAnnotations(fake.client, [item({ metadata: { layer: 'graph', note: 'revised' } })]);
  assert.equal(changed.ok, true);
  if (!changed.ok) return;
  assert.equal(changed.upserted, 1, 'changed metadata is a real effect');
  assert.equal(fake.rows.length, 1);
});

for (const [label, bad] of [
  ['inactive authority', item({}, { authority: { resolvable: true, state: 'superseded' } })],
  ['digest mismatch', item({}, { computedDigest: NEW_DIGEST })],
  ['traversal node id', item({ nodeId: '../escape.ts' })],
] as const) {
  test(`upsertAnnotations rejects ${label} before any SQL`, async () => {
    const fake = makeFakeClient();
    const result = await upsertAnnotations(fake.client, [bad]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.upserted, 0);
    assert.equal(result.skippedInvalid, 1);
    assert.equal(result.rejections.length, 1);
    assert.equal(result.rejections[0].index, 0);
    assert.ok(result.rejections[0].codes.length >= 1, 'must carry bounded G0 rejection codes');
    assert.equal(fake.calls.length, 0, 'invalid input must be rejected before any SQL');
    assert.equal(fake.rows.length, 0);
  });
}

test('upsertAnnotations rejects an empty node id before any SQL (node-set membership end-to-end)', async () => {
  const fake = makeFakeClient();
  const result = await upsertAnnotations(fake.client, [item({ nodeId: '' })]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.upserted, 0, 'empty node id must be rejected, never persisted');
  assert.equal(result.skippedInvalid, 1);
  assert.equal(result.rejections.length, 1);
  assert.equal(result.rejections[0].index, 0);
  assert.ok(result.rejections[0].codes.includes('GRA_NODE_ID_ABSENT'), 'must carry GRA_NODE_ID_ABSENT');
  assert.equal(fake.calls.length, 0, 'empty node id must be rejected before any SQL');
  assert.equal(fake.rows.length, 0);
});

test('upsertAnnotations on a mixed batch writes only the valid items and reports the invalid one', async () => {
  const fake = makeFakeClient();
  const result = await upsertAnnotations(fake.client, [
    item({ nodeId: 'docs/plan.md', authorityRef: 'task-2' }),
    item({}, { authority: { resolvable: true, state: 'superseded' } }),
  ]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.upserted, 1);
  assert.equal(result.skippedInvalid, 1);
  assert.equal(result.rejections.length, 1);
  assert.equal(result.rejections[0].index, 1);
  assert.ok(result.rejections[0].codes.includes('GRA_AUTHORITY_INACTIVE'));
  assert.equal(fake.rows.length, 1);
  assert.equal(fake.rows[0].node_id, 'docs/plan.md');
});

test('rejection report is bounded: counts stay exact, list is capped and flagged', async () => {
  const fake = makeFakeClient();
  const inputs = Array.from({ length: MAX_REPORTED_REJECTIONS + 5 }, () =>
    item({}, { authority: { resolvable: true, state: 'superseded' } }));
  const result = await upsertAnnotations(fake.client, inputs);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.skippedInvalid, MAX_REPORTED_REJECTIONS + 5);
  assert.equal(result.rejections.length, MAX_REPORTED_REJECTIONS);
  assert.equal(result.rejectionsTruncated, true);
  assert.equal(fake.calls.length, 0);
});

test('rejection/error text never echoes metadata bodies or secret material', async () => {
  const fake = makeFakeClient();
  const result = await upsertAnnotations(fake.client, [
    item({ metadata: { content: 'RAW-BODY-must-never-appear' } }),
    item({ authorityRef: 'task-9', metadata: { note: 'api_key=sk-ant-abcdefghijklmnop' } }),
  ]);
  assert.equal(result.ok, true);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('RAW-BODY'), false, 'raw metadata body must not be echoed');
  assert.equal(serialized.includes('sk-ant-abcdefghijklmnop'), false, 'secret material must not be echoed');
  assert.equal(serialized.includes('links node to task authority'), false, 'valid metadata body must not be echoed either');
});

test('upsert writes the prevalidated batch inside ONE transaction (BEGIN → inserts → COMMIT)', async () => {
  const fake = makeFakeClient();
  await upsertAnnotations(fake.client, [item(), item({ nodeId: 'docs/plan.md', authorityRef: 'task-2' })]);
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[0], 'BEGIN', 'batch must open a transaction');
  assert.equal(sqls[sqls.length - 1], 'COMMIT', 'batch must commit last');
  assert.equal(sqls.filter((sql) => sql === 'BEGIN').length, 1, 'exactly one transaction');
});

test('mid-batch DB failure returns a bounded stable error, rolls back, leaves NO partial batch', async () => {
  const fake = makeFakeClient({ failOn: /INSERT INTO graph_lifecycle_annotations/ });
  const result = await upsertAnnotations(fake.client, [
    item(),
    item({ nodeId: 'docs/plan.md', authorityRef: 'task-2' }),
  ]);
  assert.equal(result.ok, false, 'DB failure must be caught, never thrown');
  if (result.ok) return;
  assert.equal(result.error, 'graph_annotation_store_failed');
  assert.equal(result.error.includes('fake client failure'), false, 'raw driver error must not leak');
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[sqls.length - 1], 'ROLLBACK', 'failure must ROLLBACK');
  assert.equal(sqls.includes('COMMIT'), false, 'failed batch must never COMMIT');
  assert.equal(fake.rows.length, 0, 'no partial batch may survive (atomic)');
});

// ---------------------------------------------------------------------------
// reconcileToNewDigest — copy / stale semantics
// ---------------------------------------------------------------------------

test('reconcile copies ACTIVE annotations whose node_id is in the new node set onto the new digest', async () => {
  const fake = makeFakeClient({
    rows: [
      fakeRow({ node_id: 'src/graph.ts', authority_ref: 'task-1' }),
      fakeRow({ node_id: 'src/graph.ts', tag_type: 'decision_link', authority_ref: 'DEC-001', authority_kind: 'decision' }),
    ],
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 2);
  assert.equal(result.staled, 0);
  assert.equal(result.examined, 2);
  const inserts = fake.calls.filter((call) => isAnnotationInsert(call.sql));
  assert.equal(inserts.length, 2);
  for (const insert of inserts) {
    assert.equal(insert.params[1], NEW_DIGEST, 'copy must target the NEW digest');
    assert.equal(insert.params[7], 'active', 'copied rows land as active');
    assert.match(insert.sql, /ON CONFLICT/);
    assert.match(insert.sql, /RETURNING id/);
  }
  assert.equal(fake.calls.some((call) => isAnnotationUpdate(call.sql)), false,
    'matching nodes must not be staled');
  // Old-digest rows are never deleted (auditable) and remain active.
  assert.equal(fake.rows.length, 4);
  assert.equal(fake.rows.filter((row) => row.graph_digest === OLD_DIGEST).length, 2);
  assert.equal(fake.rows.filter((row) => row.graph_digest === OLD_DIGEST).every((row) => row.status === 'active'), true);
});

test('reconcile marks ACTIVE annotations on ABSENT nodes stale ON THE OLD-DIGEST ROW (never copied)', async () => {
  const fake = makeFakeClient({
    rows: [fakeRow({ node_id: 'src/gone.ts', authority_ref: 'task-1' })],
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 0);
  assert.equal(result.staled, 1);
  const updates = fake.calls.filter((call) => isAnnotationUpdate(call.sql));
  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /stale_requires_revalidation/);
  assert.match(updates[0].sql, /RETURNING id/, 'stale effects counted from RETURNING');
  assert.equal(updates[0].params[1], OLD_DIGEST, 'stale must be applied to the OLD-digest row');
  assert.equal(fake.calls.some((call) => isAnnotationInsert(call.sql)), false,
    'absent-node annotation must NOT be copied to the new digest');
  const oldRow = fake.rows.find((row) => row.graph_digest === OLD_DIGEST);
  assert.ok(oldRow);
  assert.equal(oldRow.status, 'stale_requires_revalidation');
  assert.equal(fake.rows.length, 1, 'old-digest row is never deleted');
});

test('stale rows are NEVER copied forward — no auto-revival (SQL filter + in-code guard)', async () => {
  const fake = makeFakeClient({ rows: [fakeRow({ node_id: 'src/back-again.ts', status: 'stale_requires_revalidation' })], leakStaleRowsInSelect: true });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/back-again.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 0, 'a stale row whose node re-appears must NOT be revived/copied');
  assert.equal(result.staled, 0, 'an already-stale row must not be re-staled');
  assert.equal(fake.calls.some((call) => isAnnotationInsert(call.sql)), false);
  const selectCall = fake.calls.find((call) => isAnnotationSelect(call.sql));
  assert.ok(selectCall);
  assert.match(selectCall.sql, /status = 'active'/, 'the copy source SELECT must filter status = active');
  assert.equal(fake.rows[0].status, 'stale_requires_revalidation', 'stale row stays stale');
});

test('reconcile copy never reactivates an existing STALE destination row on the new digest', async () => {
  // Active source on OLD digest; a pre-existing STALE destination on NEW
  // digest shares the same unique key. The copy must be INERT against the
  // stale destination: never flip it to active, never bump updated_at, and
  // report copied=0 (no effect). This is distinct from a fresh/absent
  // destination, which IS created as active.
  const fake = makeFakeClient({
    rows: [
      fakeRow({ id: 1, node_id: 'src/graph.ts', authority_ref: 'task-1', graph_digest: OLD_DIGEST, status: 'active' }),
      fakeRow({ id: 2, node_id: 'src/graph.ts', authority_ref: 'task-1', tag_type: 'task_link', authority_kind: 'task', graph_digest: NEW_DIGEST, status: 'stale_requires_revalidation' }),
    ],
  });
  const staleDestBefore = { ...fake.rows[1] };
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 0, 'copy onto a stale destination is INERT — counted as zero new effect');
  const staleDest = fake.rows.find((row) => row.graph_digest === NEW_DIGEST && row.authority_ref === 'task-1');
  assert.ok(staleDest, 'stale destination must still exist');
  assert.equal(staleDest.status, 'stale_requires_revalidation', 'stale destination must NOT be reactivated to active');
  assert.equal(staleDest.updated_at, staleDestBefore.updated_at, 'stale destination updated_at must not be bumped');
  assert.equal(fake.rows.length, 2, 'no extra row created — the stale destination was not duplicated');
  // The copy must use a reconcile-specific statement, NOT the upsert (which
  // would DO UPDATE SET status = active and reactivate the stale row).
  const inserts = fake.calls.filter((call) => isAnnotationInsert(call.sql));
  const copyInserts = inserts.filter((call) => call.params[1] === NEW_DIGEST);
  assert.equal(copyInserts.length, 1, 'exactly one copy attempt onto the new digest');
  assert.match(copyInserts[0].sql, /ON CONFLICT .* DO NOTHING/, 'reconcile copy must DO NOTHING on conflict — never update a stale destination');
  assert.equal(copyInserts[0].sql.includes('DO UPDATE SET'), false, 'reconcile copy must NOT carry a DO UPDATE SET');
});

test('reconcile copy DOES create a fresh active destination when none exists (legitimate copy)', async () => {
  const fake = makeFakeClient({
    rows: [
      fakeRow({ id: 1, node_id: 'src/graph.ts', authority_ref: 'task-1', graph_digest: OLD_DIGEST, status: 'active' }),
      // No destination row on NEW digest for this key.
    ],
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 1, 'absent destination → brand-new active copy is a real effect');
  const freshDest = fake.rows.find((row) => row.graph_digest === NEW_DIGEST);
  assert.ok(freshDest);
  assert.equal(freshDest.status, 'active');
  assert.equal(freshDest.authority_ref, 'task-1');
});

test('an annotation whose authority was SUPERSEDED is staled on the old row, never copied', async () => {
  const fake = makeFakeClient({
    rows: [
      fakeRow({ node_id: 'src/graph.ts', authority_ref: 'task-1' }),
      fakeRow({ node_id: 'src/graph.ts', tag_type: 'decision_link', authority_ref: 'DEC-OLD', authority_kind: 'decision' }),
    ],
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: (ref) =>
      ref === 'DEC-OLD' ? { resolvable: true, state: 'superseded' } : { resolvable: true, state: 'active' },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 1, 'only the still-active authority is copied');
  assert.equal(result.staled, 1, 'the superseded authority is staled on its OLD-digest row');
  const inserts = fake.calls.filter((call) => isAnnotationInsert(call.sql));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].params[4], 'task-1', 'only the active authority_ref is copied forward');
  const superseded = fake.rows.find((row) => row.authority_ref === 'DEC-OLD');
  assert.equal(superseded?.graph_digest, OLD_DIGEST, 'superseded authority stays on the old digest');
  assert.equal(superseded?.status, 'stale_requires_revalidation');
});

test('resolveAuthority receives the (ref, kind) pair from the old-digest row', async () => {
  const fake = makeFakeClient({
    rows: [fakeRow({ tag_type: 'decision_link', authority_ref: 'DEC-001', authority_kind: 'decision' })],
  });
  const seen: Array<[string, string]> = [];
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: (ref, kind) => {
      seen.push([ref, kind]);
      return { resolvable: true, state: 'active' };
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(seen, [['DEC-001', 'decision']]);
  assert.equal(result.copied, 1);
});

test('replaying the same reconcile is inert: same end state, zero new effects, updated_at unchanged', async () => {
  const fake = makeFakeClient({
    rows: [
      fakeRow({ node_id: 'src/graph.ts', authority_ref: 'task-1' }),
      fakeRow({ node_id: 'src/gone.ts', authority_ref: 'task-2' }),
    ],
  });
  const newNodeIds = new Set(['src/graph.ts']);
  const first = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds,
    resolveAuthority: activeResolver,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.copied, 1);
  assert.equal(first.staled, 1);
  const afterFirst = fake.rows.map((row) => ({ ...row }));
  const second = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds,
    resolveAuthority: activeResolver,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.copied, 0, 'replay must report ZERO new copy effects');
  assert.equal(second.staled, 0, 'replay must report ZERO new stale effects');
  assert.equal(fake.rows.length, afterFirst.length, 'replay must not add rows');
  assert.deepEqual(fake.rows, afterFirst, 'replay must converge to the identical end state (incl. updated_at)');
});

test('missing or empty newNodeIds (unreadable graph.json) refuses with zero writes', async () => {
  for (const badNodes of [null, undefined, new Set<string>(), [] as string[]]) {
    const fake = makeFakeClient({ rows: [fakeRow()] });
    const result = await reconcileToNewDigest(fake.client, {
      projectId: PROJECT_ID,
      oldDigest: OLD_DIGEST,
      newDigest: NEW_DIGEST,
      newNodeIds: badNodes as ReadonlySet<string> | readonly string[] | null,
      resolveAuthority: activeResolver,
    });
    assert.equal(result.ok, false, `newNodeIds=${JSON.stringify(badNodes)} must refuse`);
    if (result.ok) return;
    assert.match(result.error, /graph_unreadable/);
    assert.equal(fake.calls.length, 0, 'refusal must perform ZERO calls — never invents nodes, never advances anything');
    assert.equal(fake.rows.length, 1);
    assert.equal(fake.rows[0].status, 'active', 'existing rows untouched');
  }
});

test('invalid reconcile arguments refuse with bounded errors before any SQL', async () => {
  for (const bad of [
    { projectId: '', oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST },
    { projectId: PROJECT_ID, oldDigest: 'not-a-digest', newDigest: NEW_DIGEST },
    { projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: 'zzz' },
    { projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, afterId: 'not-a-cursor' },
  ] as const) {
    const fake = makeFakeClient({ rows: [fakeRow()] });
    const result = await reconcileToNewDigest(fake.client, {
      ...bad,
      newNodeIds: new Set(['src/graph.ts']),
      resolveAuthority: activeResolver,
    } as Parameters<typeof reconcileToNewDigest>[1]);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.ok(/invalid_|graph_unreadable/.test(result.error), `bounded error code expected, got ${result.error}`);
    assert.equal(fake.calls.length, 0);
  }
});

test('missing resolveAuthority returns authority_resolver_required before BEGIN/SQL (runtime JS guard)', async () => {
  const fake = makeFakeClient({ rows: [fakeRow()] });
  // Deliberately bypass the compile-time requirement: this module can be
  // called from untyped JS, so the runtime guard must still fire.
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    // resolveAuthority intentionally omitted
  } as unknown as Parameters<typeof reconcileToNewDigest>[1]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'authority_resolver_required');
  assert.equal(fake.calls.length, 0, 'must refuse before BEGIN/SQL');
});

test('resolveAuthority may be async (Promise) and is awaited', async () => {
  const fake = makeFakeClient({
    rows: [
      fakeRow({ node_id: 'src/graph.ts', authority_ref: 'task-1' }),
      fakeRow({ node_id: 'src/graph.ts', tag_type: 'decision_link', authority_ref: 'DEC-OLD', authority_kind: 'decision' }),
    ],
  });
  const seen: Array<[string, string]> = [];
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: (ref, kind) => {
      seen.push([ref, kind]);
      return Promise.resolve(
        ref === 'DEC-OLD' ? { resolvable: true, state: 'superseded' } : { resolvable: true, state: 'active' },
      );
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 1, 'async-resolved active authority copied');
  assert.equal(result.staled, 1, 'async-resolved superseded authority staled');
  assert.deepEqual(seen, [['task-1', 'task'], ['DEC-OLD', 'decision']]);
});

test('a resolveAuthority that throws rolls back the page and returns a bounded stable error', async () => {
  const fake = makeFakeClient({ rows: [fakeRow({ node_id: 'src/graph.ts' })] });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: () => { throw new Error('resolver blew up'); },
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'graph_annotation_store_failed', 'resolver throw → bounded code, no message leak');
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls.includes('ROLLBACK'), true, 'resolver throw must roll back the page');
  assert.equal(sqls.includes('COMMIT'), false);
  assert.equal(fake.rows.length, 1, 'state restored — no partial page');
  assert.equal(fake.rows[0].status, 'active', 'old row untouched after rollback');
});

test('unresolvable authority (resolvable=false) is staled, never copied', async () => {
  const fake = makeFakeClient({
    rows: [fakeRow({ node_id: 'src/graph.ts', authority_ref: 'task-ghost' })],
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID,
    oldDigest: OLD_DIGEST,
    newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: () => ({ resolvable: false, state: 'active' }),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.copied, 0, 'unresolvable authority must not be copied');
  assert.equal(result.staled, 1, 'unresolvable authority is staled on the old row');
  assert.equal(fake.rows[0].graph_digest, OLD_DIGEST);
  assert.equal(fake.rows[0].status, 'stale_requires_revalidation');
});

// ---------------------------------------------------------------------------
// reconcileToNewDigest — transaction, lock, and failure boundary
// ---------------------------------------------------------------------------

test('reconcile runs inside ONE transaction under the ratified advisory lock, ordered BEGIN → lock → work → COMMIT', async () => {
  const fake = makeFakeClient({ rows: [fakeRow({ node_id: 'src/gone.ts' })] });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  const sqls = fake.calls.map((call) => call.sql);
  const begin = sqls.indexOf('BEGIN');
  const lockTimeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sqls.findIndex((sql) => /^SELECT pg_advisory_xact_lock/.test(sql));
  const select = sqls.findIndex((sql) => isAnnotationSelect(sql));
  const update = sqls.findIndex((sql) => isAnnotationUpdate(sql));
  const commit = sqls.indexOf('COMMIT');
  assert.ok(begin >= 0, 'must BEGIN');
  assert.ok(lockTimeout > begin, 'lock timeout must be set after BEGIN');
  assert.ok(lock > lockTimeout, 'advisory lock must be taken after the timeout is set');
  assert.ok(sqls[lock].includes(RECONCILE_ADVISORY_LOCK), `lock must be ${RECONCILE_ADVISORY_LOCK}`);
  assert.ok(select > lock, 'work must happen after the lock');
  assert.ok(update > select, 'stale writes follow the copy source read');
  assert.ok(commit > update, 'COMMIT must come last');
  assert.equal(sqls[sqls.length - 1], 'COMMIT');
  assert.equal(sqls.includes('ROLLBACK'), false, 'no ROLLBACK on the success path');
  assert.equal(sqls.filter((sql) => sql === 'BEGIN').length, 1, 'exactly one transaction');
});

test('a mid-reconcile DB failure returns a bounded stable error and rolls back (no partial reconcile)', async () => {
  const fake = makeFakeClient({
    rows: [fakeRow({ node_id: 'src/graph.ts' })],
    failOn: /INSERT INTO graph_lifecycle_annotations/,
  });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, false, 'DB failure must be caught and returned, never thrown');
  if (result.ok) return;
  assert.equal(result.error, 'graph_annotation_store_failed');
  assert.equal(result.error.includes('fake client failure'), false, 'raw driver error must not leak');
  const sqls = fake.calls.map((call) => call.sql);
  assert.equal(sqls[sqls.length - 1], 'ROLLBACK', 'failure must ROLLBACK');
  assert.equal(sqls.includes('COMMIT'), false, 'failed reconcile must never COMMIT');
  assert.equal(fake.rows.length, 1, 'in-memory state restored — no partial reconcile survived');
  assert.equal(fake.rows[0].graph_digest, OLD_DIGEST, 'old row untouched');
});

// ---------------------------------------------------------------------------
// reconcileToNewDigest — keyset continuation (bounded but continuable)
// ---------------------------------------------------------------------------

function paginationFixture(count: number): FakeRow[] {
  return Array.from({ length: count }, (_, i) =>
    fakeRow({ node_id: `src/file-${i}.ts`, authority_ref: `task-${i}` }));
}

test('page 1 of a >limit dataset returns a nextCursor and reports truncation honestly', async () => {
  const rows = paginationFixture(RECONCILE_BATCH_LIMIT + 1);
  const fake = makeFakeClient({ rows });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']), // every node absent → all staled
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.examined, RECONCILE_BATCH_LIMIT, 'processes exactly the limit, not the lookahead row');
  assert.equal(result.truncated, true, 'must report that more rows remain');
  assert.ok(result.nextCursor, 'must hand back a continuation cursor');
  const expectedCursor = String([...rows].sort((l, r) => l.id - r.id)[RECONCILE_BATCH_LIMIT - 1].id);
  assert.equal(result.nextCursor, expectedCursor, 'cursor = id of the last PROCESSED row');
  assert.equal(result.copied + result.staled, RECONCILE_BATCH_LIMIT);
  const select = fake.calls.find((call) => isAnnotationSelect(call.sql));
  assert.ok(select);
  assert.match(select.sql, /id > \$3/, 'keyset predicate must be present');
  assert.match(select.sql, /ORDER BY id ASC/, 'must keyset-order by id, not by node_id');
  assert.equal(select.params[2], '0', 'fresh call cursor is 0');
  assert.equal(select.params[3], RECONCILE_BATCH_LIMIT + 1, 'SELECT fetches limit+1 for the lookahead');
});

test('page 2 with the returned cursor reaches the rows beyond the first page', async () => {
  const rows = paginationFixture(RECONCILE_BATCH_LIMIT + 1);
  const fake = makeFakeClient({ rows });
  const newNodeIds = new Set(['src/graph.ts']);
  const page1 = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds,
    resolveAuthority: activeResolver,
  });
  assert.equal(page1.ok, true);
  if (!page1.ok) return;
  assert.ok(page1.nextCursor);
  const page2 = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST, newNodeIds,
    afterId: page1.nextCursor,
    resolveAuthority: activeResolver,
  });
  assert.equal(page2.ok, true);
  if (!page2.ok) return;
  assert.equal(page2.examined, 1, 'only the row past the cursor remains');
  assert.equal(page2.truncated, false, 'no rows remain after page 2');
  assert.equal(page2.nextCursor, null, 'null cursor signals completion');
  const lastRow = [...rows].sort((l, r) => l.id - r.id)[RECONCILE_BATCH_LIMIT];
  assert.equal(page2.staled, 1, 'the previously unreachable row 501 is now processed');
  assert.equal(fake.rows.find((row) => row.id === lastRow.id)?.status, 'stale_requires_revalidation');
  const select = fake.calls.filter((call) => isAnnotationSelect(call.sql)).pop();
  assert.ok(select);
  assert.equal(select.params[2], page1.nextCursor, 'page 2 SELECT must key off the cursor');
});

test('replaying page 1 never claims reconciliation complete', async () => {
  // Nodes MATCH (copied, stay active) so a fresh-cursor replay re-reads the
  // same page — it must still report truncation, never "all done".
  const matchingNodes = new Set(Array.from({ length: RECONCILE_BATCH_LIMIT + 1 }, (_, i) => `src/file-${i}.ts`));
  const fake = makeFakeClient({ rows: paginationFixture(RECONCILE_BATCH_LIMIT + 1) });
  const args = {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST,
    newNodeIds: matchingNodes,
    resolveAuthority: activeResolver,
  };
  const first = await reconcileToNewDigest(fake.client, args);
  const replay = await reconcileToNewDigest(fake.client, args);
  assert.equal(first.ok, true);
  assert.equal(replay.ok, true);
  if (!first.ok || !replay.ok) return;
  assert.equal(replay.truncated, true, 'replaying page 1 still reports truncation (rows remain)');
  assert.notEqual(replay.nextCursor, null, 'replaying page 1 still yields a cursor — never "complete"');
  assert.equal(replay.copied, 0, 'page-1 replay produces zero new effects (already applied, IS DISTINCT FROM)');
});

test('a small dataset completes in one page with a null cursor', async () => {
  const fake = makeFakeClient({ rows: paginationFixture(3) });
  const result = await reconcileToNewDigest(fake.client, {
    projectId: PROJECT_ID, oldDigest: OLD_DIGEST, newDigest: NEW_DIGEST,
    newNodeIds: new Set(['src/graph.ts']),
    resolveAuthority: activeResolver,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.examined, 3);
  assert.equal(result.truncated, false);
  assert.equal(result.nextCursor, null);
});
