import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import {
  readRecentWork,
  resolveRegisteredLifecycleProjectId,
  RECENT_WORK_MAX_ENTRIES,
  RECENT_WORK_MAX_EVIDENCE_PER_ENTRY,
  sanitizeRecentWorkRow,
  type RecentWorkEntry,
} from '../recent-work.js';
import { resolveLifecycleProjectId } from '../overview.js';
import { routeLifecycle } from '../../../routes/lifecycle-routes.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }
  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string) {
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method, url, headers: {} });
  return req as never;
}

function fakeClient(rows: Record<string, unknown>[]) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/FROM nous_events/i.test(sql)) {
        const projectId = params[0] as string;
        const limit = Number(params[1] ?? 50);
        const filtered = rows
          .filter((r) => r.project_id === projectId)
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, limit);
        return { rows: filtered };
      }
      return { rows: [] };
    },
  };
}

test('recent-work: fails closed when project identity is unmapped (never falls back to slug)', async () => {
  const client = fakeClient([]);
  const result = await readRecentWork(
    { projectSlug: 'unmapped-project' },
    {
      client,
      resolveProjectId: (slug) => resolveLifecycleProjectId(slug, { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'lifecycle-proj-nous' }),
    },
  );

  assert.deepEqual(result, {
    state: 'unavailable',
    reason: 'project_identity_unmapped',
    entries: [],
  });
  // Must fail closed without running any database query
  assert.equal(client.calls.length, 0);
});

test('recent-work: enforces project isolation with mapped project ID', async () => {
  const mockRows = [
    {
      id: 1,
      project_id: 'lifecycle-proj-alpha',
      event_type: 'host:tool:completed',
      source: 'claude-code-hook',
      task_id: 'task-1',
      run_id: 'run-1',
      session_id: 'sess-1',
      created_at: new Date('2026-08-20T10:00:00Z'),
      payload: { toolName: 'Edit', outcome: 'success' },
    },
    {
      id: 2,
      project_id: 'lifecycle-proj-beta',
      event_type: 'host:tool:completed',
      source: 'claude-code-hook',
      task_id: 'task-2',
      run_id: 'run-2',
      session_id: 'sess-2',
      created_at: new Date('2026-08-20T10:05:00Z'),
      payload: { toolName: 'Bash', outcome: 'success' },
    },
  ];

  const client = fakeClient(mockRows);
  const result = await readRecentWork(
    { projectSlug: 'alpha' },
    {
      client,
      resolveProjectId: (slug) => (slug === 'alpha' ? 'lifecycle-proj-alpha' : null),
    },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, '1');
  assert.equal(result.entries[0].taskId, 'task-1');
  assert.equal(client.calls[0].params?.[0], 'lifecycle-proj-alpha');
});

test('recent-work: returns entries in newest-first order', async () => {
  const mockRows = [
    {
      id: 10,
      project_id: 'proj-1',
      event_type: 'executor:started',
      created_at: new Date('2026-08-20T10:00:00Z'),
      payload: { status: 'started' },
    },
    {
      id: 25,
      project_id: 'proj-1',
      event_type: 'executor:complete',
      created_at: new Date('2026-08-20T10:05:00Z'),
      payload: { status: 'completed', outcome: 'success' },
    },
    {
      id: 15,
      project_id: 'proj-1',
      event_type: 'host:tool:completed',
      created_at: new Date('2026-08-20T10:02:00Z'),
      payload: { toolName: 'Read', outcome: 'success' },
    },
  ];

  const client = fakeClient(mockRows);
  const result = await readRecentWork(
    { projectSlug: 'nous' },
    { client, resolveProjectId: () => 'proj-1' },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[0].id, '25');
  assert.equal(result.entries[1].id, '15');
  assert.equal(result.entries[2].id, '10');
});

test('recent-work: caps results at at most 50 entries', async () => {
  const mockRows = Array.from({ length: 65 }, (_, i) => ({
    id: i + 1,
    project_id: 'proj-1',
    event_type: 'agent:activity',
    created_at: new Date(Date.now() - (65 - i) * 1000),
    payload: { status: 'active' },
  }));

  const client = fakeClient(mockRows);
  const result = await readRecentWork(
    { projectSlug: 'nous', limit: 100 },
    { client, resolveProjectId: () => 'proj-1' },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.entries.length, RECENT_WORK_MAX_ENTRIES);
  assert.equal(result.entries.length, 50);
  assert.equal(result.entries[0].id, '65');
  assert.equal(result.entries[49].id, '16');
});

test('recent-work: includes optional workerId when present and omits when absent', async () => {
  const mockRows = [
    {
      id: 1,
      project_id: 'proj-1',
      event_type: 'executor:complete',
      created_at: new Date('2026-08-20T10:00:00Z'),
      payload: { status: 'completed', workerId: 'worker-42' },
    },
    {
      id: 2,
      project_id: 'proj-1',
      event_type: 'executor:complete',
      created_at: new Date('2026-08-20T10:05:00Z'),
      payload: { status: 'completed' },
    },
  ];

  const client = fakeClient(mockRows);
  const result = await readRecentWork(
    { projectSlug: 'nous' },
    { client, resolveProjectId: () => 'proj-1' },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.entries[0].id, '2');
  assert.equal(result.entries[0].workerId, undefined);
  assert.equal(result.entries[1].id, '1');
  assert.equal(result.entries[1].workerId, 'worker-42');
});

test('recent-work: time must be valid ISO or null (never fabricate now or pass raw text)', () => {
  const validIso = sanitizeRecentWorkRow({
    id: 1,
    created_at: '2026-08-20T12:00:00.000Z',
    event_type: 'host:tool:completed',
    payload: {},
  });
  assert.equal(validIso.time, '2026-08-20T12:00:00.000Z');

  const invalidText = sanitizeRecentWorkRow({
    id: 2,
    created_at: 'not-a-valid-date-string',
    occurred_at: null,
    event_type: 'host:tool:completed',
    payload: {},
  });
  assert.equal(invalidText.time, null);

  const emptyDate = sanitizeRecentWorkRow({
    id: 3,
    created_at: null,
    occurred_at: undefined,
    event_type: 'host:tool:completed',
    payload: {},
  });
  assert.equal(emptyDate.time, null);
});

test('recent-work: an execution identity is carried only when the row names one', () => {
  // The desktop pane needs a canonical execution to bind to. Without it the
  // Start control has nothing to name, so the row must carry the identity the
  // host-control ingest already stamped as this event's subject.
  const named = sanitizeRecentWorkRow({
    id: 1,
    event_type: 'host:execution:result',
    subject_type: 'host_execution',
    subject_id: 'exec-1',
    payload: {},
  });
  assert.equal(named.executionId, 'exec-1');

  // A different subject is not an execution. Reading its id as one would let
  // the pane offer to start work that this row never described.
  const otherSubject = sanitizeRecentWorkRow({
    id: 2,
    event_type: 'lifecycle:task:updated',
    subject_type: 'task',
    subject_id: 'task-9',
    payload: {},
  });
  assert.equal(otherSubject.executionId, null);

  // The identifier grammar is the same one admission enforces: a value the
  // resolver would refuse must never reach the pane as a bindable identity.
  const hostile = sanitizeRecentWorkRow({
    id: 3,
    event_type: 'host:execution:result',
    subject_type: 'host_execution',
    subject_id: 'exec 1; drop\n',
    payload: {},
  });
  assert.equal(hostile.executionId, null);
});

test('recent-work: duration is bounded and status/outcome use closed vocabulary only', () => {
  // Closed vocabulary accepted
  const validEntry = sanitizeRecentWorkRow({
    id: 1,
    event_type: 'host:tool:completed',
    payload: {
      status: 'completed',
      outcome: 'success',
      durationMs: 2500,
    },
  });
  assert.equal(validEntry.status, 'completed');
  assert.equal(validEntry.outcome, 'success');
  assert.equal(validEntry.duration, 2500);

  // Hostile / arbitrary status and outcome strings rejected
  const hostileEntry = sanitizeRecentWorkRow({
    id: 2,
    event_type: 'host:tool:completed',
    payload: {
      status: '<script>alert(1)</script>',
      outcome: 'SUPER_ADMIN_BYPASS',
      durationMs: -500,
    },
  });
  // Arbitrary strings not in closed vocabulary are discarded (fall back to derived or undefined)
  assert.notEqual(hostileEntry.status, '<script>alert(1)</script>');
  assert.notEqual(hostileEntry.outcome, 'SUPER_ADMIN_BYPASS');
  assert.equal(hostileEntry.duration, undefined);

  // Duration exceeding max (e.g. 7 days in ms) discarded
  const excessiveDuration = sanitizeRecentWorkRow({
    id: 3,
    event_type: 'host:tool:completed',
    payload: {
      durationMs: 999_999_999_999,
    },
  });
  assert.equal(excessiveDuration.duration, undefined);
});

test('recent-work: validates evidence pointers with validatePointer and caps count', () => {
  const row = {
    id: 1,
    event_type: 'host:tool:completed',
    payload: {
      evidence: [
        // Valid pointer 1
        { uri: 'artifact://report-1', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: true },
        // Valid pointer 2
        { uri: 'evidence://proof-2', trust: 'evidence', freshness: 'current', durable: true, maySupportCurrentState: true },
        // Hostile pointer: secret in URI
        { uri: 'artifact://report?token=ghp_123456789012345678901234567890123456', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: true },
        // Hostile pointer: invalid scheme
        { uri: 'https://evil.com/leak', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: true },
        // Hostile pointer: invalid trust
        { uri: 'artifact://report-3', trust: 'untrusted_custom', freshness: 'current', durable: true, maySupportCurrentState: true },
        // Hostile pointer: the inbound legacy rewind scheme cannot be durable
        { uri: 'omni-rewind://state-1', trust: 'ephemeral', freshness: 'current', durable: true, maySupportCurrentState: false },
        // Valid pointers for cap testing (repeat 10 valid items)
        ...Array.from({ length: 10 }, (_, i) => ({
          uri: `artifact://extra-${i}`,
          trust: 'artifact',
          freshness: 'current',
          durable: true,
          maySupportCurrentState: true,
        })),
      ],
    },
  };

  const entry = sanitizeRecentWorkRow(row);
  assert.ok(Array.isArray(entry.evidence));
  // Must cap at RECENT_WORK_MAX_EVIDENCE_PER_ENTRY (8)
  assert.equal(entry.evidence.length, RECENT_WORK_MAX_EVIDENCE_PER_ENTRY);
  assert.equal(entry.evidence.length, 8);

  // Each emitted pointer has ONLY validated scalar fields
  for (const ptr of entry.evidence) {
    assert.equal(typeof ptr.uri, 'string');
    assert.ok(ptr.uri.startsWith('artifact://') || ptr.uri.startsWith('evidence://'));
    assert.equal(typeof ptr.trust, 'string');
    assert.equal(typeof ptr.freshness, 'string');
    assert.equal(typeof ptr.durable, 'boolean');
    assert.equal(typeof ptr.maySupportCurrentState, 'boolean');
    assert.equal((ptr as any).payload, undefined);
  }
});

test('recent-work: strictly excludes detail bodies, raw payloads, messages, commands, and transcripts', async () => {
  const mockRows = [
    {
      id: 1,
      project_id: 'proj-1',
      event_type: 'host:tool:completed',
      task_id: 'task-99',
      run_id: 'run-99',
      session_id: 'sess-99',
      created_at: new Date('2026-08-20T10:00:00Z'),
      payload: {
        toolName: 'Bash',
        outcome: 'success',
        durationMs: 142,
        command: 'cat /etc/passwd',
        commands: ['rm -rf /tmp', 'ls -la'],
        message: 'secret raw user prompt message',
        prompt: 'system prompt instructions',
        transcript: 'full transcript history',
        stdout: 'sensitive stdout stream',
        stderr: 'sensitive stderr stream',
        diff: '--- a/file\n+++ b/file',
        toolInput: { cmd: 'dangerous' },
        toolResponse: { body: 'forbidden content' },
        evidence: [{ uri: 'artifact://report-1', trust: 'artifact', freshness: 'current', durable: true, maySupportCurrentState: true }],
      },
    },
  ];

  const client = fakeClient(mockRows);
  const result = await readRecentWork(
    { projectSlug: 'nous' },
    { client, resolveProjectId: () => 'proj-1' },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const entry = result.entries[0] as Record<string, unknown>;

  // Allowed fields
  assert.equal(entry.id, '1');
  assert.equal(entry.time, '2026-08-20T10:00:00.000Z');
  assert.equal(entry.label, 'tool:Bash');
  assert.equal(entry.outcome, 'success');
  assert.equal(entry.duration, 142);
  assert.equal(entry.runId, 'run-99');
  assert.equal(entry.taskId, 'task-99');
  assert.equal(entry.sessionId, 'sess-99');
  assert.ok(Array.isArray(entry.evidence));
  assert.equal((entry.evidence as any[])[0].uri, 'artifact://report-1');

  // Strictly forbidden fields
  assert.equal(entry.payload, undefined);
  assert.equal(entry.command, undefined);
  assert.equal(entry.commands, undefined);
  assert.equal(entry.message, undefined);
  assert.equal(entry.prompt, undefined);
  assert.equal(entry.transcript, undefined);
  assert.equal(entry.stdout, undefined);
  assert.equal(entry.stderr, undefined);
  assert.equal(entry.diff, undefined);
  assert.equal(entry.toolInput, undefined);
  assert.equal(entry.toolResponse, undefined);
});

test('routes: /api/lifecycle/recent-work serves 200 while /api/workspace/recent-work alias is deleted', async () => {
  const recentWorkHandler = async () => ({
    state: 'ready' as const,
    projectSlug: 'nous',
    projectId: 'lifecycle-proj-nous',
    entries: [
      {
        id: '1',
        time: '2026-08-20T10:00:00.000Z',
        label: 'tool:Edit',
        outcome: 'success',
        runId: 'run-1',
        taskId: 'task-1',
        sessionId: 'sess-1',
        executionId: null,
      },
    ],
    items: [],
    recentWork: [],
    count: 1,
  });

  // Primary endpoint handled
  const reqPrimary = mockRequest('GET', '/api/lifecycle/recent-work?projectSlug=nous');
  const resPrimary = new MockResponse();
  const handledPrimary = await routeLifecycle(reqPrimary as never, resPrimary as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug) => slug === 'nous',
    readOverview: async () => ({ state: 'unavailable', reason: 'projection_missing' }),
    readRecentWork: recentWorkHandler,
  });
  assert.equal(handledPrimary, true);
  assert.equal(resPrimary.statusCode, 200);

  // Deleted alias NOT handled
  const reqAlias = mockRequest('GET', '/api/workspace/recent-work');
  const resAlias = new MockResponse();
  const handledAlias = await routeLifecycle(reqAlias as never, resAlias as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug) => slug === 'nous',
    readOverview: async () => ({ state: 'unavailable', reason: 'projection_missing' }),
    readRecentWork: recentWorkHandler,
  });
  assert.equal(handledAlias, false);
});

test('routes: recent-work rejects a known project outside the bound session scope', async () => {
  let reads = 0;
  const req = mockRequest('GET', '/api/lifecycle/recent-work?projectSlug=hermes');
  const res = new MockResponse();

  const handled = await routeLifecycle(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: (slug) => slug === 'nous' || slug === 'hermes',
    readOverview: async () => ({ state: 'unavailable', reason: 'projection_missing' }),
    readRecentWork: async () => {
      reads += 1;
      return {
        state: 'ready',
        projectSlug: 'hermes',
        projectId: 'hermes',
        entries: [],
        items: [],
        recentWork: [],
        count: 0,
      };
    },
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 403);
  assert.match(res.body, /active_project_mismatch/);
  assert.equal(reads, 0, 'a mismatched caller slug must never reach the provider');
});

test('routes: recent-work rejects invalid project slug with 400', async () => {
  const req = mockRequest('GET', '/api/lifecycle/recent-work?projectSlug=invalid%20slug!');
  const res = new MockResponse();

  const handled = await routeLifecycle(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'nous',
    isKnownProject: () => true,
    readOverview: async () => ({ state: 'unavailable', reason: 'projection_missing' }),
    readRecentWork: async () => ({
      state: 'ready',
      projectSlug: 'nous',
      projectId: 'nous',
      entries: [],
      items: [],
      recentWork: [],
      count: 0,
    }),
  });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 400);
  assert.match(res.body, /invalid_project_slug/);
});

// --- Multi-project Recent Work identity (DB registration authority) ---------
//
// Regression: the default resolver only mapped the single env-paired project
// (NOUS_PROJECT_SLUG/NOUS_PROJECT_ID). server.ts passes a database URL only, so
// every OTHER registered project that lifecycle-routes accepts as a known slug
// resolved to null and Recent Work returned project_identity_unmapped forever.

/**
 * Registry-backed client: `projects` is the registration authority (slug UNIQUE),
 * and lifecycle rows in nous_events are keyed by the TEXT project_id the
 * worker/hook stamped. Mirrors the real two-space identity split.
 */
function registryClient(opts: {
  registeredSlugs: string[];
  events?: Record<string, unknown>[];
}) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/FROM projects/i.test(sql)) {
        const slug = String(params[0] ?? '');
        return { rows: opts.registeredSlugs.includes(slug) ? [{ project_id: slug }] : [] };
      }
      if (/FROM nous_events/i.test(sql)) {
        const projectId = params[0] as string;
        const limit = Number(params[1] ?? 50);
        return {
          rows: (opts.events ?? [])
            .filter((r) => r.project_id === projectId)
            .sort((a, b) => Number(b.id) - Number(a.id))
            .slice(0, limit),
        };
      }
      return { rows: [] };
    },
  };
}

test('recent-work: resolves a registered non-env project through the database registry', async () => {
  // Two registered projects; the environment pairs only `nous`.
  const client = registryClient({
    registeredSlugs: ['nous', 'hermes'],
    events: [
      { id: 7, project_id: 'hermes', event_type: 'host:tool:completed', created_at: new Date('2026-08-20T10:00:00Z'), payload: { toolName: 'Edit', outcome: 'success' } },
      { id: 9, project_id: 'nous', event_type: 'host:tool:completed', created_at: new Date('2026-08-20T10:01:00Z'), payload: { toolName: 'Bash', outcome: 'success' } },
    ],
  });

  const result = await readRecentWork(
    { projectSlug: 'hermes' },
    { client, env: { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'nous' } },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.projectSlug, 'hermes');
  assert.equal(result.projectId, 'hermes');
  // Strict scoping: only the requested project's events, never the env project's.
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, '7');
});

test('recent-work: env-paired project still resolves without consulting the registry', async () => {
  const client = registryClient({
    registeredSlugs: ['nous', 'hermes'],
    events: [{ id: 3, project_id: 'lifecycle-proj-nous', event_type: 'executor:complete', created_at: new Date('2026-08-20T10:00:00Z'), payload: { outcome: 'success' } }],
  });

  const result = await readRecentWork(
    { projectSlug: 'nous' },
    { client, env: { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'lifecycle-proj-nous' } },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  // Env pairing wins, so the distinct lifecycle id is preserved (never the slug).
  assert.equal(result.projectId, 'lifecycle-proj-nous');
  assert.equal(result.entries.length, 1);
  assert.equal(client.calls.some((c) => /FROM projects/i.test(c.sql)), false);
});

test('recent-work: rejects an unregistered project instead of trusting the slug', async () => {
  const client = registryClient({ registeredSlugs: ['nous', 'hermes'] });

  const result = await readRecentWork(
    { projectSlug: 'not-registered' },
    { client, env: { NOUS_PROJECT_SLUG: 'nous', NOUS_PROJECT_ID: 'nous' } },
  );

  assert.deepEqual(result, {
    state: 'unavailable',
    reason: 'project_identity_unmapped',
    entries: [],
  });
  // Fails closed: never reads events for an unproven identity.
  assert.equal(client.calls.some((c) => /FROM nous_events/i.test(c.sql)), false);
});

test('resolveRegisteredLifecycleProjectId: proves identity via registration, bounded and fail-closed', async () => {
  const client = registryClient({ registeredSlugs: ['hermes'] });

  assert.equal(await resolveRegisteredLifecycleProjectId('hermes', client, {}), 'hermes');
  assert.equal(await resolveRegisteredLifecycleProjectId('ghost', client, {}), null);
  // Malformed slugs are rejected before any query runs.
  const before = client.calls.length;
  assert.equal(await resolveRegisteredLifecycleProjectId('bad slug!', client, {}), null);
  assert.equal(await resolveRegisteredLifecycleProjectId('', client, {}), null);
  assert.equal(client.calls.length, before);
});

test('recent-work: a registry read failure fails closed rather than guessing identity', async () => {
  const calls: Array<{ sql: string }> = [];
  const client = {
    async query(sql: string) {
      calls.push({ sql });
      if (/FROM projects/i.test(sql)) throw new Error('registry unavailable');
      return { rows: [] };
    },
  };

  const result = await readRecentWork({ projectSlug: 'hermes' }, { client, env: {} });

  assert.equal(result.state, 'unavailable');
  if (result.state !== 'unavailable') return;
  assert.equal(result.entries.length, 0);
  assert.equal(calls.some((c) => /FROM nous_events/i.test(c.sql)), false);
});

// --- Live host-execution vocabulary (truthful projection) -------------------
//
// Regression: the host-control adapter persists `host:execution:*` events whose
// result payload outcome is drawn from the contract vocabulary
// `succeeded | failed | blocked | cancelled` (contracts.ts HostControlEvent).
// The recent-work closed allowlist only knew `success`, and no suffix rule
// covered `:cancelled`, so a real finished or cancelled execution projected
// with NEITHER status nor outcome — a bounded read that silently drops the one
// fact the row exists to report. The fix widens the closed vocabulary to the
// wording the host actually emits; it must never invent, rename, or normalize.

test('recent-work: live host result outcome "succeeded" is preserved verbatim, never normalized', () => {
  const entry = sanitizeRecentWorkRow({
    id: 1,
    event_type: 'host:execution:result',
    payload: { outcome: 'succeeded' },
  });

  // The host's own wording survives the bounded read.
  assert.equal(entry.outcome, 'succeeded');
  // Never rewritten into the adjacent legacy token.
  assert.notEqual(entry.outcome, 'success');
  // A result event reports an outcome; it must not fabricate a status.
  assert.equal(entry.status, undefined);

  // The pre-existing `success` token stays accepted for older rows.
  const legacy = sanitizeRecentWorkRow({
    id: 2,
    event_type: 'host:tool:completed',
    payload: { outcome: 'success' },
  });
  assert.equal(legacy.outcome, 'success');
});

test('recent-work: host:execution:cancelled projects a truthful cancelled status', () => {
  // The cancelled event carries only a bounded `reason`; the cancellation fact
  // lives in the event type and must be projected from it.
  const cancelled = sanitizeRecentWorkRow({
    id: 3,
    event_type: 'host:execution:cancelled',
    payload: { reason: 'requested' },
  });
  assert.equal(cancelled.status, 'cancelled');
  // `reason` is not an outcome and must not be promoted into one.
  assert.equal(cancelled.outcome, undefined);

  // A result event reporting the cancelled outcome keeps it as an outcome.
  const cancelledOutcome = sanitizeRecentWorkRow({
    id: 4,
    event_type: 'host:execution:result',
    payload: { outcome: 'cancelled' },
  });
  assert.equal(cancelledOutcome.outcome, 'cancelled');
});

test('recent-work: existing result outcomes blocked and failed stay projected (regression)', () => {
  const blocked = sanitizeRecentWorkRow({
    id: 5,
    event_type: 'host:execution:result',
    payload: { outcome: 'blocked' },
  });
  assert.equal(blocked.outcome, 'blocked');

  const failed = sanitizeRecentWorkRow({
    id: 6,
    event_type: 'host:execution:result',
    payload: { outcome: 'failed' },
  });
  assert.equal(failed.outcome, 'failed');

  // The suffix rules that already existed keep working unchanged.
  assert.equal(
    sanitizeRecentWorkRow({ id: 7, event_type: 'host:execution:failed', payload: { code: 'E_HOST' } }).status,
    'failed',
  );
  assert.equal(
    sanitizeRecentWorkRow({ id: 8, event_type: 'executor:blocked', payload: {} }).status,
    'blocked',
  );
});

test('recent-work: off-vocabulary and hostile outcomes stay rejected after widening', () => {
  for (const hostile of [
    'succeeded_ADMIN',
    'succeeded; DROP TABLE nous_events',
    'cancelled_all_billing',
    '<script>alert(1)</script>',
    'SUPER_ADMIN_BYPASS',
    'partially succeeded',
  ]) {
    const entry = sanitizeRecentWorkRow({
      id: 9,
      event_type: 'host:execution:result',
      payload: { outcome: hostile },
    });
    assert.equal(entry.outcome, undefined, `hostile outcome leaked: ${hostile}`);
  }

  // Widening the outcome vocabulary must not widen the status vocabulary.
  const hostileStatus = sanitizeRecentWorkRow({
    id: 10,
    event_type: 'host:execution:result',
    payload: { status: 'succeeded_by_decree' },
  });
  assert.equal(hostileStatus.status, undefined);
});

test('recent-work: progress events never fabricate a status or outcome', () => {
  const progress = sanitizeRecentWorkRow({
    id: 11,
    event_type: 'host:execution:progress',
    payload: { completedSteps: 2, totalSteps: 5, phase: 'running' },
  });

  // `phase` is host progress detail, not a lifecycle status claim.
  assert.equal(progress.status, undefined);
  assert.equal(progress.outcome, undefined);

  // Heartbeats are equally silent about how the work ended.
  const heartbeat = sanitizeRecentWorkRow({
    id: 12,
    event_type: 'host:execution:heartbeat',
    payload: { sequence: 3 },
  });
  assert.equal(heartbeat.status, undefined);
  assert.equal(heartbeat.outcome, undefined);
});

test('recent-work: bounded read projects live host execution rows truthfully end to end', async () => {
  const client = fakeClient([
    {
      id: 41,
      project_id: 'proj-1',
      event_type: 'host:execution:result',
      run_id: 'run-41',
      created_at: new Date('2026-08-20T10:00:00Z'),
      payload: { outcome: 'succeeded' },
    },
    {
      id: 42,
      project_id: 'proj-1',
      event_type: 'host:execution:cancelled',
      run_id: 'run-42',
      created_at: new Date('2026-08-20T10:01:00Z'),
      payload: { reason: 'requested' },
    },
    {
      id: 43,
      project_id: 'proj-1',
      event_type: 'host:execution:progress',
      run_id: 'run-43',
      created_at: new Date('2026-08-20T10:02:00Z'),
      payload: { completedSteps: 1, totalSteps: 4, phase: 'running' },
    },
  ]);

  const result = await readRecentWork(
    { projectSlug: 'nous' },
    { client, resolveProjectId: () => 'proj-1' },
  );

  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  const byId = new Map<string, RecentWorkEntry>(result.entries.map((e) => [e.id, e]));

  assert.equal(byId.get('41')?.outcome, 'succeeded');
  assert.equal(byId.get('42')?.status, 'cancelled');
  assert.equal(byId.get('43')?.status, undefined);
  assert.equal(byId.get('43')?.outcome, undefined);

  // The widened vocabulary changes projection only, never the payload boundary.
  for (const entry of result.entries as unknown as Record<string, unknown>[]) {
    assert.equal(entry.payload, undefined);
    assert.equal(entry.reason, undefined);
    assert.equal(entry.phase, undefined);
    assert.equal(entry.completedSteps, undefined);
  }
});
