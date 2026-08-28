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
import { compileTaskContext } from '../../context/task-context-compiler.js';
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
  taskContextIdentity: {
    capsuleId: 'capsule-task-1',
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  },
  state: 'admitted' as const,
};

const compiledTaskContext = compileTaskContext({
  projectId: canonical.projectId,
  taskId: canonical.taskId,
  capsuleId: canonical.taskContextIdentity.capsuleId,
  capsuleGeneration: canonical.taskContextIdentity.capsuleGeneration,
  dependencyDigest: canonical.taskContextIdentity.dependencyDigest,
  sourceStateDigest: `sha256:${'c'.repeat(64)}`,
  records: [
    ['task-1', 'active_task', '1'],
    ['task-1.acceptance', 'acceptance_criterion', '2'],
    ['task-1.scope', 'scope_bound', '3'],
    ['task-1.stop', 'stop_condition', '4'],
  ].map(([recordId, reason, seed]) => ({
    projectId: canonical.projectId,
    recordId,
    version: 1,
    digest: seed.repeat(64),
    priority: 'P0' as const,
    authorityClass: 'lifecycle_state' as const,
    inclusionReasons: [reason] as ['active_task' | 'acceptance_criterion' | 'scope_bound' | 'stop_condition'],
    state: 'current' as const,
  })),
});
if (!compiledTaskContext.ok) throw new Error('test task context must compile');
const taskContext = {
  contractVersion: 'context_mandatory_task_projection/v1' as const,
  watermark: '42',
  compiled: compiledTaskContext.value,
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

test('builds a v2 intent with exact bounded task context and no host configuration', () => {
  const intent = buildClaudeStartIntent({ ...canonical, taskContext });
  assert.deepEqual(intent, {
    schemaVersion: '2',
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    taskId: canonical.taskId,
    hostCapsuleDigest: canonical.taskContextIdentity.capsuleDigest,
    taskContext,
  });
  const serialized = JSON.stringify(intent);
  for (const forbidden of ['prompt', 'model', 'provider', 'command', 'executable', 'cwd', 'worktree', 'apiKey', 'token', 'secret']) {
    assert.doesNotMatch(serialized, new RegExp(`"${forbidden}"`, 'i'));
  }
});

test('accepts valid compiler output whose selected records merged duplicate input identity', () => {
  const merged = compileTaskContext({
    projectId: canonical.projectId,
    taskId: canonical.taskId,
    capsuleId: canonical.taskContextIdentity.capsuleId,
    capsuleGeneration: canonical.taskContextIdentity.capsuleGeneration,
    dependencyDigest: canonical.taskContextIdentity.dependencyDigest,
    sourceStateDigest: `sha256:${'c'.repeat(64)}`,
    records: [
      ...taskContext.compiled.records,
      { ...taskContext.compiled.records[1] },
    ],
  });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.equal(merged.value.consideredCount, 5);
  assert.equal(merged.value.uniqueCount, 4);
  assert.notEqual(buildClaudeStartIntent({
    ...canonical,
    taskContext: { ...taskContext, compiled: merged.value },
  }), null);
});

test('hostile task projection fails closed without getter escape or TOCTOU delivery', async () => {
  const deliveries: unknown[] = [];
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async (intent) => { deliveries.push(intent); return { status: 'delivered' }; },
  });
  const throwing = { ...taskContext } as Record<string, unknown>;
  Object.defineProperty(throwing, 'compiled', { enumerable: true, get: () => { throw new Error('private detail'); } });
  assert.deepEqual(await adapter.start({ ...canonical, taskContext: throwing as never }), { status: 'rejected' });
  assert.equal(deliveries.length, 0);

  const hostileDescriptor = new Proxy({ ...taskContext }, {
    getOwnPropertyDescriptor: () => { throw new Error('private trap detail'); },
  });
  assert.deepEqual(
    await adapter.start({ ...canonical, taskContext: hostileDescriptor as never }),
    { status: 'rejected' },
  );
  assert.equal(deliveries.length, 0);

  let reads = 0;
  const changing = { ...taskContext } as Record<string, unknown>;
  Object.defineProperty(changing, 'watermark', {
    enumerable: true,
    get: () => (++reads === 1 ? '42' : '999999999'),
  });
  assert.deepEqual(await adapter.start({ ...canonical, taskContext: changing as never }), { status: 'started' });
  assert.equal(reads, 1);
  assert.equal((deliveries[0] as any).taskContext.watermark, '42');
});

test('hostile host capsule identity fails closed without raw detail escaping or a TOCTOU digest', async () => {
  const deliveries: unknown[] = [];
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async (intent) => { deliveries.push(intent); return { status: 'delivered' }; },
  });
  // `.then(ok, err)` rather than a bare await: a throw that escapes the adapter
  // is itself the failure under test, so it must be observed, not propagated.
  const start = (execution: unknown) => adapter.start(execution as never)
    .then((result) => result as unknown, (error) => ({ escaped: String(error) }));

  // 1. The identity property itself is a throwing accessor. Reading it is the
  // last gate before bytes leave for the host, so it must fail closed here
  // rather than throw host/plan detail out through the control seam.
  const throwingIdentity = { ...canonical, taskContext } as Record<string, unknown>;
  Object.defineProperty(throwingIdentity, 'taskContextIdentity', {
    enumerable: true,
    get: () => { throw new Error('private capsule detail'); },
  });
  let built: unknown = 'not evaluated';
  assert.doesNotThrow(() => { built = buildClaudeStartIntent(throwingIdentity as never); });
  assert.equal(built, null);
  const startedThrowingIdentity = await start(throwingIdentity);
  assert.deepEqual(startedThrowingIdentity, { status: 'rejected' });
  assert.doesNotMatch(JSON.stringify(startedThrowingIdentity), /private capsule detail/);
  assert.equal(deliveries.length, 0);

  // 2. A throwing accessor one level in, on the attested digest itself.
  const throwingDigest = { ...canonical.taskContextIdentity } as Record<string, unknown>;
  Object.defineProperty(throwingDigest, 'capsuleDigest', {
    enumerable: true,
    get: () => { throw new Error('private digest detail'); },
  });
  const nested = { ...canonical, taskContextIdentity: throwingDigest, taskContext };
  let builtNested: unknown = 'not evaluated';
  assert.doesNotThrow(() => { builtNested = buildClaudeStartIntent(nested as never); });
  assert.equal(builtNested, null);
  const startedThrowingDigest = await start(nested);
  assert.deepEqual(startedThrowingDigest, { status: 'rejected' });
  assert.doesNotMatch(JSON.stringify(startedThrowingDigest), /private digest detail/);
  assert.equal(deliveries.length, 0);

  // 3. A well-formed but CHANGING digest. Validating one read and shipping a
  // later one would hand the host an attestation Nous never checked, so the
  // identity is snapshotted once and the delivered digest is that snapshot.
  let digestReads = 0;
  const changingDigest = { ...canonical.taskContextIdentity } as Record<string, unknown>;
  Object.defineProperty(changingDigest, 'capsuleDigest', {
    enumerable: true,
    get: () => (++digestReads === 1 ? 'a'.repeat(64) : 'd'.repeat(64)),
  });
  assert.deepEqual(
    await start({ ...canonical, taskContextIdentity: changingDigest, taskContext }),
    { status: 'started' },
  );
  assert.equal(digestReads, 1, 'host capsule identity is read exactly once');
  assert.equal(deliveries.length, 1);
  assert.equal((deliveries[0] as { hostCapsuleDigest: string }).hostCapsuleDigest, 'a'.repeat(64));
});

test('hostile canonical identity fails closed without raw detail escaping the control seam', async () => {
  const deliveries: unknown[] = [];
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async (intent) => { deliveries.push(intent); return { status: 'delivered' }; },
  });
  const start = (execution: unknown) => adapter.start(execution as never)
    .then((result) => result as unknown, (error) => ({ escaped: String(error) }));

  for (const field of ['projectId', 'sessionId', 'executionId', 'taskId'] as const) {
    for (const projection of [undefined, taskContext]) {
      const hostile = { ...canonical, taskContext: projection } as Record<string, unknown>;
      Object.defineProperty(hostile, field, {
        enumerable: true,
        get: () => { throw new Error(`private ${field} detail`); },
      });

      let built: unknown = 'not evaluated';
      assert.doesNotThrow(() => { built = buildClaudeStartIntent(hostile as never); });
      assert.equal(built, null);
      const started = await start(hostile);
      assert.deepEqual(started, { status: 'rejected' }, `${field} must reject, not escape`);
      assert.doesNotMatch(JSON.stringify(started), new RegExp(`private ${field} detail`));
      assert.equal(deliveries.length, 0);
    }
  }
});

test('canonical identity is snapshotted once, so no unvalidated identity is ever delivered', async () => {
  const deliveries: ClaudeStartIntent[] = [];
  const adapter = createClaudeHostControlAdapter({
    deliverStartIntent: async (intent) => { deliveries.push(intent); return { status: 'delivered' }; },
  });

  for (const field of ['projectId', 'sessionId', 'executionId', 'taskId'] as const) {
    for (const [schemaVersion, projection] of [['1', undefined], ['2', taskContext]] as const) {
      let reads = 0;
      const admitted = canonical[field];
      const changing = { ...canonical, taskContext: projection } as Record<string, unknown>;
      Object.defineProperty(changing, field, {
        enumerable: true,
        get: () => (++reads === 1 ? admitted : `${admitted}-hostile-swap`),
      });

      deliveries.length = 0;
      assert.deepEqual(await adapter.start(changing as never), { status: 'started' });
      assert.equal(reads, 1, `v${schemaVersion} ${field} is read exactly once`);
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0].schemaVersion, schemaVersion);
      assert.equal(deliveries[0][field], admitted);
    }
  }
});

test('rejects altered compiled metadata even when digest-bearing records remain authentic', () => {
  const altered = {
    ...taskContext.compiled,
    compilerVersion: 'HOSTILE-model=opus',
    droppedUnavailableCount: 'private prompt body',
    droppedOptionalPriorities: ['P0 SECRET'],
  };
  assert.equal(buildClaudeStartIntent({
    ...canonical,
    taskContext: { ...taskContext, compiled: altered as never },
  }), null);
});

test('rejects malformed host-attested capsule digest at the last outbound gate', () => {
  for (const capsuleDigest of [
    'private prompt body',
    { toString: () => 'a'.repeat(64), privateBody: 'private prompt body' },
    ['a'.repeat(64)],
  ]) {
    assert.equal(buildClaudeStartIntent({
      ...canonical,
      taskContextIdentity: {
        ...canonical.taskContextIdentity,
        capsuleDigest: capsuleDigest as never,
      },
      taskContext,
    }), null);
  }
});

test('rejects non-integer compiler accounting before outbound delivery', () => {
  for (const consideredCount of [
    'private prompt body',
    { leaked: 'stdout body' },
    Number.NaN,
    1e308,
  ]) {
    assert.equal(buildClaudeStartIntent({
      ...canonical,
      taskContext: {
        ...taskContext,
        compiled: { ...taskContext.compiled, consideredCount } as never,
      },
    }), null);
  }
});

test('builds no intent for identity or task context that is not canonical', () => {
  assert.equal(buildClaudeStartIntent({ ...canonical, taskId: 'not a valid id' }), null);
  assert.equal(buildClaudeStartIntent({ ...canonical, executionId: '' }), null);
  assert.notEqual(buildClaudeStartIntent(canonical), null);
  assert.equal(buildClaudeStartIntent({
    ...canonical,
    taskContext: { ...taskContext, watermark: '-1' },
  }), null);
  assert.equal(buildClaudeStartIntent({
    ...canonical,
    taskContext: {
      ...taskContext,
      compiled: { ...taskContext.compiled, projectId: 'other-project' },
    },
  }), null);
  assert.equal(buildClaudeStartIntent({
    ...canonical,
    taskContext: { ...taskContext, prompt: 'private prompt' },
  } as never), null);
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
