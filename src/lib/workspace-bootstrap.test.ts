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
