import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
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

function context(adapterInstance?: HostControlAdapter) {
  return {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    activeProjectId: canonical.projectId,
    activeSessionId: canonical.sessionId,
    service: createHostControlService({
      adapter: adapterInstance,
      resolveCanonicalExecution: async (projectId, executionId) => {
        if (executionId !== canonical.executionId) return { found: false, reason: 'unknown_execution' };
        if (projectId !== canonical.projectId) return { found: false, reason: 'cross_project' };
        return { found: true, execution: canonical };
      },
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
