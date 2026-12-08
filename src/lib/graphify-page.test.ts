import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DASH,
  activateDisabled,
  buildGraphifyModel,
  communityMembers,
  focusNeighborhood,
  graphElements,
  graphFocusNavigationCrumbs,
  graphFocusNavigationTrail,
  graphFocusTrail,
  graphFocusTrailFromCrumbs,
  graphLegend,
  graphSummary,
  kindStyle,
  nodeConnections,
  nodeContents,
  nodeSelection,
  rebuildDisabled,
  rebuildRequestMessage,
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
  communities: { total: 0, items: [], truncated: 0, omitted: 0, membershipComplete: true },
  mayTreatAsPassProof: false,
  ...over,
});

const input = (over: Partial<GraphifyInput> = {}): GraphifyInput => ({
  activeProject: 'hermes',
  projects: { data: { projects: [{ slug: 'hermes', label: 'Hermes' }, { slug: 'other', label: 'Other' }] } },
  status: {
    data: {
      available: true,
      version: '0.17.1',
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
    input({ status: { data: { available: true, version: '0.17.1', nodes: 0, edges: 0 } } }),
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

test('kind styling is deterministic, and names a theme token rather than a literal colour', () => {
  assert.deepEqual(kindStyle('module'), kindStyle('module'));
  assert.notDeepEqual(kindStyle('module'), kindStyle('test'));

  // This used to assert the style carried a `#rrggbb` literal, which is exactly
  // what kept the canvas painted the same in both themes. The honest property
  // now is that every kind — including the unknown one — names a token the
  // app's theme layer actually defines in BOTH `:root` and `.dark`, so the
  // colour it resolves to is whatever the current theme says it is.
  const css = readFileSync(join(srcDir, 'index.css'), 'utf8');
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    assert.notEqual(at, -1, `the theme must define ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const light = block(':root');
  const dark = block('.dark');

  for (const kind of ['module', 'test', 'config', 'entry', 'anything-unknown']) {
    const { token } = kindStyle(kind);
    assert.equal(token.startsWith('#'), false, `${kind} must not carry a literal colour`);
    assert.match(light, new RegExp(`--${token}\\s*:`), `--${token} must exist in the light theme`);
    assert.match(dark, new RegExp(`--${token}\\s*:`), `--${token} must exist in the dark theme`);
  }

  // And the two themes must give that token DIFFERENT values, or naming it
  // would follow the theme in form only.
  const value = (selector: string, token: string) =>
    new RegExp(`--${token}\\s*:\\s*([^;]+);`).exec(block(selector))?.[1].trim();
  const unknown = kindStyle('anything-unknown').token;
  assert.notEqual(value(':root', unknown), value('.dark', unknown));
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

test('the graphify page wires only the supported read endpoints and the durable rebuild request', () => {
  const source = readPage();
  assert.match(source, /\/api\/graphify\/status/);
  assert.match(source, /\/api\/graphify\/view/);
  assert.match(source, /\/api\/projects/);
  // The rebuild endpoint is permitted because it is no longer a build: it
  // records a durable ask and answers 202. The legacy synchronous surface
  // below stays forbidden.
  assert.match(source, /\/api\/projects\/build-graphify/);
  for (const forbidden of [
    '/api/graphify/tree',
    '/api/graphify/report',
    '/api/graphify/query',
    'graph.json',
    // Legacy synchronous build: caller-chosen path/registry trust and any
    // claim that the page itself built something.
    'buildPath',
    'buildAndImport',
    'confirmBuild',
    '/api/projects/import-graphify',
  ]) {
    assert.equal(source.includes(forbidden), false, `page must not reference ${forbidden}`);
  }
  // The request carries a project slug and nothing else — no root, no path, no
  // ignore flags. The server resolves the tree from its own registry.
  assert.doesNotMatch(source, /body:\s*JSON\.stringify\(\{[^}]*\b(path|root|rootPath|ignore)\b/);
});

test('rebuild request is blocked without registry authority and while a request is in flight', () => {
  const live = buildGraphifyModel(input());
  assert.equal(live.mutationsEnabled, true);
  assert.equal(rebuildDisabled(live, 'hermes', false), false);
  // Mid-flight: a second ask would mint a second distinct durable event.
  assert.equal(rebuildDisabled(live, 'hermes', true), true);
  // No project selected: the request has no trusted scope to name.
  assert.equal(rebuildDisabled(live, null, false), true);
  assert.equal(rebuildDisabled(live, '', false), true);
  // Registry unavailable: the slug cannot be trusted as a registered project.
  const dead = buildGraphifyModel(input({ projects: { loading: false, error: 'registry down' } }));
  assert.equal(dead.mutationsEnabled, false);
  assert.equal(rebuildDisabled(dead, 'hermes', false), true);
});

test('rebuild request state never claims the graph was built or is complete', () => {
  const idle = rebuildRequestMessage({ pending: false, error: undefined, accepted: null });
  assert.equal(idle, null);

  const pending = rebuildRequestMessage({ pending: true, error: undefined, accepted: null });
  assert.match(pending!.text, /request/i);
  assert.equal(pending!.tone, 'pending');

  const failed = rebuildRequestMessage({ pending: false, error: 'authority_unavailable', accepted: null });
  assert.match(failed!.text, /authority_unavailable/);
  assert.equal(failed!.tone, 'error');

  // A 202 is an ACCEPTED ASK. The graph has not changed when it is written, so
  // the surface must not report a build, a completion, or any node/edge count.
  for (const status of ['requested', 'deduped'] as const) {
    const accepted = rebuildRequestMessage({
      pending: false,
      error: undefined,
      accepted: { status, projectSlug: 'hermes', eventId: 'grq_abc' },
    });
    assert.equal(accepted!.tone, 'accepted');
    assert.match(accepted!.text, /requested|recorded|queued/i);
    for (const lie of ['complete', 'completed', 'built', 'finished', 'done', 'success', 'up to date', 'published']) {
      assert.equal(
        accepted!.text.toLowerCase().includes(lie),
        false,
        `202 message must not claim "${lie}": ${accepted!.text}`,
      );
    }
    assert.doesNotMatch(accepted!.text, /\d+\s*(nodes|edges)/i);
    // Nor may it promise an automatic refresh. These queries set no
    // `refetchInterval`, `refetchOnWindowFocus` is disabled client-wide, and
    // nothing invalidates them when a publication lands — so "this view
    // refreshes when ..." would be a claim the page does not implement.
    assert.doesNotMatch(accepted!.text, /\b(auto|automatically)\b/i);
    assert.doesNotMatch(accepted!.text, /this view refreshes|refreshes when|will refresh|updates automatically/i);
  }
  // A repeated identical delivery is reported honestly rather than as a second ask.
  const deduped = rebuildRequestMessage({
    pending: false, error: undefined,
    accepted: { status: 'deduped', projectSlug: 'hermes', eventId: 'grq_abc' },
  });
  assert.match(deduped!.text, /already/i);
});

test('the graphify page presents the rebuild request without asserting completion', () => {
  const source = readPage();
  assert.match(source, /rebuildDisabled/);
  assert.match(source, /rebuildRequestMessage/);
  // 202 is the only success the surface may report.
  assert.match(source, /202|requestRebuild|rebuild/i);
  for (const lie of ['Rebuild complete', 'Build complete', 'Graph updated', 'Rebuilt']) {
    assert.equal(source.includes(lie), false, `page must not claim "${lie}"`);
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

test('the structure page states its non-authoritative standing without a second heading', () => {
  // The shell header is shared chrome again and names this section, so a page
  // <h1> would print the identity twice. The caveat below is NOT a restatement
  // of the title — it is the authority boundary (AGENTS.md rule 9) — so it
  // must survive the heading's removal.
  const source = readPage();
  assert.equal((source.match(/<h1[\s>]/g) ?? []).length, 0,
    'the page must not repeat the section identity the shell renders');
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

/**
 * The connected graph plus verified community membership. `util` shares
 * community 7 with `server`/`http` but has NO published edge to `http`, so it is
 * exactly the case where a verified member transition and the adjacency rule
 * disagree.
 */
const clusteredDto = (over: Partial<GraphifyViewDto> = {}): GraphifyViewDto =>
  connectedDto({
    nodes: [
      { id: 'server', label: 'server.js', kind: 'entry', community: 7 },
      { id: 'http', label: 'http.js', kind: 'module', community: 7 },
      { id: 'router', label: 'router.js', kind: 'module', community: 9 },
      { id: 'logger', label: 'logger.js', kind: 'module', community: 9 },
      { id: 'util', label: 'util.ts', kind: 'module', community: 7 },
    ],
    communities: {
      total: 2,
      items: [
        { id: 7, label: 'Runtime', size: 3, present: 3 },
        { id: 9, label: 'Support', size: 2, present: 2 },
      ],
      truncated: 0,
      omitted: 0,
      membershipComplete: true,
    },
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

test('community contents lists only DTO-verified complete membership', () => {
  const complete = connectedDto({
    nodes: [
      { id: 'server', label: 'server.js', kind: 'entry', community: 7 },
      { id: 'http', label: 'http.js', kind: 'module', community: 7 },
      { id: 'router', label: 'router.js', kind: 'module', community: 9 },
    ],
    edges: [],
    communities: {
      total: 2,
      items: [
        { id: 7, label: 'Server', size: 2, present: 2 },
        { id: 9, label: null, size: 1, present: 1 },
      ],
      truncated: 0,
      omitted: 0,
      membershipComplete: true,
    },
  });

  assert.deepEqual(
    communityMembers(complete, 7).map((node) => node.id),
    ['http', 'server'],
    'members come from the published numeric community ids and sort deterministically',
  );
  assert.deepEqual(communityMembers(complete, 9).map((node) => node.id), ['router']);
  assert.deepEqual(
    nodeContents(complete, 'server').map((node) => node.id),
    ['http'],
    'a node Contents panel shows only its other verified community members',
  );

  // The payload knows one community is only partial. Even though it carries a
  // node tagged with the id, treating that as a Contents list would make a
  // truncated payload masquerade as the full cluster.
  const partial = connectedDto({
    nodes: [{ id: 'server', label: 'server.js', kind: 'entry', community: 7 }],
    edges: [],
    communities: {
      total: 1,
      items: [{ id: 7, label: 'Server', size: 2, present: 1 }],
      truncated: 0,
      omitted: 1,
      membershipComplete: false,
    },
  });
  assert.deepEqual(communityMembers(partial, 7), [],
    'Contents stays unavailable when the bounded payload cannot prove every member');

  // The DTO must agree with itself: an incorrect present count is not a licence
  // to invent a member list from nodes alone.
  const inconsistent = { ...complete, communities: {
    ...complete.communities,
    items: [{ id: 7, label: 'Server', size: 3, present: 3 }],
  } };
  assert.deepEqual(communityMembers(inconsistent, 7), [],
    'membership needs matching DTO count and actual rendered nodes');
});

test('a verified cluster-member drill-down preserves the existing focus breadcrumb without inventing an edge', () => {
  const view = connectedDto({
    nodes: [
      { id: 'server', label: 'server.js', kind: 'entry', community: 7 },
      { id: 'http', label: 'http.js', kind: 'module', community: 7 },
      { id: 'router', label: 'router.js', kind: 'module', community: 9 },
      { id: 'logger', label: 'logger.js', kind: 'module', community: 9 },
      { id: 'util', label: 'util.ts', kind: 'module', community: 7 },
    ],
    communities: {
      total: 2,
      items: [
        { id: 7, label: 'Runtime', size: 3, present: 3 },
        { id: 9, label: 'Support', size: 2, present: 2 },
      ],
      truncated: 0,
      omitted: 0,
      membershipComplete: true,
    },
  });

  // `http` and `util` are not adjacent in the published edge set. An ordinary
  // node jump rightly starts over, but a click from the verified Runtime
  // community Contents is a distinct, explicitly recorded navigation relation.
  assert.deepEqual(
    graphFocusNavigationTrail(view, ['server', 'http'], 'util', { kind: 'community-member', communityId: 7 })
      .map((node) => node.id),
    ['server', 'http', 'util'],
    'a verified cluster member retains the operator’s existing breadcrumb',
  );
  assert.deepEqual(
    graphFocusNavigationTrail(view, ['server', 'http'], 'util', 'edge').map((node) => node.id),
    ['util'],
    'ordinary non-adjacent canvas navigation remains a fresh trail',
  );

  // An id that is not a verified member cannot use the exceptional transition.
  assert.deepEqual(
    graphFocusNavigationTrail(view, ['server', 'http'], 'router', { kind: 'community-member', communityId: 7 })
      .map((node) => node.id),
    ['server', 'http'],
    'the preserved transition cannot be used to claim unrelated membership',
  );
});

test('a stored verified member transition survives the render-time trail reduction', () => {
  const view = clusteredDto();

  // The component does not render what a click computed: it stores focus state
  // and re-reduces it on EVERY render. The defect was that the stored verified
  // community transition was normalized away by the adjacency-only reducer the
  // next time the component rendered, so the breadcrumb silently collapsed to a
  // single crumb without the operator navigating anywhere.
  const stored = graphFocusNavigationCrumbs(
    view, [], 'server', 'edge',
  );
  const walked = graphFocusNavigationCrumbs(view, stored, 'http', 'edge');
  const jumped = graphFocusNavigationCrumbs(
    view, walked, 'util', { kind: 'community-member', communityId: 7 },
  );

  assert.deepEqual(
    graphFocusTrailFromCrumbs(view, jumped).map((node) => node.id),
    ['server', 'http', 'util'],
    'a verified member crumb must survive re-reduction at render time',
  );

  // Idempotent: rendering repeatedly must not erode the trail one crumb at a
  // time. A reducer that is only correct on its first application is not a fix.
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(
      graphFocusTrailFromCrumbs(view, jumped).map((node) => node.id),
      ['server', 'http', 'util'],
      `re-reduction must be stable across renders (pass ${i + 1})`,
    );
  }
});

test('render-time reduction still resets ordinary non-adjacent jumps and invents no hierarchy', () => {
  const view = clusteredDto();
  const seed = graphFocusNavigationCrumbs(
    view,
    graphFocusNavigationCrumbs(view, [], 'server', 'edge'),
    'http',
    'edge',
  );

  // The exception is scoped to the verified relation. An ordinary jump to a node
  // sharing no published edge must still start a fresh trail.
  const plain = graphFocusNavigationCrumbs(view, seed, 'util', 'edge');
  assert.deepEqual(
    graphFocusTrailFromCrumbs(view, plain).map((node) => node.id),
    ['util'],
    'ordinary non-adjacent navigation must still reset after re-reduction',
  );

  // Membership is not a licence to claim an arbitrary target: `router` is in
  // community 9, so a community-7 member transition cannot retain the trail.
  const unrelated = graphFocusNavigationCrumbs(
    view, seed, 'router', { kind: 'community-member', communityId: 7 },
  );
  assert.deepEqual(
    graphFocusTrailFromCrumbs(view, unrelated).map((node) => node.id),
    ['server', 'http'],
    'an unverified membership claim must not rewrite the trail',
  );

  // A crumb is never a parent. The retained trail proves visitation order only,
  // so Contents must stay derived from verified membership, not from the trail.
  assert.deepEqual(
    nodeContents(view, 'http').map((node) => node.id),
    ['server', 'util'],
    'contents stays community-derived and is unaffected by breadcrumb retention',
  );
});

test('a republished payload cannot keep a member crumb that is no longer verified', () => {
  const view = clusteredDto();
  const crumbs = graphFocusNavigationCrumbs(
    view,
    graphFocusNavigationCrumbs(
      view, graphFocusNavigationCrumbs(view, [], 'server', 'edge'), 'http', 'edge',
    ),
    'util',
    { kind: 'community-member', communityId: 7 },
  );

  // Re-reduction on render exists because a republish can invalidate crumbs that
  // were legal when stored. Membership that the new payload cannot prove must
  // fail closed to the adjacency rule rather than persisting a stale claim.
  const republished = clusteredDto({
    communities: {
      total: 2,
      items: [
        { id: 7, label: 'Runtime', size: 4, present: 3 },
        { id: 9, label: 'Support', size: 2, present: 2 },
      ],
      truncated: 0,
      omitted: 1,
      membershipComplete: false,
    },
  });

  assert.deepEqual(
    graphFocusTrailFromCrumbs(republished, crumbs).map((node) => node.id),
    ['util'],
    'an unprovable membership crumb must fall back to the adjacency rule',
  );

  // A node dropped by the republish is not rendered as a phantom crumb.
  const dropped = clusteredDto({
    nodes: [
      { id: 'server', label: 'server.js', kind: 'entry', community: 7 },
      { id: 'http', label: 'http.js', kind: 'module', community: 7 },
    ],
    communities: {
      total: 1,
      items: [{ id: 7, label: 'Runtime', size: 2, present: 2 }],
      truncated: 0,
      omitted: 0,
      membershipComplete: true,
    },
  });
  assert.deepEqual(
    graphFocusTrailFromCrumbs(dropped, crumbs).map((node) => node.id),
    ['server', 'http'],
    'ids absent from the republished payload are dropped, not rendered',
  );
});

test('stored crumbs stay bounded by the graph, never by the click count', () => {
  const view = clusteredDto();
  let crumbs = graphFocusNavigationCrumbs(view, [], 'server', 'edge');

  // Fifty taps on one verified member is still one crumb: the cap must survive
  // the new relation-carrying state exactly as it did for bare ids.
  for (let i = 0; i < 50; i++) {
    crumbs = graphFocusNavigationCrumbs(
      view, crumbs, 'util', { kind: 'community-member', communityId: 7 },
    );
  }
  assert.ok(
    crumbs.length <= view.nodes.length,
    `crumbs must stay bounded by the node count, got ${crumbs.length}`,
  );
  assert.deepEqual(
    graphFocusTrailFromCrumbs(view, crumbs).map((node) => node.id),
    ['server', 'util'],
    'repeat member taps collapse to a single crumb',
  );

  // Oscillating between two verified members must not accumulate either.
  for (let i = 0; i < 50; i++) {
    crumbs = graphFocusNavigationCrumbs(
      view, crumbs, i % 2 === 0 ? 'http' : 'util',
      { kind: 'community-member', communityId: 7 },
    );
  }
  assert.ok(crumbs.length <= view.nodes.length,
    `oscillation must stay bounded, got ${crumbs.length}`);
});

test('the graph view stores the transition relation, not a bare id list', () => {
  const source = readGraphView();
  // The defect's root cause: state was a bare string[], so the render-time
  // reducer could not tell a verified member transition from an ordinary jump
  // and re-derived adjacency for both.
  assert.match(source, /graphFocusTrailFromCrumbs/,
    'the rendered trail must be reduced from relation-carrying crumbs');
  assert.doesNotMatch(source, /graphFocusTrail\(view,\s*focusIds\)/,
    'the render must not re-reduce bare ids through the adjacency-only helper');
  // The bare-id helpers discard the relation, which is what let the render-time
  // reduction erase a verified transition. The component must not reach for them
  // again: their return value cannot answer "how was this crumb reached?".
  assert.doesNotMatch(source, /graphFocusNavigationTrail/,
    'the component must store crumbs, not a relation-less id trail');
});

test('the graph view exposes community Contents only through verified membership', () => {
  const source = readGraphView();
  assert.match(source, /communityMembers/, 'the canvas must resolve community members through the model');
  assert.match(source, /Verified membership/, 'the visible Contents surface must explain its proof boundary');
  assert.match(source, /community-member/, 'member clicks must use their explicit non-edge transition');
  assert.match(source, /Community/, 'communities need a textual entry point, not canvas color alone');
  assert.doesNotMatch(source, /community_name/, 'the frontend must not consume unbounded raw producer fields');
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
  // Connections now arrive as the focused node's neighbourhood peers, which the
  // model derives; contents remain a direct model call.
  assert.match(source, /focusNeighborhood/, 'connections come from the model, not the canvas');
  assert.match(source, /nodeContents/, 'contents come from the model, not the canvas');
});

test('the focus trail is the current path, not an unbounded log of every click', () => {
  const view = connectedDto();

  // Nothing focused: the trail is empty; the root affordance alone stands for "all nodes".
  assert.deepEqual(graphFocusTrail(view, []), []);

  // Walking outward along real edges keeps the path: server -> router -> util.
  const walked = graphFocusTrail(view, ['server', 'router', 'util']);
  assert.deepEqual(walked.map((n) => n.id), ['server', 'router', 'util']);

  // Re-focusing a node already on the trail truncates back to it rather than
  // appending a duplicate — the defect was unbounded growth on repeat clicks.
  assert.deepEqual(
    graphFocusTrail(view, ['server', 'router', 'util', 'router']).map((n) => n.id),
    ['server', 'router'],
  );
  // The same node tapped repeatedly stays a single crumb.
  assert.deepEqual(
    graphFocusTrail(view, ['server', 'server', 'server']).map((n) => n.id),
    ['server'],
  );

  // A jump to a node that is NOT adjacent to the current focus starts a fresh
  // trail: the flat DTO proves no path, so a stale prefix would invent lineage.
  assert.deepEqual(
    graphFocusTrail(view, ['http', 'util']).map((n) => n.id),
    ['util'],
    'a non-adjacent jump must not claim the previous node as an ancestor',
  );

  // Ids outside the payload are dropped rather than rendered as phantom crumbs.
  assert.deepEqual(graphFocusTrail(view, ['not-in-payload']), []);
});

test('the focus trail never claims parent/child hierarchy, only visited adjacency', () => {
  // Adjacency is symmetric in the DTO, so walking "backwards" along an edge is
  // just as valid: util -> router is a legal path and proves no containment.
  const view = connectedDto();
  const back = graphFocusTrail(view, ['util', 'router']);
  assert.deepEqual(back.map((n) => n.id), ['util', 'router']);
  // Every crumb is a real payload node carried through unchanged.
  for (const crumb of back) {
    assert.ok(view.nodes.some((n) => n.id === crumb.id && n.label === crumb.label));
  }
});

test('the focused node is the centre of its neighbourhood, never one of its own peers', () => {
  const view = connectedDto();
  const hood = focusNeighborhood(view, 'server');
  assert.ok(hood, 'a payload node must yield a neighbourhood');

  assert.equal(hood.center.id, 'server', 'the focused node is the centre');
  // The defect: the selected node appeared again in its own result list.
  assert.equal(
    hood.peers.some((p) => p.node.id === 'server'),
    false,
    'the focused node must not be listed as a peer of itself',
  );
  assert.deepEqual(hood.peers.map((p) => p.node.id).sort(), ['http', 'logger', 'router']);

  // A self-loop cannot smuggle the centre back into its own peer list.
  const looped = connectedDto({
    edges: [
      { id: 'self', source: 'server', target: 'server', kind: 'imports' },
      { id: 'e1', source: 'server', target: 'http', kind: 'imports' },
    ],
  });
  const loopHood = focusNeighborhood(looped, 'server');
  assert.ok(loopHood, 'a self-loop must not prevent a neighbourhood');
  assert.equal(loopHood.peers.some((p) => p.node.id === 'server'), false);
  assert.deepEqual(loopHood.peers.map((p) => p.node.id), ['http']);

  // The induced subgraph ids are the centre plus its peers — that is what the
  // canvas highlights — while the peer LIST stays centre-free.
  assert.equal(loopHood.subgraphIds.includes('server'), true, 'the centre stays on the canvas');
  assert.deepEqual([...loopHood.subgraphIds].sort(), ['http', 'server']);

  // An unfocusable id yields an empty neighbourhood rather than a fabricated one.
  assert.equal(focusNeighborhood(view, 'not-in-payload'), undefined);
});

test('the graph pane offers Reset graph as the single way back, with no redundant arrow control', () => {
  const source = readGraphView();

  // Reset graph is the affordance that returns to the whole structure.
  assert.match(source, /Reset graph/, 'the pane must offer Reset graph');

  // The redundant back-arrow control is gone: no arrow glyph button, no
  // "Back to previous focus"/"Back to graph" duplicate of Reset graph.
  assert.doesNotMatch(source, /Back to previous focus/i, 'the arrow-back control must be removed');
  assert.doesNotMatch(source, /Back to graph/i, 'the duplicate back button must be removed');
  assert.doesNotMatch(source, /arrow_back|graph-back/, 'no redundant arrow-back affordance');
  // The only arrows left describe edge direction on a connection row. They are
  // payload data, not navigation, so they must sit beside the relation kind.
  for (const arrow of source.matchAll(/[←→]/g)) {
    const context = source.slice(Math.max(0, arrow.index! - 120), arrow.index! + 40);
    assert.match(context, /connection\.direction/,
      'an arrow glyph may only indicate edge direction, never act as a back control');
  }

  // The trail and neighbourhood come from the model, so the component cannot
  // grow its own unbounded click history.
  assert.match(source, /graphFocusTrail/, 'the breadcrumb must be derived by the model');
  assert.match(source, /focusNeighborhood/, 'the neighbourhood must be derived by the model');
});

// The authoritative mockup and the production pane must agree on this
// interaction: the mockup is the design contract the page implements.
const mockupPath = join(process.cwd(), 'docs', 'design', 'mockups',
  'nous-product-workspace.html');
const readMockup = () => readFileSync(mockupPath, 'utf8');

test('the authoritative mockup drops the redundant arrow-back control', () => {
  const source = readMockup();
  assert.match(source, /Reset graph/, 'the mockup keeps Reset graph as the way back');
  assert.doesNotMatch(source, /graph-back/, 'the mockup must not keep a separate back button');
  assert.doesNotMatch(source, /Back to previous focus/i, 'no arrow-back label in the mockup');
});

/**
 * Executes a function declared in the mockup rather than grepping for tokens.
 * Token presence proves only that text exists; running the body proves the
 * semantics. The mockup's helpers read the DOM, so the edge set is injected.
 */
function runMockupFn(name: string, body: string): Function {
  const source = readMockup();
  const re = new RegExp(`function ${name}\\(([^)]*)\\)\\{`);
  const start = source.match(re);
  assert.ok(start, `the mockup must declare ${name}()`);
  // Walk braces from the declaration to recover the complete body.
  const open = source.indexOf('{', start.index! + start[0].length - 1);
  let depth = 0;
  let end = open;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  const fnText = source.slice(start.index!, end + 1);
  // eslint-disable-next-line no-new-func -- executing the approved design fixture under test
  return new Function(`${body}\n${fnText}\nreturn ${name};`)();
}

// The same shape the mockup's DOM provides, as a plain edge list.
const MOCK_EDGES = [
  ['server', 'lifecycle'],
  ['lifecycle', 'events'],
  ['events', 'workers'],
  ['server', 'adapters'],
];
const MOCK_HARNESS = `
  const EDGES = ${JSON.stringify(MOCK_EDGES)};
  const document = {
    querySelectorAll: () => EDGES.map(([a, b]) => ({ dataset: { edge: a + ' ' + b } })),
  };
  let graphStack = [];
  function connectedOf(node){const set=new Set();document.querySelectorAll('.edge').forEach(e=>{const[a,b]=e.dataset.edge.split(' ');if(a===node)set.add(b);else if(b===node)set.add(a)});set.delete(node);return[...set].filter(n=>n!==node)}
`;

test('the mockup graphTrail() actually truncates a revisit and restarts a non-adjacent jump', () => {
  const graphTrail = runMockupFn('graphTrail', MOCK_HARNESS);

  // Executing with an explicit prior stack proves the reduction, not the wording.
  const call = (stack: string[], node: string | null) =>
    runMockupFn('graphTrail', `${MOCK_HARNESS}\ngraphStack = ${JSON.stringify(stack)};`)(node);

  assert.deepEqual(call([], null), [], 'no focus yields an empty trail');
  assert.deepEqual(call([], 'server'), ['server'], 'first focus starts the trail');

  // Adjacent walk extends.
  assert.deepEqual(call(['server'], 'lifecycle'), ['server', 'lifecycle']);
  assert.deepEqual(call(['server', 'lifecycle'], 'events'), ['server', 'lifecycle', 'events']);

  // Revisiting a crumb truncates back to it instead of appending a duplicate.
  assert.deepEqual(call(['server', 'lifecycle', 'events'], 'lifecycle'), ['server', 'lifecycle']);
  // The same node re-tapped stays a single crumb, and cannot grow the trail.
  assert.deepEqual(call(['server'], 'server'), ['server']);

  // A jump with no declared edge from the current focus restarts the trail
  // rather than claiming the previous node as an ancestor.
  assert.deepEqual(call(['server', 'lifecycle'], 'adapters'), ['adapters']);

  assert.equal(typeof graphTrail, 'function');
});

test('the mockup connectedOf() removes the centre, including via a self-loop', () => {
  // A self-referential edge must not return the centre as its own peer.
  const harness = `
    const EDGES = [['server','server'],['server','lifecycle']];
    const document = { querySelectorAll: () => EDGES.map(([a,b]) => ({ dataset: { edge: a + ' ' + b } })) };
  `;
  const connectedOf = runMockupFn('connectedOf', harness);
  const peers = connectedOf('server');
  assert.equal(peers.includes('server'), false, 'the centre must not be its own peer');
  assert.deepEqual(peers, ['lifecycle']);
});

test('the graph view stores the reduced trail, never raw click history', () => {
  const source = readGraphView();

  // State must be seeded from the model's reduction on every selection path, so
  // the retained array is bounded by the graph, not by how many times a person
  // clicked. A raw append (`[...ids, x]`) would grow without limit.
  assert.doesNotMatch(source, /\[\s*\.\.\.\s*(ids|focusIds|crumbs|focusCrumbs)\s*,/,
    'selection must not append raw click history to state');
  assert.match(source, /focusTrailIds|reduceTrail|graphFocusTrail\(|graphFocusNavigationCrumbs\(/,
    'state must be reduced through the model helper');

  // One helper owns every focus entry point (canvas tap, peer, crumb).
  const helper = source.match(/const focusNode\s*=/g) ?? [];
  assert.equal(helper.length, 1, 'exactly one helper must own focus transitions');
});

test('the neighbourhood highlight passes ids without a delimiter round-trip', () => {
  const source = readGraphView();
  // Joining ids into a string and splitting them back is lossy: a backend id
  // containing the delimiter would be torn into two phantom ids.
  assert.doesNotMatch(source, /subgraphIds\.join\(['"] ['"]\)/,
    'ids must not be round-tripped through a space-delimited string');
  assert.doesNotMatch(source, /subgraphKey\.split/,
    'the highlight must not reconstruct ids by splitting a string');
});

test('a neighbourhood survives ids that contain spaces, so no delimiter can split them', () => {
  // Backend ids are opaque. A space-bearing id must stay one id end to end.
  const spaced = viewDto({
    nodes: [
      { id: 'a b', label: 'A B', kind: 'module' },
      { id: 'c d', label: 'C D', kind: 'module' },
      { id: 'e', label: 'E', kind: 'test' },
    ],
    edges: [
      { id: 'x1', source: 'a b', target: 'c d', kind: 'imports' },
      { id: 'x2', source: 'a b', target: 'e', kind: 'calls' },
    ],
  });

  const hood = focusNeighborhood(spaced, 'a b');
  assert.ok(hood, 'a space-bearing id must still resolve');
  assert.equal(hood.center.id, 'a b');
  // Exactly three ids: the centre and its two peers — not five fragments.
  assert.deepEqual([...hood.subgraphIds].sort(), ['a b', 'c d', 'e']);
  assert.equal(hood.peers.some((p) => p.node.id === 'a b'), false);

  // The trail keeps them whole and still truncates on revisit.
  assert.deepEqual(
    graphFocusTrail(spaced, ['a b', 'c d', 'a b']).map((n) => n.id),
    ['a b'],
  );
  assert.deepEqual(
    graphFocusTrail(spaced, ['a b', 'c d']).map((n) => n.id),
    ['a b', 'c d'],
  );
});

test('repeated selection of the same node leaves the retained trail bounded', () => {
  const view = connectedDto();
  // Simulate the component's reducer: state is the reduction, re-applied.
  let state: string[] = [];
  const focus = (id: string) => {
    state = graphFocusTrail(view, [...state, id]).map((n) => n.id);
  };

  for (let i = 0; i < 50; i++) focus('server');
  assert.deepEqual(state, ['server'], '50 taps on one node is still one crumb');

  // Oscillating between two adjacent nodes must not accumulate either.
  for (let i = 0; i < 50; i++) focus(i % 2 === 0 ? 'router' : 'server');
  assert.ok(state.length <= 2, `oscillation must stay bounded, got ${state.length}`);

  // A full walk is bounded by the node count, never by the click count.
  for (const id of ['server', 'router', 'util', 'router', 'server', 'http']) focus(id);
  assert.ok(state.length <= view.nodes.length,
    `the trail must never exceed the node count, got ${state.length}`);
});

test('the relationship view switch uses the honest aria-pressed idiom, not a half tab pattern', () => {
  const source = readGraphView();
  // Matches the operator-surface convention: role=tab obliges an owned
  // tabpanel, aria-controls, and roving arrow-key focus. None of that is
  // implemented here, so a pressed button group is the truthful idiom.
  assert.doesNotMatch(source, /role=["']tab["']/,
    'role=tab requires a full tabpanel + keyboard implementation');
  assert.doesNotMatch(source, /role=["']tablist["']/,
    'role=tablist implies tab semantics that are not implemented');
  assert.doesNotMatch(source, /aria-selected=/,
    'aria-selected belongs to the tab pattern this view does not implement');
  assert.match(source, /aria-pressed=/, 'the view switch must report its pressed state');
  assert.match(source, /role=["']group["']/, 'the toggles must be grouped and labelled');
});
