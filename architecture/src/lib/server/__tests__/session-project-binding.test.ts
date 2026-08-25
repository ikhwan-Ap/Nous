/**
 * Session-scoped active-project binding.
 *
 * Governance: "Caller arguments cannot select audience, trust, project binding,
 * or approval." A project transition is therefore a *request*: the server
 * validates registration/authorization and stores the resulting binding against
 * a trusted, server-minted session identity. No process-global mutable slug may
 * decide what a second session reads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindSessionProjectSlug,
  createSessionProjectBindingStore,
  resolveSessionProjectSlug,
} from '../session-project-binding.js';

const KNOWN = new Set(['project-a', 'project-b', 'nous']);
const isKnownProject = (slug: string) => KNOWN.has(slug);
const mintSessionToken = () => `minted-${Math.random().toString(16).slice(2)}`;

// ── Store ──────────────────────────────────────────────────────────────────

test('binding store: two session tokens hold independent bindings', () => {
  const store = createSessionProjectBindingStore();
  store.bind('session-a', 'project-a');
  store.bind('session-b', 'project-b');

  assert.equal(store.get('session-a'), 'project-a');
  assert.equal(store.get('session-b'), 'project-b');

  store.bind('session-b', 'nous');
  assert.equal(store.get('session-a'), 'project-a', 'rebinding B must not move A');
  assert.equal(store.get('session-b'), 'nous');
});

test('binding store: an unknown token has no binding rather than a shared default', () => {
  const store = createSessionProjectBindingStore();
  store.bind('session-a', 'project-a');
  assert.equal(store.get('session-unknown'), null);
});

test('binding store: capacity is bounded and evicts the oldest binding', () => {
  const store = createSessionProjectBindingStore({ maxEntries: 2 });
  store.bind('s1', 'project-a');
  store.bind('s2', 'project-b');
  store.bind('s3', 'nous');

  assert.equal(store.size(), 2, 'the map must stay bounded');
  assert.equal(store.get('s1'), null, 'the oldest binding is evicted first');
  assert.equal(store.get('s2'), 'project-b');
  assert.equal(store.get('s3'), 'nous');
});

test('binding store: an expired binding is not served', () => {
  let clock = 1_000;
  const store = createSessionProjectBindingStore({ ttlMs: 500, now: () => clock });
  store.bind('s1', 'project-a');
  assert.equal(store.get('s1'), 'project-a');

  clock += 501;
  assert.equal(store.get('s1'), null, 'a binding past its TTL must not be served');
  assert.equal(store.size(), 0, 'expired bindings are dropped, not retained');
});

test('binding store: declares an in-process durability ceiling', () => {
  const store = createSessionProjectBindingStore();
  assert.equal(store.durability, 'in_process');
});

// ── Resolution ─────────────────────────────────────────────────────────────

test('resolve: two session contexts resolve independently from the in-process map', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');
  bindings.bind('session-b', 'project-b');

  const a = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });
  const b = await resolveSessionProjectSlug({
    sessionToken: 'session-b',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });

  assert.equal(a.projectSlug, 'project-a');
  assert.equal(b.projectSlug, 'project-b');
  assert.equal(a.source, 'session_memory');
  assert.equal(b.source, 'session_memory');
});

test('resolve: a request with no session identity gets the immutable server default', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');

  const anonymous = await resolveSessionProjectSlug({
    sessionToken: null,
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });

  assert.equal(anonymous.projectSlug, 'nous', 'another session\'s switch must never leak into an unbound request');
  assert.equal(anonymous.source, 'server_default');
  assert.equal(anonymous.sessionToken, null);
});

test('resolve: the durable session record is authoritative over the in-process map', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
    lookupDurableSession: async () => ({ activeProject: 'project-b' }),
  });

  assert.equal(resolved.projectSlug, 'project-b');
  assert.equal(resolved.source, 'session_durable');
});

test('resolve: a durable lookup failure falls back to the bounded map, never to another session', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');
  bindings.bind('session-b', 'project-b');

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-b',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
    lookupDurableSession: async () => { throw new Error('connection refused'); },
  });

  assert.equal(resolved.projectSlug, 'project-b');
  assert.equal(resolved.source, 'session_memory');
});

test('resolve: a binding to a project that is no longer registered falls back to the default', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'retired-project');

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });

  assert.equal(resolved.projectSlug, 'nous');
  assert.equal(resolved.source, 'server_default');
});

// ── Bound session identity (what a write surface may speak for) ────────────

test('resolve: a durable session reports a bound token a write surface may use', async () => {
  const bindings = createSessionProjectBindingStore();

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
    lookupDurableSession: async () => ({ activeProject: 'project-b' }),
  });

  assert.equal(resolved.boundSessionToken, 'session-a');
});

test('resolve: an in-process binding also yields a bound token', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });

  assert.equal(resolved.boundSessionToken, 'session-a');
});

test('resolve: a stale token paired with the default project is never a bound session', async () => {
  // This is the H0 host-control hazard: the durable row is gone, so the request
  // falls back to the server default. Carrying the presented token forward as
  // trusted scope would let an expired session write under the default project.
  const bindings = createSessionProjectBindingStore();

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'expired-token',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
    lookupDurableSession: async () => null,
  });

  assert.equal(resolved.projectSlug, 'nous');
  assert.equal(resolved.source, 'server_default');
  // The presented token is still reported for diagnostics ...
  assert.equal(resolved.sessionToken, 'expired-token');
  // ... but it is NOT a scope any surface may write under.
  assert.equal(resolved.boundSessionToken, null);
});

test('resolve: a retired project binding yields no bound session either', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'retired-project');

  const resolved = await resolveSessionProjectSlug({
    sessionToken: 'session-a',
    defaultProjectSlug: 'nous',
    bindings,
    isKnownProject,
  });

  assert.equal(resolved.boundSessionToken, null);
});

test('resolve: a request with no session identity has no bound session', async () => {
  const resolved = await resolveSessionProjectSlug({
    sessionToken: null,
    defaultProjectSlug: 'nous',
    bindings: createSessionProjectBindingStore(),
    isKnownProject,
  });

  assert.equal(resolved.boundSessionToken, null);
});

// ── Binding a transition ───────────────────────────────────────────────────

test('bind: binding one session never changes what another session resolves', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');
  bindings.bind('session-b', 'project-b');

  const result = await bindSessionProjectSlug({
    sessionToken: 'session-a',
    projectSlug: 'nous',
    previousProjectSlug: 'project-a',
    bindings,
    isKnownProject,
    mintSessionToken,
  });

  assert.equal(result.ok, true);
  assert.equal(bindings.get('session-a'), 'nous');
  assert.equal(bindings.get('session-b'), 'project-b', 'session B keeps its own project');
});

test('bind: an unregistered project is refused and the previous binding is preserved', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');

  const result = await bindSessionProjectSlug({
    sessionToken: 'session-a',
    projectSlug: 'not-registered',
    previousProjectSlug: 'project-a',
    bindings,
    isKnownProject,
    mintSessionToken,
  });

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'unknown_project');
  assert.equal(result.ok === false && result.projectSlug, 'project-a', 'a refused switch reports the preserved project');
  assert.equal(bindings.get('session-a'), 'project-a', 'a refused switch must not move the session');
});

test('bind: a durable switch failure preserves the previous binding', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-a', 'project-a');

  const result = await bindSessionProjectSlug({
    sessionToken: 'session-a',
    projectSlug: 'project-b',
    previousProjectSlug: 'project-a',
    bindings,
    isKnownProject,
    mintSessionToken,
    switchDurableSession: async () => { throw new Error('connection refused'); },
  });

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'bind_unavailable');
  assert.equal(result.ok === false && result.projectSlug, 'project-a');
  assert.equal(bindings.get('session-a'), 'project-a', 'a failed durable switch must not half-apply in memory');
  assert.doesNotMatch(result.ok === false ? result.message : '', /connection refused/, 'driver text must not reach the caller');
});

test('bind: a caller with no session identity is issued one instead of mutating shared state', async () => {
  const bindings = createSessionProjectBindingStore();
  bindings.bind('session-b', 'project-b');

  const result = await bindSessionProjectSlug({
    sessionToken: null,
    projectSlug: 'project-a',
    previousProjectSlug: 'nous',
    bindings,
    isKnownProject,
    mintSessionToken: () => 'minted-token',
  });

  assert.equal(result.ok, true);
  assert.equal(result.ok === true && result.sessionToken, 'minted-token');
  assert.equal(bindings.get('minted-token'), 'project-a');
  assert.equal(bindings.get('session-b'), 'project-b', 'an anonymous switch must not touch an existing session');
});

test('bind: a durable store issues the session and reports durable persistence', async () => {
  const bindings = createSessionProjectBindingStore();

  const result = await bindSessionProjectSlug({
    sessionToken: null,
    projectSlug: 'project-a',
    previousProjectSlug: 'nous',
    bindings,
    isKnownProject,
    mintSessionToken,
    initDurableSession: async (slug: string) => ({ sessionToken: 'durable-token', activeProject: slug }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.ok === true && result.sessionToken, 'durable-token');
  assert.equal(result.ok === true && result.durability, 'durable');
});

test('bind: a stale durable token is re-issued rather than silently dropped', async () => {
  const bindings = createSessionProjectBindingStore();
  let initCalls = 0;

  const result = await bindSessionProjectSlug({
    sessionToken: 'expired-token',
    projectSlug: 'project-a',
    previousProjectSlug: 'nous',
    bindings,
    isKnownProject,
    mintSessionToken,
    // switchProject updates zero rows for an expired token and reads back null.
    switchDurableSession: async () => null,
    initDurableSession: async (slug: string) => { initCalls++; return { sessionToken: 'fresh-token', activeProject: slug }; },
  });

  assert.equal(result.ok, true);
  assert.equal(initCalls, 1);
  assert.equal(result.ok === true && result.sessionToken, 'fresh-token');
});

test('bind: an in-process binding reports the restart ceiling to its caller', async () => {
  const bindings = createSessionProjectBindingStore();
  const result = await bindSessionProjectSlug({
    sessionToken: 'session-a',
    projectSlug: 'project-a',
    previousProjectSlug: 'nous',
    bindings,
    isKnownProject,
    mintSessionToken,
  });

  assert.equal(result.ok === true && result.durability, 'in_process');
});
