import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeProjectIntel } from '../project-intel-routes.js';
import { graphifyViewDto } from '../../lib/integrations/graphify.js';

const sourceRoot = join(import.meta.dirname, '..');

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

function mockRequest(method: string, url: string) {
  const req = new Readable({ read() { this.push(null); } });
  Object.assign(req, { method, url, headers: {} });
  return req as never;
}

function ctxFor(nousRoot: string) {
  return {
    allowedOrigins: [],
    maxBodyBytes: 1024,
    nousRoot,
    nousRepoRoot: 'repo',
    databaseUrl: '',
    activeProjectSlug: 'nous',
    mutationRateLimited: () => false,
    projectRoot: () => null,
    defaultProjectRepoRoot: () => 'repo',
    projectProfile: () => null,
    checkGraphifyStatus: async () => ({ available: true, version: 'test', installHint: '' }),
    graphifyOutputDir: () => 'missing',
    graphifyViewDto,
    runGraphifyQuery: async () => ({ question: 'q', answer: 'a', nodes: [], graphPath: 'g' }),
    generateGraphifyNotes: () => ({ projectSlug: 'nous', notesDir: 'n', files: [], counts: { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 } }),
    runGraphifyBuild: async () => ({ slug: 'nous', nodes: 0, edges: 0 }),
    buildProjectImportFromPath: () => ({ slug: 'nous', name: 'nous', topics: [] }),
    importProject: async () => ({ slug: 'nous', topics: [] }),
    writeAuditEvent: (_root: string, event: any) => ({ accepted: true, event }),
  } as never;
}

function writeGraph(root: string, slug: string, body: string) {
  const dir = join(root, 'projects', slug, 'runtime', 'graphify');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.json'), body);
}

async function get(url: string, nousRoot: string) {
  const res = new MockResponse();
  const handled = await routeProjectIntel(mockRequest('GET', url), res as never, ctxFor(nousRoot));
  return { handled, res, json: res.body ? JSON.parse(res.body) : null };
}

// --- (A) the unsupported tree route is gone ------------------------------------

test('the obsolete GRAPH_TREE html route is removed from project intel routes', async () => {
  const source = readFileSync(join(sourceRoot, 'project-intel-routes.ts'), 'utf8');
  assert.doesNotMatch(source, /GRAPH_TREE\.html/);
  assert.doesNotMatch(source, /graphify\/tree/);
  // graph report delivery is preserved.
  assert.match(source, /GRAPH_REPORT\.md/);

  const root = mkdtempSync(join(tmpdir(), 'graphify-route-tree-'));
  const { handled } = await get('/api/graphify/tree?projectSlug=nous', root);
  assert.equal(handled, false, 'removed route must not be handled');
});

// --- (B) the read-only view route ----------------------------------------------

test('GET /api/graphify/view returns the live semantic DTO', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-route-live-'));
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{ id: 'src/a.ts', label: 'a', kind: 'file', path: 'src/a.ts' }, { id: 'src/b.ts' }],
    links: [{ source: 'src/a.ts', target: 'src/b.ts', kind: 'imports' }],
  }));

  const { handled, res, json } = await get('/api/graphify/view?projectSlug=nous', root);
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /application\/json/);
  assert.equal(json.state, 'live');
  assert.equal(json.projectSlug, 'nous');
  assert.equal(json.mayTreatAsPassProof, false);
  assert.match(json.digest, /^[0-9a-f]{64}$/);
  assert.equal(json.nodes.length, 2);
  assert.equal(json.edges.length, 1);
  assert.deepEqual(json.truncated, { nodes: 0, edges: 0 });
  // Plain semantic DTO — not a Cytoscape-specific payload.
  assert.equal(json.elements, undefined);
  assert.equal(json.data, undefined);
  assert.equal(Array.isArray(json.nodes), true);
});

test('GET /api/graphify/view is truthful and stable when nothing is published', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-route-empty-'));
  const { res, json } = await get('/api/graphify/view?projectSlug=nous', root);
  assert.equal(res.statusCode, 200);
  assert.equal(json.state, 'empty');
  assert.equal(json.digest, null);
  assert.deepEqual(json.nodes, []);
  assert.deepEqual(json.edges, []);
  assert.equal(json.mayTreatAsPassProof, false);
});

test('malformed published graph returns a stable non-leaking error, never an empty graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-route-bad-'));
  writeGraph(root, 'nous', 'not json at all');
  const { res, json } = await get('/api/graphify/view?projectSlug=nous', root);
  assert.equal(res.statusCode, 409);
  assert.equal(json.state, undefined, 'a broken graph must not be presented as a view state');
  assert.equal(json.error.message, 'graphify_view_graph_unreadable');
  assert.doesNotMatch(res.body, /projects|runtime|graph\.json|Users|[A-Za-z]:\\\\/);
});

test('view route validates the slug and refuses caller-selected paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-route-slug-'));
  writeGraph(root, 'nous', JSON.stringify({ nodes: [{ id: 'x' }], links: [] }));

  for (const bad of ['../app', '..%2Fapp', 'a%20b', '']) {
    const { res, json } = await get(`/api/graphify/view?projectSlug=${bad}`, root);
    assert.equal(res.statusCode, 400, `slug "${bad}" must be rejected`);
    assert.equal(json.error.message, 'graphify_view_invalid_project');
  }

  // An absolute path parameter must not be honoured as a graph source.
  const { res: pathRes } = await get('/api/graphify/view?projectSlug=nous&path=C:\\Windows\\win.ini', root);
  assert.equal(pathRes.statusCode, 200);
  assert.doesNotMatch(pathRes.body, /win\.ini|Windows/);
});

test('view route is read-only: non-GET verbs are not handled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-route-verb-'));
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = new MockResponse();
    const handled = await routeProjectIntel(mockRequest(method, '/api/graphify/view?projectSlug=nous'), res as never, ctxFor(root));
    assert.equal(handled, false, `${method} /api/graphify/view must not be handled`);
  }
});
