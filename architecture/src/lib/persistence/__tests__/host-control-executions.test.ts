import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanonicalExecutionResolver } from '../host-control-executions.js';

type Captured = { sql: string; params: unknown[] };

function client(rows: Array<Record<string, unknown>>, captured: Captured[] = []) {
  return {
    async query(sql: string, params: unknown[] = []) {
      captured.push({ sql, params });
      return { rows };
    },
  };
}

const storedRow = {
  project_id: 'nous',
  task_id: 'task-1',
  execution_id: 'execution-1',
  parent_execution_id: null,
  state: 'dispatched',
};

test('resolves a dispatched execution of the active submission as admitted canonical work', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });

  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: true,
    execution: {
      projectId: 'nous',
      sessionId: 'session-server-owned',
      executionId: 'execution-1',
      taskId: 'task-1',
      state: 'admitted',
    },
  });

  // Only the active submission's identity rows may be controlled: a superseded
  // generation must not be reachable through the host-control seam.
  assert.equal(captured.length, 1);
  assert.match(captured[0].sql, /FROM orchestration_executions/);
  assert.match(captured[0].sql, /JOIN orchestration_submissions/);
  assert.match(captured[0].sql, /status = 'active'/);
  assert.match(captured[0].sql, /s\.generation = e\.generation/);
});

test('binds session from server-owned scope and never queries by caller session or native handle', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });
  await resolve('nous', 'execution-1');

  // Canonical identity only: project and execution. No session, pid, native
  // session id, host address, or command may cross this boundary.
  assert.deepEqual(captured[0].params, ['execution-1']);
  assert.doesNotMatch(captured[0].sql, /session|pid|native|host_url|command|cwd/i);
});

test('reports cross_project when the execution belongs to a different project', async () => {
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, project_id: 'other-project' }]),
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'cross_project',
  });
});

test('reports unknown_execution for unregistered, superseded, or malformed identity rows', async () => {
  const unknown = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([]),
  });
  assert.deepEqual(await unknown('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });

  // A row that fails the persistence identity validator is corrupt, not admitted.
  const corrupt = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, state: 'finished' }]),
  });
  assert.deepEqual(await corrupt('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });

  const selfParented = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([{ ...storedRow, parent_execution_id: 'execution-1' }]),
  });
  assert.deepEqual(await selfParented('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
});

test('fails closed without leaking database errors to the control seam', async () => {
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: {
      async query() {
        throw new Error('connection terminated unexpectedly at 10.0.0.4:5432');
      },
    },
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
});

test('rejects invalid canonical identity before touching the database', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: 'session-server-owned',
    client: client([storedRow], captured),
  });
  assert.deepEqual(await resolve('nous', 'not a valid id'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.deepEqual(await resolve('', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.equal(captured.length, 0);
});

test('refuses to resolve when the server has no bound session scope', async () => {
  const captured: Captured[] = [];
  const resolve = createCanonicalExecutionResolver({
    sessionId: '',
    client: client([storedRow], captured),
  });
  assert.deepEqual(await resolve('nous', 'execution-1'), {
    found: false,
    reason: 'unknown_execution',
  });
  assert.equal(captured.length, 0);
});
