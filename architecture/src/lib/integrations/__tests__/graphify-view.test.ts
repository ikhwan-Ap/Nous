import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GRAPHIFY_VIEW_MAX_COMMUNITIES,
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
  // The decomposition moved view/MCP/notes implementation into siblings, so the
  // residue scan covers the facade AND every module it is composed of: a probe
  // reintroduced in any one of them is the same regression.
  const sources = ['graphify.ts', 'graphify-artifacts.ts', 'graphify-view.ts', 'graphify-mcp.ts', 'graphify-notes.ts']
    .map((f) => readFileSync(join(integrationsDir, '..', f), 'utf8'))
    .join('\n');
  // The pinned CLI's `tree` command takes <node> and has no --output/--root/--label,
  // so the old HTML invocation could only ever fail into a swallowed catch.
  assert.doesNotMatch(sources, /GRAPH_TREE\.html/, 'GRAPH_TREE.html probes must be removed');
  assert.doesNotMatch(sources, /treeHtml/, 'treeHtml must be removed from status and build results');
  assert.doesNotMatch(sources, /treePath|treeExists/, 'tree artifact paths must be removed');
  assert.doesNotMatch(sources, /'tree'/, 'unsupported tree CLI invocation must be removed');
  // graph.json / report behavior is preserved.
  assert.match(sources, /GRAPH_REPORT\.md/);
  assert.match(sources, /reportExists/);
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

// --- (C) the real @sentropic/graphify 0.15 producer schema ----------------------

/**
 * Verbatim `toJson` output from @sentropic/graphify 0.17.1, captured from a real
 * `graphify update` run over a two-file TypeScript source tree.
 *
 * This is the schema the view DTO actually has to read. Nodes carry
 * `file_type` + `source_file` (with `node_type` only when an ontology profile
 * stamps one); links carry `relation` + `confidence`. There is no `kind`
 * anywhere, no `path` on nodes, and no `label`/`type` on links — the three
 * fields the DTO previously assumed. Reading the producer through those
 * synthetic names yields the neutral fallbacks and silently drops every path,
 * which is indistinguishable from an untyped graph.
 */
const PRODUCER_GRAPH = {
  directed: false,
  multigraph: false,
  graph: { community_labels: { '0': 'Community 0', '1': 'Community 1' } },
  topology_signature: 'n=4;e=4;a,a_main,b,b_helper',
  nodes: [
    { id: 'a', label: 'a.ts', file_type: 'code', source_file: 'src/a.ts', source_location: 'L1', community: 0, community_name: 'Community 0' },
    { id: 'a_main', label: 'main()', file_type: 'code', source_file: 'src/a.ts', source_location: 'L3', community: 0, community_name: 'Community 0' },
    { id: 'b', label: 'b.ts', file_type: 'code', source_file: 'src/b.ts', source_location: 'L1', community: 1, community_name: 'Community 1' },
    { id: 'b_helper', label: 'helper()', file_type: 'code', source_file: 'src/b.ts', source_location: 'L1', community: 1, community_name: 'Community 1' },
  ],
  links: [
    { source: 'a', target: 'a_main', relation: 'contains', confidence: 'EXTRACTED', source_file: 'src/a.ts', source_location: 'L3', weight: 1, _src: 'a', _tgt: 'a_main', confidence_score: 1 },
    { source: 'a', target: 'b', relation: 'imports_from', confidence: 'EXTRACTED', source_file: 'src/a.ts', source_location: 'L1', weight: 1, _src: 'a', _tgt: 'b', confidence_score: 1 },
    { source: 'a', target: 'b_helper', relation: 'imports', confidence: 'EXTRACTED', source_file: 'src/a.ts', source_location: 'L1', weight: 1, _src: 'a', _tgt: 'b_helper', confidence_score: 1 },
    { source: 'b', target: 'b_helper', relation: 'contains', confidence: 'EXTRACTED', source_file: 'src/b.ts', source_location: 'L1', weight: 1, _src: 'b', _tgt: 'b_helper', confidence_score: 1 },
  ],
  hyperedges: [],
};

test('producer source_file is mapped to the DTO path field, not dropped', () => {
  const root = tempRoot('producer-path');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const view = okView(graphifyViewDto(root, 'nous'));

  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.a.path, 'src/a.ts', 'source_file must populate path');
  assert.equal(byId.a_main.path, 'src/a.ts');
  assert.equal(byId.b.path, 'src/b.ts');
  assert.equal(byId.b_helper.path, 'src/b.ts');
  assert.equal(
    view.nodes.every((n) => n.path !== undefined),
    true,
    'no producer node may lose its file binding',
  );
});

test('producer file_type / node_type is mapped to the DTO kind, never the neutral fallback', () => {
  const root = tempRoot('producer-kind');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const view = okView(graphifyViewDto(root, 'nous'));

  // Every node in this fixture is file_type "code" and carries no node_type.
  assert.deepEqual([...new Set(view.nodes.map((n) => n.kind))], ['code']);
  assert.equal(
    view.nodes.some((n) => n.kind === 'node'),
    false,
    'the structural fallback must not mask a file_type the producer supplied',
  );
});

test('an ontology node_type outranks the coarse file_type for the DTO kind', () => {
  const root = tempRoot('producer-nodetype');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: 'c1', label: 'abc123', file_type: 'code', source_file: 'src/x.ts', node_type: 'Commit' },
      { id: 'f1', label: 'x.ts', file_type: 'code', source_file: 'src/x.ts' },
    ],
    links: [{ source: 'c1', target: 'f1', relation: 'MODIFIES', confidence: 'EXTRACTED', source_file: 'src/x.ts' }],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.c1.kind, 'Commit', 'the specific ontology type wins over the corpus classification');
  assert.equal(byId.f1.kind, 'code', 'a node without node_type falls back to file_type');
  assert.equal(view.edges[0].kind, 'MODIFIES');
});

test('producer link relation is mapped to the DTO edge kind, never the neutral fallback', () => {
  const root = tempRoot('producer-relation');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.edges.length, 4, 'every producer link must survive');
  assert.deepEqual(
    [...new Set(view.edges.map((e) => e.kind))].sort(),
    ['contains', 'imports', 'imports_from'],
    'relation must supply the edge kind',
  );
  assert.equal(
    view.edges.some((e) => e.kind === 'edge'),
    false,
    'the structural fallback must not mask a relation the producer supplied',
  );
  // Relations that differ must not collapse into one deduplicated edge.
  const a = view.edges.filter((e) => e.source === 'a');
  assert.equal(a.length, 3);
});

test('producer graph stays bounded: only allowlisted fields survive the mapping', () => {
  const root = tempRoot('producer-allowlist');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const view = okView(graphifyViewDto(root, 'nous'));

  // `community` is the producer's numeric community id, deliberately admitted so
  // the pane can group nodes without a second contract. It stays an exact
  // allowlist: the id is a bounded integer, never the producer's label string.
  assert.deepEqual(Object.keys(view.nodes[0]).sort(), ['community', 'id', 'kind', 'label', 'path']);
  assert.deepEqual(Object.keys(view.edges[0]).sort(), ['id', 'kind', 'source', 'target']);
  assert.equal(typeof view.nodes[0].community, 'number');
  // Producer-only provenance/telemetry must not ride along into the view.
  const serialized = JSON.stringify(view);
  for (const extra of ['community_name', 'source_location', 'confidence_score', 'EXTRACTED', '_src', '_tgt', 'topology_signature']) {
    assert.equal(serialized.includes(extra), false, `view leaked producer field "${extra}"`);
  }
  assert.equal(view.mayTreatAsPassProof, false);
});

test('producer path bounds hold: absolute, traversal, and over-long source_file are refused', () => {
  const root = tempRoot('producer-bounds');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: 'abs', label: 'abs', file_type: 'code', source_file: 'C:\\Users\\secret\\a.ts' },
      { id: 'posix', label: 'posix', file_type: 'code', source_file: '/etc/passwd' },
      { id: 'trav', label: 'trav', file_type: 'code', source_file: '../../outside/x.ts' },
      { id: 'huge', label: 'huge', file_type: 'code', source_file: `src/${'z'.repeat(5000)}.ts` },
      { id: 'good', label: 'good', file_type: 'code', source_file: 'src/good.ts' },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.abs.path, undefined);
  assert.equal(byId.posix.path, undefined);
  assert.equal(byId.trav.path, undefined);
  assert.equal(byId.huge.path, undefined);
  assert.equal(byId.good.path, 'src/good.ts');
  // A refused path must not downgrade the node's kind or leak the rejected value.
  assert.equal(byId.abs.kind, 'code');
  assert.doesNotMatch(JSON.stringify(view), /Users|etc\/passwd|\.\.\/|z{500}/);
});

test('producer mapping is deterministic and repeatable', () => {
  const root = tempRoot('producer-determinism');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const first = okView(graphifyViewDto(root, 'nous'));
  const second = okView(graphifyViewDto(root, 'nous'));
  assert.deepEqual(second.nodes, first.nodes);
  assert.deepEqual(second.edges, first.edges);
  assert.equal(second.digest, first.digest);
  const ids = first.nodes.map((n) => n.id);
  assert.deepEqual(ids, [...ids].sort());
});

test('legacy kind/path graphs still read correctly after the producer mapping', () => {
  // Graphs written by the older 0.8.x binary remain on disk; the producer-shaped
  // read must extend the field chain rather than replace it.
  const root = tempRoot('producer-legacy');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{ id: 'src/a.ts', label: 'a', kind: 'file', path: 'src/a.ts' }],
    links: [{ source: 'src/a.ts', target: 'src/a.ts', kind: 'imports' }],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.nodes[0].kind, 'file');
  assert.equal(view.nodes[0].path, 'src/a.ts');
  assert.equal(view.edges[0].kind, 'imports');
});

// --- (D) adapter provenance sentinels are not file paths ------------------------

/**
 * The git / gh / conversations adapters stamp `source_file` with a fixed adapter
 * token rather than a real path (0.17.1 `commitNode`, `branchNode`, `prNode`,
 * and the conversations builder all emit a literal). Those tokens pass the
 * relative-path bounds, so rendering them as `path` would tell an operator that
 * a repository file named `git` exists. They are provenance, so the DTO must
 * leave `path` absent — a genuine `src/git.ts` is unaffected because the
 * sentinel is the whole value, never a prefix.
 */
test('adapter provenance sentinels never masquerade as a repository path', () => {
  const root = tempRoot('sentinel-path');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: 'commit:abc', label: 'abc1234 fix', file_type: 'concept', source_file: 'git', node_type: 'Commit' },
      { id: 'branch:main', label: 'main', file_type: 'concept', source_file: 'git', node_type: 'Branch' },
      { id: 'pr:12', label: '#12 add', file_type: 'concept', source_file: 'gh', node_type: 'PullRequest' },
      { id: 'conv:1', label: 'Conversations', file_type: 'rationale', source_file: 'conversations' },
      { id: 'real', label: 'git.ts', file_type: 'code', source_file: 'src/git.ts' },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));

  assert.equal(byId['commit:abc'].path, undefined, 'the git sentinel is provenance, not a path');
  assert.equal(byId['branch:main'].path, undefined);
  assert.equal(byId['pr:12'].path, undefined, 'the gh sentinel is provenance, not a path');
  assert.equal(byId['conv:1'].path, undefined, 'the conversations sentinel is provenance, not a path');
  // A real file whose path merely begins with the token keeps its binding.
  assert.equal(byId.real.path, 'src/git.ts', 'a genuine path must not be filtered by prefix');

  // Filtering the path must not downgrade the node or drop it from the view.
  assert.equal(byId['commit:abc'].kind, 'Commit', 'a filtered path must not cost the node its kind');
  assert.equal(view.nodes.length, 5, 'a sentinel path is dropped, never the node');
});

// --- (E) bounded community metadata computed before truncation ------------------

/**
 * Communities are producer truth (`node.community` + `graph.community_labels`),
 * so the digest already covers them. The count and each community's size must be
 * computed over the WHOLE parsed graph, before the node/edge caps run — otherwise
 * a truncated payload reports the caps' shape and reads as the full graph.
 */
test('community metadata is bounded, digest-covered, and read from the producer schema', () => {
  const root = tempRoot('communities');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.communities.total, 2, 'the producer graph carries two communities');
  assert.deepEqual(
    view.communities.items.map((c) => ({ id: c.id, label: c.label, size: c.size, present: c.present })),
    [
      { id: 0, label: 'Community 0', size: 2, present: 2 },
      { id: 1, label: 'Community 1', size: 2, present: 2 },
    ],
    'each community reports its producer label and true membership size',
  );
  assert.equal(view.communities.omitted, 0, 'nothing is omitted from a graph under the caps');
  assert.equal(view.communities.membershipComplete, true);

  // Nodes carry their community so the pane can group without a second contract.
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.a.community, 0);
  assert.equal(byId.b.community, 1);
  assert.equal(view.mayTreatAsPassProof, false);
});

test('a graph without communities reports an honest empty, never an invented single cluster', () => {
  const root = tempRoot('communities-none');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [{ id: 'a', label: 'a', file_type: 'code', source_file: 'src/a.ts' }],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  assert.equal(view.communities.total, 0, 'absent community data is zero communities, not one');
  assert.deepEqual(view.communities.items, []);
  assert.equal(view.communities.omitted, 0);
  assert.equal(view.communities.membershipComplete, true);
  assert.equal(view.nodes[0].community, undefined, 'a node without a community must not be assigned one');
});

test('community truth is computed before truncation and discloses omitted membership', () => {
  // One community per 10 nodes, well past the node cap. Truth is the whole graph;
  // the payload is capped. The two must be separately reported.
  const nodes: Array<Record<string, unknown>> = [];
  const total = GRAPHIFY_VIEW_MAX_NODES + 40;
  for (let i = 0; i < total; i += 1) {
    const community = Math.floor(i / 10);
    nodes.push({
      // Zero-padded so the deterministic id sort matches creation order.
      id: `src/f${String(i).padStart(4, '0')}.ts`,
      label: `f${i}`,
      file_type: 'code',
      source_file: `src/f${String(i).padStart(4, '0')}.ts`,
      community,
      community_name: `Community ${community}`,
    });
  }
  const root = tempRoot('communities-truncated');
  writeGraph(root, 'nous', JSON.stringify({ nodes, links: [] }));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.nodes.length, GRAPHIFY_VIEW_MAX_NODES, 'the payload is still capped');
  assert.equal(view.truncated.nodes, 40);

  // Truth: every community in the graph, sized over all its members.
  assert.equal(view.communities.total, Math.ceil(total / 10), 'count is graph truth, not payload shape');
  assert.equal(
    view.communities.items.reduce((sum, c) => sum + c.size, 0),
    total,
    'sizes must sum to the whole graph, proving they precede truncation',
  );

  // Honesty: the truncated payload must not read as complete membership.
  assert.equal(view.communities.membershipComplete, false,
    'a truncated payload must never claim complete membership');
  const rendered = view.communities.items.reduce((sum, c) => sum + c.present, 0);
  assert.equal(rendered, GRAPHIFY_VIEW_MAX_NODES, 'present counts only what the payload actually carries');
  assert.equal(view.communities.omitted, total - GRAPHIFY_VIEW_MAX_NODES,
    'omitted membership is reported explicitly, not left to be inferred');

  // At least one community must be visibly partial rather than silently shrunk.
  assert.ok(
    view.communities.items.some((c) => c.present < c.size),
    'a partially rendered community must disclose that it is partial',
  );
});

test('the community list is itself bounded and discloses its own truncation', () => {
  // One community per node: far more communities than any list should emit.
  const nodes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 400; i += 1) {
    nodes.push({
      id: `src/f${String(i).padStart(4, '0')}.ts`,
      label: `f${i}`,
      file_type: 'code',
      source_file: `src/f${String(i).padStart(4, '0')}.ts`,
      community: i,
    });
  }
  const root = tempRoot('communities-cap');
  writeGraph(root, 'nous', JSON.stringify({ nodes, links: [] }));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.communities.total, 400, 'the count stays truthful past the list cap');
  assert.ok(view.communities.items.length <= GRAPHIFY_VIEW_MAX_COMMUNITIES,
    'the emitted list must be bounded');
  assert.equal(view.communities.items.length, GRAPHIFY_VIEW_MAX_COMMUNITIES);
  assert.equal(view.communities.truncated, 400 - GRAPHIFY_VIEW_MAX_COMMUNITIES,
    'a capped community list must say how many it left out');
  // Deterministic selection: largest first, ties broken by id.
  const ids = view.communities.items.map((c) => c.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'equal-sized communities are ordered by id');
});

test('omitted membership counts communities beyond the emitted community list cap', () => {
  const total = GRAPHIFY_VIEW_MAX_NODES + 50;
  const nodes = Array.from({ length: total }, (_, index) => ({
    id: `src/f${String(index).padStart(4, '0')}.ts`,
    label: `f${index}`,
    file_type: 'code',
    source_file: `src/f${String(index).padStart(4, '0')}.ts`,
    community: index,
  }));
  const root = tempRoot('communities-omitted-beyond-list');
  writeGraph(root, 'nous', JSON.stringify({ nodes, links: [] }));
  const view = okView(graphifyViewDto(root, 'nous'));

  assert.equal(view.communities.items.length, GRAPHIFY_VIEW_MAX_COMMUNITIES);
  assert.equal(view.truncated.nodes, 50);
  assert.equal(view.communities.omitted, 50,
    'omitted membership must include communities excluded from the bounded list');
  assert.equal(view.communities.membershipComplete, false);
});

test('community labels are bounded scalars and hostile labels are refused, not rendered', () => {
  const root = tempRoot('communities-hostile');
  writeGraph(root, 'nous', JSON.stringify({
    graph: {
      community_labels: {
        '0': 'Auth',
        '1': `${'x'.repeat(5000)}`,
        '2': 'bad' + String.fromCharCode(0) + 'label',
      },
    },
    nodes: [
      { id: 'a', label: 'a', file_type: 'code', source_file: 'src/a.ts', community: 0 },
      { id: 'b', label: 'b', file_type: 'code', source_file: 'src/b.ts', community: 1 },
      { id: 'c', label: 'c', file_type: 'code', source_file: 'src/c.ts', community: 2 },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byCid = Object.fromEntries(view.communities.items.map((c) => [c.id, c]));

  assert.equal(byCid[0].label, 'Auth', 'a sound producer label survives');
  assert.equal(byCid[1].label, null, 'an over-long label is refused rather than truncated into a claim');
  assert.equal(byCid[2].label, null, 'a control-character label is refused');
  // Refusing a label must not lose the community itself.
  assert.equal(view.communities.total, 3);
  assert.equal(byCid[1].size, 1);
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, /x{500}/, 'a refused over-long label must not leak');
  assert.equal(serialized.includes('badlabel'), false, 'a refused control-character label must not leak');
});

test('a non-integer or negative community id is refused rather than laundered', () => {
  const root = tempRoot('communities-badid');
  writeGraph(root, 'nous', JSON.stringify({
    nodes: [
      { id: 'a', label: 'a', file_type: 'code', source_file: 'src/a.ts', community: 0 },
      { id: 'b', label: 'b', file_type: 'code', source_file: 'src/b.ts', community: -1 },
      { id: 'c', label: 'c', file_type: 'code', source_file: 'src/c.ts', community: 1.5 },
      { id: 'd', label: 'd', file_type: 'code', source_file: 'src/d.ts', community: 'two' },
    ],
    links: [],
  }));
  const view = okView(graphifyViewDto(root, 'nous'));
  const byId = Object.fromEntries(view.nodes.map((n) => [n.id, n]));
  assert.equal(byId.a.community, 0);
  for (const id of ['b', 'c', 'd']) {
    assert.equal(byId[id].community, undefined, `node ${id} carries an unusable community id`);
  }
  assert.equal(view.communities.total, 1, 'only the sound community counts');
});

test('community metadata is deterministic across repeated reads', () => {
  const root = tempRoot('communities-determinism');
  writeGraph(root, 'nous', JSON.stringify(PRODUCER_GRAPH));
  const first = okView(graphifyViewDto(root, 'nous'));
  const second = okView(graphifyViewDto(root, 'nous'));
  assert.deepEqual(second.communities, first.communities);
  assert.equal(second.digest, first.digest, 'communities ride the same digest-covered bytes');
});
