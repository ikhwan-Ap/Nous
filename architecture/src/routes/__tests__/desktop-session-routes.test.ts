import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { routeDesktopSessionStart } from '../desktop-session-routes.js';
import { validateOrchestrationPlan } from '../../lib/lifecycle/contracts.js';
import { validateHostDispatchReceipt } from '../../lib/orchestration/host-dispatch-receipt.js';

const routePath = '/api/host-control/session/start';
const projectId = 'e151e03f-79f3-4e68-babd-ce29c3bd1cdd';
const sessionId = 'cli-desktop-session';
const now = 1_788_828_800_000;

function receipt(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: '2',
    planId: 'nous.desktop.session.11111111111111111111111111111111',
    planVersion: '1',
    runId: 'desktop.run.11111111111111111111111111111111',
    tasks: [{
      taskId: 'desktop.task.11111111111111111111111111111111',
      hostAgentId: 'desktop.agent.11111111111111111111111111111111',
      executionId: 'desktop.exec.11111111111111111111111111111111',
      capsuleId: 'desktop.capsule.11111111111111111111111111111111',
      capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1,
      dependencyDigest: 'b'.repeat(64),
    }],
    ...over,
  };
}

function context(over: Record<string, unknown> = {}) {
  return {
    activeProjectId: projectId,
    activeSessionId: sessionId,
    maxBodyBytes: 16_384,
    register: async () => ({
      ok: true as const,
      status: 'registered' as const,
      runId: 'registered-run',
      generation: 1,
      leaseEpoch: 1,
      leaseExpiresAt: new Date(now + 60_000).toISOString(),
    }),
    ...over,
  };
}

async function call(body: unknown = { receipt: receipt() }, ctx = context(), method = 'POST', url = routePath) {
  const raw = Buffer.from(JSON.stringify(body));
  const req = Readable.from([raw]);
  Object.assign(req, {
    method,
    url,
    headers: {
      'content-type': 'application/json',
      'content-length': String(raw.byteLength),
    },
  });
  let status = 0;
  let text = '';
  let responseHeaders: Record<string, string> = {};
  const res = {
    writeHead(code: number, headers: Record<string, string>) {
      status = code;
      responseHeaders = headers;
      return res;
    },
    end(value: string) { text = value; },
  };
  const handled = await routeDesktopSessionStart(req as never, res as never, ctx as never);
  if (handled) {
    if (text) assert.equal(responseHeaders['Content-Length'], String(Buffer.byteLength(text)));
    assert.equal(responseHeaders['Cache-Control'], 'no-store');
  }
  return { handled, status, body: text ? JSON.parse(text) : null };
}

test('host receipt registers through the existing validated authority', async () => {
  const registrations: unknown[] = [];
  const hostReceipt = receipt();
  const result = await call({ receipt: hostReceipt }, context({
    register: async (input: any, options: any) => {
      registrations.push({ input, options });
      assert.equal(validateOrchestrationPlan(input.plan).ok, true);
      assert.equal(validateHostDispatchReceipt(input.receipt, input.plan, input.runId).ok, true);
      return {
        ok: true as const,
        status: 'registered' as const,
        runId: input.runId,
        generation: 1,
        leaseEpoch: 1,
        leaseExpiresAt: new Date(now + 60_000).toISOString(),
      };
    },
    databaseUrl: 'postgresql://not-opened-by-injected-registrar',
  }));

  assert.deepEqual(result, {
    handled: true,
    status: 200,
    body: {
      status: 'started',
      executionId: hostReceipt.tasks[0].executionId,
      taskId: hostReceipt.tasks[0].taskId,
    },
  });
  assert.equal(registrations.length, 1);
  const registered = registrations[0] as any;
  assert.equal(registered.input.projectId, projectId,
    'project scope is server-owned, not a receipt field');
  assert.equal(registered.input.runId, hostReceipt.runId);
  assert.equal(registered.input.plan.planId, hostReceipt.planId,
    'the route admits only the interactive plan namespace the host reported');
  assert.equal(registered.input.plan.tasks[0].taskId, hostReceipt.tasks[0].taskId);
  assert.deepEqual(registered.input.receipt, hostReceipt,
    'opaque host attestations are validated and persisted, never recomputed by Nous');
  assert.deepEqual(registered.options, { databaseUrl: 'postgresql://not-opened-by-injected-registrar' });
});

test('only one host-receipt field is accepted', async () => {
  let registered = 0;
  const ctx = context({ register: async () => { registered++; throw new Error('must not register'); } });
  for (const body of [
    null,
    [],
    'start',
    {},
    { receipt: receipt(), executionId: 'chosen' },
    { receipt: receipt(), projectId: 'foreign' },
    { receipt: receipt(), taskId: 'chosen' },
    { receipt: receipt(), planId: 'chosen' },
    { receipt: receipt(), cwd: '/' },
  ]) {
    const result = await call(body, ctx);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.deepEqual(result.body, { status: 'refused', reason: 'invalid_request' });
  }
  assert.equal((await call({ receipt: receipt() }, ctx, 'GET')).status, 405);
  assert.equal((await call({ receipt: receipt() }, ctx, 'POST', `${routePath}?projectId=foreign`)).handled, false,
    'the native mutation is one exact path, never a family of query-selected routes');
  assert.equal(registered, 0);
});

test('malformed or widened host receipts refuse before registration', async () => {
  const invalid = [
    { ...receipt(), planId: 'another.plan' },
    { ...receipt(), planVersion: '2' },
    { ...receipt(), tasks: [] },
    { ...receipt(), tasks: [receipt().tasks[0], { ...receipt().tasks[0], taskId: 'second' }] },
    { ...receipt(), runId: 'has spaces' },
    { ...receipt(), tasks: [{ ...receipt().tasks[0], executionId: receipt().tasks[0].taskId }] },
    { ...receipt(), tasks: [{ ...receipt().tasks[0], capsuleDigest: 'not-a-digest' }] },
  ];
  for (const candidate of invalid) {
    let registered = false;
    const result = await call({ receipt: candidate }, context({
      register: async () => { registered = true; throw new Error('must not register'); },
    }));
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { status: 'refused', reason: 'invalid_request' });
    assert.equal(registered, false);
  }
});

test('missing server-owned project or session scope refuses before registration', async () => {
  for (const over of [
    { activeProjectId: '' },
    { activeSessionId: '' },
    { activeProjectId: 'has spaces' },
    { activeSessionId: 'bad\r\nheader' },
  ]) {
    let registered = false;
    const result = await call({ receipt: receipt() }, context({
      ...over,
      register: async () => { registered = true; throw new Error('must not register'); },
    }));
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { status: 'refused', reason: 'authority_unavailable' });
    assert.equal(registered, false);
  }
});

test('registration refusal and failure expose no private detail or identity', async () => {
  for (const register of [
    async () => ({ ok: false as const, error: 'submission_registration_failed' }),
    async () => { throw new Error('private database connection and stack'); },
  ]) {
    const result = await call({ receipt: receipt() }, context({ register }));
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { status: 'refused', reason: 'authority_unavailable' });
    assert.doesNotMatch(JSON.stringify(result.body), /private|database|stack|executionId/);
  }
});

test('unrelated paths are not claimed', async () => {
  const raw = Buffer.from('{}');
  const req = Readable.from([raw]);
  Object.assign(req, { method: 'POST', url: '/api/host-control/session/bootstrap', headers: {
    'content-type': 'application/json', 'content-length': '2',
  } });
  const handled = await routeDesktopSessionStart(req as never, {} as never, context() as never);
  assert.equal(handled, false);
});
