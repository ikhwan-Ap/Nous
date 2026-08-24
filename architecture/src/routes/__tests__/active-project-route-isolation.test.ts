/**
 * Active-project route isolation.
 *
 * Governance: "Caller arguments cannot select audience, trust, project binding,
 * or approval." These routes therefore scope every read and every emitted event
 * to the server-owned active project, and an event that carries no trustworthy
 * project binding is never delivered.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { routeArtifacts } from '../artifact-routes.js';
import { routeAlerts } from '../alerts-routes.js';
import { routeEvents } from '../events-routes.js';
import { nousBus } from '../../lib/events/bus.js';
import type { StoredNousEvent } from '../../lib/events/types.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  write(chunk = '') {
    this.body += String(chunk);
    return true;
  }

  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  let sent = false;
  const req = new Readable({
    read() {
      if (sent) return;
      sent = true;
      if (raw) this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(req, {
    method,
    url,
    headers: {
      ...(raw ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } : {}),
      ...headers,
    },
  });
  return req;
}

function storedEvent(overrides: Partial<StoredNousEvent>): StoredNousEvent {
  return {
    id: '1',
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-x',
    taskId: null,
    sessionId: null,
    payload: {},
    createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    consumedAt: null,
    idempotencyKey: null,
    hostEventId: null,
    projectId: null,
    runId: null,
    eventClass: null,
    causationId: null,
    correlationId: null,
    generation: 0,
    trustLevel: null,
    receivedAt: null,
    ...overrides,
  };
}

// ── Artifacts ──────────────────────────────────────────────────────────────

test('isolation: artifact list ignores a caller-supplied project override', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const ctx = {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    listArtifacts: async (filters: Record<string, unknown>) => {
      seen.push(filters);
      return [];
    },
    getArtifactDetail: async () => null,
  };

  for (const url of [
    '/api/artifacts?projectSlug=project-b',
    '/api/artifacts?project=project-b',
    '/api/artifacts?projectSlug=project-b&project=project-c&type=evidence',
  ]) {
    const res = new MockResponse();
    const handled = await routeArtifacts(mockRequest('GET', url) as never, res as never, ctx);
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
  }

  assert.equal(seen.length, 3);
  for (const filters of seen) {
    assert.equal(filters.projectSlug, 'project-a', 'list scope must come from the active project');
  }
  // Unrelated filters still pass through.
  assert.equal(seen[2].type, 'evidence');
});

test('isolation: artifact list without any query is still scoped, never global', async () => {
  let filters: Record<string, unknown> | undefined;
  const res = new MockResponse();
  await routeArtifacts(mockRequest('GET', '/api/artifacts') as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    listArtifacts: async (input: Record<string, unknown>) => {
      filters = input;
      return [];
    },
    getArtifactDetail: async () => null,
  });
  assert.equal(filters?.projectSlug, 'project-a');
});

// ── Alerts ─────────────────────────────────────────────────────────────────

test('isolation: alerts list ignores a caller-supplied project override', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const res = new MockResponse();
  const handled = await routeAlerts(mockRequest('GET', '/api/alerts?projectSlug=project-b&limit=5') as never, res as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'project-a',
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async (_db: string, opts: Record<string, unknown>) => {
      seen.push(opts);
      return [];
    },
    createAlert: async () => ({ id: 'a' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  } as never);

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(seen[0]?.projectSlug, 'project-a', 'alerts scope must come from the active project');
  assert.equal(seen[0]?.limit, 5, 'unrelated filters still apply');
});

test('isolation: alerts list without an active project fails closed instead of listing every project', async () => {
  let listCalls = 0;
  const res = new MockResponse();
  await routeAlerts(mockRequest('GET', '/api/alerts') as never, res as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: null,
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async () => {
      listCalls++;
      return [];
    },
    createAlert: async () => ({ id: 'a' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  } as never);

  assert.equal(listCalls, 0, 'an unscoped list must never reach the database');
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /project_scope_unavailable/);
});

test('isolation: bulk acknowledge ignores a caller-supplied project override', async () => {
  const resolved: string[] = [];
  const res = new MockResponse();
  await routeAlerts(
    mockRequest('POST', '/api/alerts/acknowledge-all', { projectSlug: 'project-b' }) as never,
    res as never,
    {
      databaseUrl: 'postgres://local',
      activeProjectSlug: 'project-a',
      maxBodyBytes: 1024,
      allowedOrigins: [],
      listAlerts: async () => [],
      createAlert: async () => ({ id: 'a' } as never),
      acknowledgeAlertById: async () => null,
      acknowledgeAlertsBulk: async () => 1,
      resolveProjectId: async (slug: string) => {
        resolved.push(slug);
        return `id-${slug}`;
      },
    } as never,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(resolved, ['project-a'], 'a caller must not acknowledge another project\'s alerts');
  assert.match(res.body, /"projectSlug":"project-a"/);
});

// ── Events (SSE) ───────────────────────────────────────────────────────────

/**
 * Opens a stream and always tears it down, even when an assertion throws:
 * a leaked SSE heartbeat keeps the test process alive past the run.
 */
async function withStream(
  t: { after: (fn: () => void) => void },
  ctx: Record<string, unknown>,
  url = '/api/events/stream',
  headers: Record<string, string> = {},
) {
  const req = mockRequest('GET', url, undefined, headers);
  const res = new MockResponse();
  t.after(() => req.destroy());
  const handled = await routeEvents(req as never, res as never, ctx as never);
  return { req, res, handled };
}

test('isolation: live executor events from another project are not delivered', async (t) => {
  const { res } = await withStream(t, { allowedOrigins: [], activeProjectSlug: 'project-a' });
  assert.equal(res.statusCode, 200);
  const beforeBody = res.body;

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-b',
    projectId: 'project-b',
    payload: { jobId: 'job-b', status: 'finished' },
  } as never);

  assert.equal(res.body, beforeBody, 'a project-b event must not reach a project-a stream');
  assert.doesNotMatch(res.body, /job-b/);
});

test('isolation: live events without a project binding fail closed', async (t) => {
  const { res } = await withStream(t, { allowedOrigins: [], activeProjectSlug: 'project-a' });
  const beforeBody = res.body;

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-unbound',
    payload: { jobId: 'job-unbound', status: 'finished' },
  });

  assert.equal(res.body, beforeBody, 'an event with no trustworthy project binding must not be emitted');
  assert.doesNotMatch(res.body, /job-unbound/);
});

test('isolation: live events for the active project are still delivered', async (t) => {
  const { res } = await withStream(t, { allowedOrigins: [], activeProjectSlug: 'project-a' });

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-a',
    projectId: 'project-a',
    payload: { jobId: 'job-a', status: 'finished' },
  } as never);

  assert.match(res.body, /executor:complete/);
  assert.match(res.body, /job-a/);
});

test('isolation: a caller query project does not select the stream scope', async (t) => {
  const { res } = await withStream(
    t,
    { allowedOrigins: [], activeProjectSlug: 'project-a' },
    '/api/events/stream?projectSlug=project-b',
  );

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-b',
    projectId: 'project-b',
    payload: { jobId: 'job-b' },
  } as never);

  assert.doesNotMatch(res.body, /job-b/, 'the query must not widen the stream to project-b');
});

test('isolation: replay only returns events bound to the active project', async (t) => {
  const { res } = await withStream(
    t,
    {
      allowedOrigins: [],
      activeProjectSlug: 'project-a',
      readEventsAfterId: async () => ({
        ok: true as const,
        events: [
          storedEvent({ id: '2', subjectId: 'job-a', projectId: 'project-a', payload: { jobId: 'job-a' } }),
          storedEvent({ id: '3', subjectId: 'job-b', projectId: 'project-b', payload: { jobId: 'job-b' } }),
          storedEvent({ id: '4', subjectId: 'job-unbound', projectId: null, payload: { jobId: 'job-unbound' } }),
        ],
      }),
    },
    '/api/events/stream',
    { 'last-event-id': '1' },
  );

  assert.match(res.body, /job-a/, 'active-project history must still replay');
  assert.doesNotMatch(res.body, /job-b/, 'another project\'s history must not replay');
  assert.doesNotMatch(res.body, /job-unbound/, 'unbound history must not replay');
});

test('isolation: a stream without a server-owned active project emits nothing', async (t) => {
  let replayCalls = 0;
  const { res } = await withStream(
    t,
    {
      allowedOrigins: [],
      activeProjectSlug: null,
      readEventsAfterId: async () => {
        replayCalls++;
        return { ok: true as const, events: [] };
      },
    },
    '/api/events/stream',
    { 'last-event-id': '1' },
  );

  assert.equal(replayCalls, 0, 'an unscoped stream must never replay from the database');
  assert.equal(res.statusCode, 503);

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-any',
    projectId: 'project-a',
    payload: { jobId: 'job-any' },
  } as never);
  assert.doesNotMatch(res.body, /job-any/, 'an unscoped stream must not subscribe to the bus');
});
