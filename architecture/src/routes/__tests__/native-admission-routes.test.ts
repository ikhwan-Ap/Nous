import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { routeNativeAdmission, type NativeAdmissionContext } from '../native-admission-routes.js';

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

test('resume refuses when no verified native-session mapping exists', async () => {
  const reply = await call(body, context(), 'resume');
  assert.equal(reply.body.reason, 'resume_unavailable');
  assert.equal(reply.body.status, 'refused');
});
