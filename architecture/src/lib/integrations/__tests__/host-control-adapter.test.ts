import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createHostControlService,
  validateHostControlEvent,
  type HostControlAdapter,
} from '../host-control-adapter.js';
import { compileTaskContext } from '../../context/task-context-compiler.js';

const canonical = {
  projectId: 'project-1',
  sessionId: 'session-1',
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

function fakeAdapter(overrides: Partial<HostControlAdapter> = {}): HostControlAdapter {
  return {
    capabilities: {
      start: true,
      stop: true,
      liveInput: true,
      nativeResume: true,
    },
    start: async () => ({ status: 'started' }),
    stop: async () => ({ status: 'stopped' }),
    sendLiveInput: async () => ({ status: 'accepted' }),
    resume: async () => ({ status: 'resumed' }),
    ...overrides,
  };
}

function service(adapter?: HostControlAdapter) {
  return createHostControlService({
    adapter,
    resolveCanonicalExecution: async (projectId, executionId) => {
      if (executionId !== canonical.executionId) return { found: false, reason: 'unknown_execution' };
      if (projectId !== canonical.projectId) return { found: false, reason: 'cross_project' };
      return { found: true, execution: canonical };
    },
  });
}

test('advertises only connected host controls and fails closed while unavailable', () => {
  assert.deepEqual(service(fakeAdapter()).capabilities(), {
    connected: true,
    controls: {
      start: true,
      stop: true,
      liveInput: true,
      nativeResume: true,
    },
    reason: null,
  });
  assert.deepEqual(service(undefined).capabilities(), {
    connected: false,
    controls: {
      start: false,
      stop: false,
      liveInput: false,
      nativeResume: false,
    },
    reason: 'host_unavailable',
  });
});

test('does not ask the canonical resolver before rejecting unavailable or unsupported controls', async () => {
  let resolutions = 0;
  const resolver = async () => {
    resolutions += 1;
    return { found: true as const, execution: canonical };
  };
  const disconnected = createHostControlService({ resolveCanonicalExecution: resolver });
  assert.deepEqual(await disconnected.start({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'unavailable', reason: 'host_unavailable' });
  const unsupported = createHostControlService({
    adapter: fakeAdapter({
      capabilities: { start: false, stop: true, liveInput: true, nativeResume: true },
    }),
    resolveCanonicalExecution: resolver,
  });
  assert.deepEqual(await unsupported.start({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'unavailable', reason: 'start_unsupported' });
  assert.equal(resolutions, 0);
});

test('starts only the resolved admitted canonical execution without host configuration', async () => {
  let received: unknown;
  const controlled = createHostControlService({
    adapter: fakeAdapter({
      start: async (execution) => {
        received = execution;
        return { status: 'started' };
      },
    }),
    resolveCanonicalExecution: async () => ({ found: true, execution: canonical }),
  });

  assert.deepEqual(await controlled.start({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'started', executionId: canonical.executionId });
  assert.deepEqual(received, canonical);
});

test('composes bounded task context only after canonical admission and passes it to start', async () => {
  const calls: string[] = [];
  let received: unknown;
  const controlled = createHostControlService({
    adapter: fakeAdapter({
      start: async (execution) => {
        calls.push('start');
        received = execution;
        return { status: 'started' };
      },
    }),
    resolveCanonicalExecution: async () => {
      calls.push('resolve');
      return { found: true, execution: canonical };
    },
    composeTaskContext: async (execution) => {
      calls.push('compose');
      assert.equal(execution, canonical);
      return taskContext;
    },
  });

  assert.deepEqual(await controlled.start({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'started', executionId: canonical.executionId });
  assert.deepEqual(calls, ['resolve', 'compose', 'start']);
  assert.deepEqual(received, { ...canonical, taskContext });
});

test('preserves v1 start unchanged when task-context composition reports disabled', async () => {
  let received: unknown;
  const controlled = createHostControlService({
    adapter: fakeAdapter({
      start: async (execution) => {
        received = execution;
        return { status: 'started' };
      },
    }),
    resolveCanonicalExecution: async () => ({ found: true, execution: canonical }),
    composeTaskContext: async () => null,
  });

  assert.deepEqual(await controlled.start({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'started', executionId: canonical.executionId });
  assert.equal(received, canonical);
});

test('fails closed before start when enabled task-context composition refuses or throws', async () => {
  for (const composeTaskContext of [
    async () => false as const,
    async () => { throw new Error('database detail'); },
  ]) {
    let starts = 0;
    const controlled = createHostControlService({
      adapter: fakeAdapter({
        start: async () => {
          starts += 1;
          return { status: 'started' };
        },
      }),
      resolveCanonicalExecution: async () => ({ found: true, execution: canonical }),
      composeTaskContext,
    });

    assert.deepEqual(await controlled.start({
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
    }), { status: 'rejected', reason: 'execution_not_admitted' });
    assert.equal(starts, 0);
  }
});

test('fails closed without fabricating legacy task-context identity when composition is enabled', async () => {
  let compositions = 0;
  let starts = 0;
  const { taskContextIdentity: _omitted, ...legacy } = canonical;
  const controlled = createHostControlService({
    adapter: fakeAdapter({
      start: async () => {
        starts += 1;
        return { status: 'started' };
      },
    }),
    resolveCanonicalExecution: async () => ({ found: true, execution: legacy }),
    composeTaskContext: async (execution) => {
      compositions += 1;
      assert.equal(execution, legacy);
      return false;
    },
  });

  assert.deepEqual(await controlled.start({
    projectId: legacy.projectId,
    sessionId: legacy.sessionId,
    executionId: legacy.executionId,
  }), { status: 'rejected', reason: 'execution_not_admitted' });
  assert.equal(compositions, 1);
  assert.equal(starts, 0);
});

test('rejects start when project or session differs before composing task context', async () => {
  let compositions = 0;
  const controlled = createHostControlService({
    adapter: fakeAdapter(),
    resolveCanonicalExecution: async (projectId) => projectId === canonical.projectId
      ? { found: true, execution: canonical }
      : { found: false, reason: 'cross_project' },
    composeTaskContext: async () => {
      compositions += 1;
      return taskContext;
    },
  });
  assert.deepEqual(await controlled.start({
    projectId: 'project-2',
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'rejected', reason: 'project_mismatch' });
  assert.deepEqual(await controlled.start({
    projectId: canonical.projectId,
    sessionId: 'session-2',
    executionId: canonical.executionId,
  }), { status: 'rejected', reason: 'session_mismatch' });
  assert.equal(compositions, 0);
});

test('returns bounded typed stop states and never forwards caller native handles', async () => {
  let stopCalls = 0;
  const controlled = service(fakeAdapter({
    stop: async () => {
      stopCalls += 1;
      return { status: 'already_terminal' };
    },
  }));

  assert.deepEqual(await controlled.stop({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: 'unknown-execution',
  }), { status: 'unknown_execution' });
  assert.deepEqual(await controlled.stop({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'already_terminal', executionId: canonical.executionId });
  assert.equal(stopCalls, 1);
});

test('gates transient input and native resume by advertised capabilities', async () => {
  const unavailable = service(fakeAdapter({
    capabilities: { start: true, stop: true, liveInput: false, nativeResume: false },
  }));
  assert.deepEqual(await unavailable.sendLiveInput({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    input: 'continue',
  }), { status: 'unsupported', reason: 'live_input_unsupported' });
  assert.deepEqual(await unavailable.resume({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
  }), { status: 'unsupported', reason: 'native_resume_unsupported' });
});

test('ingests only bounded typed host events without prohibited raw bodies', async () => {
  const controlled = service(fakeAdapter());
  assert.deepEqual(controlled.ingestEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T00:00:00.000Z',
    data: { completedSteps: 2 },
  }), {
    ok: true,
    event: {
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T00:00:00.000Z',
      data: { completedSteps: 2 },
    },
  });
  assert.deepEqual(controlled.ingestEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T00:00:00.000Z',
    data: { stdout: 'private output' },
  }), { ok: false, reason: 'forbidden_event_payload' });
  assert.deepEqual(controlled.ingestEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T00:00:00.000Z',
    data: { completedSteps: 2, token: 'sk-ant-1234567890abcdef' },
  }), { ok: false, reason: 'forbidden_event_payload' });
});

// --- Strict ISO-8601 timestamps and top-level key enforcement ----------------

test('requires bounded ISO-8601 timestamp for occurredAt (no numeric epoch)', () => {
  const result = validateHostControlEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '1234567890',
    data: { completedSteps: 2 },
  });
  assert.deepEqual(result, { ok: false, reason: 'invalid_event' });
});

test('rejects loose human-readable date strings in occurredAt', () => {
  const result = validateHostControlEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: 'Aug 24, 2026 12:34 UTC',
    data: { completedSteps: 2 },
  });
  assert.deepEqual(result, { ok: false, reason: 'invalid_event' });
});

test('accepts strict ISO-8601 with T separator and Z timezone', () => {
  const result = validateHostControlEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T12:34:56.789Z',
    data: { completedSteps: 2 },
  });
  assert.equal(result.ok, true);
});

test('rejects top-level transcript/stdout keys outside data payload', () => {
  for (const key of ['transcript', 'stdout', 'stderr'] as const) {
    const event = {
      projectId: canonical.projectId,
      sessionId: canonical.sessionId,
      executionId: canonical.executionId,
      type: 'progress',
      occurredAt: '2026-08-24T12:34:56.789Z',
      data: { completedSteps: 2 },
      [key]: 'raw output',
    };
    const result = validateHostControlEvent(event);
    assert.deepEqual(result, { ok: false, reason: 'forbidden_event_payload' });
  }
});

test('rejects unknown top-level keys on host-control event', () => {
  const event = {
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt: '2026-08-24T12:34:56.789Z',
    data: { completedSteps: 2 },
    unknownField: 'value',
  };
  const result = validateHostControlEvent(event);
  assert.deepEqual(result, { ok: false, reason: 'invalid_event' });
});
// --- Strict RFC3339 instant semantics for occurredAt ------------------------

function occurredAtResult(occurredAt: unknown) {
  return validateHostControlEvent({
    projectId: canonical.projectId,
    sessionId: canonical.sessionId,
    executionId: canonical.executionId,
    type: 'progress',
    occurredAt,
    data: { completedSteps: 2 },
  });
}

test('occurredAt requires an explicit instant: date-only and naive times are refused', () => {
  // A timestamptz column and an idempotency digest both need an unambiguous
  // instant. A date-only or offset-less value is a local wall-clock reading
  // whose real instant depends on who reads it, so it can never be canonical.
  for (const value of [
    '2026-08-24',              // date only
    '2026-08-24T12:34:56',     // no timezone designator at all
    '2026-08-24T12:34',        // no seconds, no timezone
    '2026-08-24 12:34:56Z',    // space separator instead of T
  ]) {
    const result = occurredAtResult(value);
    assert.equal(result.ok, false, `${value} must be refused`);
    assert.equal(result.ok ? undefined : result.reason, 'invalid_event');
  }
});

test('occurredAt accepts Z and explicit numeric offsets', () => {
  for (const value of [
    '2026-08-24T12:34:56Z',
    '2026-08-24T12:34:56.789Z',
    '2026-08-24T12:34:56+00:00',
    '2026-08-24T12:34:56-05:00',
    '2026-08-24T12:34:56.5+09:30',
  ]) {
    assert.equal(occurredAtResult(value).ok, true, `${value} must be accepted`);
  }
});

test('occurredAt rejects RFC3339-unknown offset -00:00 that Date.parse silently accepts', () => {
  // RFC3339 gives -00:00 the specific meaning "offset unknown", which is not a
  // usable canonical instant. Date.parse treats it as UTC, so the pattern must
  // reject it explicitly rather than inherit that leniency.
  const result = occurredAtResult('2026-08-24T12:34:56-00:00');
  assert.equal(result.ok, false);
  assert.equal(result.ok ? undefined : result.reason, 'invalid_event');
});

test('occurredAt rejects a calendar date that does not exist instead of rolling it over', () => {
  // Date.parse('2026-02-30T00:00:00Z') silently yields March 2. Accepting that
  // would persist an instant the host never reported and make two different
  // reported timestamps collapse to one identity.
  for (const value of ['2026-02-30T00:00:00Z', '2026-04-31T00:00:00Z', '2026-13-01T00:00:00Z']) {
    const result = occurredAtResult(value);
    assert.equal(result.ok, false, `${value} must be refused, never rolled over`);
    assert.equal(result.ok ? undefined : result.reason, 'invalid_event');
  }
  // A real leap day in a leap year stays valid.
  assert.equal(occurredAtResult('2028-02-29T00:00:00Z').ok, true);
  // ... and the same date in a non-leap year does not.
  assert.equal(occurredAtResult('2026-02-29T00:00:00Z').ok, false);
});

test('occurredAt bounds fractional-second precision instead of truncating silently', () => {
  // Date.parse truncates beyond milliseconds, so '…123456789Z' and '…123Z'
  // become the same instant while remaining DIFFERENT strings. The digest is
  // taken over the string, so accepting both would let one observation carry
  // two identities. Bound the precision at the millisecond the ledger stores.
  assert.equal(occurredAtResult('2026-08-24T12:34:56.123Z').ok, true);
  assert.equal(occurredAtResult('2026-08-24T12:34:56.123456789Z').ok, false);
  assert.equal(occurredAtResult('2026-08-24T12:34:56.Z').ok, false, 'empty fraction is malformed');
});

test('occurredAt rejects out-of-range clock components', () => {
  for (const value of [
    '2026-08-24T24:00:00Z',   // 24:00 is not an instant this seam accepts
    '2026-08-24T12:60:00Z',   // minute overflow
    '2026-08-24T12:34:61Z',   // beyond leap second
    '2026-08-24T12:34:56+24:00', // offset hour out of range
    '2026-08-24T12:34:56+05:60', // offset minute out of range
  ]) {
    const result = occurredAtResult(value);
    assert.equal(result.ok, false, `${value} must be refused`);
  }
});

test('occurredAt still rejects epochs, loose text, and non-strings', () => {
  for (const value of ['1234567890', 'Aug 24, 2026 12:34 UTC', '', 1756000000000, null, undefined]) {
    const result = occurredAtResult(value);
    assert.equal(result.ok, false, `${String(value)} must be refused`);
  }
});
