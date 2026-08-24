/**
 * Session-scoped active project across governance routes.
 *
 * Defect under test: a single process-global `activeProjectSlug` meant two
 * authenticated browser sessions interfered — A activates X, B activates Y, and
 * then A's project-scoped routes silently read Y while A's client still says X.
 *
 * Governance: a caller may *request* a transition; the server validates
 * registration/authorization and stores the binding against a trusted session
 * identity. A caller-supplied query/body slug never scopes a subsequent route.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { routeGovernance } from '../governance-routes.js';
import { createSessionProjectBindingStore } from '../../lib/server/session-project-binding.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }
  write(chunk = '') { this.body += String(chunk); return true; }
  end(body = '') { this.body += String(body); }
}

function mockRequest(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  let sent = false;
  const req = new Readable({
    read() {
      if (sent) return;
      sent = true;
      if (raw) this.push(Buffer.from(raw));
      this.push(null);
    },
  });
  Object.assign(req, {
    method,
    url,
    headers: {
      ...(raw ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } : {}),
      ...headers,
    },
  });
  return req as never;
}

const KNOWN = ['nous', 'project-x', 'project-y'];

/**
 * A governance context whose active project is session-bound, mirroring how the
 * server wires the real store. No mutable process-global slug exists here.
 */
function governanceCtx(bindings: ReturnType<typeof createSessionProjectBindingStore>, overrides: Record<string, unknown> = {}) {
  return {
    allowedOrigins: [],
    databaseUrl: '',
    nousRoot: 'root',
    defaultProjectSlug: 'nous',
    maxBodyBytes: 4096,
    sessionBindings: bindings,
    projectProfile: (slug: string) => ({ gates: [{ name: `gate-${slug}`, status: 'OK', level: 'g' as const }] }),
    runtimeStateSummary: () => ({ runtime: 'NOT_ENABLED', mode: 'READ_ONLY', autonomousExecution: false, writeAccess: false }),
    runtimeLabel: () => 'NOT_ENABLED',
    runtimeMode: () => 'READ_ONLY',
    projectLabel: (slug: string) => slug.toUpperCase(),
    listKnownProjects: () => KNOWN.map((slug) => ({ slug })),
    isKnownProject: (slug: string) => KNOWN.includes(slug),
    resolveSession: async () => ({ sessionToken: null, projectSlug: 'nous', source: 'unknown', reason: 'test', session: null }),
    switchWorkspaceProject: async (_token: string, slug: string) => ({ activeProject: slug, activeBranch: null, eventSource: 'unknown' }),
    extractSessionToken: (req: { headers: Record<string, unknown> }, body?: { sessionId?: unknown } | null) => {
      const header = String(req.headers['x-nous-session'] || '').trim();
      if (header) return header;
      if (body && typeof body.sessionId === 'string' && body.sessionId.trim()) return body.sessionId.trim();
      return null;
    },
    ...overrides,
  } as never;
}

async function call(ctx: unknown, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = new MockResponse();
  const handled = await routeGovernance(mockRequest(method, url, body, headers), res as never, ctx as never);
  return { handled, res, json: res.body ? JSON.parse(res.body) : null };
}

const asA = { 'x-nous-session': 'session-a' };
const asB = { 'x-nous-session': 'session-b' };

// ── The reported two-session defect ────────────────────────────────────────

test('two authenticated sessions bind their active project independently', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  const switchA = await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);
  assert.equal(switchA.json.switched, true);

  const switchB = await call(ctx, 'POST', '/api/project', { slug: 'project-y', confirm: true }, asB);
  assert.equal(switchB.json.switched, true);

  // The original defect: after B switches, A silently reads B's project.
  const readA = await call(ctx, 'GET', '/api/project', undefined, asA);
  const readB = await call(ctx, 'GET', '/api/project', undefined, asB);

  assert.equal(readA.json.activeProject, 'project-x', 'session A must keep the project it activated');
  assert.equal(readB.json.activeProject, 'project-y', 'session B must keep the project it activated');
});

test('a switch in one session does not move an unrelated session already bound', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);
  const before = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(before.json.activeProject, 'project-x');

  await call(ctx, 'POST', '/api/project', { slug: 'project-y', confirm: true }, asB);
  await call(ctx, 'POST', '/api/project', { slug: 'nous', confirm: true }, asB);

  const after = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(after.json.activeProject, 'project-x', 'A is unaffected by any number of B switches');
});

test('a session without a binding reads the server default, not another session\'s project', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-y', confirm: true }, asB);

  const fresh = await call(ctx, 'GET', '/api/project', undefined, { 'x-nous-session': 'session-fresh' });
  assert.equal(fresh.json.activeProject, 'nous');

  const anonymous = await call(ctx, 'GET', '/api/project');
  assert.equal(anonymous.json.activeProject, 'nous', 'an unbound request must never inherit a live session');
});

// ── Failed switch preserves the previous project ───────────────────────────

test('an unregistered project is refused and the session keeps its previous project', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);

  const refused = await call(ctx, 'POST', '/api/project', { slug: 'not-registered', confirm: true }, asA);
  assert.equal(refused.res.statusCode, 409);
  assert.notEqual(refused.json.switched, true);

  const readA = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(readA.json.activeProject, 'project-x', 'a refused switch preserves the previous project');
});

test('an unconfirmed switch does not move the session and reports the true from-project', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);

  const pending = await call(ctx, 'POST', '/api/project', { slug: 'project-y' }, asA);
  assert.equal(pending.json.requiresConfirmation, true);
  assert.equal(pending.json.from, 'project-x', 'the handshake reports this session\'s project, not a global one');

  const readA = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(readA.json.activeProject, 'project-x');
});

test('a failing persistence layer refuses the switch instead of half-applying it', async () => {
  const bindings = createSessionProjectBindingStore();
  // The durable store is healthy for the first switch and unreachable for the
  // second — the case where a session already holds a project it must not lose.
  let healthy = true;
  const ctx = governanceCtx(bindings, {
    databaseUrl: 'postgres://local',
    switchWorkspaceProject: async (_token: string, slug: string) => {
      if (!healthy) throw new Error('ECONNREFUSED 127.0.0.1:5432');
      return { activeProject: slug, activeBranch: 'main', eventSource: 'unknown' };
    },
  });

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);
  healthy = false;
  const failed = await call(ctx, 'POST', '/api/project', { slug: 'project-y', confirm: true }, asA);
  assert.equal(failed.res.statusCode, 503);

  assert.notEqual(failed.json.switched, true);
  assert.doesNotMatch(failed.res.body, /ECONNREFUSED|5432/, 'driver text must not reach the client');

  const readA = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(readA.json.activeProject, 'project-x', 'a failed switch preserves the previous project');
});

// ── The switch response carries the session identity forward ───────────────

test('a switch without a prior session returns the identity the caller must present', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  const switched = await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true });
  assert.equal(switched.json.switched, true);
  const token = switched.json.sessionToken;
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0, 'the server issues a session identity rather than mutating shared state');

  const read = await call(ctx, 'GET', '/api/project', undefined, { 'x-nous-session': token });
  assert.equal(read.json.activeProject, 'project-x');
});

test('a switch reports its durability ceiling so no caller assumes it survives a restart', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  const switched = await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);
  assert.equal(switched.json.durability, 'in_process');
});

// ── Caller-supplied slugs never scope a route ──────────────────────────────

test('a caller query does not select the gates scope', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);

  const gates = await call(ctx, 'GET', '/api/governance/gates?projectSlug=project-y', undefined, asA);
  assert.equal(gates.json.projectSlug, 'project-x', 'the query must not widen the read to project-y');
  assert.match(gates.res.body, /gate-project-x/);
});

test('health reports the requesting session\'s project, not a shared global', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings);

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);
  await call(ctx, 'POST', '/api/project', { slug: 'project-y', confirm: true }, asB);

  const healthA = await call(ctx, 'GET', '/api/health', undefined, asA);
  const healthB = await call(ctx, 'GET', '/api/health', undefined, asB);

  assert.equal(healthA.json.activeProject, 'project-x');
  assert.equal(healthB.json.activeProject, 'project-y');
});

// ── The existing session-switch authority stays the single writer ──────────

test('POST /api/session/switch and POST /api/project agree on one binding per session', async () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings, {
    databaseUrl: 'postgres://local',
    switchWorkspaceProject: async (_token: string, slug: string) => ({ activeProject: slug, activeBranch: 'main', eventSource: 'unknown' }),
  });

  await call(ctx, 'POST', '/api/project', { slug: 'project-x', confirm: true }, asA);

  const viaSession = await call(ctx, 'POST', '/api/session/switch', { slug: 'project-y' }, asA);
  assert.equal(viaSession.json.switched, true);
  assert.equal(viaSession.json.projectSlug, 'project-y');

  const readA = await call(ctx, 'GET', '/api/project', undefined, asA);
  assert.equal(readA.json.activeProject, 'project-y', 'both routes write the same per-session binding');

  const readB = await call(ctx, 'GET', '/api/project', undefined, asB);
  assert.equal(readB.json.activeProject, 'nous', 'a session switch is still confined to its own session');
});

// ── No route may still read a process-global mutable slug ──────────────────

test('the governance route context exposes no process-global active-project setter', () => {
  const bindings = createSessionProjectBindingStore();
  const ctx = governanceCtx(bindings) as Record<string, unknown>;
  assert.equal('setActiveProjectSlug' in ctx, false, 'no route may mutate a shared active project');
  assert.equal('getActiveProjectSlug' in ctx, false, 'no route may read a shared mutable active project');
});
