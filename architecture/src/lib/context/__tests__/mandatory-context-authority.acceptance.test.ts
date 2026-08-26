import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  ingestMandatoryContextAttestation,
  rebuildMandatoryContextHeads,
  resolveMandatoryContextSnapshot,
} from '../mandatory-context-store.js';
import { MANDATORY_CONTEXT_SOURCE_MAX } from '../mandatory-context-authority.js';
import { composeMandatoryOrientationProjection } from '../mandatory-orientation-projection.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const stamp = () => new Date().toISOString();
const make = (projectId: string, kind: string, recordId: string, version: number, digest: string, availability = 'current', key: string = randomUUID()) => ({
  projectId, kind, recordId, version, digest, digestSchemaVersion: 'mandatory-context-digest/v1', availability,
  sourceProvenance: 'trusted-host', sourceEventId: `event-${key}`, idempotencyKey: key,
  occurredAt: stamp(), receivedAt: stamp(),
});
function status(result: Awaited<ReturnType<typeof ingestMandatoryContextAttestation>>): string {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.status : '';
}
function error(result: Awaited<ReturnType<typeof ingestMandatoryContextAttestation>>): string {
  assert.equal(result.ok, false, JSON.stringify(result));
  return result.ok ? '' : result.error;
}

test('suite is registered as guarded PostgreSQL acceptance', async () => {
  const { POSTGRES_SUITES, classifySuite } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/context/__tests__/mandatory-context-authority.acceptance.test.ts';
  assert.ok(POSTGRES_SUITES.includes(name));
  assert.equal(classifySuite(name), 'postgres');
});

test('real PostgreSQL enforces replay, version, recovery, isolation, rollback, rebuild, concurrency, and cap+1', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const other = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const first = make(project, 'active_task', 'task-1', 1, 'a'.repeat(64));
    assert.equal(status(await ingestMandatoryContextAttestation(first, { databaseUrl })), 'appended');
    assert.equal(status(await ingestMandatoryContextAttestation(first, { databaseUrl })), 'deduped');
    assert.equal(error(await ingestMandatoryContextAttestation({ ...first, digest: 'b'.repeat(64) }, { databaseUrl })), 'idempotency_conflict');
    assert.equal(error(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 1, 'b'.repeat(64)), { databaseUrl })), 'version_conflict');
    assert.equal(error(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 3, 'b'.repeat(64)), { databaseUrl })), 'version_conflict');
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 2, 'b'.repeat(64)), { databaseUrl })), 'appended');
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 2, 'b'.repeat(64), 'stale'), { databaseUrl })), 'appended');
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 2, 'b'.repeat(64), 'current'), { databaseUrl })), 'appended');
    assert.equal(error(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 2, 'c'.repeat(64), 'current'), { databaseUrl })), 'version_conflict');

    for (const [kind, id, ch] of [['acceptance_criterion','criterion-1','c'],['scope_bound','scope-1','d'],['stop_condition','stop-1','e']] as const) {
      assert.equal(status(await ingestMandatoryContextAttestation(make(project, kind, id, 1, ch.repeat(64)), { databaseUrl })), 'appended');
    }
    await ingestMandatoryContextAttestation(make(other, 'active_task', 'foreign', 1, 'f'.repeat(64)), { databaseUrl });
    const snap = await resolveMandatoryContextSnapshot(project, { databaseUrl });
    assert.equal(snap.ok, true);
    if (snap.ok) {
      assert.equal(snap.sources.length, 4);
      assert.ok(snap.sources.every((source) => source.projectId === project));
      assert.match(snap.sourceStateDigest, /^sha256:[a-f0-9]{64}$/);
    }

    // Production seam proof: the real resolver reads these PostgreSQL heads and
    // the enabled caller delivers every mandatory identity to the compiler.
    const compiled = await composeMandatoryOrientationProjection(
      { projectId: project, databaseUrl },
      { env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' } },
    );
    assert.notEqual(compiled, null);
    assert.notEqual(compiled, false);
    if (!compiled) throw new Error('unreachable');
    assert.equal(compiled.compiled.records.length, 4);
    assert.deepEqual(
      compiled.compiled.records.map((record) => record.recordId).sort(),
      ['criterion-1', 'scope-1', 'stop-1', 'task-1'],
    );
    assert.equal(compiled.compiled.records.every((record) => record.priority === 'P0'), true);

    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]);
    assert.equal(((await rebuildMandatoryContextHeads(project, { databaseUrl })).ok ? 'rebuilt' : ''), 'rebuilt');
    assert.equal((await resolveMandatoryContextSnapshot(project, { databaseUrl })).ok, true);

    const concurrent = make(project, 'acceptance_criterion', 'criterion-race', 1, '9'.repeat(64));
    const raced = await Promise.all(Array.from({ length: 8 }, () => ingestMandatoryContextAttestation(concurrent, { databaseUrl })));
    assert.equal(raced.filter((item) => item.ok && item.status === 'appended').length, 1);
    assert.equal(raced.filter((item) => item.ok && item.status === 'deduped').length, 7);

    const before = await client.query('SELECT count(*)::int AS n FROM mandatory_context_events WHERE project_id=$1', [project]);
    const failed = await ingestMandatoryContextAttestation(make(project, 'scope_bound', 'scope-1', 9, '8'.repeat(64)), { databaseUrl });
    assert.equal(error(failed), 'version_conflict');
    const after = await client.query('SELECT count(*)::int AS n FROM mandatory_context_events WHERE project_id=$1', [project]);
    assert.equal(after.rows[0].n, before.rows[0].n);

    for (let i = 0; i < MANDATORY_CONTEXT_SOURCE_MAX; i += 1) {
      await ingestMandatoryContextAttestation(make(project, 'acceptance_criterion', `bulk-${i}`, 1, i.toString(16).padStart(64, '0')), { databaseUrl });
    }
    const overflow = await resolveMandatoryContextSnapshot(project, { databaseUrl });
    assert.deepEqual(overflow, { ok: false, error: 'source_limit_exceeded' });
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = ANY($1::text[])', [[project, other]]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = ANY($1::text[])', [[project, other]]).catch(() => undefined);
    await client.end();
  }
});

test('ingest and rebuild contend for one shared project-level fencing lock', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  const fence = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  await fence.connect();
  try {
    await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl });
    await ingestMandatoryContextAttestation(make(project, 'acceptance_criterion', 'criterion-1', 1, 'b'.repeat(64)), { databaseUrl });

    // Hold the project's exact lock ROW from an outside session. If ingest and
    // rebuild did not fence on this same row, at least one would sail past, so
    // blocking is the deterministic proof that they share one fence.
    await fence.query('BEGIN');
    await fence.query(
      'INSERT INTO public.mandatory_context_project_locks (project_id) VALUES ($1) ON CONFLICT (project_id) DO NOTHING',
      [project],
    );
    await fence.query('SELECT project_id FROM public.mandatory_context_project_locks WHERE project_id=$1 FOR UPDATE', [project]);

    let ingestSettled = false;
    let rebuildSettled = false;
    const ingesting = ingestMandatoryContextAttestation(make(project, 'scope_bound', 'scope-1', 1, 'c'.repeat(64)), { databaseUrl })
      .then((result) => { ingestSettled = true; return result; });
    const rebuilding = rebuildMandatoryContextHeads(project, { databaseUrl })
      .then((result) => { rebuildSettled = true; return result; });

    await new Promise((settle) => setTimeout(settle, 750));
    assert.equal(ingestSettled, false, 'ingest must block on the shared project fence');
    assert.equal(rebuildSettled, false, 'rebuild must block on the same shared project fence');

    await fence.query('ROLLBACK');
    assert.equal(status(await ingesting), 'appended');
    assert.equal((await rebuilding).ok, true);

    // Whichever order the fence released them in, rebuild's DELETE never
    // stranded a head: all three kinds survive.
    const snapshot = await resolveMandatoryContextSnapshot(project, { databaseUrl });
    assert.equal(snapshot.ok, true);
    if (snapshot.ok) assert.equal(snapshot.sources.length, 3);
    const heads = await client.query('SELECT count(*)::int AS n FROM mandatory_context_heads WHERE project_id=$1', [project]);
    assert.equal(heads.rows[0].n, 3);
  } finally {
    await fence.query('ROLLBACK').catch(() => undefined);
    await fence.end().catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.end();
  }
});

test('validation total/fail-closed: revoked/hostile Proxy throws no exception', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // Hostile proxy that throws on ownKeys
    const hostileObject = new Proxy(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64)), {
      ownKeys: () => { throw new Error('hostile ownKeys'); },
      getPrototypeOf: () => null,
      isExtensible: () => false,
    });

    // Should fail closed, not throw
    const result = await ingestMandatoryContextAttestation(hostileObject as any, { databaseUrl });
    assert.equal(result.ok, false);

    // Revoked proxy at every position
    const revokedProxy = Proxy.revocable(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64)), {});
    revokedProxy.revoke();
    const revokeResult = await ingestMandatoryContextAttestation(revokedProxy.proxy as any, { databaseUrl });
    assert.equal(revokeResult.ok, false);

    // Symbol keys should fail closed
    const symbolKeyObj = make(project, 'active_task', 'task-1', 1, 'a'.repeat(64));
    Object.defineProperty(symbolKeyObj, Symbol('secret'), { value: 'exposed', enumerable: true });
    const symbolResult = await ingestMandatoryContextAttestation(symbolKeyObj as any, { databaseUrl });
    assert.equal(symbolResult.ok, false);
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.end();
  }
});

test('rebuild input validation parity with resolve: rejects invalid projectId before query', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;

  // Invalid projectId patterns
  const invalidIds = ['', 'a'.repeat(161), 'has space', 'has/slash'];
  for (const badId of invalidIds) {
    const rebuildResult = await rebuildMandatoryContextHeads(badId, { databaseUrl });
    assert.equal(rebuildResult.ok, false);
  }

  // Valid projectId still works
  const validResult = await rebuildMandatoryContextHeads(project, { databaseUrl });
  assert.equal(validResult.ok, true);
});

test('exact decimal identity holds for event_sequence and watermark past 2 ** 53', { skip }, async () => {
  assert.ok(databaseUrl);
  const first = `mandatory-${randomUUID()}`;
  const second = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const restore = await client.query("SELECT last_value FROM mandatory_context_events_event_sequence_seq");
  try {
    // Two consecutive sequences straddling MAX_SAFE_INTEGER: 2**53+1 and 2**53+2
    // both narrow to 9007199254740992 through a JS number.
    await client.query("ALTER SEQUENCE mandatory_context_events_event_sequence_seq RESTART WITH 9007199254740993");
    assert.equal(status(await ingestMandatoryContextAttestation(make(first, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl })), 'appended');
    assert.equal(status(await ingestMandatoryContextAttestation(make(second, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl })), 'appended');

    const rows = await client.query(
      'SELECT project_id, event_sequence::TEXT AS sequence FROM mandatory_context_events WHERE project_id = ANY($1::text[]) ORDER BY event_sequence',
      [[first, second]],
    );
    assert.deepEqual(rows.rows.map((row: any) => row.sequence), ['9007199254740993', '9007199254740994']);

    const firstSnapshot = await resolveMandatoryContextSnapshot(first, { databaseUrl });
    const secondSnapshot = await resolveMandatoryContextSnapshot(second, { databaseUrl });
    assert.equal(firstSnapshot.ok, true);
    assert.equal(secondSnapshot.ok, true);
    if (firstSnapshot.ok && secondSnapshot.ok) {
      assert.equal(firstSnapshot.watermark, '9007199254740993');
      assert.equal(secondSnapshot.watermark, '9007199254740994');
      // Head metadata is identical apart from projectId and lineage, so equal
      // digests would prove the sequence collapsed through a JS number.
      assert.notEqual(firstSnapshot.sourceStateDigest, secondSnapshot.sourceStateDigest);
    }
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = ANY($1::text[])', [[first, second]]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = ANY($1::text[])', [[first, second]]).catch(() => undefined);
    await client.query(`ALTER SEQUENCE mandatory_context_events_event_sequence_seq RESTART WITH ${String(BigInt(restore.rows[0].last_value) + 1n)}`).catch(() => undefined);
    await client.end();
  }
});

test('watermark is the highest NUMERIC event sequence across a decimal width change', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const restore = await client.query('SELECT last_value FROM mandatory_context_events_event_sequence_seq');
  try {
    // 9 -> 10 is the narrowest case where text ordering disagrees with numeric
    // ordering: MAX(seq::TEXT) picks '9', MAX(seq)::TEXT picks '10'.
    await client.query('ALTER SEQUENCE mandatory_context_events_event_sequence_seq RESTART WITH 9');
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl })), 'appended');
    const atNine = await resolveMandatoryContextSnapshot(project, { databaseUrl });
    assert.equal(atNine.ok, true);
    if (atNine.ok) assert.equal(atNine.watermark, '9');

    // A second event in the same project crosses to two digits.
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'acceptance_criterion', 'criterion-1', 1, 'b'.repeat(64)), { databaseUrl })), 'appended');
    const sequences = await client.query(
      'SELECT event_sequence::TEXT AS sequence FROM mandatory_context_events WHERE project_id=$1 ORDER BY event_sequence',
      [project],
    );
    assert.deepEqual(sequences.rows.map((row: any) => row.sequence), ['9', '10']);

    const atTen = await resolveMandatoryContextSnapshot(project, { databaseUrl });
    assert.equal(atTen.ok, true);
    if (atTen.ok) {
      // Lexicographic MAX would report '9' here and claim the state never moved.
      assert.equal(atTen.watermark, '10');
      assert.notEqual(atTen.sourceStateDigest, atNine.ok ? atNine.sourceStateDigest : '');
    }

    // The same disagreement at every later width boundary.
    for (const boundary of ['99', '999', '9999']) {
      const widthProject = `mandatory-${randomUUID()}`;
      await client.query(`ALTER SEQUENCE mandatory_context_events_event_sequence_seq RESTART WITH ${boundary}`);
      await ingestMandatoryContextAttestation(make(widthProject, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl });
      await ingestMandatoryContextAttestation(make(widthProject, 'scope_bound', 'scope-1', 1, 'c'.repeat(64)), { databaseUrl });
      const crossed = await resolveMandatoryContextSnapshot(widthProject, { databaseUrl });
      assert.equal(crossed.ok, true);
      if (crossed.ok) assert.equal(crossed.watermark, String(BigInt(boundary) + 1n), `width boundary ${boundary}`);
      await client.query('DELETE FROM mandatory_context_heads WHERE project_id=$1', [widthProject]).catch(() => undefined);
      await client.query('DELETE FROM mandatory_context_events WHERE project_id=$1', [widthProject]).catch(() => undefined);
    }
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query(`ALTER SEQUENCE mandatory_context_events_event_sequence_seq RESTART WITH ${String(BigInt(restore.rows[0].last_value) + 1n)}`).catch(() => undefined);
    await client.end();
  }
});

test('fencing is an exact per-project lock ROW, not a lossy hash of the project id', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // A migration-owned lock table makes the fence exact. hashtext() maps every
    // project id into 32 bits, so distinct projects CAN share a lock and
    // serialize against each other -- project isolation is a stated law here.
    const table = await client.query(
      "SELECT to_regclass('public.mandatory_context_project_locks') IS NOT NULL AS present",
    );
    assert.equal(table.rows[0].present, true, 'migration must own an exact project lock table');

    // The store must fence on that row, not on a hashed advisory key.
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const source = readFileSync(fileURLToPath(new URL('../mandatory-context-store.ts', import.meta.url)), 'utf8');
    assert.doesNotMatch(source, /hashtext/, 'lock key must not be a 32-bit hash of the project id');
    assert.match(source, /mandatory_context_project_locks/);

    // Two DISTINCT projects must never block each other.
    const left = `mandatory-${randomUUID()}`;
    const right = `mandatory-${randomUUID()}`;
    const holder = new pg.Client({ connectionString: databaseUrl });
    await holder.connect();
    // Every racing ingestion is tracked so it can be settled before the test
    // returns: an abandoned promise keeps a transaction (and the runner) open.
    const pending: Array<Promise<unknown>> = [];
    const settled = async (label: string, work: Promise<unknown>, ms: number) => {
      pending.push(work);
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          work.then(() => 'completed').catch(() => 'failed'),
          new Promise<string>((settle) => { timer = setTimeout(() => settle('blocked'), ms); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        void label;
      }
    };
    try {
      assert.equal(status(await ingestMandatoryContextAttestation(make(left, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl })), 'appended');
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM public.mandatory_context_project_locks WHERE project_id=$1 FOR UPDATE', [left]);

      // Holding left's lock row must not delay right's ingestion.
      assert.equal(
        await settled('independent', ingestMandatoryContextAttestation(make(right, 'active_task', 'task-1', 1, 'b'.repeat(64)), { databaseUrl }), 3000),
        'completed',
        'distinct projects must not share a fence',
      );

      // The same project's lock row still serializes.
      assert.equal(
        await settled('contended', ingestMandatoryContextAttestation(make(left, 'acceptance_criterion', 'criterion-1', 1, 'c'.repeat(64)), { databaseUrl }), 1500),
        'blocked',
        'same project must serialize on its lock row',
      );
    } finally {
      // Release the fence FIRST so any blocked ingestion can finish, then wait
      // for it; otherwise its connection outlives the test.
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end().catch(() => undefined);
      await Promise.allSettled(pending);
      for (const project of [left, right]) {
        await client.query('DELETE FROM public.mandatory_context_heads WHERE project_id=$1', [project]).catch(() => undefined);
        await client.query('DELETE FROM public.mandatory_context_events WHERE project_id=$1', [project]).catch(() => undefined);
        await client.query('DELETE FROM public.mandatory_context_project_locks WHERE project_id=$1', [project]).catch(() => undefined);
      }
    }
  } finally {
    await client.end();
  }
});

test('exact idempotency conflict under shared lock: cross-kind rejection', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // One idempotency key is scoped to the project, not to a kind: reusing it
    // under a different kind is a conflict, not a second admitted record.
    const sameKey = `test-${randomUUID()}`;
    const original = make(project, 'active_task', 'task-1', 1, 'a'.repeat(64), 'current', sameKey);
    assert.equal(status(await ingestMandatoryContextAttestation(original, { databaseUrl })), 'appended');

    const conflict = await ingestMandatoryContextAttestation(
      { ...original, kind: 'acceptance_criterion', recordId: 'criterion-2', version: 2, digest: 'b'.repeat(64) },
      { databaseUrl },
    );
    assert.equal(error(conflict), 'idempotency_conflict');

    // First write wins; the conflicting attempt leaves nothing behind.
    const count = await client.query('SELECT count(*)::int AS n FROM mandatory_context_events WHERE project_id=$1 AND idempotency_key=$2', [project, sameKey]);
    assert.equal(count.rows[0].n, 1);
    const heads = await client.query('SELECT count(*)::int AS n FROM mandatory_context_heads WHERE project_id=$1', [project]);
    assert.equal(heads.rows[0].n, 1);

    // Byte-identical replay of the admitted attestation dedupes.
    assert.equal(status(await ingestMandatoryContextAttestation(original, { databaseUrl })), 'deduped');
    // A same-key replay differing only in timestamp is NOT the same event.
    assert.equal(error(await ingestMandatoryContextAttestation({ ...original, occurredAt: '2020-01-01T00:00:00.000Z' }, { databaseUrl })), 'idempotency_conflict');
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.end();
  }
});

test('PostgreSQL itself refuses unbounded and out-of-alphabet identifiers', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const insert = `INSERT INTO mandatory_context_events
    (project_id, context_kind, record_id, version, digest, digest_schema_version, availability, source_provenance, source_event_id, idempotency_key, occurred_at, received_at)
    VALUES ($1,'active_task',$2,1,$3,'mandatory-context-digest/v1','current',$4,$5,$6,NOW(),NOW())`;
  const digest = 'a'.repeat(64);
  try {
    // Baseline: a fully in-bounds row is accepted, so every refusal below is
    // attributable to the identifier under test and not to the fixture.
    await client.query(insert, [project, 'task-1', digest, 'trusted-host', 'event-1', 'idem-1']);

    const rejections: Array<[string, string[]]> = [
      ['project_id over 160', ['p'.repeat(161), 'task-x', digest, 'trusted-host', 'event-x1', 'idem-x1']],
      ['record_id over 160', [project, 'r'.repeat(161), digest, 'trusted-host', 'event-x2', 'idem-x2']],
      ['source_provenance over 160', [project, 'task-x', digest, 's'.repeat(161), 'event-x3', 'idem-x3']],
      ['source_event_id over 160', [project, 'task-x', digest, 'trusted-host', 'e'.repeat(161), 'idem-x4']],
      ['idempotency_key over 160', [project, 'task-x', digest, 'trusted-host', 'event-x5', 'k'.repeat(161)]],
      ['project_id empty', ['', 'task-x', digest, 'trusted-host', 'event-x6', 'idem-x6']],
      ['record_id out of alphabet', [project, 'has space', digest, 'trusted-host', 'event-x7', 'idem-x7']],
      ['idempotency_key out of alphabet', [project, 'task-x', digest, 'trusted-host', 'event-x8', 'idem/slash']],
    ];
    for (const [label, params] of rejections) {
      await client.query('SAVEPOINT probe').catch(() => undefined);
      let refused = '';
      try {
        await client.query(insert, params);
      } catch (failure: any) {
        refused = String(failure?.message ?? '');
      }
      assert.match(refused, /violates check constraint "\w+_bounded"/, `${label} must be refused by the database`);
    }

    const surviving = await client.query('SELECT count(*)::int AS n FROM mandatory_context_events WHERE project_id=$1', [project]);
    assert.equal(surviving.rows[0].n, 1);
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.end();
  }
});

test('migration reapplies without error and refuses an incompatible pre-existing object', { skip }, async () => {
  assert.ok(databaseUrl);
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const sql = readFileSync(fileURLToPath(new URL('../../../../db/migrations/2026-09-09_mandatory_context_authority.sql', import.meta.url)), 'utf8');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // Second application against the already-migrated database is a no-op.
    await client.query(sql);
    await client.query(sql);

    const index = await client.query(
      "SELECT i.indisunique, i.indpred IS NOT NULL AS partial FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='uq_mandatory_context_current_active_task'",
    );
    assert.equal(index.rows.length, 1);
    assert.equal(index.rows[0].indisunique, true);
    assert.equal(index.rows[0].partial, true);

    // Fail closed: a same-named non-unique index must abort the migration
    // rather than be silently adopted by CREATE ... IF NOT EXISTS.
    await client.query('BEGIN');
    try {
      await client.query('DROP INDEX uq_mandatory_context_current_active_task');
      await client.query("CREATE INDEX uq_mandatory_context_current_active_task ON mandatory_context_heads(project_id) WHERE context_kind='active_task' AND availability='current'");
      let refused = '';
      try {
        await client.query(sql);
      } catch (failure: any) {
        refused = String(failure?.message ?? '');
      }
      assert.match(refused, /must be a partial UNIQUE index/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
    }

    const restored = await client.query(
      "SELECT indisunique FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='uq_mandatory_context_current_active_task'",
    );
    assert.equal(restored.rows[0].indisunique, true);
  } finally {
    await client.end();
  }
});

test('reapply refuses same-named laws whose SEMANTICS differ, for both tables', { skip }, async () => {
  assert.ok(databaseUrl);
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const sql = readFileSync(fileURLToPath(new URL('../../../../db/migrations/2026-09-09_mandatory_context_authority.sql', import.meta.url)), 'utf8');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  // Each case installs an object carrying the RIGHT NAME and the WRONG
  // semantics, then requires reapply to abort. A presence-only fence adopts
  // every one of these silently.
  const drifts: Array<[string, string[], RegExp]> = [
    ['events.record_id_bounded widened to 400 chars', [
      'ALTER TABLE mandatory_context_events DROP CONSTRAINT record_id_bounded',
      `ALTER TABLE mandatory_context_events ADD CONSTRAINT record_id_bounded CHECK (record_id ~ '^[A-Za-z0-9_.:-]{1,400}$')`,
    ], /record_id_bounded/],
    ['events.idempotency_key_bounded relaxed to any text', [
      'ALTER TABLE mandatory_context_events DROP CONSTRAINT idempotency_key_bounded',
      `ALTER TABLE mandatory_context_events ADD CONSTRAINT idempotency_key_bounded CHECK (length(idempotency_key) <= 160)`,
    ], /idempotency_key_bounded/],
    ['events.source_provenance_bounded alphabet widened', [
      'ALTER TABLE mandatory_context_events DROP CONSTRAINT source_provenance_bounded',
      `ALTER TABLE mandatory_context_events ADD CONSTRAINT source_provenance_bounded CHECK (source_provenance ~ '^.{1,160}$')`,
    ], /source_provenance_bounded/],
    ['events.source_event_id_bounded pointed at the wrong column', [
      'ALTER TABLE mandatory_context_events DROP CONSTRAINT source_event_id_bounded',
      `ALTER TABLE mandatory_context_events ADD CONSTRAINT source_event_id_bounded CHECK (record_id ~ '^[A-Za-z0-9_.:-]{1,160}$')`,
    ], /source_event_id_bounded/],
    ['heads.record_id_bounded widened to 400 chars', [
      'ALTER TABLE mandatory_context_heads DROP CONSTRAINT record_id_bounded',
      `ALTER TABLE mandatory_context_heads ADD CONSTRAINT record_id_bounded CHECK (record_id ~ '^[A-Za-z0-9_.:-]{1,400}$')`,
    ], /record_id_bounded/],
    ['heads.project_id_bounded allows empty', [
      'ALTER TABLE mandatory_context_heads DROP CONSTRAINT project_id_bounded',
      `ALTER TABLE mandatory_context_heads ADD CONSTRAINT project_id_bounded CHECK (project_id ~ '^[A-Za-z0-9_.:-]{0,160}$')`,
    ], /project_id_bounded/],
    ['active-task index keyed on the wrong column', [
      'DROP INDEX uq_mandatory_context_current_active_task',
      `CREATE UNIQUE INDEX uq_mandatory_context_current_active_task ON mandatory_context_heads(record_id) WHERE context_kind='active_task' AND availability='current'`,
    ], /uq_mandatory_context_current_active_task/],
    ['active-task index predicate drops the availability term', [
      'DROP INDEX uq_mandatory_context_current_active_task',
      `CREATE UNIQUE INDEX uq_mandatory_context_current_active_task ON mandatory_context_heads(project_id) WHERE context_kind='active_task'`,
    ], /uq_mandatory_context_current_active_task/],
    ['active-task index predicate widened to another kind', [
      'DROP INDEX uq_mandatory_context_current_active_task',
      `CREATE UNIQUE INDEX uq_mandatory_context_current_active_task ON mandatory_context_heads(project_id) WHERE context_kind='scope_bound' AND availability='current'`,
    ], /uq_mandatory_context_current_active_task/],
    ['active-task index owned by the wrong table', [
      'DROP INDEX uq_mandatory_context_current_active_task',
      `CREATE UNIQUE INDEX uq_mandatory_context_current_active_task ON mandatory_context_events(project_id) WHERE context_kind='active_task' AND availability='current'`,
    ], /uq_mandatory_context_current_active_task/],
    ['events idempotency UNIQUE law dropped', [
      'ALTER TABLE mandatory_context_events DROP CONSTRAINT mandatory_context_events_project_id_idempotency_key_key CASCADE',
    ], /idempotency/i],
    ['heads primary key narrowed', [
      'ALTER TABLE mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_pkey CASCADE',
      'ALTER TABLE mandatory_context_heads ADD CONSTRAINT mandatory_context_heads_pkey PRIMARY KEY (project_id, context_kind)',
    ], /mandatory_context_heads_pkey.*must cover/i],
    ['heads lineage FOREIGN KEY dropped', [
      'ALTER TABLE mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_event_sequence_fkey',
    ], /foreign key|lineage/i],
    ['events.project_id type drifted to varchar(40)', [
      'ALTER TABLE mandatory_context_events ALTER COLUMN project_id TYPE varchar(40)',
    ], /project_id/],
    ['heads.event_sequence narrowed to integer', [
      'ALTER TABLE mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_event_sequence_fkey',
      'ALTER TABLE mandatory_context_heads ALTER COLUMN event_sequence TYPE integer',
    ], /event_sequence/],
    ['heads.availability made nullable', [
      'ALTER TABLE mandatory_context_heads ALTER COLUMN availability DROP NOT NULL',
    ], /availability/],

    // CLOSED SHAPE: a pre-existing raw-body sink must never be adopted.
    ['events adopted an extra payload jsonb sink', [
      'ALTER TABLE public.mandatory_context_events ADD COLUMN payload jsonb',
    ], /closed schema violated/],
    ['heads adopted an extra raw text sink', [
      'ALTER TABLE public.mandatory_context_heads ADD COLUMN raw_body text',
    ], /closed schema violated/],

    // Exact value laws for the enumerated/formatted columns.
    ['events context_kind law dropped', [
      'ALTER TABLE public.mandatory_context_events DROP CONSTRAINT mandatory_context_events_context_kind_check',
    ], /context_kind/],
    ['heads context_kind law widened to admit a foreign kind', [
      'ALTER TABLE public.mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_context_kind_check',
      `ALTER TABLE public.mandatory_context_heads ADD CONSTRAINT mandatory_context_heads_context_kind_check CHECK (context_kind IN ('active_task','acceptance_criterion','scope_bound','stop_condition','raw_prompt'))`,
    ], /context_kind/],
    ['events version law widened past the downstream bound', [
      'ALTER TABLE public.mandatory_context_events DROP CONSTRAINT mandatory_context_events_version_check',
      'ALTER TABLE public.mandatory_context_events ADD CONSTRAINT mandatory_context_events_version_check CHECK (version BETWEEN 1 AND 999999)',
    ], /version/],
    ['heads digest law relaxed to any text', [
      'ALTER TABLE public.mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_digest_check',
      `ALTER TABLE public.mandatory_context_heads ADD CONSTRAINT mandatory_context_heads_digest_check CHECK (length(digest) = 64)`,
    ], /digest/],
    ['events digest_schema_version law dropped', [
      'ALTER TABLE public.mandatory_context_events DROP CONSTRAINT mandatory_context_events_digest_schema_version_check',
    ], /digest_schema_version/],
    ['heads availability law widened', [
      'ALTER TABLE public.mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_availability_check',
      `ALTER TABLE public.mandatory_context_heads ADD CONSTRAINT mandatory_context_heads_availability_check CHECK (availability IN ('current','stale','unavailable','unknown'))`,
    ], /availability/],

    // Defaults and sequence ownership: same shape, wrong runtime behaviour.
    ['events.created_at default removed', [
      'ALTER TABLE public.mandatory_context_events ALTER COLUMN created_at DROP DEFAULT',
    ], /created_at/],
    ['heads.updated_at default replaced with a lying constant', [
      'ALTER TABLE public.mandatory_context_heads ALTER COLUMN updated_at DROP DEFAULT',
      `ALTER TABLE public.mandatory_context_heads ALTER COLUMN updated_at SET DEFAULT '2000-01-01T00:00:00Z'::timestamptz`,
    ], /updated_at/],
    ['events.event_sequence lost its nextval default', [
      'ALTER TABLE public.mandatory_context_events ALTER COLUMN event_sequence DROP DEFAULT',
    ], /event_sequence/],

    // Lineage FK referential actions.
    ['lineage FK repointed to cascade deletes', [
      'ALTER TABLE public.mandatory_context_heads DROP CONSTRAINT mandatory_context_heads_event_sequence_fkey',
      'ALTER TABLE public.mandatory_context_heads ADD CONSTRAINT mandatory_context_heads_event_sequence_fkey FOREIGN KEY (event_sequence) REFERENCES public.mandatory_context_events(event_sequence) ON DELETE CASCADE',
    ], /NO ACTION|delete/i],
  ];

  try {
    for (const [label, setup, expected] of drifts) {
      await client.query('BEGIN');
      try {
        for (const statement of setup) await client.query(statement);
        let refused = '';
        try {
          await client.query(sql);
        } catch (failure: any) {
          refused = String(failure?.message ?? '');
        }
        assert.notEqual(refused, '', `${label} must be refused by reapply`);
        assert.match(refused, expected, label);
        // The migration must never repair by dropping a pre-existing law.
        assert.doesNotMatch(refused, /^$/);
      } finally {
        // Rollback restores the original fixture, so cases stay independent.
        await client.query('ROLLBACK').catch(() => undefined);
      }
    }

    // After every refusal the real schema is untouched and reapply still passes.
    await client.query(sql);
    const laws = await client.query(`SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint WHERE conname LIKE '%_bounded'
        AND conrelid IN ('mandatory_context_events'::regclass,'mandatory_context_heads'::regclass)`);
    assert.equal(laws.rows.length, 10);
    for (const row of laws.rows) {
      assert.match(row.def, /\{1,160\}/, `${row.tbl}.${row.conname} kept its exact bound`);
    }
    const index = await client.query(
      "SELECT pg_get_indexdef(indexrelid) AS def, indrelid::regclass::text AS tbl FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='uq_mandatory_context_current_active_task'",
    );
    assert.equal(index.rows.length, 1);
    assert.equal(index.rows[0].tbl, 'mandatory_context_heads');
    assert.match(index.rows[0].def, /CREATE UNIQUE INDEX/);
    assert.match(index.rows[0].def, /btree \(project_id\)/);
    assert.match(index.rows[0].def, /context_kind = 'active_task'/);
    assert.match(index.rows[0].def, /availability = 'current'/);
  } finally {
    await client.end();
  }
});

test('at most one current active_task per project is a database refusal', { skip }, async () => {
  assert.ok(databaseUrl);
  const project = `mandatory-${randomUUID()}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64)), { databaseUrl })), 'appended');
    const second = await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-2', 1, 'b'.repeat(64)), { databaseUrl });
    assert.equal(second.ok, false);
    assert.equal(error(second), 'mandatory_context_ingestion_failed');

    const heads = await client.query(
      "SELECT count(*)::int AS n FROM mandatory_context_heads WHERE project_id=$1 AND context_kind='active_task' AND availability='current'",
      [project],
    );
    assert.equal(heads.rows[0].n, 1);
    // The refused attempt leaves no event behind.
    const events = await client.query('SELECT count(*)::int AS n FROM mandatory_context_events WHERE project_id=$1', [project]);
    assert.equal(events.rows[0].n, 1);

    // A second active_task is admissible once the first is no longer current.
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-1', 1, 'a'.repeat(64), 'stale'), { databaseUrl })), 'appended');
    assert.equal(status(await ingestMandatoryContextAttestation(make(project, 'active_task', 'task-2', 1, 'b'.repeat(64)), { databaseUrl })), 'appended');
  } finally {
    await client.query('DELETE FROM mandatory_context_heads WHERE project_id = $1', [project]).catch(() => undefined);
    await client.query('DELETE FROM mandatory_context_events WHERE project_id = $1', [project]).catch(() => undefined);
    await client.end();
  }
});
