import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';

const routePath = '/api/host-control/session/bootstrap';
const projectId = 'e151e03f-79f3-4e68-babd-ce29c3bd1cdd';
const session = { sessionToken: 'cli-desktop-session', activeProject: 'nous', projectId };

async function route() {
  const module = await import('../native-session-routes.js').catch(() => null);
  assert.ok(module?.routeNativeSession, 'native session bootstrap route must exist');
  return module.routeNativeSession;
}
function context(over: Record<string, unknown> = {}) {
  return {
    configuredProject: 'nous', sessionToken: '', maxBodyBytes: 4096,
    lookupSession: async () => session,
    registeredProjectId: async () => projectId,
    initSession: async (slug: string) => { assert.equal(slug, 'nous'); return session; },
    ...over,
  };
}
async function call(body: unknown = {}, ctx = context(), method = 'POST', url = routePath) {
  const raw = Buffer.from(JSON.stringify(body));
  const req = Readable.from([raw]);
  Object.assign(req, { method, url, headers: { 'content-type': 'application/json', 'content-length': String(raw.byteLength) } });
  let status = 0;
  let text = '';
  const res = {
    writeHead(code: number, headers: Record<string, string>) {
      status = code; assert.equal(headers['Cache-Control'], 'no-store');
    },
    end(value: string) { text = value; },
  };
  const handled = await (await route())(req as never, res as never, ctx as never);
  return { handled, status, body: text ? JSON.parse(text) : null };
}

test('fresh native bootstrap returns a re-resolved durable server session', async () => {
  assert.deepEqual(await call(), {
    handled: true, status: 200,
    body: { projectSlug: 'nous', sessionToken: session.sessionToken },
  });
});

test('existing durable scope is retained, not switched to the configured project', async () => {
  const existing = { ...session, activeProject: 'warehouse' };
  const result = await call({}, context({
    sessionToken: existing.sessionToken,
    lookupSession: async () => existing,
    registeredProjectId: async (slug: string) => { assert.equal(slug, 'warehouse'); return projectId; },
    initSession: async () => { throw new Error('must not mint'); },
  }));
  assert.equal(result.status, 200);
  assert.equal(result.body.projectSlug, 'warehouse');
});

test('caller project fields, methods and query variants cannot initialize a session', async () => {
  const ctx = context({ initSession: async () => { throw new Error('must not mint'); } });
  for (const body of [null, [], 'nous', { projectSlug: 'foreign' }, { sessionToken: 'chosen' }, { cwd: '/' }]) {
    assert.equal((await call(body, ctx)).status, 400);
  }
  assert.equal((await call({}, ctx, 'GET')).status, 405);
  assert.equal((await call({}, ctx, 'POST', `${routePath}?projectSlug=foreign`)).handled, false);
});

test('stale supplied sessions never silently become a new project binding', async () => {
  const result = await call({}, context({ sessionToken: 'stale', lookupSession: async () => null }));
  assert.equal(result.status, 409);
  assert.equal(result.body.reason, 'not_admitted');
});

test('unregistered projects, detached sessions and database failure refuse safely', async () => {
  for (const over of [
    { registeredProjectId: async () => null },
    { initSession: async () => ({ ...session, projectId: null }) },
    { lookupSession: async () => null },
    { lookupSession: async () => ({ ...session, activeProject: 'foreign' }) },
    { lookupSession: async () => ({ ...session, sessionToken: 'wrong' }) },
    { lookupSession: async () => ({ ...session, projectId: 'foreign' }) },
    { initSession: async () => { throw new Error('private connection details'); } },
  ]) {
    const result = await call({}, context(over));
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { reason: 'authority_unavailable' });
  }
});
