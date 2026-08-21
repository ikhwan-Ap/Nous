import test from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, describeApiFailure, loadWorkspaceIdentity, withProjectSlug, ApiError } from './api';
import { useAuthStore } from '@/stores/authStore';

const realFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test('does not send an empty bearer header', () => {
  assert.deepEqual(authHeaders(), {});
});

test('describes unauthorized access as backend setup, not a login prompt', () => {
  assert.equal(describeApiFailure(new Error('unauthorized')), 'The local Nous service requires backend setup or is unavailable. No browser token entry is supported.');
});

test('maps arbitrary backend failures to a bounded stable message', () => {
  assert.equal(describeApiFailure(new Error('secret database password and stack trace')), 'The local Nous service is unavailable.');
  assert.equal(describeApiFailure(new ApiError(404, 'not_found', 'private backend detail')), 'The requested Nous resource was not found.');
});

test('loads backend project identity and session before project-bound work', async () => {
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(String(input).startsWith('/') ? `http://localhost${input}` : input, init);
    requests.push(request);
    const path = new URL(request.url).pathname;
    const body = path === '/api/project'
      ? { activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] }
      : { projectSlug: 'warehouse', sessionToken: 'host-session' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const identity = await loadWorkspaceIdentity();

  assert.equal(identity.activeProject, 'warehouse');
  assert.deepEqual(identity.projects, [{ slug: 'warehouse', label: 'Warehouse' }]);
  assert.equal('sessionId' in identity, false);
  assert.equal('credential' in identity, false);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((request) => new URL(request.url).pathname), ['/api/project', '/api/session']);
  assert.equal(requests.every((request) => !request.headers.has('Authorization')), true);
});

test('rejects a session bound to a different backend project', async () => {
  globalThis.fetch = async (input, init) => {
    const request = new Request(String(input).startsWith('/') ? `http://localhost${input}` : input, init);
    const path = new URL(request.url).pathname;
    const body = path === '/api/project'
      ? { activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] }
      : { projectSlug: 'other', sessionToken: 'host-session' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  await assert.rejects(loadWorkspaceIdentity(), (error: unknown) =>
    error instanceof ApiError && error.code === 'invalid_project_identity',
  );
});

test('rejects a project response without an active backend identity', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ known: [] }), { status: 200 });
  await assert.rejects(loadWorkspaceIdentity(), (error: unknown) =>
    error instanceof ApiError && error.code === 'invalid_project_identity',
  );
});

test('does not persist browser tokens or session credentials', () => {
  assert.equal(authHeaders({ 'X-Test': 'yes' })['Authorization'], undefined);
  assert.equal(authHeaders({ 'X-Test': 'yes' })['X-Test'], 'yes');
});

test('project-bound URL construction fails closed before backend identity exists', () => {
  useAuthStore.getState().reset();
  assert.throws(() => withProjectSlug('/api/audit/events'), (error: unknown) =>
    error instanceof ApiError && error.code === 'invalid_project_identity',
  );
});

// Session identity remains in memory only; host-owned transport decides how it is used.
test('workspace identity is not written to browser storage', () => {
  assert.equal('persist' in useAuthStore, false);
});

// Restore state for later tests.
test.after(() => useAuthStore.getState().reset());
