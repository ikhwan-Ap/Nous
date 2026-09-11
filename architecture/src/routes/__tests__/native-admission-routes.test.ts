import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { routeNativeAdmission, routeNativeStartContext, type NativeAdmissionContext } from '../native-admission-routes.js';
import { buildClaudeStartIntent } from '../../lib/integrations/claude-host-control-adapter.js';
import { compileTaskContext } from '../../lib/context/task-context-compiler.js';

const identity = { projectId: 'p1', sessionId: 's1', executionId: 'e1' };
const canonical = { ...identity, taskId: 't1', state: 'admitted' as const };
function context(over: Partial<NativeAdmissionContext> = {}): NativeAdmissionContext {
  return {
    activeProjectId: 'p1', activeSessionId: 's1', maxBodyBytes: 4096,
    resolveCanonicalExecution: async () => ({ found: true, execution: canonical }),
    composeTaskContext: async () => null,
    ...over,
  };
}
async function call(body: unknown, ctx = context(), operation = 'start') {
  const raw = JSON.stringify(body);
  const req = Readable.from([Buffer.from(raw)]);
  Object.assign(req, { method: 'POST', url: `/api/host-control/admission/${operation}`, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } });
  let status = 0;
  let headers: Record<string, string> = {};
  let text = '';
  const res = { writeHead(code: number, h: Record<string, string>) { status = code; headers = h; }, end(value: string) { text = value; } };
  assert.equal(await routeNativeAdmission(req as never, res as never, ctx), true);
  assert.equal(Number(headers['Content-Length']), Buffer.byteLength(text));
  assert.equal(headers['Cache-Control'], 'no-store');
  return { status, body: JSON.parse(text) };
}
const body = { contractVersion: 'nous_local_host/v1', ...identity };

test('native admission uses resolver and start-intent validation, not an outbound control adapter', async () => {
  let lookups = 0;
  const reply = await call(body, context({ resolveCanonicalExecution: async (p, e) => {
    assert.equal(p, 'p1'); assert.equal(e, 'e1'); lookups++;
    return { found: true, execution: canonical };
  } }));
  assert.equal(lookups, 1);
  assert.deepEqual(reply, { status: 200, body: { contractVersion: 'nous_local_host/v1', status: 'admitted' } });
});

test('unbound and foreign scope refuse before canonical lookup', async () => {
  const ctx = context({ resolveCanonicalExecution: async () => { throw new Error('must not query'); } });
  for (const invalid of [{ ...body, projectId: 'foreign' }, { ...body, sessionId: 'foreign' }]) {
    assert.equal((await call(invalid, ctx)).body.reason, 'identity_mismatch');
  }
  assert.equal((await call(body, { ...ctx, activeSessionId: '' })).body.reason, 'not_admitted');
});

test('version, unknown fields and invalid identifiers never reach authority', async () => {
  const ctx = context({ resolveCanonicalExecution: async () => { throw new Error('must not query'); } });
  for (const invalid of [null, [], { ...body, contractVersion: 'wrong' }, { ...body, command: 'injected' }, { ...body, executionId: '\r\n' }]) {
    assert.equal((await call(invalid, ctx)).body.status, 'refused');
  }
});

test('unknown work, authority outage and non-admitted states keep closed refusals', async () => {
  assert.equal((await call(body, context({ resolveCanonicalExecution: async () => ({ found: false, reason: 'unknown_execution' }) }))).body.reason, 'unknown_execution');
  assert.equal((await call(body, context({ resolveCanonicalExecution: async () => { throw new Error('private detail'); } }))).body.reason, 'authority_unavailable');
  for (const state of ['terminal', 'running'] as const) {
    assert.equal((await call(body, context({ resolveCanonicalExecution: async () => ({ found: true, execution: { ...canonical, state } }) }))).body.reason, 'not_admitted');
  }
});

test('missing, refused or corrupt mandatory context cannot admit a launch', async () => {
  assert.equal((await call(body, context({ composeTaskContext: undefined }))).body.reason, 'context_incomplete');
  assert.equal((await call(body, context({ composeTaskContext: async () => false }))).body.reason, 'context_incomplete');
  assert.equal((await call(body, context({ composeTaskContext: async () => { throw new Error('private'); } }))).body.reason, 'authority_unavailable');
  assert.equal((await call(body, context({ composeTaskContext: async () => ({ contractVersion: 'broken' } as never) }))).body.reason, 'context_incomplete');
});

test('a start with mandatory context is admitted once its delivery path exists', async () => {
  // The context is NOT carried on this answer. The CLI collects it itself, in
  // its SessionStart hook, over the authenticated pickup below — and it only
  // discovers that hook when it starts inside the project. So the directory is
  // what makes delivery reachable, and admitting a V2 start without one would
  // launch a session whose mandatory floor silently never arrives.
  const execution = admittedWithContext();
  const resolveCanonicalExecution = async () => ({ found: true as const, execution });
  const withRoot = await call(body, context({ resolveCanonicalExecution, activeProjectRoot: 'D:\\projects\\p1' }));
  assert.equal(withRoot.body.status, 'admitted');
  assert.equal(withRoot.body.projectRoot, 'D:\\projects\\p1');
  // Compiled context never rides on the admission answer itself.
  assert.doesNotMatch(JSON.stringify(withRoot.body), /taskContext|hostCapsuleDigest|schemaVersion/);

  for (const root of [undefined, null, '']) {
    const reply = await call(body, context({ resolveCanonicalExecution, activeProjectRoot: root }));
    assert.equal(reply.body.reason, 'context_incomplete',
      `without a project directory the hook is never found, so ${JSON.stringify(root)} cannot admit`);
  }
});

test('resume refuses when no verified native-session mapping exists', async () => {
  const reply = await call(body, context(), 'resume');
  assert.equal(reply.body.reason, 'resume_unavailable');
  assert.equal(reply.body.status, 'refused');
});

/* -------------------------------------------------------------------------- */
/* Start-context pickup                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The pickup exists so a CLI this host spawned can collect the SAME mandatory
 * context the start route validated. It is a read: it resolves the execution
 * through the same authority, rebuilds the intent with the same production
 * builder, and hands back only what that builder already approved. A caller
 * that could get bytes here which the start route would refuse would have
 * found a way around the mandatory floor.
 */
async function pickup(query: string, ctx = context()) {
  const req = { method: 'GET', url: `/api/host-control/start-context${query}`, headers: {} };
  let status = 0;
  let headers: Record<string, string> = {};
  let text = '';
  const res = { writeHead(code: number, h: Record<string, string>) { status = code; headers = h; }, end(value: string) { text = value; } };
  assert.equal(await routeNativeStartContext(req as never, res as never, ctx), true);
  assert.equal(Number(headers['Content-Length']), Buffer.byteLength(text));
  assert.equal(headers['Cache-Control'], 'no-store');
  return { status, body: JSON.parse(text) };
}

test('the pickup is a GET read that never admits and never mutates', async () => {
  // A POST to this path is not a pickup. If this route answered writes it
  // would be a second, unreviewed way to reach admission.
  const req = { method: 'POST', url: '/api/host-control/start-context?executionId=e1', headers: {} };
  const res = { writeHead() {}, end() {} };
  assert.equal(await routeNativeStartContext(req as never, res as never, context()), false);
  // A different path is not this route's business at all.
  const other = { method: 'GET', url: '/api/host-control/admission-status?executionId=e1', headers: {} };
  assert.equal(await routeNativeStartContext(other as never, res as never, context()), false);
});

test('the pickup hands back only what the start route would itself accept', async () => {
  // No mandatory context composed: the start route refuses this execution, so
  // the pickup must refuse it too rather than deliver a thinner V1 intent.
  assert.equal((await pickup('?executionId=e1')).body.reason, 'context_incomplete');
  assert.equal((await pickup('?executionId=e1', context({ composeTaskContext: undefined }))).body.reason, 'context_incomplete');
  assert.equal((await pickup('?executionId=e1', context({
    composeTaskContext: async () => { throw new Error('private'); },
  }))).body.reason, 'authority_unavailable');
});

/**
 * The positive case. Without it every assertion above is satisfied by a route
 * that refuses unconditionally, which would deliver nothing while looking
 * correct.
 */
const identityFor = {
  capsuleId: 'capsule-t1', capsuleDigest: 'a'.repeat(64),
  capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64),
};
function admittedWithContext() {
  const compiled = compileTaskContext({
    projectId: identity.projectId, taskId: canonical.taskId,
    capsuleId: identityFor.capsuleId, capsuleGeneration: identityFor.capsuleGeneration,
    dependencyDigest: identityFor.dependencyDigest, sourceStateDigest: `sha256:${'c'.repeat(64)}`,
    records: [
      ['t1', 'active_task', '1'], ['t1.acceptance', 'acceptance_criterion', '2'],
      ['t1.scope', 'scope_bound', '3'], ['t1.stop', 'stop_condition', '4'],
    ].map(([recordId, reason, seed]) => ({
      projectId: identity.projectId, recordId, version: 1, digest: (seed as string).repeat(64),
      priority: 'P0' as const, authorityClass: 'lifecycle_state' as const,
      inclusionReasons: [reason] as ['active_task' | 'acceptance_criterion' | 'scope_bound' | 'stop_condition'],
      state: 'current' as const,
    })),
  });
  assert.ok(compiled.ok, 'the fixture context must compile');
  return {
    ...canonical, taskContextIdentity: identityFor,
    taskContext: { contractVersion: 'context_mandatory_task_projection/v1' as const, watermark: '42', compiled: compiled.value },
  };
}

test('an admitted execution with mandatory context yields exactly the production intent', async () => {
  const execution = admittedWithContext();
  const ctx = context({ resolveCanonicalExecution: async () => ({ found: true, execution }) });
  const reply = await pickup('?executionId=e1', ctx);
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, 'admitted');
  // Byte-identical to what the production builder validated. A route that
  // assembled its own payload could drift from what start already approved.
  assert.deepEqual(reply.body.intent, JSON.parse(JSON.stringify(buildClaudeStartIntent(execution))));
  assert.equal(reply.body.intent.schemaVersion, '2');
  assert.equal(reply.body.intent.executionId, identity.executionId);
  // The seam carries identity and compiled context — never host configuration.
  assert.deepEqual(Object.keys(reply.body.intent).sort(), [
    'executionId', 'hostCapsuleDigest', 'projectId', 'schemaVersion', 'sessionId', 'taskContext', 'taskId',
  ]);
  assert.doesNotMatch(JSON.stringify(reply.body), /prompt|transcript|model|executable|cwd|worktree|apiKey|credential|Bearer/i);
});

test('a delivered pickup is reported exactly once, naming only the execution', async () => {
  // The host had no honest readiness signal: every `set_state(…, Ready)` lived
  // in a test, so `startup_timeout` was the only reachable startup outcome and
  // a genuinely healthy CLI looked identical to a hung one after 30 seconds.
  //
  // The collection itself is the evidence. Only a CLI this host spawned reaches
  // this route — it carries NOUS_START_EXECUTION_ID and finds the credential in
  // the handoff file — so a successful delivery proves that process launched,
  // ran its SessionStart hook, and took its mandatory floor. A refusal proves
  // nothing of the kind and must report nothing.
  const delivered: string[] = [];
  const ctx = context({
    resolveCanonicalExecution: async () => ({ found: true, execution: admittedWithContext() }),
    onStartContextDelivered: (executionId: string) => { delivered.push(executionId); },
  } as Partial<NativeAdmissionContext>);
  assert.equal((await pickup('?executionId=e1', ctx)).body.status, 'admitted');
  assert.deepEqual(delivered, ['e1']);

  // A refusal is not a delivery.
  const refusing = context({
    composeTaskContext: undefined,
    onStartContextDelivered: (executionId: string) => { delivered.push(executionId); },
  } as Partial<NativeAdmissionContext>);
  assert.equal((await pickup('?executionId=e1', refusing)).body.status, 'refused');
  assert.deepEqual(delivered, ['e1'], 'a refused pickup reports no delivery');

  // A sink that throws must not turn a successful delivery into a refusal: the
  // CLI already has its context by then, and answering "refused" would strand a
  // process that is genuinely running.
  const throwing = context({
    resolveCanonicalExecution: async () => ({ found: true, execution: admittedWithContext() }),
    onStartContextDelivered: () => { throw new Error('sink failure'); },
  } as Partial<NativeAdmissionContext>);
  assert.equal((await pickup('?executionId=e1', throwing)).body.status, 'admitted');
});

test('the pickup refuses unbound scope, foreign work and malformed identity', async () => {
  const ctx = context({ resolveCanonicalExecution: async () => { throw new Error('must not query'); } });
  for (const query of ['', '?executionId=', '?executionId=%0D%0A', '?executionId=' + 'e'.repeat(161),
    '?executionId=e1&executionId=e2']) {
    assert.equal((await pickup(query, ctx)).body.status, 'refused', query);
  }
  assert.equal((await pickup('?executionId=e1', { ...ctx, activeSessionId: '' })).body.reason, 'not_admitted');
  assert.equal((await pickup('?executionId=e1', { ...ctx, activeProjectId: '' })).body.reason, 'not_admitted');
  assert.equal((await pickup('?executionId=e1', context({
    resolveCanonicalExecution: async () => ({ found: false, reason: 'unknown_execution' }),
  }))).body.reason, 'unknown_execution');
  for (const state of ['terminal', 'running'] as const) {
    assert.equal((await pickup('?executionId=e1', context({
      resolveCanonicalExecution: async () => ({ found: true, execution: { ...canonical, state } }),
    }))).body.reason, 'not_admitted');
  }
});
