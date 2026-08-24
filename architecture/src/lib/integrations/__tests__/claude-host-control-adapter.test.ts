/**
 * Claude Code reference binding for the H0 host-control seam.
 *
 * NOT NATIVE PROOF. Every test here drives the adapter with in-process fakes:
 * a fake start delivery, a fake canonical resolver, a fake append. That proves
 * the binding's decisions and bounds, and nothing at all about a real Claude
 * Code process. The opt-in genuine-host gate lives in
 * `claude-host-control-native.acceptance.test.ts`, and only that file may be
 * cited as host evidence.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { EventPersistResult } from '../../events/types.js';
import type { LifecycleEventEnvelope } from '../../lifecycle/contracts.js';
import {
  createHostControlService,
  type CanonicalExecutionResolution,
} from '../host-control-adapter.js';
import {
  CLAUDE_HOST_CONTROL_CONTROLS,
  buildClaudeStartIntent,
  createClaudeHostControlAdapter,
  createClaudeHostControlEventIngest,
  mapHostControlEventToLifecycle,
  type ClaudeStartIntent,
} from '../claude-host-control-adapter.js';

const canonical = {
  projectId: 'nous',
  sessionId: 'session-server-owned',
  executionId: 'execution-1',
  taskId: 'task-1',
  state: 'admitted' as const,
};

function resolver(
  resolution: CanonicalExecutionResolution = { found: true, execution: canonical },
) {
  return async () => resolution;
}

function appender(captured: LifecycleEventEnvelope[]) {
  return async (envelope: LifecycleEventEnvelope): Promise<EventPersistResult> => {
    captured.push(envelope);
    return { ok: true, status: 'success', eventId: '42', event: envelope };
  };
}

function controlEvent(overrides: Record<string, unknown> = {}) {
  return {
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T00:00:00.000Z',
    data: { completedSteps: 2, totalSteps: 5, phase: 'running' },
    ...overrides,
  };
}

// --- Honest capability advertisement -----------------------------------------

test('advertises only the controls the Claude Code seam genuinely supports', () => {
  // Claude Code exposes startup delivery and hook event ingestion. It exposes
  // no API to feed text into a live run, to resume one in place, or to cancel a
  // run named by a canonical Nous execution id. Those three stay false rather
  // than being simulated.
  assert.deepEqual(CLAUDE_HOST_CONTROL_CONTROLS, {
    start: true,
    stop: false,
    liveInput: false,
    nativeResume: false,
  });
});

test('the composed service reports the same honest capabilities and refuses the unsupported controls', async () => {
  const service = createHostControlService({
    adapter: createClaudeHostControlAdapter({ deliverStartIntent: async () => ({ status: 'delivered' }) }),
    resolveCanonicalExecution: resolver(),
  });

  assert.deepEqual(service.capabilities(), {
    connected: true,
    controls: { start: true, stop: false, liveInput: false, nativeResume: false },
    reason: null,
  });

  const identity = {
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  };
  assert.deepEqual(await service.stop(identity), { status: 'unavailable', reason: 'stop_unsupported' });
  assert.deepEqual(
    await service.sendLiveInput({ ...identity, input: 'continue' }),
    { status: 'unsupported', reason: 'live_input_unsupported' },
  );
  assert.deepEqual(await service.resume(identity), { status: 'unsupported', reason: 'native_resume_unsupported' });
  assert.deepEqual(await service.start(identity), { status: 'started', executionId: canonical.executionId });
});

// --- Start hands bounded intent only -----------------------------------------

test('hands the host-owned delivery canonical identity only, never a prompt or host configuration', async () => {
  const delivered: ClaudeStartIntent[] = [];
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async (intent) => {
      delivered.push(intent);
      return { status: 'delivered' };
    },
  });

  assert.deepEqual(await adapter.start(canonical), { status: 'started' });
  assert.equal(delivered.length, 1);

  // Exact shape: adding a field here is how a raw prompt or a Nous-chosen
  // model/cwd/command would eventually leak across the seam.
  assert.deepEqual(Object.keys(delivered[0]).sort(), [
    'executionId',
    'projectId',
    'schemaVersion',
    'sessionId',
    'taskId',
  ]);
  assert.deepEqual(delivered[0], {
    schemaVersion: '1',
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    taskId: canonical.taskId,
  });
});

test('builds no intent for identity that is not canonical', () => {
  assert.equal(buildClaudeStartIntent({ ...canonical, taskId: 'not a valid id' }), null);
  assert.equal(buildClaudeStartIntent({ ...canonical, executionId: '' }), null);
  assert.notEqual(buildClaudeStartIntent(canonical), null);
});

test('maps canonical execution state to bounded start outcomes without redelivering', async () => {
  let deliveries = 0;
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async () => {
      deliveries += 1;
      return { status: 'delivered' };
    },
  });

  assert.deepEqual(await adapter.start({ ...canonical, state: 'running' }), { status: 'already_active' });
  assert.deepEqual(await adapter.start({ ...canonical, state: 'terminal' }), { status: 'already_terminal' });
  assert.equal(deliveries, 0, 'only admitted work may be handed to the host');

  assert.deepEqual(await adapter.start(canonical), { status: 'started' });
  assert.equal(deliveries, 1);
});

test('reports duplicate delivery as already active and an unreachable host as rejected', async () => {
  const duplicate = createClaudeHostControlAdapter({ deliverStartIntent: async () => ({ status: 'duplicate' }) });
  assert.deepEqual(await duplicate.start(canonical), { status: 'already_active' });

  const unavailable = createClaudeHostControlAdapter({ deliverStartIntent: async () => ({ status: 'unavailable' }) });
  assert.deepEqual(await unavailable.start(canonical), { status: 'rejected' });

  const thrown = createClaudeHostControlAdapter({
    deliverStartIntent: async () => {
      throw new Error('host socket closed at 10.0.0.4');
    },
  });
  // A host failure must not surface host detail through the control seam.
  assert.deepEqual(await thrown.start(canonical), { status: 'rejected' });
});

test('unsupported controls stay rejected even when invoked directly', async () => {
  const adapter = createClaudeHostControlAdapter({ deliverStartIntent: async () => ({ status: 'delivered' }) });
  assert.deepEqual(await adapter.stop(canonical), { status: 'rejected' });
  assert.deepEqual(await adapter.sendLiveInput(canonical, 'continue'), { status: 'rejected' });
  assert.deepEqual(await adapter.resume(canonical), { status: 'rejected' });
});

// --- Event ingestion routes through the bounded lifecycle append -------------

test('routes a validated host event through the bounded lifecycle append with server-owned project binding', async () => {
  const captured: LifecycleEventEnvelope[] = [];
  const ingest = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver(),
    append: appender(captured),
    now: () => '2026-08-24T00:00:05.000Z',
  });

  assert.deepEqual(await ingest(controlEvent()), { ok: true, status: 'success', eventId: '42' });
  assert.equal(captured.length, 1);

  const envelope = captured[0];
  assert.equal(envelope.projectId, canonical.projectId);
  assert.equal(envelope.sessionId, canonical.sessionId);
  assert.equal(envelope.taskId, canonical.taskId);
  assert.equal(envelope.source, 'claude-code-hook');
  assert.equal(envelope.eventClass, 'RAW_EVENT');
  assert.equal(envelope.type, 'host:execution:progress');
  assert.deepEqual(envelope.subject, { type: 'host_execution', id: canonical.executionId });
  assert.equal(envelope.occurredAt, '2026-08-24T00:00:00.000Z');
  assert.equal(envelope.receivedAt, '2026-08-24T00:00:05.000Z');
  // Bounded allowlist, not a spread of whatever the host sent.
  assert.deepEqual(envelope.payload, { completedSteps: 2, totalSteps: 5, phase: 'running' });
});

test('carries each typed host event across as its own bounded lifecycle type', async () => {
  const cases: Array<[Record<string, unknown>, string, Record<string, unknown>]> = [
    [{ type: 'acknowledged', data: { status: 'accepted' } }, 'host:execution:acknowledged', { status: 'accepted' }],
    [{ type: 'heartbeat', data: { sequence: 7 } }, 'host:execution:heartbeat', { sequence: 7 }],
    [{ type: 'heartbeat', data: {} }, 'host:execution:heartbeat', {}],
    [{ type: 'result', data: { outcome: 'succeeded' } }, 'host:execution:result', { outcome: 'succeeded' }],
    [{ type: 'cancelled', data: { reason: 'requested' } }, 'host:execution:cancelled', { reason: 'requested' }],
    [{ type: 'failed', data: { code: 'host_timeout' } }, 'host:execution:failed', { code: 'host_timeout' }],
  ];

  for (const [overrides, expectedType, expectedPayload] of cases) {
    const mapped = mapHostControlEventToLifecycle(controlEvent(overrides), {
      taskId: canonical.taskId,
      receivedAt: '2026-08-24T00:00:05.000Z',
    });
    assert.equal(mapped.status, 'mapped', `${expectedType} must map`);
    if (mapped.status !== 'mapped') return;
    assert.equal(mapped.envelope.type, expectedType);
    assert.deepEqual(mapped.envelope.payload, expectedPayload);
  }
});

test('rejects raw and secret-bearing host payloads before any append', async () => {
  const captured: LifecycleEventEnvelope[] = [];
  const ingest = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver(),
    append: appender(captured),
  });

  assert.deepEqual(
    await ingest(controlEvent({ data: { completedSteps: 1, stdout: 'private output' } })),
    { ok: false, reason: 'forbidden_event_payload' },
  );
  assert.deepEqual(
    await ingest(controlEvent({ data: { completedSteps: 1, token: 'sk-ant-1234567890abcdef' } })),
    { ok: false, reason: 'forbidden_event_payload' },
  );
  assert.deepEqual(await ingest(controlEvent({ type: 'transcript' })), { ok: false, reason: 'invalid_event' });
  assert.deepEqual(await ingest('not an event'), { ok: false, reason: 'invalid_event' });
  assert.equal(captured.length, 0, 'nothing may reach the ledger before validation passes');
});

test('refuses events whose identity does not match the resolved canonical execution', async () => {
  const captured: LifecycleEventEnvelope[] = [];

  const unknown = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver({ found: false, reason: 'unknown_execution' }),
    append: appender(captured),
  });
  assert.deepEqual(await unknown(controlEvent()), { ok: false, reason: 'unknown_execution' });

  const cross = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver({ found: false, reason: 'cross_project' }),
    append: appender(captured),
  });
  assert.deepEqual(await cross(controlEvent()), { ok: false, reason: 'project_mismatch' });

  // The resolver stamps the server-owned session; an event naming another one
  // is refused rather than quietly rebound.
  const mismatched = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver(),
    append: appender(captured),
  });
  assert.deepEqual(
    await mismatched(controlEvent({ sessionId: 'session-chosen-by-caller' })),
    { ok: false, reason: 'session_mismatch' },
  );
  assert.equal(captured.length, 0);
});

test('surfaces a failed append without leaking database detail', async () => {
  const ingest = createClaudeHostControlEventIngest({
    resolveCanonicalExecution: resolver(),
    append: async () => ({ ok: false, status: 'degraded', error: 'connection refused 10.0.0.4:5432' }),
  });
  assert.deepEqual(await ingest(controlEvent()), { ok: false, reason: 'append_failed' });
});

test('idempotency is stable across replay and distinct across content', () => {
  const key = (event: Record<string, unknown>, receivedAt: string) => {
    const mapped = mapHostControlEventToLifecycle(event, { taskId: canonical.taskId, receivedAt });
    assert.equal(mapped.status, 'mapped');
    return mapped.status === 'mapped' ? mapped.envelope.idempotencyKey : '';
  };

  // Same host event redelivered later dedupes: arrival time is not identity.
  assert.equal(
    key(controlEvent(), '2026-08-24T00:00:05.000Z'),
    key(controlEvent(), '2026-08-24T09:00:00.000Z'),
  );
  // Different observed content is a different event.
  assert.notEqual(
    key(controlEvent(), '2026-08-24T00:00:05.000Z'),
    key(controlEvent({ data: { completedSteps: 3, totalSteps: 5, phase: 'running' } }), '2026-08-24T00:00:05.000Z'),
  );
  assert.notEqual(
    key(controlEvent(), '2026-08-24T00:00:05.000Z'),
    key(controlEvent({ occurredAt: '2026-08-24T00:00:01.000Z' }), '2026-08-24T00:00:05.000Z'),
  );
});
