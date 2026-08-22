import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GRAPHIFY_VIEW_MAX_EDGES,
  GRAPHIFY_VIEW_MAX_GRAPH_BYTES,
  GRAPHIFY_VIEW_MAX_NODES,
  graphifyViewDto,
} from '../graphify.js';

const integrationsDir = dirname(fileURLToPath(import.meta.url));

function writeGraph(root: string, slug: string, body: string): string {
  const dir = join(root, 'projects', slug, 'runtime', 'graphify');
  mkdirSync(dir, { recursive: true });
  const graphPath = join(dir, 'graph.json');
  writeFileSync(graphPath, body);
  return graphPath;
}

function tempRoot(tag: string): string {
  return mkdtempSync(join(tmpdir(), `graphify-view-${tag}-`));
}

function okView(result: ReturnType<typeof graphifyViewDto>) {
  assert.equal(result.ok, true, `expected ok view, got ${JSON.stringify(result)}`);
  if (!result.ok) throw new Error('unreachable');
  return result.view;
}

// --- (A) unsupported GRAPH_TREE.html product residue is gone -------------------

test('graphify integration carries no unsupported GRAPH_TREE html generation or probes', () => {
  const source = readFileSync(join(integrationsDir, '..', 'graphify.ts'), 'utf8');
  // The pinned CLI's `tree` command takes <node> and has no --output/--root/--label,
  // so the old HTML invocation could only ever fail into a swallowed catch.
  assert.doesNotMatch(source, /GRAPH_TREE\.html/, 'GRAPH_TREE.html probes must be removed');
  assert.doesNotMatch(source, /treeHtml/, 'treeHtml must be removed from status and build results');
  assert.doesNotMatch(source, /treePath|treeExists/, 'tree artifact paths must be removed');
  assert.doesNotMatch(source, /'tree'/, 'unsupported tree CLI invocation must be removed');
  // graph.json / report behavior is preserved.
  assert.match(source, /GRAPH_REPORT\.md/);
  assert.match(source, /reportExists/);
});

// --- (B) view DTO: source, state, digest, freshness ----------------------------

test('view reports live state, digest over exact graph bytes, and bounded shape', () => {
  const root = tempRoot('live');
  const body = JSON.stringify({
    nodes: [
      { id: 'src/a.ts', label: 'a', kind: 'file', path: 'src/a.ts' },
      { id: 'src/b.ts', label: 'b', kind: 'file', path: 'src/b.ts' },
    ],
    links: [{ source: 'src/a.ts', target: 'src/b.ts', kind: 'imports' }],
  });
  const graphPath = writeGraph(root, 'nous', body);

  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.state, 'live');
  assert.equal(view.projectSlug, 'nous');
  assert.equal(view.freshness, 'fresh');
  assert.equal(view.mayTreatAsPassProof, false);
  assert.ok(view.builtAt);

  const expected = createHash('sha256').update(readFileSync(graphPath)).digest('hex');
  assert.equal(view.digest, expected);
  assert.match(view.digest!, /^[0-9a-f]{64}$/, 'digest must be lowercase sha-256 hex');

  assert.deepEqual(view.nodes, [
    { id: 'src/a.ts', label: 'a', kind: 'file', path: 'src/a.ts' },
    { id: 'src/b.ts', label: 'b', kind: 'file', path: 'src/b.ts' },
  ]);
  assert.equal(view.edges.length, 1);
  assert.equal(view.edges[0].source, 'src/a.ts');
  assert.equal(view.edges[0].target, 'src/b.ts');
  assert.equal(view.edges[0].kind, 'imports');
  assert.ok(view.edges[0].id, 'edges need a deterministic id');
  assert.deepEqual(view.truncated, { nodes: 0, edges: 0 });
});

test('view returns a truthful empty state when no graph is published', () => {
  const root = tempRoot('empty');
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.state, 'empty');
  assert.equal(view.freshness, 'missing');
  assert.equal(view.digest, null);
  assert.equal(view.builtAt, null);
  assert.deepEqual(view.nodes, []);
  assert.deepEqual(view.edges, []);
  assert.deepEqual(view.truncated, { nodes: 0, edges: 0 });
  assert.equal(view.mayTreatAsPassProof, false);
});

test('view reports stale state for an aged published graph', () => {
  const root = tempRoot('stale');
  const graphPath = writeGraph(root, 'nous', JSON.stringify({ nodes: [{ id: 'n1' }], links: [] }));
  const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  utimesSync(graphPath, eightDaysAgo, eightDaysAgo);

  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.state, 'stale');
  assert.equal(view.freshness, 'stale_risk');
  assert.equal(view.nodes.length, 1);
});

// --- (B) malformed / oversized must not look empty -----------------------------

test('malformed graph does not look empty and returns a stable non-leaking reason', () => {
  const root = tempRoot('malformed');
  writeGraph(root, 'nous', '{ this is not json ');
  const result = graphifyViewDto(root, 'nous');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'graphify_view_graph_unreadable');
  assert.doesNotMatch(JSON.stringify(result), /projects|runtime|graph\.json|[A-Za-z]:\\/, 'reason must not leak paths');
});

test('graph with non-array nodes is unreadable rather than silently empty', () => {
  const root = tempRoot('shape');
  writeGraph(root, 'nous', JSON.stringify({ nodes: 'nope', links: [] }));
  const result = graphifyViewDto(root, 'nous');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'graphify_view_graph_unreadable');
});

test('oversized graph bytes are refused before parsing', () => {
  const root = tempRoot('oversize');
  const filler = 'x'.repeat(1024);
  const nodes = [];
  // Exceed the byte ceiling without relying on node count.
  for (let i = 0; nodes.length * filler.length < GRAPHIFY_VIEW_MAX_GRAPH_BYTES + 1024; i += 1) {
    nodes.push({ id: `n${i}`, label: filler });
  }
  writeGraph(root, 'nous', JSON.stringify({ nodes, links: [] }));
  const result = graphifyViewDto(root, 'nous');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'graphify_view_graph_too_large');
});

// --- (B) project isolation -----------------------------------------------------

test('view rejects traversal and malformed slugs instead of laundering them', () => {
  const root = tempRoot('slug');
  writeGraph(root, 'nous', JSON.stringify({ nodes: [{ id: 'secret' }], links: [] }));
  for (const bad of ['../app', '..\\app', 'a/../../app', '', '   ', 'a b', 'a'.repeat(200)]) {
    const result = graphifyViewDto(root, bad);
    assert.equal(result.ok, false, `slug "${bad}" must be rejected`);
    if (result.ok) throw new Error('unreachable');
    assert.equal(result.reason, 'graphify_view_invalid_project');
  }
});

test('view cannot use an unregistered slug to read another project graph', () => {
  const root = tempRoot('isolation');
  writeGraph(root, 'alpha', JSON.stringify({ nodes: [{ id: 'alpha-only' }], links: [] }));
  const result = graphifyViewDto(root, 'alpha');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'graphify_view_invalid_project');
  assert.doesNotMatch(JSON.stringify(result), /alpha-only/);
});

// --- (B) caps, truncation, edge filtering, determinism -------------------------

test('nodes and edges are capped deterministically with honest truncation counts', () => {
  const root = tempRoot('caps');
  const nodes = [];
  const links = [];
  const total = GRAPHIFY_VIEW_MAX_NODES + 25;
  for (let i = 0; i < total; i += 1) {
    const id = `n${String(i).padStart(5, '0')}`;
    nodes.push({ id, label: id, kind: 'file', path: `src/${id}.ts` });
  }
  // Dense edges between the lowest-sorted nodes so the edge cap is exercised too.
  for (let i = 0; links.length < GRAPHIFY_VIEW_MAX_EDGES + 40; i += 1) {
    for (let j = 1; j <= 4 && links.length < GRAPHIFY_VIEW_MAX_EDGES + 40; j += 1) {
      links.push({
        source: `n${String(i).padStart(5, '0')}`,
        target: `n${String(i + j).padStart(5, '0')}`,
        kind: `k${j}`,
      });
    }
  }
  writeGraph(root, 'nous', JSON.stringify({ nodes, links }));

  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.nodes.length, GRAPHIFY_VIEW_MAX_NODES);
  assert.equal(view.truncated.nodes, total - GRAPHIFY_VIEW_MAX_NODES);
  assert.ok(view.edges.length <= GRAPHIFY_VIEW_MAX_EDGES);
  assert.ok(view.truncated.edges > 0, 'edge cap overflow must be reported');

  // Deterministic ordering and repeatability.
  const again = okView(graphifyViewDto(root, 'nous'));
  assert.deepEqual(again.nodes, view.nodes);
  assert.deepEqual(again.edges, view.edges);
  const ids = view.nodes.map((n) => n.id);
  assert.deepEqual(ids, [...ids].sort());
  const edgeIds = view.edges.map((e) => e.id);
  assert.equal(new Set(edgeIds).size, edgeIds.length, 'edge ids must be unique');
});

test('edges referencing omitted nodes are omitted', () => {
  const root = tempRoot('edges');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{ id: 'kept-a' }, { id: 'kept-b' }],
    links: [
      { source: 'kept-a', target: 'kept-b', kind: 'imports' },
      { source: 'kept-a', target: 'ghost', kind: 'imports' },
      { source: 'ghost', target: 'kept-b', kind: 'imports' },
      { source: 'ghost', target: 'phantom', kind: 'imports' },
    ],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.edges.length, 1);
  assert.equal(view.edges[0].source, 'kept-a');
  assert.equal(view.edges[0].target, 'kept-b');
  const kept = new Set(view.nodes.map((n) => n.id));
  for (const edge of view.edges) {
    assert.ok(kept.has(edge.source) && kept.has(edge.target));
  }
  assert.doesNotMatch(JSON.stringify(view), /ghost|phantom/);
  // Dangling/duplicate edges are reflected in the edge truncation tally.
  assert.equal(view.truncated.edges, 3, 'dropped edges must be reflected in truncated.edges');
});

test('edges connecting truncated-away nodes are counted as edge truncation', () => {
  const root = tempRoot('edge-trunc');
  const total = GRAPHIFY_VIEW_MAX_NODES + 2;
  const nodes: { id: string }[] = [];
  const links: { source: string; target: string; kind: string }[] = [];
  for (let i = 0; i < total; i += 1) {
    const id = `n${String(i).padStart(5, '0')}`;
    nodes.push({ id });
    // An edge to a node that will be truncated away when the node cap bites.
    links.push({ source: id, target: `n${String(total).padStart(5, '0')}`, kind: 'k' });
  }
  writeGraph(root, 'nous', JSON.stringify({ nodes, links }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.nodes.length, GRAPHIFY_VIEW_MAX_NODES);
  assert.equal(view.edges.length, 0, 'all edges point to a truncated-away node');
  assert.ok(view.truncated.edges >= total, 'edge truncation must account for truncated-node edges');
});

// RED: verify combined truncation reports SUM (cap overflow + dropped edges), not Math.max().
test('combined truncation reports sum of cap overflow and dropped edges', () => {
  const root = tempRoot('combined-trunc');
  // Build nodes including one that will be truncated away
  const nodes = Array.from({ length: GRAPHIFY_VIEW_MAX_NODES + 1 }, (_, i) => ({ id: `n${String(i).padStart(5, '0')}` }));
  const validIds = Array.from({ length: GRAPHIFY_VIEW_MAX_NODES }, (_, i) => `n${String(i).padStart(5, '0')}`);
  const truncatedNodeId = `n${String(GRAPHIFY_VIEW_MAX_NODES + 1).padStart(5, '0')}`;

  // Generate unique valid edges: use (i, i+GRAPHIFY_VIEW_MAX_NODES) pattern that doesn't wrap.
  // With 500 valid nodes, we can make unique edges n0→n1, n0→n2, ... using ordered pairs.
  // Simpler: use 501 unique source nodes + 2 distinct target/kind combos = 1002 unique valid edges.
  const linksArr: Array<{ source: string; target: string; kind: string }> = [];
  // Each source node gets exactly 2 edges: to next node (kind 'a') and prev node (kind 'b')
  // That gives 500*2 = 1000 unique edges. Then add 30 more with kind 'c'.
  for (let i = 0; i < GRAPHIFY_VIEW_MAX_NODES; i += 1) {
    const src = validIds[i];
    const next = validIds[(i + 1) % GRAPHIFY_VIEW_MAX_NODES];
    linksArr.push({ source: src, target: next, kind: 'a' });
    const prev = validIds[(i - 1 + GRAPHIFY_VIEW_MAX_NODES) % GRAPHIFY_VIEW_MAX_NODES];
    linksArr.push({ source: src, target: prev, kind: 'b' });
  }
  // 30 more unique edges using kind 'c'
  for (let i = 0; i < 30; i += 1) {
    const src = validIds[i];
    const tgt = validIds[(i + 100) % GRAPHIFY_VIEW_MAX_NODES];
    linksArr.push({ source: src, target: tgt, kind: 'c' });
  }
  // 5 edges to truncated node → dropped due to node omission
  for (let i = 0; i < 5; i += 1) {
    linksArr.push({ source: validIds[i], target: truncatedNodeId, kind: 'trunc' });
  }
  // 6 duplicate edges on same id pair → 5 duplicates dropped (1 survives)
  for (let i = 0; i < 6; i += 1) {
    linksArr.push({ source: validIds[0], target: validIds[1], kind: 'dup' });
  }

  writeGraph(root, 'nous', JSON.stringify({ nodes, links: linksArr }));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.nodes.length, GRAPHIFY_VIEW_MAX_NODES);
  assert.equal(view.truncated.nodes, 1);
  assert.ok(view.edges.length <= GRAPHIFY_VIEW_MAX_EDGES, 'edge count must not exceed cap');

  // Expected: 1031 valid unique edges before cap, 5 omitted, 5 dupes dropped.
  // Cap overflow = 1031 - 1000 = 31. Total truncation = 31 + 5 + 5 = 41.
  const expectedTruncatedEdges = 31 + 5 + 5;
  assert.equal(view.truncated.edges, expectedTruncatedEdges,
    `truncated.edges must equal sum of 31(cap) + 5(omitted) + 5(dups) = ${expectedTruncatedEdges}, got ${view.truncated.edges}`);
});

// --- (B) no raw / path / secret leakage ---------------------------------------

test('only allowlisted scalar fields survive; nested metadata and secrets are dropped', () => {
  const root = tempRoot('allowlist');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{
      id: 'src/a.ts',
      label: 'a',
      kind: 'file',
      path: 'src/a.ts',
      secretToken: 'sk-live-should-not-appear',
      metadata: { apiKey: 'AKIAsomethingsecret', nested: { deep: 'deep-secret' } },
      source: 'const password = "hunter2";',
      loc: 42,
    }],
    links: [{
      source: 'src/a.ts',
      target: 'src/a.ts',
      kind: 'self',
      metadata: { note: 'edge-secret' },
      raw: 'raw-edge-body',
    }],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.deepEqual(Object.keys(view.nodes[0]).sort(), ['id', 'kind', 'label', 'path']);
  const serialized = JSON.stringify(view);
  for (const leak of ['sk-live', 'AKIA', 'deep-secret', 'hunter2', 'edge-secret', 'raw-edge-body', 'secretToken']) {
    assert.equal(serialized.includes(leak), false, `view leaked "${leak}"`);
  }
  assert.deepEqual(Object.keys(view.edges[0]).sort(), ['id', 'kind', 'source', 'target']);
});

test('absolute, traversal, and control-character paths are dropped from nodes', () => {
  const root = tempRoot('paths');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: 'abs', path: 'C:\\Users\\secret\\app\\a.ts' },
      { id: 'posixabs', path: '/etc/passwd' },
      { id: 'trav', path: '../../outside/x.ts' },
      { id: 'ctrl', path: 'src/a\u0000.ts' },
      { id: 'good', path: 'src/good.ts' },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.abs.path, undefined);
  assert.equal(byId.posixabs.path, undefined);
  assert.equal(byId.trav.path, undefined);
  assert.equal(byId.ctrl.path, undefined);
  assert.equal(byId.good.path, 'src/good.ts');
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, /C:\\\\Users|etc\/passwd|\.\.\//);
});

test('over-long fields are dropped rather than emitted unbounded', () => {
  const root = tempRoot('bounds');
  const huge = 'z'.repeat(5000);
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: huge, label: 'dropped-because-id-too-long' },
      { id: 'ok', label: huge, kind: huge, path: huge },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.nodes.length, 1, 'node with an over-long id must be dropped');
  const node = view.nodes[0];
  assert.equal(node.id, 'ok');
  assert.ok(node.label.length < 500);
  assert.ok(node.kind.length < 500);
  assert.equal(node.path, undefined);
  assert.doesNotMatch(JSON.stringify(view), /z{500}/);
});

test('kind stays graphify structural vocabulary and never asserts semantic authority', () => {
  const root = tempRoot('kind');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{ id: 'n1', kind: 'file' }, { id: 'n2' }],
    links: [{ source: 'n1', target: 'n2' }],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.nodes[0].kind, 'file');
  assert.ok(view.nodes[1].kind, 'missing kind must get a neutral structural fallback');
  assert.ok(view.edges[0].kind, 'missing edge kind must get a neutral structural fallback');
  assert.equal(view.mayTreatAsPassProof, false);
  // Nothing in the DTO may claim acceptance/PASS semantics.
  assert.doesNotMatch(JSON.stringify(view), /"(pass|accepted|verified|approved)":\s*true/i);
});
