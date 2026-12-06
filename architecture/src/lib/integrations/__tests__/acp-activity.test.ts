import test from 'node:test';
import assert from 'node:assert/strict';
import { mapAcpActivity } from '../acp-activity.js';

const scope = {
  projectId: 'nous',
  sessionId: 'session-1',
  receivedAt: '2026-12-06T00:00:00.000Z',
};

const base = {
  executionId: 'desktop.exec.1',
  observationId: 'obs-1',
  harness: 'grok-build',
  label: 'Grok session',
};

test('a session start becomes a bounded lifecycle event with no message text', () => {
  const mapped = mapAcpActivity({ ...base, activity: 'session_started', status: 'running' }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.source, 'acp-host');
  assert.equal(mapped.envelope.type, 'host:session:started');
  assert.equal(mapped.envelope.subject.type, 'host_execution');
  assert.equal(mapped.envelope.subject.id, 'desktop.exec.1');
  assert.equal(mapped.envelope.projectId, 'nous');
  assert.equal(mapped.envelope.payload.label, 'Grok session');
  assert.equal(mapped.envelope.payload.harness, 'grok-build');
  assert.equal(typeof mapped.envelope.payload.digest, 'string');
  assert.equal('text' in mapped.envelope.payload, false);
  assert.equal('prompt' in mapped.envelope.payload, false);
});

test('a tool observation keeps the tool name and drops any extra field', () => {
  const refused = mapAcpActivity({
    ...base,
    activity: 'tool_completed',
    toolName: 'read',
    label: 'Read adapter',
    outcome: 'succeeded',
    transcript: 'secret',
  }, scope);
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });

  const mapped = mapAcpActivity({
    ...base,
    activity: 'tool_completed',
    toolName: 'read',
    label: 'Read adapter',
    outcome: 'succeeded',
  }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.type, 'host:tool:completed');
  assert.equal(mapped.envelope.payload.toolName, 'read');
});

test('a file observation rejects an absolute path', () => {
  const refused = mapAcpActivity({
    ...base,
    activity: 'file_changed',
    label: 'Edited file',
    path: '/home/user/secret.ts',
  }, scope);
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });

  const mapped = mapAcpActivity({
    ...base,
    activity: 'file_changed',
    label: 'Edited file',
    path: 'src/lib/api.ts',
  }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.payload.path, 'src/lib/api.ts');
});

test('the same observation maps to the same idempotency key', () => {
  const first = mapAcpActivity({ ...base, activity: 'turn_completed', status: 'completed', byteCount: 12 }, scope);
  const second = mapAcpActivity({ ...base, activity: 'turn_completed', status: 'completed', byteCount: 12 }, scope);
  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(first.envelope.idempotencyKey, second.envelope.idempotencyKey);
});
