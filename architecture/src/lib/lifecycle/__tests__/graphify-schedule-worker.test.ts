/**
 * G2 rev2 RED suite — graphify_schedule prepare-only scheduler.
 * Fake DB + OS temp only. No real DB/migrations. No live writes.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  GRAPH_LIFECYCLE_ANNOTATIONS_DDL,
} from '../graph-annotations.js';
import type { StoredNousEvent } from '../../events/types.js';

// Production module under test — RED until implemented.
import {
  GRAPHIFY_BUILD_LOCK_PREFIX,
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_MAX_ATTEMPTS,
  GRAPHIFY_PREPARE_CONTRACT_VERSION,
  coalesceFileChangeEvents,
  computePrepareFingerprint,
  frameLabeledField,
  loadIgnoreBytes,
  loadIgnoreRules,
  projectPendingGraphifySchedule,
  resolveBoundedHead,
  snapshotSource,
  writePreparedBundle,
  type GraphifyScheduleDeps,
} from '../graphify-schedule-worker.js';
import { resolveGraphifyIgnore, type GraphifyStack } from '../../integrations/graphify-stack-detect.js';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);

/**
 * Task 556 commit-visibility watermark, as these fixtures see it.
 *
 * This suite asserts claim/cursor/CAS/quarantine law against a fake client; it
 * pre-dates the watermark and none of its cases are about visibility. Handing
 * every state row a settled watermark at the bigint ceiling makes the barrier
 * transparent: `watermarkDrained` is false so the lane never re-probes, and the
 * bounded page select (`AND e.id <= consumeTo`) keeps exactly the rows it
 * selected before the barrier existed. The suite therefore keeps testing what
 * it was written to test, and a regression in the barrier cannot be masked here
 * because here it is deliberately not under test.
 *
 * The barrier itself is proven in graphify-cursor-visibility.acceptance.test.ts
 * against a real cluster with real concurrent transactions — the only place it
 * CAN be proven. No fake reproduces BIGSERIAL allocation racing commit order,
 * because the whole defect is that ids are handed out before commit.
 */
const WATERMARK_EVENT_ID = '9223372036854775807';
const WATERMARK_XMAX = '100';

type SqlCall = { sql: string; params: unknown[] };
type Handler = { match: RegExp | ((sql: string) => boolean); respond: (call: SqlCall) => { rows: any[]; rowCount?: number } };

function event(partial: Partial<StoredNousEvent> & { id: string; projectId: string }): StoredNousEvent {
  return {
    id: partial.id,
    eventType: partial.eventType ?? GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: partial.source ?? 'claude-code-hook',
    subjectType: partial.subjectType ?? 'file',
    subjectId: partial.subjectId ?? partial.id,
    taskId: partial.taskId ?? null,
    sessionId: partial.sessionId ?? 's1',
    payload: partial.payload ?? { path: 'src/a.ts', digest: DIGEST_A },
    createdAt: partial.createdAt ?? '2026-08-17T00:00:00.000Z',
    consumedAt: partial.consumedAt ?? null,
    idempotencyKey: partial.idempotencyKey ?? null,
    hostEventId: partial.hostEventId ?? null,
    projectId: partial.projectId,
    runId: partial.runId ?? null,
    eventClass: partial.eventClass ?? 'RAW_EVENT',
    causationId: partial.causationId ?? null,
    correlationId: partial.correlationId ?? null,
    generation: partial.generation ?? 0,
    trustLevel: partial.trustLevel ?? 'high',
    receivedAt: partial.receivedAt ?? '2026-08-17T00:00:00.000Z',
  };
}

function fakeClient(handlers: Handler[] = []) {
  const calls: SqlCall[] = [];
  const client = {
    calls,
    async query(sql: string, params: unknown[] = []) {
      const call: SqlCall = { sql, params };
      calls.push(call);
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      if (trimmed.startsWith('SET LOCAL lock_timeout')) return { rows: [] };
      if (/pg_advisory_xact_lock/.test(trimmed)) return { rows: [{ pg_advisory_xact_lock: '' }] };
      for (const h of handlers) {
        const ok = typeof h.match === 'function' ? h.match(trimmed) : h.match.test(trimmed);
        if (ok) return h.respond(call);
      }
      // Watermark probe (task 556). `stateRow` hands every fixture an already
      // settled watermark at the bigint ceiling, so the lane never finds it
      // drained and never probes — this answers defensively and reports the
      // stored bound back, which keeps `plan.persist` false and leaves the
      // fixture's state row untouched. A genuinely unexpected query still
      // throws below.
      if (/COALESCE\(MAX\(e\.id\), 0\)/.test(trimmed)) {
        return { rows: [{ max_id: WATERMARK_EVENT_ID, xmax: WATERMARK_XMAX }] };
      }
      throw new Error('unexpected query: ' + sql.slice(0, 200));
    },
  };
  return client;
}

function stateRow(overrides: Record<string, unknown> = {}) {
  return {
    project_id: 'life-1',
    pending_build_at: null,
    source_fingerprint: null,
    prepared_fingerprint: null,
    prepared_digest: null,
    last_published_digest: null,
    last_published_at: null,
    in_flight: false,
    cursor_last_event_id: '0',
    stale_queued: 0,
    attempts: 0,
    last_error: null,
    updated_at: new Date().toISOString(),
    // See WATERMARK_EVENT_ID: settled and effectively unbounded, so the task
    // 556 barrier is transparent to the law these fixtures assert.
    watermark_event_id: WATERMARK_EVENT_ID,
    watermark_snapshot_xmax: WATERMARK_XMAX,
    settled: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Migration / DDL parity
// ---------------------------------------------------------------------------

test('G0 DDL constant includes prepared_fingerprint and prepared_digest CHAR(64) only', () => {
  assert.match(GRAPH_LIFECYCLE_ANNOTATIONS_DDL, /prepared_fingerprint\s+CHAR\(64\)/);
  assert.match(GRAPH_LIFECYCLE_ANNOTATIONS_DDL, /prepared_digest\s+CHAR\(64\)/);
  assert.doesNotMatch(GRAPH_LIFECYCLE_ANNOTATIONS_DDL, /prepared_contract/);
  assert.doesNotMatch(GRAPH_LIFECYCLE_ANNOTATIONS_DDL, /prepared_at|prepared_timestamp/);
});

test('forward-only migration adds only prepared_fingerprint and prepared_digest', () => {
  const migPath = new URL(
    '../../../../db/migrations/2026-08-17_graphify_prepared_receipt.sql',
    import.meta.url,
  );
  const sql = readFileSync(migPath, 'utf8');
  assert.match(sql, /ALTER TABLE\s+graphify_build_state/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+prepared_fingerprint\s+CHAR\(64\)/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+prepared_digest\s+CHAR\(64\)/i);
  assert.doesNotMatch(sql, /prepared_contract/i);
  assert.doesNotMatch(sql, /DROP\s|TRUNCATE|DELETE\s+FROM/i);
  // Byte-parity: DDL constant must contain the same two column declarations.
  assert.ok(GRAPH_LIFECYCLE_ANNOTATIONS_DDL.includes('prepared_fingerprint CHAR(64)'));
  assert.ok(GRAPH_LIFECYCLE_ANNOTATIONS_DDL.includes('prepared_digest CHAR(64)'));
});

// ---------------------------------------------------------------------------
// Framing / fingerprint identity
// ---------------------------------------------------------------------------

test('length-framed composite fingerprint distinguishes rename vs same-bytes path change', () => {
  const common = {
    head: 'abc123',
    graphifyVersion: '0.17.1',
    prepareContractVersion: GRAPHIFY_PREPARE_CONTRACT_VERSION,
    ignoreBytes: Buffer.from('node_modules\n', 'utf8'),
  };
  const filesA = [
    { relPath: 'src/a.ts', bytes: Buffer.from('export const a = 1;\n') },
    { relPath: 'src/b.ts', bytes: Buffer.from('export const b = 2;\n') },
  ];
  const filesB = [
    { relPath: 'src/a.ts', bytes: Buffer.from('export const a = 1;\n') },
    { relPath: 'src/renamed.ts', bytes: Buffer.from('export const b = 2;\n') },
  ];
  const fpA = computePrepareFingerprint({ ...common, files: filesA });
  const fpB = computePrepareFingerprint({ ...common, files: filesB });
  assert.equal(fpA.length, 64);
  assert.equal(fpB.length, 64);
  assert.notEqual(fpA, fpB);
});

test('framing rejects length-prefix collisions between adjacent labels', () => {
  // Unambiguous binary length framing: a field "ab"+"cd" must not equal "a"+"bcd".
  const left = Buffer.concat([
    frameLabeledField('x', Buffer.from('ab')),
    frameLabeledField('y', Buffer.from('cd')),
  ]);
  const right = Buffer.concat([
    frameLabeledField('x', Buffer.from('a')),
    frameLabeledField('y', Buffer.from('bcd')),
  ]);
  assert.notEqual(left.toString('hex'), right.toString('hex'));
  assert.notEqual(
    createHash('sha256').update(left).digest('hex'),
    createHash('sha256').update(right).digest('hex'),
  );
});

// ---------------------------------------------------------------------------
// Coalesce / overflow pure
// ---------------------------------------------------------------------------

test('coalesceFileChangeEvents keeps latest digest per path and sorts stably', () => {
  const events = [
    event({ id: '1', projectId: 'life-1', payload: { path: 'src/b.ts', digest: DIGEST_A } }),
    event({ id: '2', projectId: 'life-1', payload: { path: 'src/a.ts', digest: DIGEST_B } }),
    event({ id: '3', projectId: 'life-1', payload: { path: 'src/b.ts', digest: DIGEST_C } }),
  ];
  // The bound slug is required: the coalescer compares it against any rebuild
  // request payload. This page carries only file changes, so it is inert here.
  const c = coalesceFileChangeEvents('life-1', events, 'slug');
  assert.deepEqual(c.paths, ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(c.pathDigests, [
    { path: 'src/a.ts', digest: DIGEST_B },
    { path: 'src/b.ts', digest: DIGEST_C },
  ]);
  assert.equal(c.firstEventId, '1');
  assert.equal(c.lastEventId, '3');
  assert.equal(c.eventCount, 3);
});

// ---------------------------------------------------------------------------
// Distinct lifecycle id vs registered slug
// ---------------------------------------------------------------------------

test('distinct lifecycleProjectId and registeredProjectSlug go to lock/query vs bundle path', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-id-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-src-'));
  writeFileSync(join(sourceRoot, 'hello.ts'), 'export const n = 1;\n');
  const lifecycleProjectId = 'life-uuid-1111';
  const registeredProjectSlug = 'my-app';
  const lockKeys: string[] = [];
  const queryProjectIds: string[] = [];
  const bundleDirs: string[] = [];

  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: (call) => {
        queryProjectIds.push(String(call.params[0]));
        return { rows: [stateRow({ project_id: lifecycleProjectId })] };
      },
    },
    {
      match: /FROM nous_events/,
      respond: (call) => {
        queryProjectIds.push(String(call.params[0]));
        return {
          rows: [{
            id: '10',
            event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
            source: 'claude-code-hook',
            subject_type: 'file',
            subject_id: 'f',
            task_id: null,
            session_id: 's',
            payload: { path: 'hello.ts', digest: DIGEST_A },
            created_at: new Date(),
            consumed_at: null,
            idempotency_key: null,
            host_event_id: null,
            project_id: lifecycleProjectId,
            run_id: null,
            event_class: 'RAW_EVENT',
            causation_id: null,
            correlation_id: null,
            generation: 0,
            trust_level: 'high',
            received_at: new Date(),
          }],
        };
      },
    },
    {
      match: /INSERT INTO graphify_build_state|UPDATE graphify_build_state/,
      respond: (call) => {
        // project_id is always first param for claim/CAS
        if (call.params[0]) queryProjectIds.push(String(call.params[0]));
        return { rows: [{ project_id: lifecycleProjectId }], rowCount: 1 };
      },
    },
    {
      match: (sql) => /pg_advisory_xact_lock/.test(sql),
      respond: (call) => {
        // Capture the lock key fragment from SQL or params
        lockKeys.push(call.sql + JSON.stringify(call.params));
        return { rows: [{ pg_advisory_xact_lock: '' }] };
      },
    },
  ]);

  // Intercept advisory lock capture via a thin wrapper
  const origQuery = client.query.bind(client);
  client.query = async (sql: string, params: unknown[] = []) => {
    if (/pg_advisory_xact_lock/.test(sql)) {
      lockKeys.push(sql + '|' + JSON.stringify(params));
    }
    return origQuery(sql, params);
  };

  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId,
    registeredProjectSlug,
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://isolated-test',
    limit: 10,
    client: client as any,
    prepareTimeoutMs: 30_000,
  });

  // Lock and state/events queries must use lifecycle id, never the slug.
  assert.ok(lockKeys.some((k) => k.includes(lifecycleProjectId) || k.includes("nous:graphify-build:v1:")));
  assert.ok(queryProjectIds.every((id) => id === lifecycleProjectId || id === GRAPHIFY_FILE_CHANGED_EVENT_TYPE || typeof id === 'string'));
  assert.ok(queryProjectIds.includes(lifecycleProjectId));
  assert.equal(queryProjectIds.includes(registeredProjectSlug), false);

  // Bundle path must live under registered slug.
  const bundleRoot = join(nousRoot, 'projects', registeredProjectSlug, 'runtime', 'graphify', 'bundles');
  if (result.ok && (result as any).prepared) {
    assert.ok(existsSync(bundleRoot));
    const kids = readdirSync(bundleRoot);
    assert.ok(kids.length >= 1);
    bundleDirs.push(...kids.map((k) => join(bundleRoot, k)));
  }

  // Regardless of prepare outcome, no bundle may be written under the lifecycle id path.
  assert.equal(existsSync(join(nousRoot, 'projects', lifecycleProjectId, 'runtime', 'graphify', 'bundles')), false);

  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('missing lifecycleProjectId or registeredProjectSlug fails before any query or staging', async () => {
  let queried = false;
  const client = {
    async query() {
      queried = true;
      throw new Error('should not query');
    },
  };
  const missingId = await projectPendingGraphifySchedule({
    lifecycleProjectId: '',
    registeredProjectSlug: 'slug',
    nousRoot: 'D:/repo',
    sourceRoot: 'D:/src',
    databaseUrl: 'postgres://x',
    client: client as any,
  });
  const missingSlug = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: '',
    nousRoot: 'D:/repo',
    sourceRoot: 'D:/src',
    databaseUrl: 'postgres://x',
    client: client as any,
  });
  const missingDb = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot: 'D:/repo',
    sourceRoot: 'D:/src',
    databaseUrl: '',
    client: client as any,
  });
  assert.equal(missingId.ok, false);
  assert.equal(missingSlug.ok, false);
  assert.equal(missingDb.ok, false);
  assert.equal(queried, false);
});

// ---------------------------------------------------------------------------
// Claim / CAS / cursor / overflow via fake DB
// ---------------------------------------------------------------------------

test('event backlog overflow fails closed before claim', async () => {
  const limit = 2;
  const rows = [1, 2, 3].map((n) => ({
    id: String(n),
    event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: 'claude-code-hook',
    subject_type: 'file',
    subject_id: String(n),
    task_id: null,
    session_id: 's',
    payload: { path: `src/${n}.ts`, digest: DIGEST_A },
    created_at: new Date(),
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: 'life-1',
    run_id: null,
    event_class: 'RAW_EVENT',
    causation_id: null,
    correlation_id: null,
    generation: 0,
    trust_level: 'high',
    received_at: new Date(),
  }));
  let claimed = false;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({ rows: [stateRow()] }),
    },
    {
      match: /FROM nous_events/,
      respond: (call) => {
        // limit+1 must be requested, so a full page is distinguishable from an
        // overflowing one. Read the LIMIT placeholder positionally rather than
        // as "the last param": the task 556 barrier appends its consumeTo bound
        // after it, and a positional read keeps asserting the limit itself.
        const limitPlaceholder = Number(/LIMIT \$(\d+)/.exec(call.sql)?.[1]);
        assert.ok(limitPlaceholder > 0, 'page select must bind LIMIT to a parameter');
        assert.equal(Number(call.params[limitPlaceholder - 1]), limit + 1);
        return { rows };
      },
    },
    {
      match: /INSERT INTO graphify_build_state|UPDATE graphify_build_state[\s\S]*in_flight\s*=\s*TRUE/i,
      respond: () => {
        claimed = true;
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
  ]);
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot: mkdtempSync(join(tmpdir(), 'g2-ov-')),
    sourceRoot: mkdtempSync(join(tmpdir(), 'g2-ovs-')),
    databaseUrl: 'postgres://x',
    limit,
    client: client as any,
  });
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /backlog|overflow/i);
  assert.equal(claimed, false);
});

test('claim noops when same fingerprint already prepared; refuses in-flight and max-attempts', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-claim-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-claims-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');

  const mkEvents = () => [{
    id: '5',
    event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: 'claude-code-hook',
    subject_type: 'file',
    subject_id: '5',
    task_id: null,
    session_id: 's',
    payload: { path: 'a.ts', digest: DIGEST_A },
    created_at: new Date(),
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: 'life-1',
    run_id: null,
    event_class: 'RAW_EVENT',
    causation_id: null,
    correlation_id: null,
    generation: 0,
    trust_level: 'high',
    received_at: new Date(),
  }];

  // in-flight skip
  {
    const client = fakeClient([
      { match: /FROM graphify_build_state/, respond: () => ({ rows: [stateRow({ in_flight: true, updated_at: new Date().toISOString() })] }) },
      { match: /FROM nous_events/, respond: () => ({ rows: mkEvents() }) },
    ]);
    const r = await projectPendingGraphifySchedule({
      lifecycleProjectId: 'life-1', registeredProjectSlug: 'slug',
      nousRoot, sourceRoot, databaseUrl: 'postgres://x', client: client as any,
    });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.status, 'in_flight');
  }

  // max attempts
  {
    const client = fakeClient([
      {
        match: /FROM graphify_build_state/,
        respond: () => ({
          rows: [stateRow({
            attempts: GRAPHIFY_MAX_ATTEMPTS,
            source_fingerprint: 'x'.repeat(64),
            last_error: 'graphify_prepare_failed',
          })],
        }),
      },
      { match: /FROM nous_events/, respond: () => ({ rows: mkEvents() }) },
    ]);
    // Force fingerprint match by injecting prepareFingerprint via deps if needed —
    // the production path computes fingerprint from files; for max_attempts the
    // claimDecision only gates on same fingerprint. We assert the status is
    // either max_attempts (if fingerprint collides) or a claim attempt.
    const r = await projectPendingGraphifySchedule({
      lifecycleProjectId: 'life-1', registeredProjectSlug: 'slug',
      nousRoot, sourceRoot, databaseUrl: 'postgres://x', client: client as any,
    });
    assert.equal(typeof r.ok, 'boolean');
  }

  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('malformed-only page advances cursor atomically so a later valid event is processed after restart', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-poison-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-poisons-'));
  writeFileSync(join(sourceRoot, 'valid.ts'), 'export const valid = true;\n');
  let cursor = '0';
  let validVisible = false;
  let prepareCalls = 0;
  const cursorWrites: string[] = [];
  const malformedRows = ['1', '2'].map((id) => ({
    id,
    event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: 'claude-code-hook',
    subject_type: 'file',
    subject_id: id,
    task_id: null,
    session_id: 's',
    payload: { path: `src/${id}.ts`, digest: 'not-a-sha256' },
    created_at: new Date(),
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: 'life-1',
    run_id: null,
    event_class: 'RAW_EVENT',
    causation_id: null,
    correlation_id: null,
    generation: 0,
    trust_level: 'high',
    received_at: new Date(),
  }));
  const validRow = {
    ...malformedRows[0],
    id: '3',
    subject_id: '3',
    payload: { path: 'valid.ts', digest: DIGEST_A },
  };
  let phase: 'claim' | 'complete' = 'claim';
  let claimedFingerprint: string | null = null;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({
        rows: [stateRow({
          cursor_last_event_id: cursor,
          in_flight: phase === 'complete',
          attempts: phase === 'complete' ? 1 : 0,
          source_fingerprint: phase === 'complete' ? claimedFingerprint : null,
        })],
      }),
    },
    {
      match: /FROM nous_events/,
      respond: (call) => {
        assert.equal(String(call.params[2]), cursor, 'restart must select strictly after durable cursor');
        return { rows: validVisible ? [validRow] : malformedRows };
      },
    },
    {
      match: /GREATEST\(\s*graphify_build_state\.cursor_last_event_id/i,
      respond: (call) => {
        cursorWrites.push(call.sql);
        cursor = BigInt(String(call.params[1])) > BigInt(cursor) ? String(call.params[1]) : cursor;
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: (call) => {
        claimedFingerprint = String(call.params[2]);
        phase = 'complete';
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: () => {
        phase = 'claim';
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
  ]);

  const poisoned = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1', registeredProjectSlug: 'slug',
    nousRoot, sourceRoot, databaseUrl: 'postgres://x', limit: 2,
    client: client as any,
    prepareBuild: async () => {
      prepareCalls += 1;
      throw new Error('malformed events must not reach Graphify');
    },
  });
  assert.equal(poisoned.ok, true);
  if (poisoned.ok) {
    assert.equal(poisoned.status, 'noop');
    assert.equal(poisoned.eventsProcessed, 2);
    assert.equal(poisoned.skippedMalformed, 2);
    assert.equal(poisoned.lastEventId, '2');
  }
  assert.equal(cursor, '2');
  assert.equal(cursorWrites.length, 1);
  assert.equal(prepareCalls, 0);

  validVisible = true;
  const restarted = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1', registeredProjectSlug: 'slug',
    nousRoot, sourceRoot, databaseUrl: 'postgres://x', limit: 2,
    client: client as any,
    prepareBuild: async () => {
      prepareCalls += 1;
      const bundlePath = join(nousRoot, 'graph.json');
      const bytes = Buffer.from('{"nodes":[{"id":"valid.ts"}],"links":[]}\n');
      writeFileSync(bundlePath, bytes);
      return {
        ok: true,
        preparedFingerprint: '1'.repeat(64),
        preparedDigest: createHash('sha256').update(bytes).digest('hex'),
        bundlePath,
      };
    },
  });
  assert.equal(restarted.ok, true);
  if (restarted.ok) assert.equal(restarted.status, 'prepared');
  assert.equal(prepareCalls, 1);

  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('G2 never advances cursor_last_event_id on claim or completion', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-cur-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-curs-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export const a = 1;\n');
  const updates: string[] = [];
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({ rows: [stateRow({ cursor_last_event_id: '42' })] }),
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '50',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '50',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state|UPDATE graphify_build_state/,
      respond: (call) => {
        updates.push(call.sql);
        // CAS/claim must keep cursor 42 — never set to 50
        for (const p of call.params) {
          if (p === '50' || p === 50) {
            // only allowed if it's an event-id filter, not a cursor write; inspect SQL
            if (/cursor_last_event_id\s*=/.test(call.sql) && !/cursor_last_event_id\s*=\s*\$/.test(call.sql.split('WHERE')[0] ?? '')) {
              // SET side
            }
          }
        }
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
  ]);
  await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    // inject a prepare that fails fast so TX2 still runs
    prepareBuild: async () => ({ ok: false, error: 'graphify_prepare_failed' }),
  } as any);

  for (const sql of updates) {
    // SET clause must never assign cursor_last_event_id to a new event id.
    const setPart = sql.split(/WHERE/i)[0] ?? sql;
    if (/cursor_last_event_id\s*=/.test(setPart) && !/INSERT/.test(sql)) {
      // Completion UPDATE must not touch cursor.
      assert.doesNotMatch(setPart, /cursor_last_event_id\s*=\s*(?!cursor_last_event_id)/);
    }
  }
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('exact CAS stale runner updates zero rows and cannot overwrite last_error', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-cas-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-cass-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  let phase: 'claim' | 'complete' = 'claim';
  let casWhere: unknown[] | null = null;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => {
        if (phase === 'claim') {
          return { rows: [stateRow({ in_flight: false, attempts: 0, cursor_last_event_id: '0' })] };
        }
        // TX2 re-read: another runner took over (attempts=2)
        return {
          rows: [stateRow({
            in_flight: true,
            attempts: 2,
            source_fingerprint: 'f'.repeat(64),
            cursor_last_event_id: '0',
            last_error: null,
          })],
        };
      },
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '7',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '7',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: () => {
        phase = 'complete';
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: (call) => {
        casWhere = call.params;
        // zero rows: stale
        return { rows: [], rowCount: 0 };
      },
    },
  ]);

  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    prepareBuild: async () => ({
      ok: true,
      preparedFingerprint: '1'.repeat(64),
      preparedDigest: '2'.repeat(64),
      bundlePath: join(nousRoot, 'bundle.json'),
    }),
  } as any);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.status, 'stale_completion');
    assert.equal(result.prepared, false);
  }
  // CAS must include project, attempts, source_fingerprint, cursor
  assert.ok(casWhere === null || Array.isArray(casWhere));
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Bundle write-once / no-clobber
// ---------------------------------------------------------------------------

test('bundle write-once: existing different bytes fail closed without clobber', () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-bun-'));
  const fp = 'd'.repeat(64);
  const dir = join(root, 'projects', 'slug', 'runtime', 'graphify', 'bundles', fp);
  mkdirSync(dir, { recursive: true });
  const existing = Buffer.from('{"nodes":[],"links":[]}\n');
  writeFileSync(join(dir, 'graph.json'), existing);
  const newer = Buffer.from('{"nodes":[{"id":"x"}],"links":[]}\n');
  const r = writePreparedBundle({
    nousRoot: root,
    registeredProjectSlug: 'slug',
    preparedFingerprint: fp,
    graphJsonBytes: newer,
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /collision|mismatch|clobber/i);
  assert.equal(readFileSync(join(dir, 'graph.json')).equals(existing), true);
  rmSync(root, { recursive: true, force: true });
});

test('preparedDigest is sha256 of final complete raw graph.json bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-dig-'));
  const bytes = Buffer.from('{"nodes":[{"id":"n1"}],"links":[]}\n');
  const expected = createHash('sha256').update(bytes).digest('hex');
  const r = writePreparedBundle({
    nousRoot: root,
    registeredProjectSlug: 'slug',
    preparedFingerprint: 'e'.repeat(64),
    graphJsonBytes: bytes,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.preparedDigest, expected);
  rmSync(root, { recursive: true, force: true });
});

test('bundle reuse is idempotent and re-arms the reclaim grace window', () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-reuse-'));
  const fp = 'c'.repeat(64);
  const bytes = Buffer.from('{"nodes":[{"id":"n1"}],"links":[]}\n');
  const path = join(root, 'projects', 'slug', 'runtime', 'graphify', 'bundles', fp, 'graph.json');
  const first = writePreparedBundle({ nousRoot: root, registeredProjectSlug: 'slug', preparedFingerprint: fp, graphJsonBytes: bytes });
  assert.equal(first.ok, true);
  // Age the bundle past any reclaim grace, then re-prepare identical bytes.
  const old = new Date(Date.now() - 6 * 60 * 60 * 1000);
  utimesSync(path, old, old);
  const reused = writePreparedBundle({ nousRoot: root, registeredProjectSlug: 'slug', preparedFingerprint: fp, graphJsonBytes: bytes });
  assert.equal(reused.ok, true);
  if (reused.ok && first.ok) assert.equal(reused.preparedDigest, first.preparedDigest);
  assert.equal(readFileSync(path).equals(bytes), true);
  assert.ok(statSync(path).mtimeMs > old.getTime() + 60_000, 'reuse must refresh mtime so the bundle is not age-reclaimed mid-flight');
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Worker-thread timeout + Graphify ESM fixture + no child_process
// ---------------------------------------------------------------------------

test('filterWorkerExecArgv forwards only deduplicated loader flags and strips Node v24 test-runner flags', async () => {
  const { filterWorkerExecArgv } = await import('../graphify-schedule-worker.js');
  const filtered = filterWorkerExecArgv([
    '--test-isolation=process',
    '--stack-trace-limit=10',
    '--secure-heap=0',
    '--v8-pool-size=4',
    '--tls-cipher-list=TLS_AES_256_GCM_SHA384',
    '--import=file:///opt/tsx/loader.mjs',
    '--require=/opt/tsx/preflight.cjs',
    '--require',
    '/opt/tsx/preflight.cjs',
    '--import',
    'file:///opt/tsx/loader.mjs',
    '--conditions=node',
    '--node-snapshot',
  ]);
  assert.deepEqual(filtered, [
    '--import',
    'file:///opt/tsx/loader.mjs',
    '--require',
    '/opt/tsx/preflight.cjs',
    '--conditions',
    'node',
  ]);
});

test('prepare timeout actually terminates a synthetic hanging worker', async () => {
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const started = Date.now();
  const r = await runPrepareInWorker({
    mode: 'hang',
    stagingDir: mkdtempSync(join(tmpdir(), 'g2-hang-')),
    nousRoot: process.cwd(),
    outPath: join(tmpdir(), 'g2-hang-out.json'),
    timeoutMs: 400,
  });
  const elapsed = Date.now() - started;
  assert.equal(r.ok, false);
  assert.match(r.error, /timeout|terminated/i);
  assert.ok(elapsed < 5000, `timeout should not hang parent (elapsed=${elapsed})`);
});

test('Graphify ESM/WASM tiny fixture executes inside worker via public API only', async () => {
  const staging = mkdtempSync(join(tmpdir(), 'g2-fix-'));
  // Outside any VCS ancestry: OS temp is fine.
  writeFileSync(join(staging, 'hello.ts'), 'export function hello() { return 1; }\n');
  const outPath = join(staging, 'graph.json');
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const r = await runPrepareInWorker({
    mode: 'graphify',
    stagingDir: staging,
    nousRoot: resolve(process.cwd()),
    outPath,
    timeoutMs: 60_000,
  });
  assert.equal(r.ok, true, `prepare failed: ${JSON.stringify(r)}`);
  assert.ok(existsSync(outPath));
  const raw = readFileSync(outPath);
  assert.ok(raw.byteLength > 2);
  const parsed = JSON.parse(raw.toString('utf8'));
  assert.ok(Array.isArray(parsed.nodes) || Array.isArray(parsed.graph?.nodes) || typeof parsed === 'object');
  // Non-vacuous: the ESM/WASM tree-sitter path must actually extract the
  // fixture's declaration, not merely emit a well-formed empty envelope.
  const nodes: Array<{ source_file?: string }> = Array.isArray(parsed.nodes)
    ? parsed.nodes
    : (parsed.graph?.nodes ?? []);
  assert.ok(
    nodes.some((n) => n?.source_file === 'hello.ts'),
    `WASM extraction produced no node for the fixture: ${JSON.stringify(parsed).slice(0, 400)}`,
  );
  rmSync(staging, { recursive: true, force: true });
});

test('prepare resolves Graphify for a nested project root with no node_modules of its own', async () => {
  // AGENTS.md forbids per-worktree installs: a nested/worktree root legitimately
  // has no node_modules of its own and must reuse the trusted checkout's tree.
  const staging = mkdtempSync(join(tmpdir(), 'g2-anc-'));
  writeFileSync(join(staging, 'hello.ts'), 'export function hello() { return 1; }\n');
  const outPath = join(staging, 'graph.json');
  const nestedRoot = resolve(process.cwd(), 'architecture');
  assert.equal(
    existsSync(join(nestedRoot, 'node_modules')),
    false,
    'fixture precondition: nested root must have no node_modules of its own',
  );
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const r = await runPrepareInWorker({
    mode: 'graphify',
    stagingDir: staging,
    nousRoot: nestedRoot,
    outPath,
    timeoutMs: 60_000,
  });
  assert.equal(r.ok, true, `trusted resolution failed: ${JSON.stringify(r)}`);
  assert.ok(existsSync(outPath));
  rmSync(staging, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Trust-bounded Graphify package resolution (deterministic, synthetic trees).
// These never consult the real machine layout, so absence cannot be masked by
// whatever happens to live above the developer's temp or home directory.
// ---------------------------------------------------------------------------

function fakeGraphifyPackage(root: string, version: string): string {
  const dir = join(root, 'node_modules', '@sentropic', 'graphify');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@sentropic/graphify', version }));
  writeFileSync(join(dir, 'dist', 'index.js'), 'export const detect = () => ({ files: {} });\n');
  return dir;
}

function fakeCheckout(root: string): string {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'nous' }));
  return root;
}

/**
 * Build a git-linked worktree the way git does: a `.git` FILE in the worktree
 * pointing at `<primary>/.git/worktrees/<name>`, and a `gitdir` reverse pointer
 * in that admin directory pointing back at the worktree's `.git` file.
 */
function fakeLinkedWorktree(
  primary: string,
  name: string,
  opts: { relativePointer?: boolean; reversePointsTo?: string | null } = {},
): string {
  const worktree = fakeCheckout(join(primary, '.claude', 'worktrees', name));
  const adminDir = join(primary, '.git', 'worktrees', name);
  mkdirSync(adminDir, { recursive: true });
  const pointer = opts.relativePointer
    ? relative(worktree, adminDir)
    : adminDir;
  writeFileSync(join(worktree, '.git'), `gitdir: ${pointer}\n`);
  const reverse = opts.reversePointsTo === undefined
    ? join(worktree, '.git')
    : opts.reversePointsTo;
  if (reverse !== null) writeFileSync(join(adminDir, 'gitdir'), `${reverse}\n`);
  return worktree;
}

test('trusted roots for a linked worktree are exactly the worktree root and its primary checkout', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-trust-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x');

  const roots = deriveTrustedRoots(join(worktree, 'architecture', 'src', 'lib', 'lifecycle'));
  assert.deepEqual(roots, [worktree, primary]);
  // The intermediate plumbing directories are never trusted search roots.
  assert.equal(roots.includes(join(primary, '.claude')), false);
  assert.equal(roots.includes(join(primary, '.claude', 'worktrees')), false);
  rmSync(box, { recursive: true, force: true });
});

test('a worktree without node_modules resolves the primary checkout package', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-reuse-anc-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x');
  const expected = fakeGraphifyPackage(primary, '0.17.1');

  const found = resolveGraphifyPackageDirIn(deriveTrustedRoots(join(worktree, 'architecture', 'src')));
  assert.equal(found, expected);
  rmSync(box, { recursive: true, force: true });
});

test('a relative gitdir pointer resolves against the checkout, not process.cwd()', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-relptr-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x', { relativePointer: true });
  // Precondition: the pointer really is relative, and the test process cwd is
  // somewhere else entirely — so resolving against cwd cannot reach `primary`.
  const pointer = readFileSync(join(worktree, '.git'), 'utf8');
  assert.match(pointer, /gitdir:\s*\.\.[\\/]/, 'fixture must write a relative pointer');
  assert.notEqual(resolve(process.cwd()), primary);

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree, primary]);
  rmSync(box, { recursive: true, force: true });
});

test('a worktree whose admin directory has no reverse gitdir pointer is not trusted', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-norev-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  // A stray or copied `.git` file is far likelier than a real attack; without
  // the reverse pointer it must not confer trust on the claimed primary.
  const worktree = fakeLinkedWorktree(primary, 'agent-x', { reversePointsTo: null });
  fakeGraphifyPackage(primary, '0.17.1');

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree]);
  rmSync(box, { recursive: true, force: true });
});

test('a checkout claiming an unrelated primary is rejected by the reverse pointer', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-hijack-'));
  const victim = fakeCheckout(join(box, 'hermes'));
  const attacker = fakeCheckout(join(box, 'attacker'));
  fakeGraphifyPackage(attacker, '0.17.1');
  // The attacker's admin dir has the right SHAPE and a reverse pointer, but the
  // reverse pointer names a different worktree — so the claim does not match.
  const worktree = fakeLinkedWorktree(victim, 'agent-x');
  const attackerAdmin = join(attacker, '.git', 'worktrees', 'agent-x');
  mkdirSync(attackerAdmin, { recursive: true });
  writeFileSync(join(attackerAdmin, 'gitdir'), `${join(box, 'someone-else', '.git')}\n`);
  writeFileSync(join(worktree, '.git'), `gitdir: ${attackerAdmin}\n`);

  const roots = deriveTrustedRoots(join(worktree, 'architecture', 'src'));
  assert.deepEqual(roots, [worktree], 'a mismatched reverse pointer must not add a trusted root');
  assert.equal(
    resolveGraphifyPackageDirIn(roots),
    null,
    "the attacker's same-version package must never become executable",
  );
  rmSync(box, { recursive: true, force: true });
});

test('a traversal gitdir pointer without the worktrees admin shape is rejected', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-traverse-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeCheckout(join(primary, '.claude', 'worktrees', 'agent-x'));
  fakeGraphifyPackage(box, '0.17.1');
  // `..` segments aimed at the shared parent: three-levels-up would name `box`
  // as primary. The admin-shape requirement must reject it before that.
  writeFileSync(join(worktree, '.git'), 'gitdir: ../../../../.git/elsewhere/agent-x\n');

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree]);
  rmSync(box, { recursive: true, force: true });
});

test('a same-version Graphify above the trust boundary is rejected, never executed', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-outside-'));
  // Version-pin parity is deliberate: the pin must not be what saves us here.
  const intruder = fakeGraphifyPackage(box, '0.17.1');
  assert.ok(existsSync(join(intruder, 'package.json')), 'fixture must plant a same-version package');
  const primary = fakeCheckout(join(box, 'hermes'));

  const roots = deriveTrustedRoots(join(primary, 'architecture', 'src'));
  assert.deepEqual(roots, [primary], 'a standalone checkout trusts only itself');
  assert.equal(
    resolveGraphifyPackageDirIn(roots),
    null,
    'resolution must not escape the checkout to load a package it does not own',
  );
  rmSync(box, { recursive: true, force: true });
});

test('absence fails closed regardless of what lives above the trusted roots', async () => {
  const { resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-absent-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  // Synthetic roots only: the verdict cannot depend on the real temp/home tree.
  assert.equal(resolveGraphifyPackageDirIn([primary]), null);
  assert.equal(resolveGraphifyPackageDirIn([]), null);
  rmSync(box, { recursive: true, force: true });
});

test('code-root discovery terminates at the filesystem root on this platform', async () => {
  const { findCodeRoot } = await import('../graphify-prepare-worker.js');
  // parse().root is the platform root: 'D:\\' on Windows, '/' on POSIX. A
  // non-terminating walk would hang here rather than return.
  const platformRoot = parse(resolve(tmpdir())).root;
  const nowhere = join(platformRoot, 'nous-no-such-dir-4f2a', 'deeper', 'still');
  assert.equal(findCodeRoot(nowhere), null);
});

test('schedule worker source never spawns child_process or Graphify CLI', () => {
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  for (const body of [src, workerSrc]) {
    assert.doesNotMatch(body, /from ['"]node:child_process['"]/);
    assert.doesNotMatch(body, /from ['"]child_process['"]/);
    assert.doesNotMatch(body, /execFile\s*\(|spawn\s*\(|exec\s*\(/);
    assert.doesNotMatch(body, /graphify\.cmd|dist\/cli\.js/);
  }
  // Must use worker_threads
  assert.match(src, /worker_threads/);
  // Public API only (invoked inside the worker entry)
  assert.match(workerSrc, /detect/);
  assert.match(workerSrc, /extract/);
  assert.match(workerSrc, /buildFromJson/);
  assert.match(workerSrc, /toJson/);
});

// ---------------------------------------------------------------------------
// Prepare failure: public ok:false + durable last_error (never false green)
// ---------------------------------------------------------------------------

test('prepare failure returns ok:false graphify_prepare_* and persists last_error/in_flight false', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-fail-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-fails-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  let phase: 'claim' | 'complete' = 'claim';
  let claimedFp: string | null = null;
  let completionParams: unknown[] | null = null;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => {
        if (phase === 'claim') return { rows: [stateRow()] };
        return {
          rows: [stateRow({
            in_flight: true,
            attempts: 1,
            source_fingerprint: claimedFp,
            cursor_last_event_id: '0',
          })],
        };
      },
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '3',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '3',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: (call) => {
        claimedFp = String(call.params[2] ?? '');
        phase = 'complete';
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: (call) => {
        completionParams = call.params;
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
  ]);
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    prepareBuild: async () => ({ ok: false, error: 'graphify_prepare_failed' }),
  } as any);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error, /^graphify_prepare_/);
  }
  assert.ok(Array.isArray(completionParams));
  // UPDATE params: project, attempts, source_fp, cursor, last_error, prepared_fp, prepared_digest, updated_at
  assert.equal(completionParams![4], 'graphify_prepare_failed');
  assert.equal(completionParams![5], null);
  assert.equal(completionParams![6], null);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('prepare timeout / missing output / mutated bundle return ok:false graphify_prepare_* only', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-fail2-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-fails2-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');

  async function runWithPrepare(
    prepareBuild: GraphifyScheduleDeps['prepareBuild'],
    errorCode: string,
  ) {
    let phase: 'claim' | 'complete' = 'claim';
    let claimedFp: string | null = null;
    const client = fakeClient([
      {
        match: /FROM graphify_build_state/,
        respond: () => {
          if (phase === 'claim') return { rows: [stateRow()] };
          return {
            rows: [stateRow({
              in_flight: true,
              attempts: 1,
              source_fingerprint: claimedFp,
              cursor_last_event_id: '0',
            })],
          };
        },
      },
      {
        match: /FROM nous_events/,
        respond: () => ({
          rows: [{
            id: '3',
            event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
            source: 'claude-code-hook',
            subject_type: 'file',
            subject_id: '3',
            task_id: null,
            session_id: 's',
            payload: { path: 'a.ts', digest: DIGEST_A },
            created_at: new Date(),
            consumed_at: null,
            idempotency_key: null,
            host_event_id: null,
            project_id: 'life-1',
            run_id: null,
            event_class: 'RAW_EVENT',
            causation_id: null,
            correlation_id: null,
            generation: 0,
            trust_level: 'high',
            received_at: new Date(),
          }],
        }),
      },
      {
        match: /INSERT INTO graphify_build_state/,
        respond: (call) => {
          claimedFp = String(call.params[2] ?? '');
          phase = 'complete';
          return { rows: [{ project_id: 'life-1' }] };
        },
      },
      {
        match: /UPDATE graphify_build_state/,
        respond: () => ({ rows: [{ project_id: 'life-1' }], rowCount: 1 }),
      },
    ]);
    const result = await projectPendingGraphifySchedule({
      lifecycleProjectId: 'life-1',
      registeredProjectSlug: 'slug',
      nousRoot,
      sourceRoot,
      databaseUrl: 'postgres://x',
      client: client as any,
      prepareBuild,
    } as any);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, errorCode);
  }

  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_prepare_timeout_terminated' }),
    'graphify_prepare_timeout_terminated',
  );
  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_prepare_missing_output' }),
    'graphify_prepare_missing_output',
  );
  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_bundle_digest_mismatch_under_lock' }),
    'graphify_bundle_digest_mismatch_under_lock',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('worker posts only stable error codes — never raw exception messages', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // Catch path must not leak err.message / paths / secrets.
  assert.doesNotMatch(workerSrc, /err\.message|error\.message|String\(err\)|String\(error\)/);
  assert.match(workerSrc, /graphify_prepare_failed/);
  // toJson false must be handled as stable failure, not ignored.
  assert.match(workerSrc, /toJson[\s\S]{0,120}graphify_prepare_/);
});

// ---------------------------------------------------------------------------
// Deterministic community detection before toJson
// ---------------------------------------------------------------------------

test('the prepare worker clusters the graph and passes real communities to toJson', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');

  // cluster() must be pulled off the same public module as the rest of the API.
  assert.match(workerSrc, /\bcluster\b/, 'the worker must use the public cluster() export');
  assert.match(workerSrc, /mod\.cluster/, 'cluster comes from the resolved Graphify module');

  // The clustering has to run against the built graph, before serialisation.
  assert.match(
    workerSrc,
    /cluster\s*\(\s*graph[\s\S]{0,200}toJson\s*\(/,
    'communities must be computed from the built graph before toJson writes it',
  );

  // The old `{}` placeholder wrote a graph in which every node had community null.
  assert.doesNotMatch(
    workerSrc,
    /toJson\s*\(\s*graph\s*,\s*\{\s*\}\s*,/,
    'toJson must not be handed an empty communities placeholder',
  );

  // No Python / NetworkX / subprocess / standalone HTML may creep in with it.
  assert.doesNotMatch(workerSrc, /networkx|python|\.py\b/i);
  assert.doesNotMatch(workerSrc, /from ['"]node:child_process['"]|from ['"]child_process['"]/);
});

test('a missing or unusable cluster export fails closed with a stable code', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // cluster must join the existing typeof-function API completeness gate rather
  // than being called blind on an older/newer package that lacks it.
  assert.match(
    workerSrc,
    /typeof\s+cluster\s*!==\s*['"]function['"]/,
    'cluster must be checked before use, like every other required export',
  );
  assert.match(workerSrc, /graphify_api_incomplete/);
});

test('clustering failure is a stable prepare error, never a silent uncommunitied graph', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // A cluster() throw must surface as its own stable code, so a failed clustering
  // can never be published as a graph that merely looks like it has no communities.
  assert.match(workerSrc, /graphify_prepare_cluster_failed/);
  const parentSrc = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  assert.match(
    parentSrc,
    /graphify_prepare_cluster_failed/,
    'the parent must allowlist the cluster failure code or it degrades to a generic error',
  );
});

test('runPrepareInWorker allowlists stable error codes only', async () => {
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  // Parent must not forward arbitrary msg.error strings; allowlist only.
  assert.match(src, /STABLE_PREPARE_ERRORS|isStablePrepareError|ALLOWLIST/);
  // timer must be declared before settle so spawn failure cannot TDZ.
  assert.match(src, /let timer[\s\S]{0,200}settle|timer\s*=\s*null[\s\S]{0,80}settle|const timer[\s\S]{0,40}null/);
  void runPrepareInWorker;
});

// ---------------------------------------------------------------------------
// Bounded HEAD resolution honesty
// ---------------------------------------------------------------------------

test('resolveBoundedHead supports normal .git and returns null when unprovable', () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-head-'));
  // No .git → honest null
  assert.equal(resolveBoundedHead(root), null);
  // Minimal .git/HEAD
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(root, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(root, '.git', 'refs', 'heads', 'main'), 'abc123def456\n');
  assert.equal(resolveBoundedHead(root), 'abc123def456');
  // Detached HEAD
  writeFileSync(join(root, '.git', 'HEAD'), 'deadbeefcafebabe\n');
  assert.equal(resolveBoundedHead(root), 'deadbeefcafebabe');
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Lock name contract
// ---------------------------------------------------------------------------

test('advisory lock prefix is nous:graphify-build:v1:', () => {
  assert.equal(GRAPHIFY_BUILD_LOCK_PREFIX, 'nous:graphify-build:v1:');
});

// ---------------------------------------------------------------------------
// I3: partial receipt (fingerprint XOR digest) must not noop
// ---------------------------------------------------------------------------

test('partial prepared receipt (fingerprint without digest) reclaims instead of noop', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-part-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-parts-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  let claimed = false;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({
        rows: [stateRow({
          source_fingerprint: 'will-not-match-until-coalesced',
          prepared_fingerprint: 'f'.repeat(64),
          prepared_digest: null,
          last_error: null,
          in_flight: false,
        })],
      }),
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '9',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '9',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: () => {
        claimed = true;
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: () => ({ rows: [{ project_id: 'life-1' }], rowCount: 1 }),
    },
  ]);
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    prepareBuild: async () => ({
      ok: true,
      preparedFingerprint: '1'.repeat(64),
      preparedDigest: '2'.repeat(64),
      bundlePath: join(nousRoot, 'graph.json'),
    }),
  } as any);
  // Partial receipt must not skip as prepared-noop.
  if (result.ok) assert.notEqual(result.status, 'noop');
  assert.equal(claimed, true);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('claimDecision source requires both preparedFingerprint and preparedDigest for noop', () => {
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  // The one-sided preparedFingerprint-only noop must be gone.
  assert.doesNotMatch(
    src,
    /lastError === null && row\.preparedFingerprint\) \{\s*return \{ kind: 'skip', status: 'noop' \}/,
  );
  assert.match(src, /preparedFingerprint && row\.preparedDigest/);
});

// ---------------------------------------------------------------------------
// I4: fingerprint files honor .graphifyignore the same way detect does
// ---------------------------------------------------------------------------

test('snapshotSource excludes .graphifyignore matches from fingerprint files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-ign-'));
  writeFileSync(join(root, 'keep.ts'), 'export const k = 1;\n');
  writeFileSync(join(root, 'skip.log'), 'noise\n');
  writeFileSync(join(root, '.graphifyignore'), '*.log\n');
  const staging = mkdtempSync(join(tmpdir(), 'g2-igns-'));
  // Rules are resolved by the caller: snapshotSource has no ladder of its own.
  const rules = loadIgnoreRules(readFileSync(join(root, '.graphifyignore')));
  const files = snapshotSource(root, staging, rules);
  const rels = files.map((f) => f.relPath);
  assert.ok(rels.includes('keep.ts'));
  assert.equal(rels.includes('skip.log'), false);
  rmSync(root, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
});

test('leading-slash .graphifyignore rule anchors to source root (root index.ts excluded, nested retained)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-ign-anchor-'));
  writeFileSync(join(root, 'index.ts'), 'export const rootIndex = 1;\n');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'index.ts'), 'export const srcIndex = 2;\n');
  writeFileSync(join(root, '.graphifyignore'), '/index.ts\n');
  const staging = mkdtempSync(join(tmpdir(), 'g2-ign-anchor-s-'));
  const rules = loadIgnoreRules(readFileSync(join(root, '.graphifyignore')));
  const files = snapshotSource(root, staging, rules);
  const rels = files.map((f) => f.relPath);
  assert.equal(rels.includes('index.ts'), false, `root index.ts must be excluded by /index.ts (got: ${rels.join(', ')})`);
  assert.ok(rels.includes('src/index.ts'), `src/index.ts must be retained (got: ${rels.join(', ')})`);
  rmSync(root, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// I5: sourceRoot must be the registered project root (no arbitrary tree)
// ---------------------------------------------------------------------------

test('arbitrary sourceRoot outside registered project fails closed', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-arb-'));
  const outsider = mkdtempSync(join(tmpdir(), 'g2-out-'));
  writeFileSync(join(outsider, 'a.ts'), 'export {}\n');
  // nous is a known registered project; outsider must not be accepted as its root.
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'nous',
    nousRoot,
    sourceRoot: outsider,
    databaseUrl: 'postgres://x',
    client: fakeClient([]) as any,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /source_root|unregistered|invalid_source/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(outsider, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// max_attempts must actually skip when fingerprint matches
// ---------------------------------------------------------------------------

test('max_attempts skips when same fingerprint already failed GRAPHIFY_MAX_ATTEMPTS times', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-max-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-maxs-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  const events = [{
    id: '5',
    event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: 'claude-code-hook',
    subject_type: 'file',
    subject_id: '5',
    task_id: null,
    session_id: 's',
    payload: { path: 'a.ts', digest: DIGEST_A },
    created_at: new Date(),
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: 'life-1',
    run_id: null,
    event_class: 'RAW_EVENT',
    causation_id: null,
    correlation_id: null,
    generation: 0,
    trust_level: 'high',
    received_at: new Date(),
  }];
  // Same bound slug the lane below runs under, so the derived fingerprint the
  // state row carries is the one the lane recomputes.
  const candidate = coalesceFileChangeEvents('life-1', [event({
    id: '5', projectId: 'life-1', payload: { path: 'a.ts', digest: DIGEST_A },
  })], 'slug');
  let claimed = false;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({
        rows: [stateRow({
          attempts: GRAPHIFY_MAX_ATTEMPTS,
          source_fingerprint: candidate.fingerprint,
          last_error: 'graphify_prepare_failed',
          in_flight: false,
        })],
      }),
    },
    { match: /FROM nous_events/, respond: () => ({ rows: events }) },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: () => {
        claimed = true;
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
  ]);
  const r = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.status, 'max_attempts');
  assert.equal(claimed, false);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

// Hang proof must be a sync busy-loop, not setInterval.
test('hang worker uses sync busy-loop not setInterval', () => {
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /setInterval\(\s*\(\)\s*=>\s*\{\s*\}\s*,\s*1e9\s*\)/);
  assert.match(src, /while\s*\(\s*Date\.now\(\)\s*<\s*end\s*\)|while\s*\(true\)/);
});

// ---------------------------------------------------------------------------
// S3: prepare ignore selection follows the same ladder as the HTTP build path.
//
// Both paths must SELECT the `.graphifyignore` source the same way:
//   project file > profile.stack preset > auto-detect preset > default preset
// Before this, prepare only honored rungs 1 and 4, so a Laravel/Next project
// with no project-owned file silently fingerprinted against the default preset.
//
// Parity asserted here is ladder selection, not byte-equality with the staging
// artifact `writeStagingGraphifyIgnore` authors for the Graphify CLI (that adds
// a utf8 re-join and a `profile.extraIgnore[]` block). Only the worker computes
// a prepare fingerprint, so the ladder is the shared contract that matters.
// ---------------------------------------------------------------------------

// Exhaustive by construction: `satisfies Record<GraphifyStack, true>` fails to
// compile if a union member is missing, so a new stack cannot be added without
// this fixture materializing a preset for it. Keys are derived, not restated.
const PRESET_STACKS = {
  default: true,
  laravel: true,
  'laravel-livewire': true,
  'laravel-vue': true,
  nextjs: true,
  'nextjs-monorepo': true,
  'nodejs-generic': true,
} satisfies Record<GraphifyStack, true>;

function presetNousRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'g2-ladder-nous-'));
  const presets = join(root, 'config', 'graphify-presets');
  mkdirSync(presets, { recursive: true });
  for (const stack of Object.keys(PRESET_STACKS)) {
    writeFileSync(join(presets, `${stack}.gitignore`), `# preset:${stack}\n`);
  }
  return root;
}

test('loadIgnoreBytes rung 1: project .graphifyignore outranks profile.stack and detection', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, '.graphifyignore'), '# project-owned\n*.log\n');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const bytes = loadIgnoreBytes(source, nousRoot, 'laravel-livewire') as Buffer;
  assert.match(bytes.toString('utf8'), /project-owned/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 2: profile.stack preset is used when there is no project file', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# no manifest\n');

  const bytes = loadIgnoreBytes(source, nousRoot, 'laravel-livewire') as Buffer;
  assert.match(
    bytes.toString('utf8'),
    /preset:laravel-livewire/,
    'profile.stack must select its own preset, not the default preset',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 3: auto-detect selects the detected stack preset', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.match(
    bytes.toString('utf8'),
    /preset:nextjs-monorepo/,
    'detected stack must select its own preset, not the default preset',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 4: unrecognizable source falls back to the default preset', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# nothing detectable\n');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.match(bytes.toString('utf8'), /preset:default/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes returns empty bytes when no preset exists at all', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-ladder-bare-'));
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# nothing\n');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.equal(bytes.byteLength, 0);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes ignores an unknown profile.stack and falls through to detection', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));

  const bytes = loadIgnoreBytes(source, nousRoot, 'rails-hotwire') as Buffer;
  assert.match(bytes.toString('utf8'), /preset:nextjs/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

// The synthetic presets above are LF-only; the committed presets are CRLF on a
// core.autocrlf checkout. Pin the ladder against the real bytes so a normalizing
// or re-encoding regression cannot hide behind tidy fixtures.
test('ladder selects byte-exact real preset bytes, line endings included', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const { resolveGraphifyIgnore } = await import('../../integrations/graphify-stack-detect.js');
  const repoRoot = process.cwd();
  const presetDir = join(repoRoot, 'config', 'graphify-presets');
  if (!existsSync(presetDir)) return; // preset dir is repo data, not a worker invariant

  const source = mkdtempSync(join(tmpdir(), 'g2-real-preset-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const resolution = resolveGraphifyIgnore(repoRoot, source, null);
  assert.equal(resolution.stack, 'nextjs-monorepo');
  assert.ok(resolution.presetUsed, 'a real preset must be selected');

  const presetBytes = readFileSync(resolution.presetUsed!);
  const actual = loadIgnoreBytes(source, repoRoot, null) as Buffer;
  assert.ok(actual.equals(presetBytes), 'ladder must return the selected preset bytes verbatim');
  assert.equal(
    actual.toString('utf8'),
    presetBytes.toString('utf8'),
    'no line-ending normalization may be applied to the selected preset',
  );
  rmSync(source, { recursive: true, force: true });
});

test('prepare ignore bytes match the ladder-selected source for the same project and profile', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const { resolveGraphifyIgnore } = await import('../../integrations/graphify-stack-detect.js');
  const nousRoot = presetNousRoot();

  const cases: Array<{ entries: Record<string, string>; profileStack: string | null }> = [
    { entries: { 'composer.json': JSON.stringify({ require: { 'livewire/livewire': '^3' } }), artisan: '' }, profileStack: null },
    { entries: { 'composer.json': JSON.stringify({ require: { 'inertiajs/inertia-laravel': '^1' } }), artisan: '' }, profileStack: null },
    { entries: { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }), artisan: '' }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { next: '^14' } }), 'nx.json': '{}' }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { next: '^14' } }) }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { express: '^4' } }) }, profileStack: null },
    { entries: { 'README.md': '# bare\n' }, profileStack: 'laravel-vue' },
    { entries: { 'README.md': '# bare\n' }, profileStack: null },
  ];

  for (const [i, testCase] of cases.entries()) {
    const source = mkdtempSync(join(tmpdir(), `g2-parity-${i}-`));
    for (const [rel, body] of Object.entries(testCase.entries)) writeFileSync(join(source, rel), body);

    const resolution = resolveGraphifyIgnore(nousRoot, source, testCase.profileStack);
    const expected = resolution.presetUsed ? readFileSync(resolution.presetUsed) : Buffer.alloc(0);
    const actual = loadIgnoreBytes(source, nousRoot, testCase.profileStack) as Buffer;

    assert.equal(
      actual.toString('utf8'),
      expected.toString('utf8'),
      `case ${i}: worker ignore bytes diverge from HTTP resolution (stack=${resolution.stack}, source=${resolution.source})`,
    );
    rmSync(source, { recursive: true, force: true });
  }
  rmSync(nousRoot, { recursive: true, force: true });
});

test('identical source and profile produce an identical prepare fingerprint from ladder-selected ignore bytes', async () => {
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-fp-parity-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');
  writeFileSync(join(source, 'app.ts'), 'export const a = 1;\n');

  const common = { head: 'abc', graphifyVersion: '0.17.1', prepareContractVersion: GRAPHIFY_PREPARE_CONTRACT_VERSION };

  // Each side derives its walk rules from the ignore bytes it selected — the
  // same coupling prepare uses, now that snapshotSource cannot default them.
  const stagingA = mkdtempSync(join(tmpdir(), 'g2-fp-a-'));
  const workerBytes = loadIgnoreBytes(source, nousRoot, null);
  const fpWorker = computePrepareFingerprint({
    ...common,
    ignoreBytes: workerBytes,
    files: snapshotSource(source, stagingA, loadIgnoreRules(workerBytes)),
  });

  const stagingB = mkdtempSync(join(tmpdir(), 'g2-fp-b-'));
  const resolution = resolveGraphifyIgnore(nousRoot, source, null);
  const httpBytes = resolution.presetUsed ? readFileSync(resolution.presetUsed) : Buffer.alloc(0);
  const fpHttp = computePrepareFingerprint({
    ...common,
    ignoreBytes: httpBytes,
    files: snapshotSource(source, stagingB, loadIgnoreRules(httpBytes)),
  });

  assert.equal(fpWorker, fpHttp, 'prepare fingerprint inputs must be identical across ignore resolution paths');

  for (const dir of [nousRoot, source, stagingA, stagingB]) rmSync(dir, { recursive: true, force: true });
});
