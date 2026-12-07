import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeProjectIntel, type ProjectIntelRouteContext } from '../project-intel-routes.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';
  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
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
    headers: raw
      ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) }
      : {},
  });
  return req as never;
}

function makeCtx(
  nousRoot: string,
  calls: string[],
  overrides: Partial<ProjectIntelRouteContext> = {},
): ProjectIntelRouteContext {
  return {
    allowedOrigins: [],
    maxBodyBytes: 4096,
    nousRoot,
    activeProjectSlug: 'active-project',
    mutationRateLimited: () => false,
    checkGraphifyStatus: async (_root, slug) => {
      calls.push(`status:${slug}`);
      return { available: true, version: 'test' };
    },
    graphifyOutputDir: (root, slug) => {
      calls.push(`outputDir:${slug}`);
      return join(root, 'projects', slug, 'runtime', 'graphify');
    },
    graphifyViewDto: (_root, slug) => {
      calls.push(`view:${slug}`);
      return {
        ok: true,
        view: {
          state: 'empty',
          projectSlug: slug,
          digest: null,
          builtAt: null,
          freshness: 'missing',
          nodes: [],
          edges: [],
          truncated: { nodes: 0, edges: 0 },
          communities: { total: 0, items: [], truncated: 0, omitted: 0, membershipComplete: true },
          mayTreatAsPassProof: false,
        },
      };
    },
    runGraphifyQuery: async (_root, slug, question) => {
      calls.push(`query:${slug}`);
      return { question, answer: 'ok', nodes: [], graphPath: 'g' };
    },
    generateGraphifyNotes: (_root, slug) => {
      calls.push(`notes:${slug}`);
      return {
        projectSlug: slug,
        notesDir: 'n',
        files: [],
        counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 },
      };
    },
    requestGraphifyRebuild: async (input) => {
      calls.push(`rebuild:${input.registeredProjectSlug}`);
      return { ok: true, status: 'requested', eventId: '1' };
    },
    writeAuditEvent: (_root, event) => {
      calls.push(`audit:${event.eventType}`);
      return { accepted: true, event };
    },
    ...overrides,
  };
}

test('all 6 Graphify HTTP endpoints return 403 active_project_mismatch for another project slug', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-intel-isolation-'));
  try {
    const otherDir = join(root, 'projects', 'other-project', 'runtime', 'graphify');
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'GRAPH_REPORT.md'), '# other secret report\n', 'utf8');

    const attempts: Array<{ label: string; method: string; url: string; body?: unknown }> = [
      { label: 'status', method: 'GET', url: '/api/graphify/status?projectSlug=other-project' },
      { label: 'view', method: 'GET', url: '/api/graphify/view?projectSlug=other-project' },
      { label: 'report', method: 'GET', url: '/api/graphify/report?projectSlug=other-project' },
      { label: 'query', method: 'POST', url: '/api/graphify/query', body: { projectSlug: 'other-project', question: 'hi' } },
      { label: 'notes', method: 'POST', url: '/api/graphify/notes', body: { projectSlug: 'other-project' } },
      { label: 'build-graphify', method: 'POST', url: '/api/projects/build-graphify', body: { projectSlug: 'other-project' } },
      { label: 'import-graphify', method: 'POST', url: '/api/projects/import-graphify', body: { slug: 'other-project' } },
    ];

    for (const attempt of attempts) {
      const calls: string[] = [];
      const res = new MockResponse();
      const handled = await routeProjectIntel(
        mockRequest(attempt.method, attempt.url, attempt.body),
        res as never,
        makeCtx(root, calls),
      );
      assert.equal(handled, true, attempt.label);
      assert.equal(res.statusCode, 403, `${attempt.label} must return 403`);
      const payload = JSON.parse(res.body) as { error?: { message?: string } };
      assert.equal(payload.error?.message, 'active_project_mismatch', attempt.label);
      assert.deepEqual(calls, [], `${attempt.label} must not invoke downstream handlers on mismatch`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('all 6 Graphify HTTP endpoints succeed for the active project slug', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-intel-active-'));
  try {
    const activeDir = join(root, 'projects', 'active-project', 'runtime', 'graphify');
    mkdirSync(activeDir, { recursive: true });
    writeFileSync(join(activeDir, 'GRAPH_REPORT.md'), '# active report\n', 'utf8');

    const cases: Array<{ label: string; method: string; url: string; body?: unknown; expectedStatus: number }> = [
      { label: 'status', method: 'GET', url: '/api/graphify/status?projectSlug=active-project', expectedStatus: 200 },
      { label: 'view', method: 'GET', url: '/api/graphify/view?projectSlug=active-project', expectedStatus: 200 },
      { label: 'report', method: 'GET', url: '/api/graphify/report?projectSlug=active-project', expectedStatus: 200 },
      { label: 'query', method: 'POST', url: '/api/graphify/query', body: { projectSlug: 'active-project', question: 'hi' }, expectedStatus: 200 },
      { label: 'notes', method: 'POST', url: '/api/graphify/notes', body: { projectSlug: 'active-project' }, expectedStatus: 200 },
      { label: 'build-graphify', method: 'POST', url: '/api/projects/build-graphify', body: { projectSlug: 'active-project' }, expectedStatus: 202 },
      { label: 'import-graphify', method: 'POST', url: '/api/projects/import-graphify', body: { projectSlug: 'active-project' }, expectedStatus: 202 },
    ];

    for (const entry of cases) {
      const calls: string[] = [];
      const res = new MockResponse();
      const handled = await routeProjectIntel(
        mockRequest(entry.method, entry.url, entry.body),
        res as never,
        makeCtx(root, calls),
      );
      assert.equal(handled, true, entry.label);
      assert.equal(res.statusCode, entry.expectedStatus, entry.label);
      assert.ok(calls.length > 0, entry.label);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('GET /api/graphify/report drops double decodeURIComponent and returns 400 for malformed %E0%A4%A', async () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'project-intel-routes.ts'), 'utf8');
  assert.equal(source.includes('decodeURIComponent'), false, 'route must not double-decode searchParams');

  const root = mkdtempSync(join(tmpdir(), 'project-intel-uri-'));
  try {
    for (const url of [
      '/api/graphify/report?projectSlug=%E0%A4%A',
      '/api/graphify/report?projectSlug=%25E0%25A4%25A',
      '/api/graphify/report?projectSlug=..%2Fother',
      '/api/graphify/status?projectSlug=%E0%A4%A',
      '/api/graphify/view?projectSlug=%E0%A4%A',
    ]) {
      const calls: string[] = [];
      const res = new MockResponse();
      const handled = await routeProjectIntel(
        mockRequest('GET', url),
        res as never,
        makeCtx(root, calls),
      );
      assert.equal(handled, true, url);
      assert.equal(res.statusCode, 400, `${url} must return 400, never 500`);
      assert.doesNotMatch(res.body, /URIError|URI malformed/, url);
      assert.deepEqual(calls, [], `${url} must not reach downstream handlers`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
