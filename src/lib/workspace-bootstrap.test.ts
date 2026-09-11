import test from 'node:test';
import assert from 'node:assert/strict';
import { useAuthStore } from '@/stores/authStore';
import { commitWorkspaceIdentity, loadWorkspaceIdentity } from './api';
import { bootstrapWorkspace } from './workspace-bootstrap';

test('discards the host session token instead of returning or committing credential state', async () => {
  const realFetch = globalThis.fetch;
  useAuthStore.getState().reset();
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/project') {
      return new Response(JSON.stringify({ activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ projectSlug: 'warehouse', sessionToken: 'host-session' }), { status: 200 });
  };

  try {
    const identity = await loadWorkspaceIdentity();
    commitWorkspaceIdentity(identity);
    const state = useAuthStore.getState();
    assert.equal('credential' in identity, false);
    assert.equal('sessionId' in identity, false);
    assert.equal('credential' in state, false);
    assert.equal('sessionId' in state, false);
  } finally {
    globalThis.fetch = realFetch;
    useAuthStore.getState().reset();
  }
});

test('desktop bootstraps native scope before reads and never falls back to browser credentials', async () => {
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const priorTauri = Object.getOwnPropertyDescriptor(globalThis, 'isTauri');
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  const token = 'cli-server-session';
  useAuthStore.getState().reset();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, string>) => {
      calls.push(command === 'host_api_read' ? args.path : command);
      if (command === 'host_session_bootstrap') {
        assert.equal(args.session, '');
        return { status: 200, body: JSON.stringify({ projectSlug: 'warehouse', sessionToken: token }) };
      }
      assert.equal(args.session, token);
      return { status: 200, body: JSON.stringify(args.path === '/api/project'
        ? { activeProject: 'warehouse', known: [] }
        : { projectSlug: 'warehouse', sessionToken: token }) };
    } },
  } });
  globalThis.fetch = async () => { throw new Error('desktop must not fetch directly'); };
  try {
    await bootstrapWorkspace();
    assert.equal(useAuthStore.getState().bootstrapStatus, 'ready');
    assert.deepEqual(calls, ['host_session_bootstrap', '/api/project', '/api/session']);
    assert.equal(JSON.stringify(useAuthStore.getState()).includes(token), false);
  } finally {
    globalThis.fetch = realFetch;
    if (priorTauri) Object.defineProperty(globalThis, 'isTauri', priorTauri);
    else Reflect.deleteProperty(globalThis, 'isTauri');
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    useAuthStore.getState().reset();
  }
});

test('bootstraps backend project and session into in-memory identity state', async () => {
  const realFetch = globalThis.fetch;
  useAuthStore.getState().reset();
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/project') {
      return new Response(JSON.stringify({ activeProject: 'warehouse', known: [{ slug: 'warehouse', label: 'Warehouse' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ projectSlug: 'warehouse', sessionToken: 'host-session' }), { status: 200 });
  };

  try {
    await bootstrapWorkspace();
    const state = useAuthStore.getState();
    assert.equal(state.bootstrapStatus, 'ready');
    assert.equal(state.activeProject, 'warehouse');
    assert.equal('sessionId' in state, false);
    assert.equal('credential' in state, false);
  } finally {
    globalThis.fetch = realFetch;
    useAuthStore.getState().reset();
  }
});
