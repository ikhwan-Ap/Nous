import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createHostControlService,
  type HostControlAdapter,
} from '../host-control-adapter.js';

const canonical = {
  projectId: 'project-1',
  sessionId: 'session-1',
  executionId: 'execution-1',
  taskId: 'task-1',
  state: 'admitted' as const,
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

test('rejects start when project or session differs from canonical execution', async () => {
  const controlled = service(fakeAdapter());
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
