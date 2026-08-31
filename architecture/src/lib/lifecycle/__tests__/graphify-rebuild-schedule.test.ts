/**
 * G2 must ADMIT an explicit rebuild request, not merely have one recorded
 * beside it. These tests bind the request event to the exact page
 * `projectPendingGraphifySchedule` selects and coalesces, so a 202 from the
 * HTTP surface cannot be inert audit data.
 *
 * Fake DB only. No real cluster, no migrations, no live writes.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { StoredNousEvent } from '../../events/types.js';
import {
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_SOURCE_EVENT_TYPES,
  coalesceFileChangeEvents,
  projectPendingGraphifySchedule,
} from '../graphify-schedule-worker.js';
import {
  GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
  GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION,
} from '../graphify-rebuild-request.js';

const DIGEST_A = 'a'.repeat(64);
const SLUG = 'sample-project';
const PROJECT = 'life-1';

type SqlCall = { sql: string; params: unknown[] };
type Handler = { match: RegExp; respond: (call: SqlCall) => { rows: any[]; rowCount?: number } };

function event(partial: Partial<StoredNousEvent> & { id: string }): StoredNousEvent {
  return {
    id: partial.id,
    eventType: partial.eventType ?? GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: partial.source ?? 'claude-code-hook',
    subjectType: partial.subjectType ?? 'file',
    subjectId: partial.subjectId ?? partial.id,
    taskId: null,
    sessionId: 's1',
    payload: partial.payload ?? { path: 'src/a.ts', digest: DIGEST_A },
    createdAt: '2026-08-20T00:00:00.000Z',
    consumedAt: null,
    idempotencyKey: partial.idempotencyKey ?? null,
    hostEventId: null,
    projectId: partial.projectId ?? PROJECT,
    runId: null,
    eventClass: partial.eventClass ?? 'RAW_EVENT',
    causationId: null,
    correlationId: null,
    generation: 0,
    trustLevel: partial.trustLevel ?? 'high',
    receivedAt: '2026-08-20T00:00:00.000Z',
  };
}

function rebuildEvent(id: string, over: Record<string, unknown> = {}): StoredNousEvent {
  return event({
    id,
    eventType: GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
    source: 'nous-mcp',
    subjectType: 'graphify_rebuild',
    subjectId: SLUG,
    eventClass: 'ACTION_EVENT',
    trustLevel: 'medium',
    payload: {
      eventVersion: GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION,
      registeredProjectSlug: SLUG,
      reason: 'operator_request',
      ...over,
    },
  });
}

function rowsToDbShape(events: StoredNousEvent[]): any[] {
  return events.map((e) => ({
    id: e.id,
    event_type: e.eventType,
    source: e.source,
    subject_type: e.subjectType,
    subject_id: e.subjectId,
    task_id: e.taskId,
    session_id: e.sessionId,
    payload: e.payload,
    created_at: e.createdAt,
    consumed_at: e.consumedAt,
    idempotency_key: e.idempotencyKey,
    host_event_id: e.hostEventId,
    project_id: e.projectId,
    run_id: e.runId,
    event_class: e.eventClass,
    causation_id: e.causationId,
    correlation_id: e.correlationId,
    generation: e.generation,
    trust_level: e.trustLevel,
    received_at: e.receivedAt,
  }));
}

function fakeClient(handlers: Handler[]) {
  const calls: SqlCall[] = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      const call: SqlCall = { sql, params };
      calls.push(call);
      const trimmed = sql.trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(trimmed)) return { rows: [] };
      if (trimmed.startsWith('SET LOCAL lock_timeout')) return { rows: [] };
      if (/pg_advisory_xact_lock/.test(trimmed)) return { rows: [{ pg_advisory_xact_lock: '' }] };
      for (const handler of handlers) if (handler.match.test(trimmed)) return handler.respond(call);
      throw new Error('unexpected query: ' + trimmed.slice(0, 160));
    },
  };
}

function stateRow(over: Record<string, unknown> = {}) {
  return {
    project_id: PROJECT,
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
    // Commit-visibility watermark (task 556). A row that has never observed one
    // is NOT settled, which is the honest first-run state; `runSchedule` below
    // drains that bootstrap pass the way a scheduler does.
    watermark_event_id: '0',
    watermark_snapshot_xmax: null,
    settled: false,
    ...over,
  };
}

/**
 * Run the schedule lane over a fixed page with a fixed prior state row.
 *
 * Since task 556 the lane is observe-then-consume: it records a watermark and
 * consumes nothing on the pass that first sees new events, then consumes up to
 * it on the next. That is deliberate — `nous_events.id` is allocated by
 * nextval() before commit, so only ids below a SETTLED watermark are provably
 * safe to consume. This helper therefore runs to quiescence rather than once,
 * which is exactly what a scheduler does and what the acceptance test proves
 * against a real cluster. `writes` accumulates across passes so a caller can
 * still assert on the claim.
 */
async function runSchedule(opts: {
  events: StoredNousEvent[];
  row?: Record<string, unknown> | null;
  prepared?: boolean;
}) {
  const prepareCalls: any[] = [];
  const writes: SqlCall[] = [];
  let stateRowValue = opts.row === undefined ? null : opts.row;
  const client = fakeClient([
    {
      match: /SELECT project_id, pending_build_at/,
      respond: () => ({ rows: stateRowValue ? [stateRowValue] : [] }),
    },
    {
      // The watermark probe, matched BEFORE the page select: both read
      // nous_events, but this one aggregates. Every event in the fixture is
      // committed and visible, so the highest id is the honest observation.
      match: /COALESCE\(MAX\(e\.id\), 0\)/,
      respond: () => {
        const maxId = opts.events.reduce(
          (highest, event) => (BigInt(event.id) > BigInt(highest) ? event.id : highest),
          '0',
        );
        return { rows: [{ max_id: maxId, xmax: '100' }] };
      },
    },
    {
      match: /FROM nous_events/,
      respond: () => ({ rows: rowsToDbShape(opts.events) }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: (call) => {
        // A watermark-only observation is not a claim: reflect it onto the row
        // and mark it settled, modelling the next run's snapshot having moved
        // past the recorded xmax. Recording it as a `write` would make every
        // caller's claim assertion ambiguous.
        if (/watermark_event_id = EXCLUDED\.watermark_event_id/.test(call.sql)) {
          stateRowValue = stateRow({
            ...(stateRowValue ?? {}),
            watermark_event_id: String(call.params[2]),
            watermark_snapshot_xmax: call.params[3],
            settled: true,
          });
          return { rows: [], rowCount: 1 };
        }
        writes.push(call);
        // Reflect the claim so the completion transaction sees its own CAS
        // tuple, exactly as PostgreSQL would.
        if (/VALUES \(\$1,\$2,\$3,TRUE/.test(call.sql)) {
          stateRowValue = stateRow({
            ...(stateRowValue ?? {}),
            pending_build_at: call.params[1],
            source_fingerprint: call.params[2],
            in_flight: true,
            cursor_last_event_id: call.params[3],
            stale_queued: call.params[4],
            attempts: call.params[5],
            updated_at: call.params[6],
          });
        }
        return { rows: [], rowCount: 1 };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: (call) => { writes.push(call); return { rows: [{ project_id: PROJECT }], rowCount: 1 }; },
    },
  ]);

  const pass = () => projectPendingGraphifySchedule({
    lifecycleProjectId: PROJECT,
    registeredProjectSlug: SLUG,
    nousRoot: 'root',
    sourceRoot: 'source-root',
    databaseUrl: 'postgres://fake/db',
    client: client as never,
    prepareBuild: async (input) => {
      prepareCalls.push(input);
      return opts.prepared === false
        ? { ok: false as const, error: 'graphify_prepare_failed' }
        : { ok: true as const, preparedFingerprint: 'f'.repeat(64), preparedDigest: 'd'.repeat(64), bundlePath: '' };
    },
  });

  // Pass one observes the watermark; pass two consumes below it. A failure or a
  // decision that is genuinely terminal is returned as-is rather than retried,
  // so a fail-closed refusal cannot be masked by a second attempt.
  let result = await pass();
  if (result.ok && result.status === 'noop' && prepareCalls.length === 0 && writes.length === 0) {
    result = await pass();
  }
  return { result, prepareCalls, writes, client };
}

// ---------------------------------------------------------------------------
// Admission: the request must be in the page G2 actually selects
// ---------------------------------------------------------------------------

test('the schedule lane selects the rebuild request type alongside file changes', () => {
  assert.deepEqual(
    [...GRAPHIFY_SOURCE_EVENT_TYPES].sort(),
    [GRAPHIFY_FILE_CHANGED_EVENT_TYPE, GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE].sort(),
  );
});

test('G2 admits a rebuild-request-only page and prepares once with no file change', async () => {
  const { result, prepareCalls, client } = await runSchedule({ events: [rebuildEvent('10')] });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, 'prepared');
  assert.equal(result.prepared, true);
  assert.equal(prepareCalls.length, 1, 'prepare must run exactly once');
  assert.deepEqual(prepareCalls[0].candidate.paths, [], 'a rebuild request carries no file paths');
  assert.deepEqual(prepareCalls[0].candidate.rebuildRequestIds, ['10']);
  assert.equal(result.skippedMalformed, 0, 'a valid rebuild request is not malformed');

  // The selected page must be bound to both types, not just file changes.
  const select = client.calls.find((call) => /FROM nous_events/.test(call.sql));
  assert.ok(select, 'the lane must select source events');
  assert.deepEqual(select!.params[1], GRAPHIFY_SOURCE_EVENT_TYPES);
});

test('a rebuild-request-only page claims rather than quarantining as a malformed page', async () => {
  const { writes } = await runSchedule({ events: [rebuildEvent('10')] });
  const claim = writes.find((call) => /in_flight/.test(call.sql) && /VALUES \(\$1,\$2,\$3,TRUE/.test(call.sql));
  assert.ok(claim, 'a rebuild request must produce a claim, not a cursor-only quarantine advance');
  // Cursor law preserved: a claim never advances the cursor.
  assert.equal(claim!.params[3], '0');
});

test('G2 prepares exactly once for one rebuild request: the second pass is a durable noop', async () => {
  const first = await runSchedule({ events: [rebuildEvent('10')] });
  const claim = first.writes.find((call) => /VALUES \(\$1,\$2,\$3,TRUE/.test(call.sql));
  assert.ok(claim);
  const sourceFingerprint = claim!.params[2] as string;

  // Same page reselected because G3 has not advanced the cursor yet, but a
  // complete receipt now exists for this exact fingerprint.
  const second = await runSchedule({
    events: [rebuildEvent('10')],
    row: stateRow({
      source_fingerprint: sourceFingerprint,
      prepared_fingerprint: 'f'.repeat(64),
      prepared_digest: 'd'.repeat(64),
      last_error: null,
    }),
  });
  assert.equal(second.result.ok, true);
  if (!second.result.ok) return;
  assert.equal(second.result.status, 'noop');
  assert.equal(second.prepareCalls.length, 0, 'prepare must not run twice for one request');
});

test('a later rebuild request invalidates the receipt and earns a fresh prepare', async () => {
  const first = await runSchedule({ events: [rebuildEvent('10')] });
  const claim = first.writes.find((call) => /VALUES \(\$1,\$2,\$3,TRUE/.test(call.sql));
  const sourceFingerprint = claim!.params[2] as string;

  const second = await runSchedule({
    events: [rebuildEvent('10'), rebuildEvent('11')],
    row: stateRow({
      source_fingerprint: sourceFingerprint,
      prepared_fingerprint: 'f'.repeat(64),
      prepared_digest: 'd'.repeat(64),
    }),
  });
  assert.equal(second.result.ok, true);
  if (!second.result.ok) return;
  assert.equal(second.result.status, 'prepared');
  assert.equal(second.prepareCalls.length, 1);
  assert.deepEqual(second.prepareCalls[0].candidate.rebuildRequestIds, ['10', '11']);
});

// ---------------------------------------------------------------------------
// Coalescing law
// ---------------------------------------------------------------------------

test('the coalescing law is deterministic and independent of page order', () => {
  const events = [event({ id: '5' }), rebuildEvent('7'), event({ id: '6', payload: { path: 'src/b.ts', digest: DIGEST_A } })];
  const forward = coalesceFileChangeEvents(PROJECT, events, SLUG);
  const reversed = coalesceFileChangeEvents(PROJECT, [...events].reverse(), SLUG);
  assert.equal(forward.fingerprint, reversed.fingerprint);
  assert.deepEqual(forward.rebuildRequestIds, reversed.rebuildRequestIds);
  assert.deepEqual(forward.paths, reversed.paths);
});

test('a file-change-only page keeps its existing fingerprint law byte-identical', () => {
  // Adding rebuild admission must not silently re-fingerprint every project
  // and force one spurious re-prepare across the fleet. Proven by comparing
  // BOUND-SLUG calls against the historical digest law directly — never by
  // omitting the slug, which is no longer a legal call.
  const fileOnly = [event({ id: '5' })];
  const candidate = coalesceFileChangeEvents(PROJECT, fileOnly, SLUG);
  assert.deepEqual(candidate.rebuildRequestIds, []);

  // Historical law: sha256 over projectId then each sorted path/digest pair.
  const expected = createHash('sha256')
    .update([PROJECT, 'src/a.ts', DIGEST_A].join('\0'))
    .digest('hex');
  assert.equal(candidate.fingerprint, expected, 'file-only pages must keep the pre-rebuild digest');

  // A different bound slug cannot change a page that carries no request.
  const otherBound = coalesceFileChangeEvents(PROJECT, fileOnly, 'another-project');
  assert.equal(otherBound.fingerprint, candidate.fingerprint);
});

test('the coalescer contract requires a bound slug: omission is not a legal call', () => {
  // coalesceFileChangeEvents is defined in graphify-fingerprint.ts (extracted
  // pure module) and re-exported from graphify-schedule-worker.ts; the
  // required-parameter characterization must be checked at its definition site.
  const source = readFileSync(join(import.meta.dirname, '..', 'graphify-fingerprint.ts'), 'utf8');
  // Characterization of the required parameter. An optional slug let a caller
  // silently degrade to file-only behaviour and score every rebuild request as
  // malformed — a wedge that looks like an empty page.
  assert.doesNotMatch(source, /boundSlug\?\s*:/, 'boundSlug must not be optional');
  assert.match(source, /boundSlug:\s*string/);
  // Both production callers pass their own registered slug explicitly.
  const scheduleWorker = readFileSync(join(import.meta.dirname, '..', 'graphify-schedule-worker.ts'), 'utf8');
  assert.match(scheduleWorker, /coalesceFileChangeEvents\(lifecycleProjectId,\s*events,\s*registeredProjectSlug\)/);
  const publication = readFileSync(join(import.meta.dirname, '..', 'graphify-publication-worker.ts'), 'utf8');
  assert.match(publication, /coalesceFileChangeEvents\(\s*[\s\S]{0,200}?slug,?\s*\)/);
});

// ---------------------------------------------------------------------------
// Binding mismatch is a DISTINCT fact, never generic poison
// ---------------------------------------------------------------------------

test('a shape-valid request bound to another project is counted distinctly, not as malformed', () => {
  const candidate = coalesceFileChangeEvents(
    PROJECT,
    [rebuildEvent('9', { registeredProjectSlug: 'other-project' })],
    SLUG,
  );
  // Closed keys, known version, known reason — only the binding disagrees.
  // Filing that as generic malformed would let the poison path consume it.
  assert.equal(candidate.refusedBindingRequests, 1);
  assert.equal(candidate.skippedMalformed, 0, 'a binding mismatch is not a malformed payload');
  assert.deepEqual(candidate.rebuildRequestIds, [], 'a foreign binding is never admitted');
});

test('genuinely malformed requests stay malformed and do not inflate the binding counter', () => {
  for (const [label, bad] of [
    ['unknown version', rebuildEvent('9', { eventVersion: 'graphify_rebuild_request/v99' })],
    ['unknown reason', rebuildEvent('9', { reason: 'because_i_said_so' })],
    ['extra key', rebuildEvent('9', { path: 'src/a.ts' })],
    ['non-object payload', event({ id: '9', eventType: GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE, payload: 'rebuild' as never })],
  ] as const) {
    const candidate = coalesceFileChangeEvents(PROJECT, [bad], SLUG);
    assert.equal(candidate.skippedMalformed, 1, label);
    assert.equal(candidate.refusedBindingRequests, 0, `${label} must not count as a binding mismatch`);
  }
});

test('cross-project containment still wins over binding classification', () => {
  // A foreign envelope project_id is refused by the project bound before its
  // payload is ever read: it is malformed input for this lane, not a binding
  // mismatch within it.
  const candidate = coalesceFileChangeEvents(
    PROJECT,
    [rebuildEvent('9')].map((e) => ({ ...e, projectId: 'life-2' })),
    SLUG,
  );
  assert.equal(candidate.skippedMalformed, 1);
  assert.equal(candidate.refusedBindingRequests, 0);
  assert.deepEqual(candidate.rebuildRequestIds, []);
});

test('G2 fails closed on a binding mismatch and never runs the poison cursor advance', async () => {
  const { result, prepareCalls, writes } = await runSchedule({
    events: [rebuildEvent('12', { registeredProjectSlug: 'other-project' })],
  });
  assert.equal(result.ok, false, 'a binding mismatch must not look like a durable noop');
  if (result.ok) return;
  assert.equal(result.error, 'graphify_rebuild_binding_mismatch');
  // No slug, no payload, no event body in the error.
  assert.equal(result.error.includes('other-project'), false);
  assert.equal(prepareCalls.length, 0, 'a mismatched ask must not prepare');
  assert.deepEqual(writes, [], 'no claim and no cursor advance may be written');
});

test('a mixed page carrying one binding mismatch fails closed before any claim', async () => {
  // The dangerous case: a valid file change (or valid request) beside a
  // mismatched ask. Advancing the cursor here would consume the mismatched
  // request silently and it could never be reviewed.
  for (const page of [
    [event({ id: '20' }), rebuildEvent('21', { registeredProjectSlug: 'other-project' })],
    [rebuildEvent('20'), rebuildEvent('21', { registeredProjectSlug: 'other-project' })],
  ]) {
    const { result, prepareCalls, writes } = await runSchedule({ events: page });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, 'graphify_rebuild_binding_mismatch');
    assert.equal(prepareCalls.length, 0);
    assert.deepEqual(writes, [], 'a mixed page must not advance the cursor past the mismatch');
  }
});

test('a genuinely malformed-only page keeps its atomic cursor advance', async () => {
  // Regression guard for the fail-closed change above: real poison must still
  // quarantine, or the lane wedges on an unreadable page.
  const { result, prepareCalls, writes } = await runSchedule({
    events: [rebuildEvent('12', { reason: 'because_i_said_so' })],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, 'noop');
  assert.equal(prepareCalls.length, 0);
  const advance = writes.find((call) => /cursor_last_event_id = GREATEST/.test(call.sql));
  assert.ok(advance, 'malformed-only pages must still advance the cursor');
  assert.equal(advance!.params[1], '12');
});

test('a rebuild request changes the fingerprint of an otherwise identical page', () => {
  const fileOnly = coalesceFileChangeEvents(PROJECT, [event({ id: '5' })], SLUG);
  const mixed = coalesceFileChangeEvents(PROJECT, [event({ id: '5' }), rebuildEvent('6')], SLUG);
  assert.notEqual(fileOnly.fingerprint, mixed.fingerprint);
  assert.deepEqual(mixed.paths, fileOnly.paths, 'the file contribution is unchanged');
  assert.deepEqual(mixed.rebuildRequestIds, ['6']);
  assert.equal(mixed.lastEventId, '6');
});

test('two distinct rebuild requests coalesce into one bounded claim', () => {
  const candidate = coalesceFileChangeEvents(PROJECT, [rebuildEvent('8'), rebuildEvent('9')], SLUG);
  assert.deepEqual(candidate.rebuildRequestIds, ['8', '9']);
  assert.equal(candidate.skippedMalformed, 0);
  assert.equal(candidate.firstEventId, '8');
  assert.equal(candidate.lastEventId, '9');
});

// ---------------------------------------------------------------------------
// Poison: fail closed, never wedge the page
// ---------------------------------------------------------------------------

test('a malformed rebuild request is refused, never admitted as work', () => {
  // A foreign slug is deliberately NOT in this list: it is shape-valid and is
  // classified as a binding mismatch, which fails closed instead of being
  // quarantined. See the binding-mismatch tests above.
  for (const [label, bad] of [
    ['unknown version', rebuildEvent('9', { eventVersion: 'graphify_rebuild_request/v99' })],
    ['unknown reason', rebuildEvent('9', { reason: 'because_i_said_so' })],
    ['extra key', rebuildEvent('9', { path: 'src/a.ts' })],
    ['missing reason', event({
      id: '9',
      eventType: GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
      payload: { eventVersion: GRAPHIFY_REBUILD_REQUEST_EVENT_VERSION, registeredProjectSlug: SLUG },
    })],
    ['malformed slug shape', rebuildEvent('9', { registeredProjectSlug: 'not a slug' })],
    ['non-object payload', event({ id: '9', eventType: GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE, payload: 'rebuild' as never })],
  ] as const) {
    const candidate = coalesceFileChangeEvents(PROJECT, [bad], SLUG);
    assert.deepEqual(candidate.rebuildRequestIds, [], `${label} must not be admitted`);
    assert.equal(candidate.refusedBindingRequests, 0, `${label} is malformed, not a binding mismatch`);
    assert.equal(candidate.skippedMalformed, 1, `${label} must count as malformed`);
  }
});

test('a page of only malformed rebuild requests quarantines instead of wedging', async () => {
  const { result, prepareCalls, writes } = await runSchedule({
    events: [rebuildEvent('12', { reason: 'because_i_said_so' })],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, 'noop');
  assert.equal(prepareCalls.length, 0);
  assert.equal(result.skippedMalformed, 1);
  // Existing poison semantics: the cursor advances past the page so a later
  // valid event above it is reachable.
  const advance = writes.find((call) => /cursor_last_event_id = GREATEST/.test(call.sql));
  assert.ok(advance, 'the malformed-only page must advance the cursor');
  assert.equal(advance!.params[1], '12');
});

test('a foreign-project row in the page is still refused by the project bound', () => {
  const candidate = coalesceFileChangeEvents(PROJECT, [rebuildEvent('9')].map((e) => ({ ...e, projectId: 'life-2' })), SLUG);
  assert.deepEqual(candidate.rebuildRequestIds, []);
  assert.equal(candidate.skippedMalformed, 1);
});

// ---------------------------------------------------------------------------
// G3 stays the only writer and reads the identical page
// ---------------------------------------------------------------------------

test('G3 selects and coalesces the identical page G2 claimed on', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'graphify-publication-worker.ts'), 'utf8');
  // A widened G2 page with an unwidened G3 page makes every publication fail
  // graphify_publish_stale_receipt.
  assert.match(source, /GRAPHIFY_SOURCE_EVENT_TYPES/);
  assert.match(source, /event_type = ANY\(\$2\)/);
  // The slug bound must be passed, or G3 would score every rebuild row malformed.
  assert.match(source, /coalesceFileChangeEvents\(\s*[\s\S]{0,200}?slug,?\s*\)/);
});

// G2 and G3 must agree byte-for-byte on the page and the law. These run the
// real publication lane over a rebuild-request-only page and a mixed page.
test('G3 accepts a receipt claimed on a rebuild-request-only page and advances past it', async () => {
  const { publishPreparedGraphify } = await import('../graphify-publication-worker.js');
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync: read, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');

  const prepared = 'a'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'g3-rebuild-'));
  try {
    const bundleDir = join(root, 'projects', SLUG, 'runtime', 'graphify', 'bundles', prepared);
    mkdirSync(bundleDir, { recursive: true });
    const bytes = Buffer.from('{"nodes":[{"id":"n1","source_file":"src/a.ts"}],"links":[]}');
    writeFileSync(join(bundleDir, 'graph.json'), bytes);
    const preparedDigest = createHash('sha256').update(bytes).digest('hex');

    const page = [rebuildEvent('21')];
    // The receipt was claimed on exactly this page, under the shared law.
    const claimed = coalesceFileChangeEvents(PROJECT, page, SLUG);

    const row = {
      project_id: PROJECT, source_fingerprint: claimed.fingerprint,
      prepared_fingerprint: prepared, prepared_digest: preparedDigest,
      last_published_digest: null, in_flight: false, cursor_last_event_id: '0', last_error: null,
    };
    const calls: SqlCall[] = [];
    const db = {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        const q = sql.trim();
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL')) return { rows: [] };
        if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
        if (q.includes('FROM graphify_build_state')) return { rows: [row] };
        if (q.includes('FROM nous_events')) return { rows: rowsToDbShape(page) };
        if (q.startsWith('UPDATE graphify_build_state')) return { rows: [{ project_id: PROJECT }] };
        throw new Error(`unexpected: ${q.slice(0, 80)}`);
      },
    };

    const result = await publishPreparedGraphify({
      lifecycleProjectId: PROJECT, registeredProjectSlug: SLUG,
      nousRoot: root, databaseUrl: 'postgres://isolated', client: db as never, limit: 10,
    });
    assert.equal(result.ok, true, 'a rebuild-request-only receipt must not be rejected as stale');
    if (!result.ok) return;
    assert.equal(result.status, 'published');
    // The request is consumed: the cursor moves past the rebuild event.
    assert.equal(result.cursorLastEventId, '21');
    assert.deepEqual(read(join(root, 'projects', SLUG, 'runtime', 'graphify', 'graph.json')), bytes);

    const select = calls.find((call) => call.sql.includes('FROM nous_events'));
    assert.deepEqual(select!.params[1], GRAPHIFY_SOURCE_EVENT_TYPES, 'G3 must select the same bounded types');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('G3 refuses a receipt whose page gained a later rebuild request', async () => {
  const { publishPreparedGraphify } = await import('../graphify-publication-worker.js');
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');

  const prepared = 'a'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'g3-rebuild-stale-'));
  try {
    const bundleDir = join(root, 'projects', SLUG, 'runtime', 'graphify', 'bundles', prepared);
    mkdirSync(bundleDir, { recursive: true });
    const bytes = Buffer.from('{"nodes":[],"links":[]}');
    writeFileSync(join(bundleDir, 'graph.json'), bytes);

    const claimedOn = coalesceFileChangeEvents(PROJECT, [rebuildEvent('21')], SLUG);
    // A second request landed after the claim: the receipt is outdated.
    const livePage = [rebuildEvent('21'), event({ id: '22' })];

    const row = {
      project_id: PROJECT, source_fingerprint: claimedOn.fingerprint,
      prepared_fingerprint: prepared, prepared_digest: createHash('sha256').update(bytes).digest('hex'),
      last_published_digest: null, in_flight: false, cursor_last_event_id: '0', last_error: null,
    };
    const db = {
      async query(sql: string) {
        const q = sql.trim();
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL')) return { rows: [] };
        if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
        if (q.includes('FROM graphify_build_state')) return { rows: [row] };
        if (q.includes('FROM nous_events')) return { rows: rowsToDbShape(livePage) };
        if (q.startsWith('UPDATE graphify_build_state')) throw new Error('must not advance state');
        throw new Error(`unexpected: ${q.slice(0, 80)}`);
      },
    };
    const result = await publishPreparedGraphify({
      lifecycleProjectId: PROJECT, registeredProjectSlug: SLUG,
      nousRoot: root, databaseUrl: 'postgres://isolated', client: db as never, limit: 10,
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, 'graphify_publish_stale_receipt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('G3 refuses a page containing a binding mismatch before canonical write or cursor advance', async () => {
  const { publishPreparedGraphify } = await import('../graphify-publication-worker.js');
  const { createHash: hash } = await import('node:crypto');
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');

  const prepared = 'a'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'g3-binding-'));
  try {
    const bundleDir = join(root, 'projects', SLUG, 'runtime', 'graphify', 'bundles', prepared);
    mkdirSync(bundleDir, { recursive: true });
    const bytes = Buffer.from('{"nodes":[{"id":"n1","source_file":"src/a.ts"}],"links":[]}');
    writeFileSync(join(bundleDir, 'graph.json'), bytes);

    // The receipt was claimed on a clean page; a mismatched ask landed after.
    const claimed = coalesceFileChangeEvents(PROJECT, [event({ id: '30' })], SLUG);
    const livePage = [event({ id: '30' }), rebuildEvent('31', { registeredProjectSlug: 'other-project' })];

    const row = {
      project_id: PROJECT, source_fingerprint: claimed.fingerprint,
      prepared_fingerprint: prepared, prepared_digest: hash('sha256').update(bytes).digest('hex'),
      last_published_digest: null, in_flight: false, cursor_last_event_id: '0', last_error: null,
    };
    const db = {
      async query(sql: string) {
        const q = sql.trim();
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL')) return { rows: [] };
        if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
        if (q.includes('FROM graphify_build_state')) return { rows: [row] };
        if (q.includes('FROM nous_events')) return { rows: rowsToDbShape(livePage) };
        if (q.startsWith('UPDATE graphify_build_state')) throw new Error('must not advance state');
        throw new Error(`unexpected: ${q.slice(0, 80)}`);
      },
    };
    const result = await publishPreparedGraphify({
      lifecycleProjectId: PROJECT, registeredProjectSlug: SLUG,
      nousRoot: root, databaseUrl: 'postgres://isolated', client: db as never, limit: 10,
    });
    assert.equal(result.ok, false, 'G3 must not silently consume a mismatched ask');
    if (result.ok) return;
    assert.equal(result.error, 'graphify_rebuild_binding_mismatch');
    assert.equal(result.error.includes('other-project'), false);
    // Fail closed BEFORE the canonical graph is replaced.
    assert.equal(
      existsSync(join(root, 'projects', SLUG, 'runtime', 'graphify', 'graph.json')),
      false,
      'no canonical write may happen on a mismatched page',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('G3 accepts a mixed file-change and rebuild-request receipt', async () => {
  const { publishPreparedGraphify } = await import('../graphify-publication-worker.js');
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');

  const prepared = 'a'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'g3-rebuild-mixed-'));
  try {
    const bundleDir = join(root, 'projects', SLUG, 'runtime', 'graphify', 'bundles', prepared);
    mkdirSync(bundleDir, { recursive: true });
    const bytes = Buffer.from('{"nodes":[{"id":"n1","source_file":"src/a.ts"}],"links":[]}');
    writeFileSync(join(bundleDir, 'graph.json'), bytes);

    const page = [event({ id: '30' }), rebuildEvent('31')];
    const claimed = coalesceFileChangeEvents(PROJECT, page, SLUG);
    const row = {
      project_id: PROJECT, source_fingerprint: claimed.fingerprint,
      prepared_fingerprint: prepared, prepared_digest: createHash('sha256').update(bytes).digest('hex'),
      last_published_digest: null, in_flight: false, cursor_last_event_id: '0', last_error: null,
    };
    const db = {
      async query(sql: string) {
        const q = sql.trim();
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL')) return { rows: [] };
        if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
        if (q.includes('FROM graphify_build_state')) return { rows: [row] };
        if (q.includes('FROM nous_events')) return { rows: rowsToDbShape(page) };
        if (q.startsWith('UPDATE graphify_build_state')) return { rows: [{ project_id: PROJECT }] };
        throw new Error(`unexpected: ${q.slice(0, 80)}`);
      },
    };
    const result = await publishPreparedGraphify({
      lifecycleProjectId: PROJECT, registeredProjectSlug: SLUG,
      nousRoot: root, databaseUrl: 'postgres://isolated', client: db as never, limit: 10,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.cursorLastEventId, '31', 'the cursor must clear both the change and the request');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the schedule lane remains prepare-only and never publishes', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'graphify-schedule-worker.ts'), 'utf8');
  for (const forbidden of ['publishPreparedGraphify', 'last_published_digest =', 'reconcileCore']) {
    assert.equal(source.includes(forbidden), false, `G2 must not reference ${forbidden}`);
  }
});
