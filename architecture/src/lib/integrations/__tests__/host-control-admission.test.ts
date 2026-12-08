import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAdmittedStartExecution, type StartAdmissionOptions } from '../host-control-admission.js';
import { createHostControlService, type HostControlAdapter } from '../host-control-adapter.js';
import { compileTaskContext } from '../../context/task-context-compiler.js';

const identity = { projectId: 'project-1', sessionId: 'session-1', executionId: 'execution-1' };
const canonical = { ...identity, taskId: 'task-1', state: 'admitted' as const };
const resolves: StartAdmissionOptions = {
  resolveCanonicalExecution: async () => ({ found: true, execution: canonical }),
};
const fault = (reason: string) => ({ ok: false, reason });

// The resolver and composer are injected I/O boundaries. These checks assert
// real admission ordering/results, never a fabricated native delivery.
test('prepares a canonical execution without claiming delivery or launch', async () => {
  assert.deepEqual(await resolveAdmittedStartExecution(identity, resolves), { ok: true, execution: canonical });
});

test('invalid identity refuses before canonical lookup', async () => {
  let lookups = 0;
  const options: StartAdmissionOptions = {
    resolveCanonicalExecution: async () => { lookups++; return { found: true, execution: canonical }; },
  };
  for (const invalid of [null, {}, { ...identity, executionId: 'not an id' }, { ...identity, projectId: '' }]) {
    assert.deepEqual(await resolveAdmittedStartExecution(invalid as typeof identity, options), fault('invalid_identity'));
  }
  assert.equal(lookups, 0);
});

test('distinguishes absent execution and authority outage with no private error text', async () => {
  assert.deepEqual(await resolveAdmittedStartExecution(identity, {
    resolveCanonicalExecution: async () => ({ found: false, reason: 'unknown_execution' }),
  }), fault('unknown_execution'));
  const result = await resolveAdmittedStartExecution(identity, {
    resolveCanonicalExecution: async () => { throw new Error('private database connection detail'); },
  });
  assert.deepEqual(result, fault('authority_unavailable'));
});

test('rejects each foreign canonical identity before composition', async () => {
  let compositions = 0;
  for (const [execution, reason] of [
    [{ ...canonical, projectId: 'project-2' }, 'project_mismatch'],
    [{ ...canonical, executionId: 'execution-2' }, 'project_mismatch'],
    [{ ...canonical, sessionId: 'session-2' }, 'session_mismatch'],
  ] as const) {
    assert.deepEqual(await resolveAdmittedStartExecution(identity, {
      resolveCanonicalExecution: async () => ({ found: true, execution }),
      composeTaskContext: async () => { compositions++; return null; },
    }), fault(reason));
  }
  assert.deepEqual(await resolveAdmittedStartExecution(identity, {
    resolveCanonicalExecution: async () => ({ found: false, reason: 'cross_project' }),
  }), fault('project_mismatch'));
  assert.equal(compositions, 0);
});

test('malformed canonical data never reaches context composition', async () => {
  let compositions = 0;
  for (const execution of [null, {}, { ...canonical, taskId: '' }, { ...canonical, state: 'pending' }]) {
    assert.deepEqual(await resolveAdmittedStartExecution(identity, {
      resolveCanonicalExecution: async () => ({ found: true, execution: execution as typeof canonical }),
      composeTaskContext: async () => { compositions++; return null; },
    }), fault('unknown_execution'));
  }
  assert.equal(compositions, 0);
});

test('disabled composition preserves identity-only preparation', async () => {
  assert.deepEqual(await resolveAdmittedStartExecution(identity, {
    ...resolves, composeTaskContext: async () => null,
  }), { ok: true, execution: canonical });
});

test('context refusal and unavailable composition stay distinct internally', async () => {
  assert.deepEqual(await resolveAdmittedStartExecution(identity, {
    ...resolves, composeTaskContext: async () => false,
  }), fault('context_incomplete'));
  assert.deepEqual(await resolveAdmittedStartExecution(identity, {
    ...resolves, composeTaskContext: async () => { throw new Error('private composition detail'); },
  }), fault('context_unavailable'));
});

test('composes after resolution and preserves the compiled projection', async () => {
  const compiled = compileTaskContext({
    projectId: identity.projectId, taskId: canonical.taskId, capsuleId: 'capsule-1',
    capsuleGeneration: 1, dependencyDigest: 'a'.repeat(64), sourceStateDigest: `sha256:${'b'.repeat(64)}`,
    records: [
      ['task-1', 'active_task', '1'], ['task-1.acceptance', 'acceptance_criterion', '2'],
      ['task-1.scope', 'scope_bound', '3'], ['task-1.stop', 'stop_condition', '4'],
    ].map(([recordId, reason, seed]) => ({
      projectId: identity.projectId, recordId, version: 1, digest: seed.repeat(64),
      priority: 'P0' as const, authorityClass: 'lifecycle_state' as const,
      inclusionReasons: [reason] as ['active_task' | 'acceptance_criterion' | 'scope_bound' | 'stop_condition'],
      state: 'current' as const,
    })),
  });
  assert.equal(compiled.ok, true);
  if (!compiled.ok) throw new Error('fixture must compile');
  const projection = { contractVersion: 'context_mandatory_task_projection/v1' as const, watermark: '42', compiled: compiled.value };
  const calls: string[] = [];
  const result = await resolveAdmittedStartExecution(identity, {
    resolveCanonicalExecution: async () => { calls.push('resolve'); return { found: true, execution: canonical }; },
    composeTaskContext: async (execution) => {
      calls.push('compose');
      assert.equal(execution, canonical);
      return projection;
    },
  });
  assert.deepEqual(calls, ['resolve', 'compose']);
  assert.deepEqual(result, { ok: true, execution: { ...canonical, taskContext: projection } });
});

test('legacy start still collapses internal refusal reasons without changing capabilities', async () => {
  let starts = 0;
  const adapter: HostControlAdapter = {
    capabilities: { start: true, stop: false, liveInput: false, nativeResume: false },
    start: async () => { starts++; return { status: 'started' }; },
    stop: async () => ({ status: 'rejected' }),
    resume: async () => ({ status: 'rejected' }),
    sendLiveInput: async () => ({ status: 'rejected' }),
  };
  for (const [options, reason] of [
    [{ resolveCanonicalExecution: async () => { throw new Error('private resolver detail'); } }, 'unknown_execution'],
    [{ ...resolves, composeTaskContext: async () => false as const }, 'execution_not_admitted'],
    [{ ...resolves, composeTaskContext: async () => { throw new Error('private context detail'); } }, 'execution_not_admitted'],
  ] as const) {
    assert.deepEqual(await createHostControlService({ adapter, ...options }).start(identity), { status: 'rejected', reason });
  }
  assert.equal(starts, 0);
  const unbound = createHostControlService(resolves);
  assert.deepEqual(await unbound.start(identity), { status: 'unavailable', reason: 'host_unavailable' });
  assert.deepEqual(unbound.capabilities(), {
    connected: false, controls: { start: false, stop: false, liveInput: false, nativeResume: false }, reason: 'host_unavailable',
  });
});
