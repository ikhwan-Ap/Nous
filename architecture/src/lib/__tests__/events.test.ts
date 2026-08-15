import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createToolHandlers } from '../../mcp/tool-handlers.js';
import {
  enforcePayloadCap,
  emitHermesEvent,
  getPendingNotifications,
  hermesBus,
  initAggregatorQueue,
  initEvidenceLogger,
  isHermesEventType,
  normalizeStoredHermesEvent,
  redactPayload,
} from '../events/index.js';

test('event type whitelist accepts known events only', () => {
  assert.equal(isHermesEventType('agent:activity'), true);
  assert.equal(isHermesEventType('unknown:event'), false);
});

test('redactPayload redacts assignment-style secrets in string values', () => {
  const payload = redactPayload({ message: 'HERMES_V2_API_TOKEN=abcdef0123456789xyz normal' });
  assert.equal(payload.message, 'HERMES_V2_API_TOKEN=[REDACTED] normal');
});

test('redactPayload redacts secret keys recursively', () => {
  const payload = redactPayload({ token: 'abcdef0123456789', nested: { apiKey: 'sk-1234567890abcdef', safe: 'ok' } });
  assert.equal(payload.token, '[REDACTED]');
  assert.equal(payload.nested.apiKey, '[REDACTED]');
  assert.equal(payload.nested.safe, 'ok');
});

test('redactPayload redacts bare secret values without key hints', () => {
  const payload = redactPayload({
    summary: 'used ghp_AbCdEf0123456789AbCdEf0123456789AbCd',
    endpoint: 'postgres://user:s3cretpass@localhost/db',
  });
  assert.equal(JSON.stringify(payload).includes('ghp_'), false);
  assert.equal(JSON.stringify(payload).includes('s3cretpass'), false);
});

test('enforcePayloadCap rejects oversized payloads', () => {
  const result = enforcePayloadCap({ message: 'x'.repeat(20) }, 10);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /payload exceeds cap/);
});

test('emitHermesEvent does not broadcast when persistence fails', async () => {
  const previousUrl = process.env.HERMES_DATABASE_URL;
  delete process.env.HERMES_DATABASE_URL;
  let broadcasted = false;
  const off = hermesBus.onEvent('agent:activity', () => {
    broadcasted = true;
  });
  try {
    const result = await emitHermesEvent({
      eventType: 'agent:activity',
      source: 'agent',
      subjectType: 'browser_task',
      subjectId: 'task-1',
      payload: { message: 'working' },
    });
    assert.equal(result.ok, false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(broadcasted, false);
  } finally {
    off();
    if (previousUrl === undefined) delete process.env.HERMES_DATABASE_URL;
    else process.env.HERMES_DATABASE_URL = previousUrl;
  }
});

test('hermesBus broadcasts wildcard and event-specific listeners', async () => {
  const event = {
    eventType: 'agent:activity' as const,
    source: 'agent' as const,
    payload: { message: 'read file src/a.ts' },
  };
  const specific = once(hermesBus, 'agent:activity');
  const wildcard = once(hermesBus, '*');
  hermesBus.broadcast(event);
  assert.deepEqual((await specific)[0], event);
  assert.deepEqual((await wildcard)[0], event);
});

test('normalizeStoredHermesEvent converts snake_case row to camelCase DTO', () => {
  const now = new Date('2026-07-07T00:00:00.000Z');
  const dto = normalizeStoredHermesEvent({
    id: 123,
    event_type: 'agent:activity',
    source: 'agent',
    subject_type: 'browser_task',
    subject_id: 'task-1',
    task_id: '00000000-0000-0000-0000-000000000001',
    session_id: 'session-1',
    payload: { message: 'ok' },
    created_at: now,
    consumed_at: null,
  });
  assert.equal(dto.id, '123');
  assert.equal(dto.eventType, 'agent:activity');
  assert.equal(dto.subjectType, 'browser_task');
  assert.equal(dto.createdAt, now.toISOString());
  assert.deepEqual(dto.payload, { message: 'ok' });
});

test('aggregator queue captures composer:complete and clears on read', () => {
  const teardown = initAggregatorQueue();
  try {
    hermesBus.broadcast({
      eventType: 'composer:complete',
      source: 'composer-dispatch',
      payload: { caseId: 'c1', verdict: 'pass' },
    });
    const result = getPendingNotifications();
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].eventType, 'composer:complete');
    assert.equal(result.remaining, 0);
  } finally {
    teardown();
  }
});

test('aggregator queue filters non-notification events', () => {
  const teardown = initAggregatorQueue();
  try {
    hermesBus.broadcast({ eventType: 'composer:started', source: 'composer-dispatch', payload: {} });
    hermesBus.broadcast({ eventType: 'executor:complete', source: 'executor-pool', payload: { jobId: 'j1' } });
    const result = getPendingNotifications();
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].eventType, 'executor:complete');
  } finally {
    teardown();
  }
});

test('aggregator queue respects limit and clear=false', () => {
  const teardown = initAggregatorQueue();
  try {
    for (let i = 0; i < 3; i++) {
      hermesBus.broadcast({ eventType: 'executor:failed', source: 'executor-pool', payload: { jobId: `j${i}` } });
    }
    const first = getPendingNotifications({ limit: 2, clear: false });
    assert.equal(first.notifications.length, 2);
    assert.equal(first.remaining, 1);
    const second = getPendingNotifications();
    assert.equal(second.notifications.length, 3);
  } finally {
    teardown();
  }
});

test('aggregator queue caps at maxNotifications', () => {
  const teardown = initAggregatorQueue({ maxNotifications: 5 });
  try {
    for (let i = 0; i < 10; i++) {
      hermesBus.broadcast({ eventType: 'executor:complete', source: 'executor-pool', payload: { n: i } });
    }
    const result = getPendingNotifications({ limit: 100 });
    assert.equal(result.notifications.length, 5);
  } finally {
    teardown();
  }
});

test('integration: aggregator gets notified when worker completes, no status poll needed', () => {
  const teardown = initAggregatorQueue();
  try {
    hermesBus.broadcast({
      eventType: 'executor:complete',
      source: 'executor-pool',
      subjectType: 'executor_job',
      subjectId: 'job-abc',
      payload: { jobId: 'job-abc', status: 'executed', patchesApplied: 1, judgeVerdict: 'clean', durationMs: 1200 },
    });
    const { notifications } = getPendingNotifications();
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].eventType, 'executor:complete');
    assert.equal(notifications[0].subjectId, 'job-abc');
    assert.equal((notifications[0].payload as Record<string, unknown>).judgeVerdict, 'clean');
  } finally {
    teardown();
  }
});

test('integration: multiple worker completions all reach aggregator', () => {
  const teardown = initAggregatorQueue();
  try {
    const jobIds = ['job-1', 'job-2', 'job-3'];
    for (const jobId of jobIds) {
      hermesBus.broadcast({
        eventType: 'executor:complete',
        source: 'executor-pool',
        subjectType: 'executor_job',
        subjectId: jobId,
        payload: { jobId, status: 'executed' },
      });
    }
    hermesBus.broadcast({
      eventType: 'composer:complete',
      source: 'composer-dispatch',
      subjectType: 'composer_case',
      subjectId: 'case-1',
      payload: { caseId: 'case-1', verdict: 'pass' },
    });
    const { notifications, remaining } = getPendingNotifications();
    assert.equal(notifications.length, 4);
    assert.equal(remaining, 0);
    const types = notifications.map((n) => n.eventType).sort();
    assert.deepEqual(types, ['composer:complete', 'executor:complete', 'executor:complete', 'executor:complete']);
    const subjects = notifications.map((n) => n.subjectId).sort();
    assert.deepEqual(subjects, ['case-1', 'job-1', 'job-2', 'job-3']);
  } finally {
    teardown();
  }
});

test('enforcePayloadCap passes at exact boundary', () => {
  const result = enforcePayloadCap({}, 2);
  assert.equal(result.ok, true);
});

test('enforcePayloadCap rejects one byte over boundary', () => {
  const result = enforcePayloadCap({}, 1);
  assert.equal(result.ok, false);
});

test('redactPayload redacts secrets inside arrays', () => {
  const payload = redactPayload({ items: [{ token: 'abc123' }, { safe: 'ok' }] });
  assert.equal((payload.items as Array<Record<string, unknown>>)[0].token, '[REDACTED]');
  assert.equal((payload.items as Array<Record<string, unknown>>)[1].safe, 'ok');
});

test('normalizeStoredHermesEvent handles string date and null payload fields', () => {
  const dto = normalizeStoredHermesEvent({
    id: 456,
    event_type: 'executor:complete',
    source: 'executor-pool',
    subject_type: null,
    subject_id: null,
    task_id: null,
    session_id: null,
    payload: { jobId: 'j1' },
    created_at: '2026-07-08T00:00:00.000Z',
    consumed_at: '2026-07-08T00:01:00.000Z',
  });
  assert.equal(dto.id, '456');
  assert.equal(dto.subjectType, null);
  assert.equal(dto.consumedAt, '2026-07-08T00:01:00.000Z');
  assert.equal(dto.createdAt, '2026-07-08T00:00:00.000Z');
});

test('evidence logger writes JSONL on broadcast', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'hermes-evidence-logger-'));
  const teardown = initEvidenceLogger(tmpRoot, 'test-evt');
  try {
    hermesBus.broadcast({
      eventType: 'agent:activity',
      source: 'agent',
      payload: { message: 'test log' },
    });
    const date = new Date().toISOString().split('T')[0];
    const logPath = join(tmpRoot, 'projects', 'test-evt', 'runtime', 'evidence', 'events', `events-${date}.jsonl`);
    assert.ok(existsSync(logPath), 'jsonl file should exist');
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.ok(lines.length >= 1);
    const entry = JSON.parse(lines[lines.length - 1]);
    assert.equal(entry.eventType, 'agent:activity');
    assert.equal(entry.source, 'agent');
    assert.deepEqual(entry.payload, { message: 'test log' });
  } finally {
    teardown();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('evidence logger redacts secrets before writing', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'hermes-evidence-redact-'));
  const teardown = initEvidenceLogger(tmpRoot, 'test-redact');
  try {
    hermesBus.broadcast({
      eventType: 'agent:activity',
      source: 'agent',
      payload: { token: 'super-secret-value' },
    });
    const date = new Date().toISOString().split('T')[0];
    const logPath = join(tmpRoot, 'projects', 'test-redact', 'runtime', 'evidence', 'events', `events-${date}.jsonl`);
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    const entry = JSON.parse(lines[lines.length - 1]);
    assert.equal(entry.payload.token, '[REDACTED]');
  } finally {
    teardown();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('getPendingNotifications returns empty when queue not initialized', () => {
  const teardown = initAggregatorQueue();
  try {
    const result = getPendingNotifications();
    assert.equal(result.notifications.length, 0);
    assert.equal(result.remaining, 0);
  } finally {
    teardown();
  }
});

test('aggregator queue does not capture executor:started or executor:queued', () => {
  const teardown = initAggregatorQueue();
  try {
    hermesBus.broadcast({ eventType: 'executor:started', source: 'executor-pool', payload: {} });
    hermesBus.broadcast({ eventType: 'executor:queued', source: 'executor-pool', payload: {} });
    hermesBus.broadcast({ eventType: 'executor:complete', source: 'executor-pool', payload: {} });
    const result = getPendingNotifications();
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].eventType, 'executor:complete');
  } finally {
    teardown();
  }
});

test('MCP get_pending_notifications handler returns and clears queue', () => {
  const teardown = initAggregatorQueue();
  try {
    hermesBus.broadcast({ eventType: 'executor:complete', source: 'executor-pool', payload: { jobId: 'mcp-j1' } });
    const handlers = createToolHandlers({
      hermesRoot: process.cwd(),
      monorepoRoot: process.cwd(),
      projectSlug: 'hermes',
      llm: { hasConfig: () => false, modelFor: () => 'test', chat: async () => '' },
      llmRoles: [],
      artifactRegistry: {},
      flowBriefs: {},
      flowFromText: () => null,
      flowAliases: {},
    } as any);
    const first = handlers.get_pending_notifications({}) as any;
    assert.equal(first.notifications.length, 1);
    assert.equal(first.notifications[0].payload.jobId, 'mcp-j1');
    const second = handlers.get_pending_notifications({}) as any;
    assert.equal(second.notifications.length, 0);
  } finally {
    teardown();
  }
});
