import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeGovernance } from '../governance-routes.js';
import { routeBrowseDirs } from '../browse-dirs-routes.js';
import { routeEvents } from '../events-routes.js';
import { nousBus } from '../../lib/events/bus.js';
import { createSessionProjectBindingStore } from '../../lib/server/session-project-binding.js';

const sourceRoot = join(import.meta.dirname, '..');

test('server SSE route is behind default-deny /api auth and generic 500s stay bounded', () => {
  const source = [
    readFileSync(join(sourceRoot, '..', 'server.ts'), 'utf8'),
    readFileSync(join(sourceRoot, '..', 'lib', 'server', 'http-app.ts'), 'utf8'),
    readFileSync(join(sourceRoot, '..', 'lib', 'server', 'route-handlers.ts'), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(source, /\bPROTECTED_PREFIXES\b/);
  const fnBlock = source.match(/function requiresProtection\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fnBlock, 'server.ts must define default-deny requiresProtection');
  assert.match(fnBlock, /method === 'GET' && url === '\/api\/health'/);
  assert.match(fnBlock, /replace\(\/\\\/\+\/g,\s*'\/'\)/);
  assert.ok(
    fnBlock.indexOf("url === '/api/health'") < fnBlock.indexOf("replace(/\\/+"),
    'raw GET /api/health exemption must run before slash collapsing so //api/health stays protected',
  );
  assert.match(fnBlock, /pathname === '\/api' \|\| pathname\.startsWith\('\/api\/'\)/);
  assert.match(fnBlock, /split\('\/'\)\.filter\(Boolean\)\[0\] === 'api'/);
  assert.equal((fnBlock.match(/return false;/g) ?? []).length, 1, 'GET /api/health must be the sole exemption');
  const gateIdx = source.indexOf('if (requiresProtection(req.method, req.url))');
  const eventsIdx = source.indexOf('routeEvents(req, res');
  assert.ok(gateIdx > 0 && eventsIdx > gateIdx, 'SSE routeEvents must sit behind the default-deny /api auth gate');
  const catchIdx = source.indexOf("})().catch((err) => {");
  assert.ok(catchIdx > 0);
  const catchBody = source.slice(catchIdx, catchIdx + 700);
  assert.match(catchBody, /HttpError/);
  assert.doesNotMatch(catchBody, /res\.end\(JSON\.stringify\(\{ error: \{ message \}\}\)\);/);
});

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  write(chunk = '') {
    this.body += String(chunk);
    return true;
  }

  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string, body?: unknown) {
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
    headers: raw ? {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(raw)),
    } : {},
  });
  return req as never;
}

test('routes: events stream emits executor SSE payloads', async () => {
  const req = mockRequest('GET', '/api/events/stream') as Readable;
  const res = new MockResponse();
  // The stream is bound to the server-owned active project, and only events
  // carrying that same explicit project binding are delivered.
  const handled = await routeEvents(req as never, res as never, { allowedOrigins: [], activeProjectSlug: 'nous' });

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);

  nousBus.broadcast({
    eventType: 'executor:complete',
    source: 'executor-pool',
    subjectType: 'executor_job',
    subjectId: 'job-1',
    projectId: 'nous',
    payload: { jobId: 'job-1', status: 'finished' },
  } as never);

  assert.match(res.body, /data: /);
  assert.match(res.body, /executor:complete/);
  assert.match(res.body, /job-1/);
  req.destroy();
});

test('routes: governance health and project handlers preserve responses', async () => {
  // The active project is bound per session, not per process: this context
  // carries the same bounded store the server wires in.
  const sessionBindings = createSessionProjectBindingStore();
  const ctx = {
    allowedOrigins: [],
    databaseUrl: '',
    nousRoot: 'root',
    defaultProjectSlug: 'nous',
    maxBodyBytes: 1024,
    sessionBindings,
    projectProfile: () => ({ gates: [{ name: 'Runtime', status: 'NOT_ENABLED', level: 'r' as const, dynamic: 'runtime' }] }),
    runtimeStateSummary: () => ({ runtime: 'NOT_ENABLED', mode: 'READ_ONLY', autonomousExecution: false, writeAccess: false }),
    runtimeLabel: () => 'NOT_ENABLED',
    runtimeMode: () => 'READ_ONLY',
    projectLabel: (slug: string) => slug.toUpperCase(),
    listKnownProjects: () => [{ slug: 'nous' }, { slug: 'sample-project' }],
    isKnownProject: (slug: string) => ['nous', 'sample-project'].includes(slug),
    resolveSession: async () => ({ sessionToken: 's', projectSlug: 'nous', source: 'test', reason: 'test', session: null }),
    switchWorkspaceProject: async (_token: string, slug: string) => ({ activeProject: slug, activeBranch: null, eventSource: 'test' }),
    extractSessionToken: () => 's',
  };
  const activeProjectFor = (token: string) => sessionBindings.get(token) ?? 'nous';

  const healthRes = new MockResponse();
  const healthHandled = await routeGovernance(mockRequest('GET', '/api/health'), healthRes as never, ctx);
  assert.equal(healthHandled, true);
  assert.equal(healthRes.statusCode, 200);
  assert.match(healthRes.body, /NOT_ENABLED/);
  assert.equal('llm' in JSON.parse(healthRes.body), false);

  const switchRes = new MockResponse();
  const switchHandled = await routeGovernance(mockRequest('POST', '/api/project', { slug: 'sample-project', confirm: true }), switchRes as never, ctx);
  assert.equal(switchHandled, true);
  assert.equal(switchRes.statusCode, 200);
  // The switch lands on the requesting session's binding, not a shared global.
  assert.equal(activeProjectFor('s'), 'sample-project');
});

test('routes: browse dirs handler preserves folder picker response', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-browse-routes-'));
  try {
    const nousRoot = join(root, 'nous');
    mkdirSync(nousRoot);
    mkdirSync(join(root, 'app'));
    const res = new MockResponse();
    const handled = await routeBrowseDirs(mockRequest('GET', '/api/browse-dirs'), res as never, { allowedOrigins: [], nousRoot });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /app/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
