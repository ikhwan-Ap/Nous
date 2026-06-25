import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { routeAlerts } from '../../routes/alerts-routes.js';
import { routeExecutor } from '../../routes/executor-pool-routes.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  end(body = '') {
    this.body = String(body);
  }
}

function mockRequest(method: string, url: string, body?: unknown) {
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
    headers: raw ? {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(raw)),
    } : {},
  });
  return req as never;
}

test('routes: executor pool list and get handlers preserve responses', async () => {
  const listRes = new MockResponse();
  const listHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs'), listRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [{ id: 'job-1' }],
    getPersistedExecutorJob: async () => null,
  });
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /job-1/);

  const getRes = new MockResponse();
  const getHandled = await routeExecutor(mockRequest('GET', '/api/executor-pool/jobs/job-1'), getRes as never, {
    allowedOrigins: [],
    listPersistedExecutorJobs: async () => [],
    getPersistedExecutorJob: async (id) => ({ id }),
  });
  assert.equal(getHandled, true);
  assert.equal(getRes.statusCode, 200);
  assert.match(getRes.body, /job-1/);
});

test('routes: alerts list and create handlers preserve responses', async () => {
  const listRes = new MockResponse();
  const listHandled = await routeAlerts(mockRequest('GET', '/api/alerts?limit=1'), listRes as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'hermes',
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async () => [{ id: 'alert-1' } as never],
    createAlert: async () => ({ id: 'alert-created' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  });
  assert.equal(listHandled, true);
  assert.equal(listRes.statusCode, 200);
  assert.match(listRes.body, /alert-1/);

  const createRes = new MockResponse();
  const createHandled = await routeAlerts(mockRequest('POST', '/api/alerts', { source: 'smoke', summary: 'ok' }), createRes as never, {
    databaseUrl: 'postgres://local',
    activeProjectSlug: 'hermes',
    maxBodyBytes: 1024,
    allowedOrigins: [],
    listAlerts: async () => [],
    createAlert: async () => ({ id: 'alert-created' } as never),
    acknowledgeAlertById: async () => null,
    acknowledgeAlertsBulk: async () => 0,
  });
  assert.equal(createHandled, true);
  assert.equal(createRes.statusCode, 201);
  assert.match(createRes.body, /alert-created/);
});
