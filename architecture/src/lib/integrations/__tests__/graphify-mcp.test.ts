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
