import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  MAX_SSE_CLIENTS,
  getActiveSseClientCount,
  routeEvents,
} from '../events-routes.js';
import { nousBus } from '../../lib/events/bus.js';
import type { StoredNousEvent } from '../../lib/events/types.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MockSseResponse extends EventEmitter {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writableEnded = false;
  destroyed = false;
  writeCalls = 0;
  endCalls = 0;
  throwOnWrite: Error | null = null;

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  write(chunk = '') {
    this.writeCalls += 1;
    if (this.throwOnWrite) throw this.throwOnWrite;
    this.body += String(chunk);
    return true;
  }

  end(chunk = '') {
    this.endCalls += 1;
    this.writableEnded = true;
    if (chunk) this.body += String(chunk);
  }
}

function mockSseRequest(headers: Record<string, string> = {}, url = '/api/events/stream') {
  const req = new Readable({
    read() {
      // Keep stream open until explicitly closed or destroyed by the test.
    },
  });
  Object.assign(req, { method: 'GET', url, headers });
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
    createdAt: '2026-08-16T00:00:00.000Z',
    consumedAt: null,
    idempotencyKey: null,
    hostEventId: null,
    projectId: 'project-a',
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

function parseSseFrames(body: string): Array<{ id: string | null; data: Record<string, unknown> }> {
  return body
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith(':'))
    .map((block) => {
      let id: string | null = null;
      let dataLine = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('id: ')) id = line.slice(4);
        else if (line.startsWith('data: ')) dataLine = line.slice(6);
      }
      return { id, data: JSON.parse(dataLine) as Record<string, unknown> };
    });
}

function closeReq(req: Readable): void {
  req.emit('close');
  req.destroy();
}

test('REL-03: event emitted while readEventsAfterId is pending is buffered, deduplicated, and delivered once in ID order', async (t) => {
  const baselineListeners = nousBus.listenerCount('*');
  const req = mockSseRequest({ 'last-event-id': '10' });
  const res = new MockSseResponse();
  t.after(() => closeReq(req));

  const replayGate = deferred<{ ok: true; events: StoredNousEvent[] }>();
  let replayCalled = false;

  const routePromise = routeEvents(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    readEventsAfterId: async (afterId) => {
      replayCalled = true;
      assert.equal(afterId, '10');
      return replayGate.promise;
    },
  });

  assert.equal(replayCalled, true);

  // Emit events on nousBus BEFORE readEventsAfterId resolves:
  // - id 10 (<= Last-Event-ID, stale)
  // - id 12 (will overlap with replay result)
  // - id 14 (out of order before 13)
  // - id 13 (new event during replay window)
  // - id 14 again (duplicate in buffer)
  // - id 15 for another project (must never leak)
  for (const evt of [
    { id: '10', subjectId: 'job-10', projectId: 'project-a' },
    { id: '12', subjectId: 'job-12-live', projectId: 'project-a' },
    { id: '14', subjectId: 'job-14', projectId: 'project-a' },
    { id: '13', subjectId: 'job-13', projectId: 'project-a' },
    { id: '14', subjectId: 'job-14-dup', projectId: 'project-a' },
    { id: '15', subjectId: 'job-15-foreign', projectId: 'project-b' },
  ]) {
    nousBus.broadcast({
      id: evt.id,
      eventType: 'executor:complete',
      source: 'executor-pool',
      subjectType: 'executor_job',
      subjectId: evt.subjectId,
      projectId: evt.projectId,
      payload: { jobId: evt.subjectId },
    } as never);
  }

  // Nothing should be written while replay is still pending (buffering mode).
  assert.equal(res.body, '');

  replayGate.resolve({
    ok: true,
    events: [
      storedEvent({ id: '11', subjectId: 'job-11', projectId: 'project-a', payload: { jobId: 'job-11' } }),
      storedEvent({ id: '12', subjectId: 'job-12', projectId: 'project-a', payload: { jobId: 'job-12' } }),
    ],
  });

  const handled = await routePromise;
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);

  // Also emit a stale duplicate (13) and a new live event (16) after replay finishes.
  nousBus.broadcast({
    id: '13',
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-13-late-dup',
    projectId: 'project-a',
    payload: { jobId: 'job-13-late-dup' },
  } as never);
  nousBus.broadcast({
    id: '16',
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-16',
    projectId: 'project-a',
    payload: { jobId: 'job-16' },
  } as never);

  const frames = parseSseFrames(res.body);
  assert.deepEqual(
    frames.map((frame) => frame.id),
    ['11', '12', '13', '14', '16'],
    'replayed, buffered, and live events must be delivered exactly once in ascending ID order',
  );
  assert.deepEqual(
    frames.map((frame) => frame.data.subjectId),
    ['job-11', 'job-12', 'job-13', 'job-14', 'job-16'],
  );

  closeReq(req);
  assert.equal(getActiveSseClientCount(), 0);
  assert.equal(nousBus.listenerCount('*'), baselineListeners);
});

test('REL-03: BigInt ID comparison preserves exact order past Number.MAX_SAFE_INTEGER', async (t) => {
  const req = mockSseRequest({ 'last-event-id': '9007199254740992' });
  const res = new MockSseResponse();
  t.after(() => closeReq(req));

  const replayGate = deferred<{ ok: true; events: StoredNousEvent[] }>();
  const routePromise = routeEvents(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    readEventsAfterId: () => replayGate.promise,
  });

  nousBus.broadcast({
    id: '9007199254740995',
    eventType: 'executor:started',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'big-5',
    projectId: 'project-a',
    payload: {},
  } as never);
  nousBus.broadcast({
    id: '9007199254740994',
    eventType: 'executor:started',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'big-4',
    projectId: 'project-a',
    payload: {},
  } as never);
  // Same ID as replay — must be deduplicated via BigInt, not Number precision collapse.
  nousBus.broadcast({
    id: '9007199254740993',
    eventType: 'executor:started',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'big-3-dup',
    projectId: 'project-a',
    payload: {},
  } as never);

  replayGate.resolve({
    ok: true,
    events: [
      storedEvent({ id: '9007199254740993', eventType: 'executor:started', subjectId: 'big-3', projectId: 'project-a' }),
    ],
  });

  await routePromise;

  const frames = parseSseFrames(res.body);
  assert.deepEqual(frames.map((frame) => frame.id), [
    '9007199254740993',
    '9007199254740994',
    '9007199254740995',
  ]);
});

test('REL-03: replay failure still flushes buffered events above Last-Event-ID and transitions to live mode', async (t) => {
  const req = mockSseRequest({ 'last-event-id': '50' });
  const res = new MockSseResponse();
  t.after(() => closeReq(req));

  const replayGate = deferred<{ ok: true; events: StoredNousEvent[] }>();
  const routePromise = routeEvents(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    readEventsAfterId: () => replayGate.promise,
  });

  nousBus.broadcast({
    id: '50',
    eventType: 'executor:queued',
    source: 'executor-pool',
    subjectId: 'stale-50',
    projectId: 'project-a',
    payload: {},
  } as never);
  nousBus.broadcast({
    id: '52',
    eventType: 'executor:queued',
    source: 'executor-pool',
    subjectId: 'job-52',
    projectId: 'project-a',
    payload: {},
  } as never);
  nousBus.broadcast({
    id: '51',
    eventType: 'executor:queued',
    source: 'executor-pool',
    subjectId: 'job-51',
    projectId: 'project-a',
    payload: {},
  } as never);

  replayGate.reject(new Error('db_temporarily_down'));
  await routePromise;

  nousBus.broadcast({
    id: '53',
    eventType: 'executor:queued',
    source: 'executor-pool',
    subjectId: 'job-53',
    projectId: 'project-a',
    payload: {},
  } as never);

  const frames = parseSseFrames(res.body);
  assert.deepEqual(frames.map((frame) => frame.id), ['51', '52', '53']);
});

test('REL-03: client disconnect during pending replay cleans up listener and slot before resolution', async (t) => {
  const baselineListeners = nousBus.listenerCount('*');
  const req = mockSseRequest({ 'last-event-id': '1' });
  const res = new MockSseResponse();
  t.after(() => closeReq(req));

  const replayGate = deferred<{ ok: true; events: StoredNousEvent[] }>();
  const routePromise = routeEvents(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
    readEventsAfterId: () => replayGate.promise,
  });

  assert.equal(getActiveSseClientCount(), 1);
  assert.equal(nousBus.listenerCount('*'), baselineListeners + 1);

  closeReq(req);

  assert.equal(getActiveSseClientCount(), 0);
  assert.equal(nousBus.listenerCount('*'), baselineListeners);

  replayGate.resolve({
    ok: true,
    events: [storedEvent({ id: '2', projectId: 'project-a' })],
  });
  await routePromise;

  assert.equal(res.writeCalls, 0, 'closed client must not receive replay writes after disconnect');
  assert.equal(getActiveSseClientCount(), 0);
  assert.equal(nousBus.listenerCount('*'), baselineListeners);
});

test('REL-03: destroyed or writableEnded socket write never throws and cleans up live listener', async (t) => {
  for (const mode of ['destroyed', 'writableEnded', 'throwing'] as const) {
    const baselineListeners = nousBus.listenerCount('*');
    const req = mockSseRequest();
    const res = new MockSseResponse();
    t.after(() => closeReq(req));

    const handled = await routeEvents(req as never, res as never, {
      allowedOrigins: [],
      activeProjectSlug: 'project-a',
    });
    assert.equal(handled, true);
    assert.equal(getActiveSseClientCount(), 1);
    assert.equal(nousBus.listenerCount('*'), baselineListeners + 1);

    if (mode === 'destroyed') {
      res.destroyed = true;
    } else if (mode === 'writableEnded') {
      res.writableEnded = true;
    } else {
      res.throwOnWrite = new Error('ERR_STREAM_WRITE_AFTER_END');
    }

    assert.doesNotThrow(() => {
      nousBus.broadcast({
        id: '100',
        eventType: 'executor:complete',
        source: 'executor-pool',
        subjectId: `job-${mode}`,
        projectId: 'project-a',
        payload: { mode },
      } as never);
    }, `${mode} socket must never throw unhandled`);

    if (mode !== 'throwing') {
      assert.equal(res.writeCalls, 0, `${mode} response must skip res.write entirely`);
    } else {
      assert.equal(res.writeCalls, 1);
    }

    assert.equal(getActiveSseClientCount(), 0, `${mode} failure must release client slot`);
    assert.equal(nousBus.listenerCount('*'), baselineListeners, `${mode} failure must detach live listener`);

    // A second broadcast after cleanup must not touch res.write again.
    const writesAfterCleanup = res.writeCalls;
    nousBus.broadcast({
      id: '101',
      eventType: 'executor:complete',
      source: 'executor-pool',
      subjectId: `job-${mode}-2`,
      projectId: 'project-a',
      payload: {},
    } as never);
    assert.equal(res.writeCalls, writesAfterCleanup);
  }
});

test('REL-03: 33rd concurrent SSE client is refused cleanly and slot release admits a replacement', async (t) => {
  assert.equal(MAX_SSE_CLIENTS, 32);
  const baselineListeners = nousBus.listenerCount('*');
  const openRequests: Readable[] = [];
  t.after(() => {
    for (const req of openRequests) closeReq(req);
  });

  for (let i = 0; i < MAX_SSE_CLIENTS; i++) {
    const req = mockSseRequest();
    const res = new MockSseResponse();
    openRequests.push(req);
    const handled = await routeEvents(req as never, res as never, {
      allowedOrigins: [],
      activeProjectSlug: 'project-a',
    });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
  }

  assert.equal(getActiveSseClientCount(), MAX_SSE_CLIENTS);
  assert.equal(nousBus.listenerCount('*'), baselineListeners + MAX_SSE_CLIENTS);

  // 33rd concurrent client must be refused cleanly.
  const req33 = mockSseRequest();
  const res33 = new MockSseResponse();
  const handled33 = await routeEvents(req33 as never, res33 as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
  });
  assert.equal(handled33, true);
  assert.equal(res33.statusCode, 503);
  assert.equal(res33.headers['Retry-After'], '5');
  assert.match(res33.body, /sse_client_limit_reached/);
  assert.equal(getActiveSseClientCount(), MAX_SSE_CLIENTS);
  assert.equal(nousBus.listenerCount('*'), baselineListeners + MAX_SSE_CLIENTS);

  // Closing one client frees a slot so a new client is admitted.
  closeReq(openRequests.pop()!);
  assert.equal(getActiveSseClientCount(), MAX_SSE_CLIENTS - 1);

  const reqReplacement = mockSseRequest();
  const resReplacement = new MockSseResponse();
  openRequests.push(reqReplacement);
  const handledReplacement = await routeEvents(reqReplacement as never, resReplacement as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
  });
  assert.equal(handledReplacement, true);
  assert.equal(resReplacement.statusCode, 200);
  assert.equal(getActiveSseClientCount(), MAX_SSE_CLIENTS);

  while (openRequests.length > 0) closeReq(openRequests.pop()!);
  assert.equal(getActiveSseClientCount(), 0);
  assert.equal(nousBus.listenerCount('*'), baselineListeners);
});

test('REL-03: concurrent async burst during pending replay still enforces MAX_SSE_CLIENTS = 32', async (t) => {
  const openRequests: Readable[] = [];
  const gates: Array<ReturnType<typeof deferred<{ ok: true; events: StoredNousEvent[] }>>> = [];
  t.after(() => {
    for (const gate of gates) gate.resolve({ ok: true, events: [] });
    for (const req of openRequests) closeReq(req);
  });

  const results: MockSseResponse[] = [];
  const pending: Array<Promise<boolean>> = [];

  for (let i = 0; i < MAX_SSE_CLIENTS + 3; i++) {
    const req = mockSseRequest({ 'last-event-id': '1' });
    const res = new MockSseResponse();
    const gate = deferred<{ ok: true; events: StoredNousEvent[] }>();
    openRequests.push(req);
    gates.push(gate);
    results.push(res);
    pending.push(routeEvents(req as never, res as never, {
      allowedOrigins: [],
      activeProjectSlug: 'project-a',
      readEventsAfterId: () => gate.promise,
    }));
  }

  for (const gate of gates) gate.resolve({ ok: true, events: [] });
  await Promise.all(pending);

  const admitted = results.filter((res) => res.statusCode === 200).length;
  const refused = results.filter((res) => res.statusCode === 503).length;
  assert.equal(admitted, MAX_SSE_CLIENTS);
  assert.equal(refused, 3);
  assert.equal(getActiveSseClientCount(), MAX_SSE_CLIENTS);

  while (openRequests.length > 0) closeReq(openRequests.pop()!);
  assert.equal(getActiveSseClientCount(), 0);
});

test('REL-03: heartbeat interval calls .unref() and heartbeat write failure cleans up live listener', async (t) => {
  const source = readFileSync(join(import.meta.dirname, '..', 'events-routes.ts'), 'utf8');
  assert.match(source, /heartbeat\.unref\(\)/, 'heartbeat interval must call .unref()');

  const baselineListeners = nousBus.listenerCount('*');
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const capturedTicks: Array<() => void> = [];
  let unrefCalled = false;
  let cleared = false;

  const fakeTimer = {
    unref() {
      unrefCalled = true;
      return this;
    },
  };

  (globalThis as unknown as { setInterval: unknown }).setInterval = (fn: () => void) => {
    capturedTicks.push(fn);
    return fakeTimer;
  };
  (globalThis as unknown as { clearInterval: unknown }).clearInterval = (handle: unknown) => {
    if (handle === fakeTimer) cleared = true;
  };

  const req = mockSseRequest();
  const res = new MockSseResponse();
  t.after(() => {
    (globalThis as unknown as { setInterval: unknown }).setInterval = originalSetInterval;
    (globalThis as unknown as { clearInterval: unknown }).clearInterval = originalClearInterval;
    closeReq(req);
  });

  await routeEvents(req as never, res as never, {
    allowedOrigins: [],
    activeProjectSlug: 'project-a',
  });

  assert.equal(unrefCalled, true, 'heartbeat timer must be unref-ed');
  assert.equal(capturedTicks.length, 1, 'heartbeat callback must be registered');
  const tick = capturedTicks[0]!;

  // Healthy heartbeat writes comment frame.
  tick();
  assert.equal(res.body, ': heartbeat\n\n');

  // Once res.write throws on a heartbeat tick, cleanup must clear the timer AND remove the live listener.
  res.throwOnWrite = new Error('socket_closed');
  assert.doesNotThrow(() => tick());
  assert.equal(cleared, true, 'failed heartbeat write must clear interval');
  assert.equal(getActiveSseClientCount(), 0, 'failed heartbeat write must release client slot');
  assert.equal(nousBus.listenerCount('*'), baselineListeners, 'failed heartbeat write must detach live listener');
});

test('REL-03: real HTTP server SSE connection cleans up slot and listener on client abort', async (t) => {
  const baselineListeners = nousBus.listenerCount('*');
  const server = http.createServer((req, res) => {
    void routeEvents(req, res, { allowedOrigins: [], activeProjectSlug: 'project-a' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const received = deferred<string>();
  const clientReq = http.get({
    host: '127.0.0.1',
    port: address.port,
    path: '/api/events/stream',
  }, (clientRes) => {
    assert.equal(clientRes.statusCode, 200);
    clientRes.setEncoding('utf8');
    let chunkAcc = '';
    clientRes.on('data', (chunk: string) => {
      chunkAcc += chunk;
      if (chunkAcc.includes('job-http-1')) received.resolve(chunkAcc);
    });
    nousBus.broadcast({
      id: '777',
      eventType: 'executor:complete',
      source: 'executor-pool',
      subjectId: 'job-http-1',
      projectId: 'project-a',
      payload: { jobId: 'job-http-1' },
    } as never);
  });

  const payload = await received.promise;
  assert.match(payload, /id: 777/);
  assert.match(payload, /job-http-1/);
  assert.equal(getActiveSseClientCount(), 1);

  clientReq.destroy();
  // Wait briefly for server socket close event to propagate.
  const deadline = Date.now() + 2_000;
  while (getActiveSseClientCount() > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(getActiveSseClientCount(), 0);
  assert.equal(nousBus.listenerCount('*'), baselineListeners);
});
