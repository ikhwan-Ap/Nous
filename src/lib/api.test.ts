import test from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, describeApiFailure, fetchJson, loadWorkspaceIdentity, withProjectSlug, ApiError } from './api';
import { useAuthStore } from '@/stores/authStore';

/** Serve a fixed body per path so a test states only the payload it is about. */
function serve(bodies: Record<string, unknown>, status = 200): typeof globalThis.fetch {
  return async (input) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const body = path in bodies ? bodies[path] : {};
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
}

/** The identity contract callers and the UI depend on: one code, one message, no detail. */
function assertStableIdentityFailure(error: unknown): true {
  assert.ok(error instanceof ApiError, `expected ApiError, got ${Object.prototype.toString.call(error)}`);
  assert.equal(error.name, 'ApiError');
  assert.equal(error.code, 'invalid_project_identity');
  assert.equal(error.status, null);
  assert.equal(error.message, 'invalid_project_identity');
  // A validator's issue list names backend fields and received values; it is not UI text.
  assert.equal('issues' in error, false, 'validator issues must not ride on the error');
  const serialized = `${error.message} ${error.stack ?? ''}`;
  for (const leak of ['ZodError', 'invalid_type', 'unrecognized_keys', 'issues']) {
    assert.equal(serialized.includes(leak), false, `validator detail '${leak}' leaked to the caller`);
  }
  assert.equal(describeApiFailure(error), 'The Nous service did not provide an active project identity.');
  return true;
}

const realFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test('does not send an Authorization header', () => {
  // A session-scoping header is allowed independently of browser credentials.
  assert.equal(new Headers(authHeaders()).has('Authorization'), false);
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

// A JSON body of `null`, `[]`, or `"text"` is valid JSON but not an object.
// Reading a field off it must fail as an identity refusal, not a TypeError.
test('refuses a non-object project payload instead of throwing on property access', async () => {
  for (const payload of ['null', '"warehouse"', '[]', '42', 'true']) {
    globalThis.fetch = serve({ '/api/project': payload });
    await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure, `project payload ${payload}`);
  }
});

test('refuses a non-object session payload instead of throwing on property access', async () => {
  for (const payload of ['null', '"warehouse"', '[]']) {
    globalThis.fetch = serve({
      '/api/project': { activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] },
      '/api/session': payload,
    });
    await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure, `session payload ${payload}`);
  }
});

// `known`/`projects` are read as arrays; a scalar there reached `.filter` directly.
test('refuses a project list that is not an array', async () => {
  for (const known of ['warehouse', 42, {}, { 0: 'warehouse' }]) {
    globalThis.fetch = serve({
      '/api/project': { activeProject: 'warehouse', known },
      '/api/session': { projectSlug: 'warehouse' },
    });
    await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure, `known: ${JSON.stringify(known)}`);
  }
});

// Body that is not JSON at all: already an identity refusal, pinned so it stays one.
test('refuses a malformed JSON body as an identity failure', async () => {
  globalThis.fetch = serve({ '/api/project': '{"activeProject": ' });
  await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure);
});

test('refuses wrong-typed identity fields', async () => {
  for (const activeProject of [42, null, true, {}, ['warehouse'], '', '   ']) {
    globalThis.fetch = serve({
      '/api/project': { activeProject, known: [] },
      '/api/session': { projectSlug: 'warehouse' },
    });
    await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure, `activeProject: ${JSON.stringify(activeProject)}`);
  }

  for (const projectSlug of [42, null, true, {}]) {
    globalThis.fetch = serve({
      '/api/project': { activeProject: 'warehouse', known: [] },
      '/api/session': { projectSlug },
    });
    await assert.rejects(loadWorkspaceIdentity(), assertStableIdentityFailure, `projectSlug: ${JSON.stringify(projectSlug)}`);
  }
});

// Malformed entries were already dropped; an entry whose label is not a string
// must be dropped too rather than reaching the UI as a typed `Project` that lies.
test('drops project entries that do not match the project shape', async () => {
  globalThis.fetch = serve({
    '/api/project': {
      activeProject: 'warehouse',
      known: [
        { slug: 'warehouse', label: 'Warehouse' },
        { slug: 'depot', label: 42 },
        { slug: '', label: 'Empty' },
        { slug: '   ', label: 'Blank' },
        { label: 'No slug' },
        null,
        'depot',
        { slug: 'annex', label: 'Annex', rootExists: true, name: 'Annex Site' },
      ],
    },
    '/api/session': { projectSlug: 'warehouse' },
  });

  const identity = await loadWorkspaceIdentity();

  assert.deepEqual(identity.projects, [
    { slug: 'warehouse', label: 'Warehouse' },
    { slug: 'annex', label: 'Annex', rootExists: true, name: 'Annex Site' },
  ]);
  for (const project of identity.projects) {
    assert.equal(typeof project.slug, 'string');
    assert.equal(typeof project.label, 'string');
  }
});

// The live service returns label/runtime/mode/sessionToken beside the fields the
// client reads. Validation must not turn an additive backend change into an outage.
test('accepts the additional fields the live service already sends', async () => {
  globalThis.fetch = serve({
    '/api/project': {
      activeProject: 'warehouse',
      label: 'Warehouse',
      runtime: 'local',
      mode: 'read-only',
      known: [{ slug: 'warehouse', label: 'Warehouse' }],
      sessionToken: 'host-session',
      projectsRoot: '/srv/projects',
    },
    '/api/session': {
      sessionToken: 'host-session',
      projectSlug: 'warehouse',
      label: 'Warehouse',
      eventSource: 'browser',
      reason: 'session_lookup',
      branch: null,
      touchedFiles: [],
      activeFile: null,
      globalFallback: false,
    },
  });

  const identity = await loadWorkspaceIdentity();

  assert.equal(identity.activeProject, 'warehouse');
  assert.deepEqual(identity.projects, [{ slug: 'warehouse', label: 'Warehouse' }]);
  // Validation returns identity only; no transport or credential field rides along.
  assert.deepEqual(Object.keys(identity).sort(), ['activeProject', 'projects']);
  assert.equal('sessionToken' in identity, false);
});

// The transport keeps its unvalidated form for every caller that has not migrated.
test('undecoded requests still resolve the parsed body unchanged', async () => {
  globalThis.fetch = serve({ '/api/anything': { arbitrary: 'shape', nested: { count: 1 } } });
  assert.deepEqual(await fetchJson('/api/anything'), { arbitrary: 'shape', nested: { count: 1 } });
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
