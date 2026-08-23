import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import pg from 'pg';
import test from 'node:test';

const queries: Array<{ sql: string; params?: unknown[] }> = [];

class FakePool {
  constructor(_options: unknown) {}

  async connect() {
    return {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return { rows: [] as any[] };
      },
      release: () => {},
    };
  }

  async end() {}
}

(pg as unknown as { Pool: typeof FakePool }).Pool = FakePool;
const { routeBrowserTasks } = await import('../browser-tasks-routes.js');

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

const context = {
  allowedOrigins: [],
  databaseUrl: 'postgres://fake',
  maxBodyBytes: 4096,
  projectSlug: 'nous',
};

test('main browser task GET returns the bounded not-found error for a missing task', async () => {
  queries.length = 0;
  const response = new MockResponse();

  const handled = await routeBrowserTasks(mockRequest('GET', '/api/browser-tasks/missing'), response as never, context);

  assert.equal(handled, true);
  assert.equal(response.statusCode, 404);
  assert.deepEqual(JSON.parse(response.body), {
    error: { code: 'TASK_NOT_FOUND', message: 'Task not found in project' },
  });
  assert.match(queries[0].sql, /SELECT \* FROM browser_tasks/);
});

test('browser task list sends a positive bounded limit to the store for a negative query', async () => {
  queries.length = 0;
  const response = new MockResponse();

  const handled = await routeBrowserTasks(mockRequest('GET', '/api/browser-tasks?limit=-1'), response as never, context);

  assert.equal(handled, true);
  assert.equal(response.statusCode, 200);
  assert.equal(queries.at(-1)?.params?.at(-1), 1);
});

test('browser task list keeps the bounded default for missing or non-numeric limits', async () => {
  for (const query of ['', '?limit=not-a-number']) {
    queries.length = 0;
    const response = new MockResponse();

    const handled = await routeBrowserTasks(mockRequest('GET', `/api/browser-tasks${query}`), response as never, context);

    assert.equal(handled, true);
    assert.equal(response.statusCode, 200);
    assert.equal(queries.at(-1)?.params?.at(-1), 50);
  }
});

test('browser task evidence caps its query and reports the total', async () => {
  queries.length = 0;
  const originalConnect = FakePool.prototype.connect;
  FakePool.prototype.connect = async function () {
    return {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM browser_tasks')) {
          return { rows: [{ id: 'task-1', selection_id: 'sel-1', instruction: 'do', status: 'pending', created_by: 'host', created_at: new Date(), updated_at: new Date() }] };
        }
        if (sql.includes('COUNT(*)')) return { rows: [{ count: '3' }] };
        return { rows: [] };
      },
      release: () => {},
    };
  };
  try {
    const response = new MockResponse();
    const handled = await routeBrowserTasks(mockRequest('GET', '/api/browser-tasks/task-1/evidence?limit=999'), response as never, context);
    assert.equal(handled, true);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { selections: [], count: 3 });
    const selectionQuery = queries.find((q) => q.sql.includes('FROM browser_selections') && q.sql.includes('LIMIT'));
    assert.ok(selectionQuery, 'evidence must be bounded in the store query');
    assert.equal(selectionQuery!.params?.at(-1), 50, 'the route caps caller input before the store query');
  } finally {
    FakePool.prototype.connect = originalConnect;
  }
});

test('browser task activity queries events with project scope', async () => {
  queries.length = 0;
  const originalConnect = FakePool.prototype.connect;
  FakePool.prototype.connect = async function () {
    return {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM browser_tasks')) {
          return { rows: [{ id: 'task-1', selection_id: 'sel-1', instruction: 'do', status: 'pending', created_by: 'host', created_at: new Date(), updated_at: new Date() }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
  };
  try {
    const response = new MockResponse();
    const handled = await routeBrowserTasks(mockRequest('GET', '/api/browser-tasks/task-1/activity'), response as never, context);
    assert.equal(handled, true);
    const eventQuery = queries.find((q) => q.sql.includes('nous_events'));
    assert.ok(eventQuery, 'must query nous_events');
    assert.match(eventQuery!.sql, /project_id/);
    assert.ok((eventQuery!.params ?? []).includes('nous'));
  } finally {
    FakePool.prototype.connect = originalConnect;
  }
});
