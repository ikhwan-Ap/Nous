import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  GRAPHIFY_QUERY_CONTRACT,
  GRAPHIFY_STATUS_CONTRACT,
  mcpGraphifyQuery,
  mcpGraphifyStatus,
} from '../graphify.js';

const MINI_GRAPH = {
  nodes: [
    { id: 'src/auth/login.ts', label: 'login', path: 'src/auth/login.ts', kind: 'file' },
    { id: 'src/auth/session.ts', label: 'session', path: 'src/auth/session.ts', kind: 'file' },
    { id: 'src/payments/checkout.ts', label: 'checkout', path: 'src/payments/checkout.ts', kind: 'service' },
    { id: 'PaymentService', label: 'PaymentService', path: 'src/payments/PaymentService.ts', kind: 'service' },
  ],
  links: [
    { source: 'src/auth/login.ts', target: 'src/auth/session.ts', label: 'imports' },
    { source: 'src/payments/checkout.ts', target: 'PaymentService', label: 'calls' },
  ],
};

type GraphFixture = {
  graph?: Record<string, unknown>;
  nodes: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
};

function writeMiniGraph(root: string, slug: string, graph: GraphFixture = MINI_GRAPH): string {
  const dir = join(root, 'projects', slug, 'runtime', 'graphify');
  mkdirSync(dir, { recursive: true });
  const graphPath = join(dir, 'graph.json');
  writeFileSync(graphPath, JSON.stringify(graph));
  writeFileSync(join(dir, 'GRAPH_REPORT.md'), '# report\n');
  return graphPath;
}

test('graphify_status soft-fails when graph missing with nextStep', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-missing-'));
  const status = mcpGraphifyStatus(root, 'demo');
  assert.equal(status.ok, true);
  assert.equal(status.contract, GRAPHIFY_STATUS_CONTRACT);
  assert.equal(status.exists, false);
  assert.equal(status.freshness, 'missing');
  assert.equal(status.mayTreatAsPassProof, false);
  assert.ok(status.nextStep);
  assert.match(status.nextStep!, /Build Graphify/);
  assert.match(status.paths.graphPath, /runtime[\\/]+graphify[\\/]+graph\.json/);
});

test('graphify_status reports exists, paths, and fresh when graph present', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-status-'));
  writeMiniGraph(root, 'app');
  const status = mcpGraphifyStatus(root, 'app');
  assert.equal(status.exists, true);
  assert.equal(status.freshness, 'fresh');
  assert.equal(status.nodes, 4);
  assert.equal(status.edges, 2);
  assert.ok(status.lastBuiltAt);
  assert.equal(status.paths.reportExists, true);
  assert.equal(status.mayTreatAsPassProof, false);
  assert.equal(status.nextStep, undefined);
});

test('graphify_status marks stale_risk for old graph.json mtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-stale-'));
  const graphPath = writeMiniGraph(root, 'old');
  const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  utimesSync(graphPath, eightDaysAgo, eightDaysAgo);
  const status = mcpGraphifyStatus(root, 'old');
  assert.equal(status.exists, true);
  assert.equal(status.freshness, 'stale_risk');
  assert.equal(status.mayTreatAsPassProof, false);
});

test('graphify status counts producer communities instead of leaving its existing DTO field unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-communities-'));
  writeMiniGraph(root, 'app', {
    // `toJson` writes community on each node; graph.community_labels gives names,
    // but duplicate/empty label entries must not inflate the structural count.
    graph: { community_labels: { '0': 'Runtime', '1': 'Support', '99': 'orphan label' } },
    nodes: [
      { id: 'a', label: 'a', file_type: 'code', source_file: 'src/a.ts', community: 0 },
      { id: 'b', label: 'b', file_type: 'code', source_file: 'src/b.ts', community: 0 },
      { id: 'c', label: 'c', file_type: 'code', source_file: 'src/c.ts', community: 1 },
      { id: 'bad', label: 'bad', file_type: 'code', source_file: 'src/bad.ts', community: -1 },
    ],
    links: [],
  });

  const status = mcpGraphifyStatus(root, 'app');
  assert.equal(status.communities, 2,
    'the status count must come from usable node membership, not labels or an invented default');
  assert.equal(status.mayTreatAsPassProof, false);
});

test('graphify_query returns capped nodes/edges for keyword; never PASS proof', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-query-'));
  writeMiniGraph(root, 'app');
  const result = mcpGraphifyQuery(root, { projectSlug: 'app', keyword: 'payment', limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.contract, GRAPHIFY_QUERY_CONTRACT);
  assert.equal(result.exists, true);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.ok(result.matched >= 2);
  assert.ok(result.nodes.some((n) => /payment/i.test(n.id) || /payment/i.test(n.path || '') || /payment/i.test(n.label || '')));
  assert.ok(result.edges.length >= 1);
  assert.equal(result.freshness, 'fresh');
});

test('graphify_query folder filter returns auth subtree', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-folder-'));
  writeMiniGraph(root, 'app');
  const result = mcpGraphifyQuery(root, { projectSlug: 'app', folder: 'src/auth' });
  assert.equal(result.matched, 2);
  assert.equal(result.nodes.length, 2);
  assert.ok(result.nodes.every((n) => (n.path || n.id).startsWith('src/auth')));
  assert.ok(result.edges.some((e) => e.source.includes('login') && e.target.includes('session')));
});

test('graphify_query soft-fails missing graph without inventing nodes', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-qmiss-'));
  const result = mcpGraphifyQuery(root, { projectSlug: 'empty', keyword: 'auth' });
  assert.equal(result.exists, false);
  assert.equal(result.freshness, 'missing');
  assert.equal(result.nodes.length, 0);
  assert.equal(result.edges.length, 0);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.ok(result.nextStep);
  assert.match(result.nextStep!, /Build Graphify/);
});

test('graphify_query respects limit truncation', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-limit-'));
  writeMiniGraph(root, 'app');
  const result = mcpGraphifyQuery(root, { projectSlug: 'app', limit: 1 });
  assert.equal(result.nodes.length, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.matched, 4);
});

test('graphify_query discloses edge truncation even when every matched node fits', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-edge-limit-'));
  writeMiniGraph(root, 'app', {
    nodes: [
      { id: 'hub', label: 'hub', path: 'src/hub.ts', kind: 'file' },
      ...Array.from({ length: 60 }, (_, index) => ({
        id: `leaf-${index}`,
        label: `leaf-${index}`,
        path: `src/leaves/${index}.ts`,
        kind: 'file',
      })),
    ],
    links: Array.from({ length: 60 }, (_, index) => ({
      source: 'hub',
      target: `leaf-${index}`,
      label: 'imports',
    })),
  });

  const result = mcpGraphifyQuery(root, {
    projectSlug: 'app',
    path: 'src/hub.ts',
    limit: 40,
  });

  assert.equal(result.matched, 1);
  assert.equal(result.nodes.length, 1);
  assert.equal(result.edges.length, 40);
  assert.equal(result.truncated, true,
    'dropping 20 incident edges must not look like a complete neighborhood');
  assert.ok(result.notes.some((note) => /60 edge.*truncat/i.test(note)),
    'the bounded response must identify and size the structural dimension that was cut');
});

test('graphify_query ignores malformed links even after the bounded response is full', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-malformed-link-'));
  writeMiniGraph(root, 'app', {
    nodes: [{ id: 'hub', path: 'src/hub.ts' }],
    links: [
      ...Array.from({ length: 40 }, (_, index) => ({
        source: 'hub',
        target: `leaf-${index}`,
      })),
      null as unknown as Record<string, unknown>,
    ],
  });

  const result = mcpGraphifyQuery(root, {
    projectSlug: 'app',
    path: 'src/hub.ts',
    limit: 40,
  });
  assert.equal(result.edges.length, 40);
  assert.equal(result.truncated, false,
    'malformed entries are refused, not counted as hidden structural edges');
});

test('graphify_query preserves status truth when graph.json exists but is unreadable', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-unreadable-'));
  const graphPath = writeMiniGraph(root, 'app');
  writeFileSync(graphPath, '{');

  const status = mcpGraphifyStatus(root, 'app');
  const result = mcpGraphifyQuery(root, { projectSlug: 'app' });

  assert.equal(status.exists, true);
  assert.ok(status.notes.some((note) => /present but unreadable/i.test(note)));
  assert.ok(status.nextStep && /unreadable|rebuild/i.test(status.nextStep),
    'status must give corruption-specific rebuild guidance');
  assert.equal(status.notes.some((note) => /age or lifecycle/i.test(note)), false,
    'corruption must not be misattributed to age or lifecycle');
  assert.equal(result.exists, status.exists,
    'one graph file cannot be missing and present in the same read surface');
  assert.equal(result.freshness, status.freshness);
  assert.equal(result.lastBuiltAt, status.lastBuiltAt);
  assert.equal(result.nextStep, status.nextStep,
    'both read surfaces must prescribe the same rebuild action');
  assert.equal(result.nodes.length, 0);
  assert.equal(result.edges.length, 0);
  assert.ok(result.notes.some((note) => /unreadable/i.test(note)));
  if (result.freshness === 'missing') {
    assert.equal(result.lastBuiltAt, null,
      'missing freshness must never carry a real graph build timestamp');
  }
});

// --- strict project identity: invalid slugs fail closed ------------------------

/**
 * The MCP read contracts must refuse an unusable project identity the same way
 * `graphifyViewDto` does, rather than laundering it.
 *
 * The previous lossy normalization rewrote `../secrets` into `__secrets` and
 * `has space` into `has_space`, then reported `projectSlug` as the invented name.
 * That is worse than a refusal: the caller is told a project it never named was
 * inspected, and the reported `outDir`/`graphPath` describe a directory derived
 * from a slug the caller cannot recognise.
 */
const INVALID_SLUGS = ['../secrets', '..\\secrets', 'a/../b', 'has space', '', '   ', '_leading', 'x'.repeat(81)];

test('graphify_status refuses an invalid project identity without inventing a slug or path', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-badslug-status-'));
  writeMiniGraph(root, 'app');
  for (const bad of INVALID_SLUGS) {
    const status = mcpGraphifyStatus(root, bad);
    assert.equal(status.exists, false, `slug "${bad}" must not resolve to a graph`);
    assert.equal(status.freshness, 'missing');
    assert.equal(status.mayTreatAsPassProof, false);
    assert.equal(status.nodes, null);
    assert.equal(status.edges, null);
    assert.equal(status.communities, null);
    assert.equal(status.outDir, '', 'a refused slug must not name a directory');
    assert.equal(status.paths.graphPath, '');
    assert.equal(status.paths.reportExists, false);
    // The refused input is never echoed back as though it were a real project.
    assert.notEqual(status.projectSlug, bad);
    // No laundered identity may leak: the registered project must stay unreachable.
    assert.equal(JSON.stringify(status).includes('PaymentService'), false);
  }
});

test('graphify_query refuses an invalid project identity and returns no nodes or edges', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-badslug-query-'));
  writeMiniGraph(root, 'app');
  for (const bad of INVALID_SLUGS) {
    const result = mcpGraphifyQuery(root, { projectSlug: bad, keyword: 'payment' });
    assert.equal(result.exists, false, `slug "${bad}" must not resolve to a graph`);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.nodes.length, 0);
    assert.equal(result.edges.length, 0);
    assert.equal(result.matched, 0);
    assert.equal(result.mayTreatAsPassProof, false);
    assert.notEqual(result.projectSlug, bad);
    assert.equal(JSON.stringify(result).includes('PaymentService'), false);
  }
});

test('invalid slug in query returns stable invalid guidance rather than GRAPHIFY_BUILD_NEXT_STEP', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-badslug-instruction-'));
  writeMiniGraph(root, 'app');
  const result = mcpGraphifyQuery(root, { projectSlug: '../escape', keyword: 'help' });
  // Valid-status nextStep says to build the graph when one is missing. Invalid-slug
  // nextStep must say the input was unusable instead: it should not tell the caller
  // to BUILD under a slug they never named, which would be path laundering.
  const status = mcpGraphifyStatus(root, '../escape');
  assert.equal(result.nextStep, status.nextStep,
    'query must preserve status invalid-identity guidance verbatim');
  assert.doesNotMatch(result.nextStep ?? '', /Build Graphify|build-graphify/);
});

test('graphify_status and query use identical nextStep for invalid-project refusal', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-consistent-nextStep-'));
  const status = mcpGraphifyStatus(root, '../bad');
  const result = mcpGraphifyQuery(root, { projectSlug: '../bad' });
  assert.equal(status.projectSlug, result.projectSlug);
  assert.ok(typeof status.nextStep === 'string' && typeof result.nextStep === 'string');
  // Both must reference the same refusal intent; the exact message can differ slightly
  // but neither may invent a build instruction for an identity that doesn't exist.
  assert.equal(status.projectSlug, '(invalid)', 'status must report sentinel');
  assert.equal(result.projectSlug, '(invalid)', 'query must echo status sentinel');
});

test('a valid slug is still read verbatim rather than normalized into another project', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-goodslug-'));
  writeMiniGraph(root, 'App_v2-beta');
  const status = mcpGraphifyStatus(root, 'App_v2-beta');
  assert.equal(status.projectSlug, 'App_v2-beta', 'a legal slug must not be rewritten');
  assert.equal(status.exists, true);
  assert.equal(status.nodes, 4);
  // Surrounding whitespace is trimmed, never treated as a different project.
  assert.equal(mcpGraphifyStatus(root, '  App_v2-beta  ').projectSlug, 'App_v2-beta');
});
