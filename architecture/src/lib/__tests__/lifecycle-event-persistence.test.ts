import assert from 'node:assert/strict';
import test from 'node:test';
import type { LifecycleEventEnvelope } from '../lifecycle/contracts.js';
import { readFileSync } from 'node:fs';
import { appendHermesEvent, createHermesEventPool, emitHermesEvent, hermesBus, redactPayload, HERMES_EVENTS_SCHEMA_SQL } from '../events/index.js';
import { validateEventEnvelope } from '../lifecycle/contracts.js';

function envelope(): LifecycleEventEnvelope {
  return {
    schemaVersion: '1',
    idempotencyKey: 'claude-code-hook:PostToolUse:session-1:tool-1',
    projectId: 'hermes',
    sessionId: 'session-1',
    taskId: 'task-1',
    runId: 'run-1',
    hostEventId: 'tool-1',
    eventClass: 'RAW_EVENT',
    source: 'claude-code-hook',
    type: 'host:tool:completed',
    subject: { type: 'tool_use', id: 'tool-1' },
    generation: 2,
    trustLevel: 'high',
    causationId: 'event-0',
    correlationId: 'turn-1',
    occurredAt: '2026-08-14T00:00:00.000Z',
    receivedAt: '2026-08-14T00:00:01.000Z',
    payload: { toolName: 'Edit', outcome: 'success' },
  };
}

function fakeClient() {
  const ids = new Map<string, string>();
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let nextId = 1;
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/^INSERT INTO hermes_events/.test(sql.trim())) {
        const key = params[0] as string | null;
        if (key && ids.has(key)) return { rows: [] };
        const id = String(nextId++);
        if (key) ids.set(key, id);
        return { rows: [{ id }] };
      }
      if (/^SELECT id FROM hermes_events/.test(sql.trim())) {
        return { rows: [{ id: ids.get(String(params[0])) }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

test('lifecycle append is idempotent and persists the reconciled envelope', async () => {
  const client = fakeClient();
  const event = envelope();

  const first = await appendHermesEvent(event, { client });
  const second = await appendHermesEvent(event, { client });

  assert.equal(first.ok, true);
  assert.equal(first.status, 'success');
  assert.equal(second.ok, true);
  assert.equal(second.status, 'deduped');
  assert.equal(first.eventId, second.eventId);

  const insert = client.calls.find((call) => /^INSERT INTO hermes_events/.test(call.sql.trim()));
  assert.ok(insert);
  for (const value of [
    event.idempotencyKey,
    event.hostEventId,
    event.projectId,
    event.sessionId,
    event.taskId,
    event.runId,
    event.eventClass,
    event.source,
    event.type,
    event.subject.type,
    event.subject.id,
    event.causationId,
    event.correlationId,
    event.generation,
    event.trustLevel,
    event.occurredAt,
    event.receivedAt,
  ]) assert.ok(insert.params.includes(value), String(value));
});

test('legacy event producers remain distinct and compatible', async () => {
  const client = fakeClient();
  const legacy = {
    eventType: 'agent:activity' as const,
    source: 'agent' as const,
    subjectType: 'browser_task' as const,
    subjectId: 'task-1',
    payload: { message: 'working' },
  };

  const first = await appendHermesEvent(legacy, { client });
  const second = await appendHermesEvent(legacy, { client });

  assert.equal(first.ok, true);
  assert.equal(first.status, 'success');
  assert.equal(second.ok, true);
  assert.equal(second.status, 'success');
  assert.notEqual(first.eventId, second.eventId);
});

test('legacy circular payload fails honestly instead of escaping append', async () => {
  const payload: Record<string, unknown> = {};
  payload.self = payload;
  const result = await appendHermesEvent({
    eventType: 'agent:activity',
    source: 'agent',
    payload,
  }, { client: fakeClient() });

  assert.deepEqual(result, {
    ok: false,
    status: 'failed',
    error: 'payload_not_serializable',
  });
});

test('legacy deeply nested payload fails honestly instead of escaping append', async () => {
  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 4_000; depth += 1) nested = [nested];

  const result = await appendHermesEvent({
    eventType: 'agent:activity',
    source: 'agent',
    payload: { nested },
  }, { client: fakeClient() });

  assert.deepEqual(result, {
    ok: false,
    status: 'failed',
    error: 'payload_too_deep',
  });
});

test('deduped events are not broadcast twice', async () => {
  const client = fakeClient();
  let broadcasts = 0;
  const off = hermesBus.onEvent('host:tool:completed', () => broadcasts++);
  try {
    await emitHermesEvent(envelope(), { client });
    await emitHermesEvent(envelope(), { client });
    assert.equal(broadcasts, 1);
  } finally {
    off();
  }
});

test('event redaction scans secret-shaped values recursively', () => {
  const payload = redactPayload({
    nested: [
      'DATABASE_URL=postgres://user:s3cretpass@localhost/db',
      'ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
      { value: ['-----BEGIN PRIVATE', 'KEY-----\nsecret\n-----END PRIVATE KEY-----'].join(' ') },
    ],
  });
  assert.doesNotMatch(JSON.stringify(payload), /s3cretpass@localhost|ghp_|BEGIN PRIVATE KEY/);
});

test('lifecycle append rejects deeply nested payloads without throwing', async () => {
  let nested: unknown = 'leaf';
  for (let depth = 0; depth < 4_000; depth += 1) nested = [nested];
  const event = envelope();
  event.payload = { nested };

  const result = await appendHermesEvent(event, { client: fakeClient() });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /LCE_PAYLOAD_TOO_DEEP/);
});

test('lifecycle append persists redacted values instead of caller secrets', async () => {
  const client = fakeClient();
  const event = envelope();
  event.payload = {
    summary: 'used ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
    endpoint: 'postgres://user:s3cretpass@localhost/db',
  };

  const result = await appendHermesEvent(event, { client });
  assert.equal(result.ok, true);
  const insert = client.calls.find((call) => /^INSERT INTO hermes_events/.test(call.sql.trim()));
  assert.ok(insert);
  const serialized = String(insert.params[15]);
  assert.equal(serialized.includes('ghp_'), false);
  assert.equal(serialized.includes('s3cretpass'), false);
  assert.match(serialized, /REDACTED/);
});

test('event pool is observer-safe when idle or disconnected', () => {
  let options: Record<string, unknown> | undefined;
  let errorListener: ((error: Error) => void) | undefined;
  const pool = createHermesEventPool('postgres://test.invalid/db', (nextOptions) => {
    options = nextOptions;
    return {
      connect: async () => { throw new Error('not used'); },
      on: (_event, listener) => { errorListener = listener; },
    };
  });
  assert.ok(pool);
  assert.equal(options?.allowExitOnIdle, true);
  assert.doesNotThrow(() => errorListener?.(new Error('idle disconnect')));
});

test('explicit empty databaseUrl never falls through to developer environment', async () => {
  const previous = process.env.HERMES_DATABASE_URL;
  process.env.HERMES_DATABASE_URL = 'postgres://127.0.0.1:1/must-not-connect';
  try {
    const result = await appendHermesEvent(envelope(), { databaseUrl: '' });
    assert.deepEqual(result, { ok: false, status: 'degraded', error: 'no_database_url' });
  } finally {
    if (previous === undefined) delete process.env.HERMES_DATABASE_URL;
    else process.env.HERMES_DATABASE_URL = previous;
  }
});

test('database delivery errors are degraded while invalid events fail', async () => {
  const brokenClient = { query: async () => { throw new Error('database unavailable'); } };
  const delivery = await appendHermesEvent(envelope(), { client: brokenClient });
  assert.deepEqual(delivery, { ok: false, status: 'degraded', error: 'database unavailable' });
  const bootstrap = await appendHermesEvent(envelope(), { client: brokenClient, ensureSchema: true });
  assert.deepEqual(bootstrap, { ok: false, status: 'degraded', error: 'database unavailable' });

  const invalid = { ...envelope() } as Record<string, unknown>;
  Reflect.deleteProperty(invalid, 'idempotencyKey');
  const rejected = await appendHermesEvent(invalid as LifecycleEventEnvelope, { client: brokenClient });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 'failed');
});

test('lifecycle validation requires idempotency and bounded type names', () => {
  const missingKey = { ...envelope() } as Record<string, unknown>;
  Reflect.deleteProperty(missingKey, 'idempotencyKey');
  assert.equal(validateEventEnvelope(missingKey as LifecycleEventEnvelope).ok, false);

  for (const patch of [
    { type: '' },
    { type: 'x'.repeat(81) },
    { subject: { type: '', id: 'tool-1' } },
    { subject: { type: 'x'.repeat(41), id: 'tool-1' } },
  ]) {
    assert.equal(validateEventEnvelope({ ...envelope(), ...patch } as LifecycleEventEnvelope).ok, false);
  }
});

test('insert parameters map lifecycle fields by position and use receive time for created_at', async () => {
  const client = fakeClient();
  const event = envelope();
  const result = await appendHermesEvent(event, { client });
  assert.equal(result.ok, true);
  const insert = client.calls.find((call) => /^INSERT INTO hermes_events/.test(call.sql.trim()));
  assert.ok(insert);
  assert.deepEqual(insert.params, [
    event.idempotencyKey, event.hostEventId, event.projectId, event.type, event.eventClass,
    event.source, event.subject.type, event.subject.id, event.taskId, event.runId, event.sessionId,
    event.causationId, event.correlationId, event.generation, event.trustLevel,
    JSON.stringify(event.payload), event.occurredAt, event.receivedAt,
  ]);
  assert.ok(insert.sql.includes('COALESCE($18::timestamptz,NOW()),COALESCE($18::timestamptz,NOW()))'));
});

test('bus keeps lifecycle provenance and createdAt for subscribers', async () => {
  const client = fakeClient();
  const observed: Array<Record<string, unknown>> = [];
  const off = hermesBus.onEvent('host:tool:completed', (event) => { observed.push(event as unknown as Record<string, unknown>); });
  try {
    await emitHermesEvent(envelope(), { client });
    assert.equal(observed.length, 1);
    assert.equal(observed[0].createdAt, envelope().receivedAt);
    assert.equal(observed[0].projectId, envelope().projectId);
    assert.equal(observed[0].correlationId, envelope().correlationId);
    assert.equal(observed[0].trustLevel, envelope().trustLevel);
  } finally {
    off();
  }
});

test('schema bootstrap upgrades existing tables and matches migration defaults', () => {
  assert.match(HERMES_EVENTS_SCHEMA_SQL, /ALTER TABLE hermes_events[\s\S]*ADD COLUMN IF NOT EXISTS idempotency_key/);
  const migration = readFileSync(new URL('../../../db/migrations/2026-08-14_lifecycle_event_idempotency.sql', import.meta.url), 'utf8');
  for (const column of ['occurred_at', 'received_at']) {
    assert.match(HERMES_EVENTS_SCHEMA_SQL, new RegExp(`${column} TIMESTAMPTZ DEFAULT NOW\\(\\)`));
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column} TIMESTAMPTZ DEFAULT NOW\\(\\)`));
  }
});
