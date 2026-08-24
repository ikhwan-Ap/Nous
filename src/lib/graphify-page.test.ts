import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DASH,
  activateDisabled,
  buildGraphifyModel,
  graphElements,
  graphLegend,
  graphSummary,
  kindStyle,
  nodeConnections,
  nodeContents,
  nodeSelection,
  type GraphifyInput,
  type GraphifyViewDto,
} from '../pages/graphify/graphify-model';

const srcDir = join(process.cwd(), 'src');
const readPage = () => readFileSync(join(srcDir, 'pages', 'graphify', 'index.tsx'), 'utf8');
const readGraphView = () => readFileSync(join(srcDir, 'pages', 'graphify', 'GraphView.tsx'), 'utf8');

const viewDto = (over: Partial<GraphifyViewDto> = {}): GraphifyViewDto => ({
  state: 'live',
  projectSlug: 'hermes',
  digest: 'sha256:abcdef0123456789',
  builtAt: '2026-08-22T09:00:00.000Z',
  freshness: 'fresh',
  nodes: [
    { id: 'a', label: 'A', kind: 'module', path: 'src/a.ts' },
    { id: 'b', label: 'B', kind: 'test' },
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b', kind: 'imports' }],
  truncated: { nodes: 0, edges: 0 },
  mayTreatAsPassProof: false,
  ...over,
});

const input = (over: Partial<GraphifyInput> = {}): GraphifyInput => ({
  activeProject: 'hermes',
  projects: { data: { projects: [{ slug: 'hermes', label: 'Hermes' }, { slug: 'other', label: 'Other' }] } },
  status: {
    data: {
      available: true,
      version: '0.15.0',
      nodes: 2,
      edges: 1,
      communities: 1,
      freshness: 'fresh',
      builtAt: '2026-08-22T09:00:00.000Z',
      ageHours: 2,
    },
  },
  view: { data: viewDto() },
  ...over,
});

const kpi = (model: ReturnType<typeof buildGraphifyModel>, label: string) => {
  const found = model.kpis.find((k) => k.label === label);
  assert.ok(found, `expected a KPI labelled ${label}`);
  return found;
};

const row = (model: ReturnType<typeof buildGraphifyModel>, label: string) => {
  const found = model.status.rows.find((r) => r.label === label);
  assert.ok(found, `expected a status row labelled ${label}`);
  return found;
};

test('absent structural metrics render as an em dash, never an invented zero', () => {
  const model = buildGraphifyModel(
    input({ status: { data: { available: true, version: null } } }),
  );
  for (const label of ['Nodes', 'Edges', 'Communities']) {
    assert.equal(row(model, label).value, DASH, `${label} must not fabricate a count`);
  }
  assert.equal(row(model, 'Version').value, DASH);
  assert.equal(kpi(model, 'Nodes').value, DASH);
});

test('an explicit zero count is reported as zero and reads as empty, not as missing data', () => {
  const model = buildGraphifyModel(
    input({ status: { data: { available: true, version: '0.15.0', nodes: 0, edges: 0 } } }),
  );
  assert.equal(row(model, 'Nodes').value, '0');
  assert.equal(model.status.state, 'empty');
});

test('a missing Graphify binary is a capability gap, reported as unavailable', () => {
  const model = buildGraphifyModel(
    input({ status: { data: { available: false, version: null, error: 'binary not detected' } } }),
  );
  assert.equal(model.status.state, 'unavailable');
  assert.match(model.status.detail, /binary not detected/);
});

test('freshness and the native lifecycle flag each surface a stale structure index', () => {
  const byFreshness = buildGraphifyModel(
    input({ status: { data: { available: true, version: '1', nodes: 5, freshness: 'stale' } } }),
  );
  assert.equal(byFreshness.status.state, 'stale');

  const byLifecycle = buildGraphifyModel(
    input({
      status: {
        data: { available: true, version: '1', nodes: 5, freshness: 'fresh', lifecycleStale: true },
      },
    }),
  );
  assert.equal(byLifecycle.status.state, 'stale');
});

test('a missing graph build reads as empty rather than as a broken integration', () => {
  const model = buildGraphifyModel(
    input({ status: { data: { available: true, version: '1', freshness: 'missing' } } }),
  );
  assert.equal(model.status.state, 'empty');
});

test('project registry states are distinct: loading, empty, unavailable, and error', () => {
  assert.equal(buildGraphifyModel(input({ projects: { loading: true } })).projects.state, 'loading');
  assert.equal(buildGraphifyModel(input({ projects: { data: { projects: [] } } })).projects.state, 'empty');
  assert.equal(buildGraphifyModel(input({ projects: {} })).projects.state, 'unavailable');
  assert.equal(
    buildGraphifyModel(input({ projects: { error: 'registry down' } })).projects.state,
    'error',
  );
});

test('a loading feed reports its loading state, never an invented zero or a healthy claim', () => {
  const model = buildGraphifyModel(
    input({ projects: { loading: true }, status: { loading: true }, view: { loading: true } }),
  );
  assert.equal(model.projects.state, 'loading');
  assert.equal(model.status.state, 'loading');
  assert.equal(model.view.state, 'loading');
  // Loading text must not invent counts or claim the index is current/healthy.
  assert.match(model.projects.detail, /loading/i);
  assert.doesNotMatch(model.projects.detail, /0 registered/);
  assert.match(model.status.detail, /loading/i);
  assert.doesNotMatch(model.status.detail, /is current/i);
  assert.match(model.view.detail, /loading/i);
  assert.doesNotMatch(model.view.detail, /0 nodes/);
});

test('a failing feed stays local and does not poison the other feeds', () => {
  const model = buildGraphifyModel(input({ status: { error: 'status endpoint failed' } }));
  assert.equal(model.status.state, 'error');
  assert.equal(model.projects.state, 'live');
  assert.equal(model.view.state, 'live');
});

test('project activation is disabled unless the registry is authoritative', () => {
  const unavailable = buildGraphifyModel(input({ projects: {} }));
  assert.equal(unavailable.mutationsEnabled, false);
  assert.equal(activateDisabled(unavailable, 'other', 'hermes', false), true);

  const live = buildGraphifyModel(input());
  assert.equal(live.mutationsEnabled, true);
  assert.equal(activateDisabled(live, 'other', 'hermes', false), false);
});

test('activation is disabled for the already-active project and while a switch is in flight', () => {
  const model = buildGraphifyModel(input());
  assert.equal(activateDisabled(model, 'hermes', 'hermes', false), true);
  assert.equal(activateDisabled(model, 'other', 'hermes', true), true);
});

test('a graph payload belonging to another project is never rendered as the active one', () => {
  const model = buildGraphifyModel(
    input({ activeProject: 'other', view: { data: viewDto({ projectSlug: 'hermes' }) } }),
  );
  assert.equal(model.view.state, 'unavailable');
  assert.equal(graphElements(viewDto({ projectSlug: 'hermes' }), 'other').length, 0);
});

test('graph elements are capped to the backend payload and synthesise nothing', () => {
  const elements = graphElements(viewDto(), 'hermes');
  assert.equal(elements.length, 3);
  const ids = elements.map((e) => e.data.id).sort();
  assert.deepEqual(ids, ['a', 'b', 'e1']);
});

test('with no active project the graph is not requested and renders nothing', () => {
  const model = buildGraphifyModel(input({ activeProject: null, view: {} }));
  assert.equal(model.view.state, 'unavailable');
  assert.equal(graphElements(viewDto(), null).length, 0);
});

test('truncation and provenance are disclosed, and the graph never claims to be proof', () => {
  const model = buildGraphifyModel(
    input({ view: { data: viewDto({ truncated: { nodes: 7, edges: 0 } }) } }),
  );
  assert.ok(model.view.truncatedNote, 'a truncated payload must be disclosed');
  assert.match(model.view.truncatedNote ?? '', /truncat|omit/i);

  const provenance = Object.fromEntries(model.view.provenance.map((p) => [p.label, p.value]));
  assert.equal(provenance.Digest, 'sha256:abcdef0123456789');
  assert.equal(provenance.Freshness, 'Fresh'); // operator copy, not the wire value

  const noDigest = buildGraphifyModel(input({ view: { data: viewDto({ digest: null, builtAt: null }) } }));
  const bare = Object.fromEntries(noDigest.view.provenance.map((p) => [p.label, p.value]));
  assert.equal(bare.Digest, DASH);
  assert.equal(bare['Built at'], DASH);
  assert.equal(noDigest.view.truncatedNote, null);
});

test('omission counts are numeric, and zero omissions produce no note', () => {
  // The live service sends counts, not flags. Zero is a real answer meaning
  // "nothing was omitted", so it must not be disclosed as truncation.
  const none = buildGraphifyModel(input({ view: { data: viewDto({ truncated: { nodes: 0, edges: 0 } }) } }));
  assert.equal(none.view.truncatedNote, null, 'zero omissions is not truncation');
});

test('the exact omission counts the service reported are preserved, never bucketed', () => {
  const note = (nodes: number, edges: number) =>
    buildGraphifyModel(input({ view: { data: viewDto({ truncated: { nodes, edges } }) } })).view
      .truncatedNote ?? '';

  // Each side is reported with its own number; neither is rounded or merged.
  assert.match(note(7, 0), /7 nodes/);
  assert.doesNotMatch(note(7, 0), /edge/i, 'a zero edge omission must not be listed');

  assert.match(note(0, 3), /3 edges/);
  assert.doesNotMatch(note(0, 3), /node/i, 'a zero node omission must not be listed');

  const both = note(12, 340);
  assert.match(both, /12 nodes/);
  assert.match(both, /340 edges/);

  // A single omission reads as singular, and large counts stay exact (no "many"/"500+").
  assert.match(note(1, 0), /\b1 node\b/);
  assert.match(note(1234, 0), /1234 nodes/);
});

test('the backend view state drives the local runtime state', () => {
  assert.equal(buildGraphifyModel(input({ view: { loading: true } })).view.state, 'loading');
  assert.equal(buildGraphifyModel(input({ view: { error: 'boom' } })).view.state, 'error');
  assert.equal(
    buildGraphifyModel(input({ view: { data: viewDto({ state: 'stale' }) } })).view.state,
    'stale',
  );
  assert.equal(
    buildGraphifyModel(input({ view: { data: viewDto({ state: 'empty', nodes: [], edges: [] }) } })).view.state,
    'empty',
  );
  assert.equal(
    buildGraphifyModel(input({ view: { data: viewDto({ state: 'live', nodes: [], edges: [] }) } })).view.state,
    'empty',
  );
});

test('the view DTO speaks the backend freshness vocabulary and renders it for operators', () => {
  // The backend view route emits 'stale_risk' (GraphifyMcpFreshness); the status
  // feed is a separate contract that genuinely emits 'stale'. The DTO must not
  // claim a value the service never sends.
  const risky = buildGraphifyModel(input({ view: { data: viewDto({ state: 'stale', freshness: 'stale_risk' }) } }));
  const provenance = Object.fromEntries(risky.view.provenance.map((p) => [p.label, p.value]));

  assert.equal(provenance.Freshness.includes('_'), false, 'raw snake_case must not reach the operator');
  assert.notEqual(provenance.Freshness, 'stale_risk');
  assert.match(provenance.Freshness, /stale risk/i);

  // Server-derived state collapse is unchanged: the DTO's own state still drives it.
  assert.equal(risky.view.state, 'stale');

  // The other two backend values still render, and absence is still a dash.
  for (const [freshness, expected] of [['fresh', /fresh/i], ['missing', /missing/i]] as const) {
    const model = buildGraphifyModel(input({ view: { data: viewDto({ freshness }) } }));
    assert.match(Object.fromEntries(model.view.provenance.map((p) => [p.label, p.value])).Freshness, expected);
  }

  // The status feed keeps its own distinct vocabulary — 'stale' there is not a lie.
  assert.equal(
    buildGraphifyModel(input({ status: { data: { available: true, version: '1', nodes: 5, freshness: 'stale' } } }))
      .status.state,
    'stale',
  );
});

test('kind styling is deterministic and stable across calls', () => {
  assert.deepEqual(kindStyle('module'), kindStyle('module'));
  assert.notDeepEqual(kindStyle('module'), kindStyle('test'));
  assert.ok(kindStyle('anything-unknown').color.startsWith('#'));
});

test('the legend and textual summary describe the graph without relying on the canvas', () => {
  const legend = graphLegend(viewDto());
  assert.deepEqual(
    legend.map((l) => [l.kind, l.count]),
    [['module', 1], ['test', 1]],
  );
  const summary = graphSummary(viewDto());
  assert.match(summary, /2 nodes/);
  assert.match(summary, /1 edge/);
});

test('the graphify page wires only the supported read endpoints', () => {
  const source = readPage();
  assert.match(source, /\/api\/graphify\/status/);
  assert.match(source, /\/api\/graphify\/view/);
  assert.match(source, /\/api\/projects/);
  for (const forbidden of [
    '/api/graphify/tree',
    '/api/graphify/report',
    '/api/graphify/query',
    '/api/projects/build-graphify',
    'graph.json',
  ]) {
    assert.equal(source.includes(forbidden), false, `page must not reference ${forbidden}`);
  }
});

test('the graphify page renders no raw HTML, no iframe, and no Tree HTML surface', () => {
  for (const source of [readPage(), readGraphView()]) {
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(source, /<iframe/i);
    assert.doesNotMatch(source, /treeHtml/);
    assert.doesNotMatch(source, /Tree HTML/);
  }
});

test('the structure page owns one heading and states its non-authoritative standing', () => {
  // The shell route header was removed in v14, so the page owns its heading.
  const source = readPage();
  assert.equal((source.match(/<h1[\s>]/g) ?? []).length, 1, 'the page must own exactly one <h1>');
  // The boundary must still be stated in copy a person reads, whatever wording
  // carries it: structure hints are never acceptance proof.
  assert.match(source, /Never proof|non-authoritative/i,
    'the page must state that structure is not proof');
  assert.match(source, /remains the authority|read-only/i,
    'the page must name where authority actually lives');
});

test('the graph canvas is destroyed on project change and unmount, and is not a bare canvas', () => {
  const source = readGraphView();
  assert.match(source, /\.destroy\(\)/, 'the cytoscape instance must be destroyed');
  assert.match(source, /return\s*\(\)\s*=>/, 'the effect must return a cleanup function');

  // The dependency array must actually contain projectSlug (and the digest),
  // otherwise a project switch would not rebuild the graph and would leak.
  const depsMatch = source.match(/},\s*\[([^\]]+)\]/);
  assert.ok(depsMatch, 'the effect must declare a dependency array');
  const deps = depsMatch![1];
  assert.match(deps, /\bprojectSlug\b/, 'projectSlug must be in the effect dependency array');
  assert.match(deps, /\bdigest\b/, 'digest must be in the effect dependency array');

  assert.match(source, /role="img"/);
  assert.match(source, /aria-label/);
});

test('a tapped node yields a selection descriptor without mutating the payload', () => {
  // The shared inspector contract lives in shell-design and the producer in
  // inspector-selection; this only proves the descriptor they forward is
  // derivable from the rendered payload and pure.
  const view = viewDto();
  const before = JSON.stringify(view);

  assert.deepEqual(nodeSelection(view, 'a'), { id: 'a', label: 'A', kind: 'module', path: 'src/a.ts' });
  // An absent path stays absent rather than becoming an empty string.
  assert.deepEqual(nodeSelection(view, 'b'), { id: 'b', label: 'B', kind: 'test' });
  // An id outside the bounded payload selects nothing.
  assert.equal(nodeSelection(view, 'not-in-payload'), undefined);

  assert.equal(JSON.stringify(view), before, 'selection must not mutate the payload');
});

test('the graph view accepts an optional selection handler and stays read-only without one', () => {
  const source = readGraphView();
  // Optional: the pane must render today with no consumer wired.
  assert.match(source, /onSelectNode\?:/, 'the selection handler must be optional');
  assert.match(source, /autoungrabify/, 'the graph stays non-editable');
});

// A DTO with typed edges: server.js imports two peers and calls a third; util.ts
// is only a target, so it has no outgoing connection and no verified contents.
const connectedDto = (over: Partial<GraphifyViewDto> = {}): GraphifyViewDto =>
  viewDto({
    nodes: [
      { id: 'server', label: 'server.js', kind: 'entry', path: 'src/server.js' },
      { id: 'http', label: 'http.js', kind: 'module' },
      { id: 'router', label: 'router.js', kind: 'module' },
      { id: 'logger', label: 'logger.js', kind: 'module' },
      { id: 'util', label: 'util.ts', kind: 'module' },
    ],
    edges: [
      { id: 'e1', source: 'server', target: 'http', kind: 'imports' },
      { id: 'e2', source: 'server', target: 'router', kind: 'imports' },
      { id: 'e3', source: 'server', target: 'logger', kind: 'calls' },
      { id: 'e4', source: 'router', target: 'util', kind: 'imports' },
    ],
    ...over,
  });

test('a focused node exposes its typed direct edges as connections, never as children', () => {
  const view = connectedDto();
  const conns = nodeConnections(view, 'server');
  // Exactly the edges incident to server, each carrying its relation and direction.
  assert.equal(conns.length, 3);
  const byNeighbour = Object.fromEntries(conns.map((c) => [c.node.id, c]));
  assert.equal(byNeighbour.http.relation, 'imports');
  assert.equal(byNeighbour.http.direction, 'out');
  assert.equal(byNeighbour.logger.relation, 'calls');
  // Incoming edges are peers too: util->router means router is a connection of util.
  const utilConns = nodeConnections(view, 'util');
  assert.equal(utilConns.length, 1);
  assert.equal(utilConns[0].node.id, 'router');
  assert.equal(utilConns[0].direction, 'in');
});

test('connections resolve to real payload nodes and synthesise nothing', () => {
  const view = connectedDto();
  for (const c of nodeConnections(view, 'server')) {
    assert.ok(view.nodes.some((n) => n.id === c.node.id), 'a connection must be a real node');
  }
  // A node absent from the payload has no connections rather than inventing them.
  assert.deepEqual(nodeConnections(view, 'not-in-payload'), []);
});

test('contents stays empty until the DTO publishes an explicit verified hierarchy field', () => {
  // The current frozen DTO has nodes and typed flat edges only. Every edge is a
  // peer relation; a string label such as "contains" cannot invent a hierarchy.
  const flat = connectedDto();
  assert.deepEqual(nodeContents(flat, 'server'), []);
  const misleading = connectedDto({
    edges: [{ id: 'c1', source: 'server', target: 'http', kind: 'contains' }],
  });
  assert.deepEqual(nodeContents(misleading, 'server'), []);
});

test('the graph view offers Connections and Contents modes with a truthful empty and a way back', () => {
  const source = readGraphView();
  // Connections is the default surface.
  assert.match(source, /Connections/, 'the view must offer a Connections mode');
  assert.match(source, /Contents/, 'the view must offer a Contents mode');
  // The truthful empty state for a node with no verified hierarchy.
  assert.match(source, /No deeper structure projected/,
    'an unverified hierarchy must say so, not fabricate children');
  // A breadcrumb / back affordance to leave a focused node.
  assert.match(source, /nodeConnections/, 'connections come from the model, not the canvas');
  assert.match(source, /nodeContents/, 'contents come from the model, not the canvas');
});
