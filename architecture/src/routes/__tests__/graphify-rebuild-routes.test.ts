import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { routeProjectIntel } from '../project-intel-routes.js';

const routesDir = join(import.meta.dirname, '..');

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }
  end(body = '') { this.body += String(body); }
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
    headers: raw ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) } : {},
  });
  return req as never;
}

type Recorded = { calls: string[]; requests: Array<Record<string, unknown>> };

function ctxFor(
  recorded: Recorded,
  over: Record<string, unknown> = {},
) {
  const mark = (name: string) => { recorded.calls.push(name); };
  return {
    allowedOrigins: [],
    maxBodyBytes: 4096,
    nousRoot: 'root',
    nousRepoRoot: 'repo',
    databaseUrl: 'db',
    activeProjectSlug: 'sample-project',
    mutationRateLimited: () => false,
    projectRoot: () => { mark('projectRoot'); return 'sample-root'; },
    defaultProjectRepoRoot: () => { mark('defaultProjectRepoRoot'); return 'repo'; },
    projectProfile: () => { mark('projectProfile'); return null; },
    checkGraphifyStatus: async () => ({ available: true, version: 'test' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto: () => ({ ok: false as const, reason: 'graphify_view_invalid_project' as const }),
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'app', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    buildProjectImportFromPath: (_root: string, input: { slug: string; name: string }) => { mark('buildProjectImportFromPath'); return { slug: input.slug, name: input.name, topics: [] }; },
    importProject: async (_db: string, input: any) => { mark('importProject'); return { slug: input.slug, topics: [] }; },
    writeAuditEvent: (_root: string, event: any) => { mark('writeAuditEvent'); return { accepted: true, event }; },
    requestGraphifyRebuild: async (input: Record<string, unknown>) => {
      mark('requestGraphifyRebuild');
      recorded.requests.push(input);
      return { ok: true as const, status: 'requested' as const, eventId: '42' };
    },
    ...over,
  } as never;
}

test('the project-intel route no longer builds, prepares, or publishes Graphify itself', () => {
  // Strip comments: the route legitimately NAMES the filesystem calls it must
  // never make, and the lanes it defers to. The guard is about what the route
  // executes, not what it explains.
  const source = readFileSync(join(routesDir, 'project-intel-routes.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const forbidden of [
    'runGraphifyBuild',
    'prepareBuild',
    'publishPreparedGraphify',
    'projectPendingGraphifySchedule',
    'writeFileSync',
    'renameSync',
    'copyFileSync',
    'mkdirSync',
  ]) {
    assert.equal(source.includes(forbidden), false, `route must not reference ${forbidden}`);
  }
});

test('POST /api/projects/build-graphify records a durable rebuild request and answers 202', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  const handled = await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: '  sample-project  ', path: 'ignored-root' }),
    res as never,
    ctxFor(recorded),
  );
  assert.equal(handled, true);
  assert.equal(res.statusCode, 202);
  const payload = JSON.parse(res.body) as Record<string, unknown>;
  // Honest asynchronous answer: a request was accepted, nothing was built.
  assert.equal(payload.status, 'requested');
  assert.equal(payload.projectSlug, 'sample-project');
  assert.equal(payload.imported, undefined);
  assert.equal(payload.nodes, undefined);
  assert.equal(payload.edges, undefined);

  assert.deepEqual(recorded.requests, [{ registeredProjectSlug: 'sample-project', reason: 'operator_request' }]);
  // No caller path, no synchronous import, no build.
  assert.equal(recorded.calls.includes('importProject'), false);
  assert.equal(recorded.calls.includes('buildProjectImportFromPath'), false);
});

test('POST /api/projects/import-graphify does not claim a synchronous import it did not perform', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  const handled = await routeProjectIntel(
    mockRequest('POST', '/api/projects/import-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded),
  );
  assert.equal(handled, true);
  assert.equal(res.statusCode, 202);
  const payload = JSON.parse(res.body) as Record<string, unknown>;
  assert.equal(payload.status, 'requested');
  assert.notEqual(payload.imported, true, 'must never claim import completion after only scheduling');
  assert.equal(payload.topics, undefined);
  assert.equal(recorded.calls.includes('importProject'), false);
  assert.deepEqual(recorded.requests, [{ registeredProjectSlug: 'sample-project', reason: 'operator_request' }]);
});

test('a rebuild request never accepts a caller-supplied source path', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', {
      projectSlug: 'sample-project',
      path: 'C:/somewhere/else',
      autoWriteGraphifyIgnore: true,
    }),
    res as never,
    ctxFor(recorded),
  );
  for (const request of recorded.requests) {
    assert.equal('path' in request, false, 'request must not carry a caller path');
    assert.equal('autoWriteGraphifyIgnore' in request, false);
  }
  assert.equal(recorded.calls.includes('defaultProjectRepoRoot'), false);
});

test('an invalid slug fails closed before any durable request', async () => {
  for (const url of ['/api/projects/build-graphify', '/api/projects/import-graphify']) {
    const recorded: Recorded = { calls: [], requests: [] };
    const res = new MockResponse();
    const handled = await routeProjectIntel(
      mockRequest('POST', url, { projectSlug: 'invalid slug' }),
      res as never,
      ctxFor(recorded),
    );
    assert.equal(handled, true);
    assert.equal(res.statusCode, 400, url);
    assert.deepEqual(recorded.calls, [], `${url} must take no action on an invalid slug`);
  }
});

test('an unregistered project fails closed with 404 and no accepted claim', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'ghost-project' }),
    res as never,
    ctxFor(recorded, {
      activeProjectSlug: 'ghost-project',
      requestGraphifyRebuild: async () => ({ ok: false as const, reason: 'unregistered_project' as const }),
    }),
  );
  assert.equal(res.statusCode, 404);
  assert.match(res.body, /unregistered_project/);
  assert.doesNotMatch(res.body, /"status":"requested"/);
});

test('a durable admission failure answers 503 rather than a false acceptance', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/import-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: false as const, reason: 'append_failed' as const }),
    }),
  );
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /append_failed/);
  assert.doesNotMatch(res.body, /"status":"requested"/);
});

test('an unbound rebuild seam fails closed instead of echoing an acceptance it cannot back', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, { requestGraphifyRebuild: undefined }),
  );
  assert.equal(res.statusCode, 503);
  assert.doesNotMatch(res.body, /"status":"requested"/);
});

test('a thrown rebuild seam answers a stable 503 and never exposes thrown text', async () => {
  const secret = 'ECONNREFUSED postgres://nous:hunter2@10.0.0.4:5432/nous';
  for (const url of ['/api/projects/build-graphify', '/api/projects/import-graphify']) {
    const recorded: Recorded = { calls: [], requests: [] };
    const res = new MockResponse();
    const handled = await routeProjectIntel(
      mockRequest('POST', url, { projectSlug: 'sample-project' }),
      res as never,
      ctxFor(recorded, {
        requestGraphifyRebuild: async () => { throw new Error(secret); },
      }),
    );
    assert.equal(handled, true);
    // The broad route catch maps an unknown throw through fallback 400, which
    // would tell an operator their well-formed request was malformed.
    assert.equal(res.statusCode, 503, url);
    for (const leak of ['hunter2', '10.0.0.4', 'ECONNREFUSED', 'postgres://']) {
      assert.equal(res.body.includes(leak), false, `${url} must not leak ${leak}`);
    }
    assert.doesNotMatch(res.body, /"status":"requested"/);
    assert.equal(recorded.calls.includes('writeAuditEvent'), false, 'a failed ask is not audited as accepted');
  }
});

test('the closed refusal reason authority_unavailable maps to 503, not 400', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: false as const, reason: 'authority_unavailable' as const }),
    }),
  );
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /authority_unavailable/);
});

test('the closed refusal reason request_failed maps to 503, not 400', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/import-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: false as const, reason: 'request_failed' as const }),
    }),
  );
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /request_failed/);
});

// ---------------------------------------------------------------------------
// The human-readable audit ledger is secondary. PostgreSQL is the authority.
// ---------------------------------------------------------------------------

test('a thrown audit write does not retract an ask the ledger already accepted', async () => {
  // writeAuditEvent is synchronous filesystem I/O (mkdirSync/appendFileSync/
  // refreshAuditAggregate) and runs AFTER the durable append. If its failure
  // reaches the broad catch, the operator is told 400 for a request that IS
  // durably recorded — and because requestedAt is in the event identity, their
  // retry mints ANOTHER distinct ask rather than deduping.
  const secret = "ENOSPC: no space left on device, open 'D:\\nous\\projects\\sample-project\\runtime\\audit.ndjson'";
  for (const url of ['/api/projects/build-graphify', '/api/projects/import-graphify']) {
    const recorded: Recorded = { calls: [], requests: [] };
    const res = new MockResponse();
    const handled = await routeProjectIntel(
      mockRequest('POST', url, { projectSlug: 'sample-project' }),
      res as never,
      ctxFor(recorded, {
        requestGraphifyRebuild: async (input: Record<string, unknown>) => {
          recorded.calls.push('requestGraphifyRebuild');
          recorded.requests.push(input);
          return { ok: true as const, status: 'requested' as const, eventId: '42' };
        },
        writeAuditEvent: () => { throw new Error(secret); },
      }),
    );
    assert.equal(handled, true);
    assert.equal(res.statusCode, 202, `${url} must still report the accepted ask`);
    const payload = JSON.parse(res.body) as Record<string, unknown>;
    assert.equal(payload.status, 'requested');
    assert.equal(payload.projectSlug, 'sample-project');
    assert.equal(payload.eventId, '42');
    // A secondary ledger failure must not leak its path or errno.
    for (const leak of ['ENOSPC', 'audit.ndjson', 'D:\\nous', 'no space left']) {
      assert.equal(res.body.includes(leak), false, `${url} must not leak ${leak}`);
    }
    // The durable ask is recorded exactly once: no retry, no second append.
    assert.deepEqual(
      recorded.calls.filter((call) => call === 'requestGraphifyRebuild'),
      ['requestGraphifyRebuild'],
      `${url} must call the durable seam exactly once`,
    );
  }
});

test('an audit ledger reporting accepted:false still returns the truthful 202', async () => {
  // The declared type says `accepted: boolean`. Whatever a provider reports
  // about its own human-readable file, the PostgreSQL lifecycle event is the
  // authority for whether the ask exists.
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: true as const, status: 'requested' as const, eventId: '42' }),
      writeAuditEvent: (_root: string, event: any) => ({ accepted: false, event }),
    }),
  );
  assert.equal(res.statusCode, 202);
  assert.match(res.body, /"status":"requested"/);
  assert.match(res.body, /"eventId":"42"/);
});

test('the audit write stays AFTER the durable append and adds no second lifecycle event', async () => {
  const order: string[] = [];
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => { order.push('append'); return { ok: true as const, status: 'requested' as const, eventId: '42' }; },
      writeAuditEvent: (_root: string, event: any) => { order.push('audit'); return { accepted: true, event }; },
    }),
  );
  assert.equal(res.statusCode, 202);
  // Never audit an ask before the authority accepted it, and never append twice.
  assert.deepEqual(order, ['append', 'audit']);
});

test('a refused ask is never written to the audit ledger', async () => {
  const order: string[] = [];
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: false as const, reason: 'append_failed' as const }),
      writeAuditEvent: (_root: string, event: any) => { order.push('audit'); return { accepted: true, event }; },
    }),
  );
  assert.equal(res.statusCode, 503);
  assert.deepEqual(order, []);
});

test('a deduped request is reported as deduped, never as a fresh build', async () => {
  const recorded: Recorded = { calls: [], requests: [] };
  const res = new MockResponse();
  await routeProjectIntel(
    mockRequest('POST', '/api/projects/build-graphify', { projectSlug: 'sample-project' }),
    res as never,
    ctxFor(recorded, {
      requestGraphifyRebuild: async () => ({ ok: true as const, status: 'deduped' as const, eventId: '42' }),
    }),
  );
  assert.equal(res.statusCode, 202);
  assert.match(res.body, /"status":"deduped"/);
});

test('the server wires the durable rebuild seam and injects no build function', () => {
  const source = readFileSync(join(routesDir, '..', 'server.ts'), 'utf8');
  const start = source.indexOf('routeProjectIntel(req, res, {');
  assert.ok(start > 0, 'routeProjectIntel wiring must exist');
  const end = source.indexOf('createAlertsHandler(', start);
  assert.ok(end > start, 'routeProjectIntel wiring block end must be locatable');
  const block = source.slice(start, end);
  assert.match(block, /requestGraphifyRebuild/);
  assert.doesNotMatch(block, /runGraphifyBuild/);
});

test('rebuild endpoints reject a mismatched projectSlug or slug with 403 active_project_mismatch', async () => {
  for (const url of ['/api/projects/build-graphify', '/api/projects/import-graphify']) {
    for (const body of [{ projectSlug: 'other-project' }, { slug: 'other-project' }]) {
      const recorded: Recorded = { calls: [], requests: [] };
      const res = new MockResponse();
      const handled = await routeProjectIntel(
        mockRequest('POST', url, body),
        res as never,
        ctxFor(recorded, { activeProjectSlug: 'sample-project' }),
      );
      assert.equal(handled, true);
      assert.equal(res.statusCode, 403, `${url} ${JSON.stringify(body)}`);
      assert.match(res.body, /active_project_mismatch/);
      assert.deepEqual(recorded.calls, [], `${url} must not run durable seam or audit on mismatch`);
    }
  }
});
