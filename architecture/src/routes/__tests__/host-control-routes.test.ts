import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import type { EventPersistResult } from '../../lib/events/types.js';
import type { LifecycleEventEnvelope } from '../../lib/lifecycle/contracts.js';
import {
  createHostControlService,
  type HostControlAdapter,
} from '../../lib/integrations/host-control-adapter.js';
import { routeHostControl } from '../host-control-routes.js';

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

function request(method: string, url: string, body?: unknown) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  let sent = false;
  const stream = new Readable({
    read() {
      if (sent) return;
      sent = true;
      if (raw) this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(stream, {
    method,
    url,
    headers: raw ? {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(raw)),
    } : {},
  });
  return stream as never;
}

const canonical = {
  projectId: 'project-1',
  sessionId: 'session-1',
  executionId: 'execution-1',
  taskId: 'task-1',
  state: 'admitted' as const,
};

function adapter(): HostControlAdapter {
  return {
    capabilities: { start: true, stop: true, liveInput: true, nativeResume: true },
    start: async () => ({ status: 'started' }),
    stop: async () => ({ status: 'stopped' }),
    sendLiveInput: async () => ({ status: 'accepted' }),
    resume: async () => ({ status: 'resumed' }),
  };
}

function resolveCanonicalExecution(projectId: string, executionId: string) {
  if (executionId !== canonical.executionId) {
    return Promise.resolve({ found: false as const, reason: 'unknown_execution' as const });
  }
  if (projectId !== canonical.projectId) {
    return Promise.resolve({ found: false as const, reason: 'cross_project' as const });
  }
  return Promise.resolve({ found: true as const, execution: canonical });
}

/**
 * Records what actually reached the ledger.
 *
 * The point of the H0 inbound slice is that `/events` PERSISTS. A test that
 * only asserted the HTTP status would pass against an echo-only route, so every
 * event assertion below is made against this capture.
 */
function ledger() {
  const appended: LifecycleEventEnvelope[] = [];
  const seen = new Map<string, string>();
  let next = 0;
  const append = async (envelope: LifecycleEventEnvelope): Promise<EventPersistResult> => {
    const existing = seen.get(envelope.idempotencyKey);
    // Mirrors the store's idempotent contract: a redelivered observation
    // dedupes onto the first event id rather than appending twice.
    if (existing) return { ok: true, status: 'deduped', eventId: existing };
    const eventId = String(++next);
    seen.set(envelope.idempotencyKey, eventId);
    appended.push(envelope);
    return { ok: true, status: 'success', eventId, event: envelope };
  };
  return { appended, append };
}

function context(
  adapterInstance?: HostControlAdapter,
  options: {
    append?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
    now?: () => string;
    maxBodyBytes?: number;
  } = {},
) {
  return {
    allowedOrigins: [],
    maxBodyBytes: options.maxBodyBytes ?? 1024,
    activeProjectId: canonical.projectId,
    activeSessionId: canonical.sessionId,
    appendHostEvent: options.append,
    resolveCanonicalExecution: options.append ? resolveCanonicalExecution : undefined,
    now: options.now,
    service: createHostControlService({
      adapter: adapterInstance,
      resolveCanonicalExecution,
    }),
  };
}

test('advertises only bounded capability DTO for active project and session', async () => {
  const res = new MockResponse();
  assert.equal(await routeHostControl(
    request('GET', '/api/host-control/capabilities'),
    res as never,
    context(adapter()),
  ), true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), {
    connected: true,
    controls: { start: true, stop: true, liveInput: true, nativeResume: true },
    reason: null,
  });
});

/** A context whose authority lookup is bound, as the server binds it. */
function resolving() {
  return { ...context(adapter()), resolveCanonicalExecution };
}

test('reports admission status for one execution under server-owned scope', async () => {
  // The desktop pane cannot invent an identity: project and session are the
  // server's, and whether the named execution is admitted is the authority's
  // answer, not the renderer's guess.
  const admitted = new MockResponse();
  assert.equal(await routeHostControl(
    request('GET', `/api/host-control/admission-status?executionId=${canonical.executionId}`),
    admitted as never,
    resolving(),
  ), true);
  assert.equal(admitted.statusCode, 200);
  assert.deepEqual(JSON.parse(admitted.body), {
    admitted: true,
    identity: {
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
    },
    reason: null,
  });

  // An unknown execution is reported as not admitted, and carries no identity
  // the pane could bind to. Echoing the requested id back would let the pane
  // offer a control over work no authority ever resolved.
  const unknown = new MockResponse();
  await routeHostControl(
    request('GET', '/api/host-control/admission-status?executionId=missing-execution'),
    unknown as never,
    resolving(),
  );
  assert.equal(unknown.statusCode, 200);
  assert.deepEqual(JSON.parse(unknown.body), {
    admitted: false, identity: null, reason: 'unknown_execution',
  });

  // A malformed or absent identifier never reaches the resolver.
  for (const query of ['', '?executionId=', '?executionId=not%20an%20id']) {
    const invalid = new MockResponse();
    await routeHostControl(
      request('GET', `/api/host-control/admission-status${query}`),
      invalid as never,
      resolving(),
    );
    assert.deepEqual(JSON.parse(invalid.body), {
      admitted: false, identity: null, reason: 'invalid_identity',
    }, `${query || '(no query)'} is not a bindable execution`);
  }
});

test('does not allow request fields to select project or session', async () => {
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/start', {
      projectId: 'project-2',
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
      command: 'untrusted',
      cwd: 'C:/private',
      model: 'untrusted',
    }),
    res as never,
    context(adapter()),
  );
  assert.equal(res.statusCode, 403);
  assert.deepEqual(JSON.parse(res.body), { status: 'rejected', reason: 'project_mismatch' });
});

test('routes canonical stop and returns an unknown execution result without 500', async () => {
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/stop', { executionId: 'missing-execution' }),
    res as never,
    context(adapter()),
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { status: 'unknown_execution' });
});

test('does not proxy unrecognized host-control paths', async () => {
  const res = new MockResponse();
  assert.equal(await routeHostControl(
    request('POST', '/api/host-control/stop-anything', { executionId: canonical.executionId }),
    res as never,
    context(adapter()),
  ), false);
  assert.equal(res.statusCode, 0);
});

test('rejects host event transcript bodies before they reach control service', async () => {
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { transcript: 'private text' },
    }),
    res as never,
    context(adapter()),
  );
  assert.equal(res.statusCode, 400);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'forbidden_event_payload' });
});

// --- Inbound events are persisted, not echoed --------------------------------

test('appends a validated host event as a bounded project-scoped lifecycle event', async () => {
  const store = ledger();
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 2, totalSteps: 5, phase: 'running' },
    }),
    res as never,
    context(adapter(), { append: store.append, now: () => '2026-08-24T00:00:05.000Z' }),
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, status: 'success', eventId: '1' });

  // The response alone cannot prove ingestion; the ledger must hold the event.
  assert.equal(store.appended.length, 1);
  const envelope = store.appended[0];
  assert.equal(envelope.projectId, canonical.projectId);
  assert.equal(envelope.sessionId, canonical.sessionId);
  // taskId is resolved canonically, never taken from the request.
  assert.equal(envelope.taskId, canonical.taskId);
  assert.equal(envelope.type, 'host:execution:progress');
  assert.equal(envelope.eventClass, 'RAW_EVENT');
  assert.deepEqual(envelope.subject, { type: 'host_execution', id: canonical.executionId });
  assert.deepEqual(envelope.payload, { completedSteps: 2, totalSteps: 5, phase: 'running' });
});

test('redelivering one host observation dedupes instead of appending twice', async () => {
  const store = ledger();
  const ctx = context(adapter(), { append: store.append, now: () => '2026-08-24T00:00:05.000Z' });
  const body = {
    executionId: canonical.executionId,
    type: 'heartbeat',
    occurredAt: '2026-08-24T00:00:00.000Z',
    data: { sequence: 7 },
  };

  const first = new MockResponse();
  await routeHostControl(request('POST', '/api/host-control/events', body), first as never, ctx);
  const second = new MockResponse();
  await routeHostControl(request('POST', '/api/host-control/events', body), second as never, ctx);

  assert.deepEqual(JSON.parse(first.body), { ok: true, status: 'success', eventId: '1' });
  assert.deepEqual(JSON.parse(second.body), { ok: true, status: 'deduped', eventId: '1' });
  assert.equal(second.statusCode, 200);
  assert.equal(store.appended.length, 1, 'a redelivery must not create a second event');
});

test('derives appended task scope only from the canonical execution', async () => {
  const store = ledger();
  const res = new MockResponse();
  // taskId is not a valid host event field. A valid body cannot select one;
  // the persisted task scope comes only from canonical resolution.
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
      type: 'result',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { outcome: 'succeeded' },
    }),
    res as never,
    context(adapter(), { append: store.append }),
  );

  assert.equal(res.statusCode, 200);
  assert.equal(store.appended.length, 1);
  assert.equal(store.appended[0].taskId, canonical.taskId);
});

test('refuses a cross-project or unknown execution before anything is appended', async () => {
  const store = ledger();
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: 'missing-execution',
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 1 },
    }),
    res as never,
    context(adapter(), { append: store.append }),
  );

  assert.equal(res.statusCode, 404);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'unknown_execution' });
  assert.equal(store.appended.length, 0);
});

test('collapses an append failure into a bounded reason without database detail', async () => {
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'failed',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { code: 'host_timeout' },
    }),
    res as never,
    context(adapter(), {
      append: async () => ({
        ok: false,
        status: 'degraded',
        error: 'connection refused 10.0.0.4:5432 password=hunter2',
      }),
    }),
  );

  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'append_failed' });
  assert.doesNotMatch(res.body, /10\.0\.0\.4|5432|hunter2|password/);
});

test('rejects forbidden host payloads before the ledger is touched', async () => {
  const store = ledger();
  for (const data of [
    { completedSteps: 1, stdout: 'private output' },
    { completedSteps: 1, token: 'sk-ant-1234567890abcdef' },
  ]) {
    const res = new MockResponse();
    await routeHostControl(
      request('POST', '/api/host-control/events', {
        executionId: canonical.executionId,
        type: 'progress',
        occurredAt: '2026-08-24T00:00:00.000Z',
        data,
      }),
      res as never,
      context(adapter(), { append: store.append }),
    );
    assert.equal(res.statusCode, 400);
    assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'forbidden_event_payload' });
  }
  assert.equal(store.appended.length, 0);
});

test('stays fail-closed when no append is bound rather than reporting a false success', async () => {
  // Without a bound ledger the seam cannot persist. Echoing `ok: true` here
  // would claim durability that does not exist.
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 1 },
    }),
    res as never,
    context(adapter()),
  );
  assert.equal(res.statusCode, 503);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'append_failed' });
});

// --- Body-read failures keep their established status semantics --------------

test('reports an oversized body as 413 rather than collapsing it to 400', async () => {
  // `readJson` throws HttpError(413) for a body past the cap. Reporting that as
  // 400 would tell the host its well-formed event was malformed, so the
  // established errorStatus mapping is preserved.
  const store = ledger();
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 1, note: 'x'.repeat(4096) },
    }),
    res as never,
    context(adapter(), { append: store.append, maxBodyBytes: 256 }),
  );

  assert.equal(res.statusCode, 413);
  assert.deepEqual(JSON.parse(res.body), { status: 'rejected', reason: 'request_too_large' });
  assert.equal(store.appended.length, 0);
});

test('reports a non-JSON content type as 415 and leaks no parser message', async () => {
  const store = ledger();
  const raw = 'executionId=execution-1&type=progress';
  let sent = false;
  const stream = new Readable({
    read() {
      if (sent) return;
      sent = true;
      this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(stream, {
    method: 'POST',
    url: '/api/host-control/events',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(Buffer.byteLength(raw)),
    },
  });

  const res = new MockResponse();
  await routeHostControl(stream as never, res as never, context(adapter(), { append: store.append }));

  assert.equal(res.statusCode, 415);
  assert.deepEqual(JSON.parse(res.body), { status: 'rejected', reason: 'unsupported_media_type' });
  // The parser's own text may quote caller bytes back; only the status crosses.
  assert.doesNotMatch(res.body, /application\/json|expected|content type/i);
  assert.equal(store.appended.length, 0);
});

test('reports malformed JSON as 400 without echoing the parser message', async () => {
  const raw = '{"executionId": "execution-1", broken';
  let sent = false;
  const stream = new Readable({
    read() {
      if (sent) return;
      sent = true;
      this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(stream, {
    method: 'POST',
    url: '/api/host-control/events',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(raw)),
    },
  });

  const res = new MockResponse();
  await routeHostControl(stream as never, res as never, context(adapter(), { append: ledger().append }));

  assert.equal(res.statusCode, 400);
  assert.deepEqual(JSON.parse(res.body), { status: 'rejected', reason: 'invalid_request' });
  assert.doesNotMatch(res.body, /JSON|token|position/i);
});

// --- The raw body is the validated envelope, not a rebuilt subset -----------

test('rejects a top-level raw output field at HTTP ingress instead of dropping it', async () => {
  // The route used to rebuild an allowlisted object before validating, so a
  // top-level `stdout`/`transcript` was silently discarded and the request
  // succeeded. Silent discard is the wrong answer: the host must learn its
  // event was refused, not believe a stripped version was accepted.
  const store = ledger();
  for (const key of ['stdout', 'transcript', 'stderr']) {
    const res = new MockResponse();
    await routeHostControl(
      request('POST', '/api/host-control/events', {
        executionId: canonical.executionId,
        type: 'progress',
        occurredAt: '2026-08-24T00:00:00.000Z',
        data: { completedSteps: 1 },
        [key]: 'private output',
      }),
      res as never,
      context(adapter(), { append: store.append }),
    );
    assert.equal(res.statusCode, 400, `${key} must be refused, not stripped`);
    assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'forbidden_event_payload' });
  }
  assert.equal(store.appended.length, 0, 'nothing may be appended for a refused body');
});

test('rejects an unknown top-level field at HTTP ingress instead of dropping it', async () => {
  const store = ledger();
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 1 },
      unknownField: 'value',
    }),
    res as never,
    context(adapter(), { append: store.append }),
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: 'invalid_event' });
  assert.equal(store.appended.length, 0);
});

test('still accepts a body that names the server scope it already belongs to', async () => {
  // Closed-envelope validation must not break the legitimate case: a host may
  // echo the scope it was given, and those keys are part of the envelope.
  const store = ledger();
  const res = new MockResponse();
  await routeHostControl(
    request('POST', '/api/host-control/events', {
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 1 },
    }),
    res as never,
    context(adapter(), { append: store.append }),
  );

  assert.equal(res.statusCode, 200);
  assert.equal(store.appended.length, 1);
  // Server scope still wins on what is persisted.
  assert.equal(store.appended[0].projectId, canonical.projectId);
  assert.equal(store.appended[0].taskId, canonical.taskId);
});

test('reports disconnected adapter capabilities without trying a host fallback', async () => {
  const res = new MockResponse();
  await routeHostControl(
    request('GET', '/api/host-control/capabilities'),
    res as never,
    context(undefined),
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), {
    connected: false,
    controls: { start: false, stop: false, liveInput: false, nativeResume: false },
    reason: 'host_unavailable',
  });
});
