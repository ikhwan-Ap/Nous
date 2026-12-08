import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as facade from '../graphify.js';

/** The exact runtime export set callers import from graphify.js */
const FACADE_RUNTIME_EXPORTS = [
  'GRAPHIFY_QUERY_CONTRACT',
  'GRAPHIFY_STATUS_CONTRACT',
  'GRAPHIFY_VIEW_MAX_COMMUNITIES',
  'GRAPHIFY_VIEW_MAX_EDGES',
  'GRAPHIFY_VIEW_MAX_GRAPH_BYTES',
  'GRAPHIFY_VIEW_MAX_NODES',
  'autoWriteGraphifyIgnore',
  'checkGraphifyStatus',
  'detectStack',
  'detectStackDetailed',
  'generateGraphifyNotes',
  'graphifyEvidenceSnippet',
  'graphifyOutputDir',
  'graphifyViewDto',
  'mcpGraphifyQuery',
  'mcpGraphifyStatus',
  'projectRuntimeDir',
  'resolveGraphifyIgnore',
  'resolveRegisteredProjectRoot',
  'runGraphifyBuild',
  'runGraphifyQuery',
];

test('graphify facade exports exactly the pinned public surface', () => {
  // Expect RED before any extraction: this test passes today; after moving implementations it must still pass via re-exports.
  assert.deepEqual(
    Object.keys(facade).sort(),
    [...FACADE_RUNTIME_EXPORTS].sort(),
    'facade export set changed — every caller imports these names from graphify.js',
  );
});

test('facade preserves view caps and refusal reason for an unknown project', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-facade-'));
  const result = facade.graphifyViewDto(root, 'definitely-not-a-registered-project');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'graphify_view_invalid_project');
  assert.equal(facade.GRAPHIFY_VIEW_MAX_NODES, 500);
  assert.equal(facade.GRAPHIFY_VIEW_MAX_EDGES, 1000);
  assert.equal(facade.GRAPHIFY_VIEW_MAX_COMMUNITIES, 64);
  assert.equal(facade.GRAPHIFY_VIEW_MAX_GRAPH_BYTES, 16 * 1024 * 1024);
});

test('facade preserves MCP sentinel refusal and soft-fail shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-facade-'));
  // Refused identity: fixed sentinel, no path leaked, never PASS proof.
  const refused = facade.mcpGraphifyStatus(root, '../escape');
  assert.equal(refused.ok, true);
  assert.equal(refused.projectSlug, '(invalid)');
  assert.equal(refused.exists, false);
  assert.equal(refused.outDir, '');
  assert.equal(refused.paths.graphPath, '');
  assert.equal(refused.mayTreatAsPassProof, false);
  assert.match(refused.nextStep ?? '', /not a usable project identity/);

  // Valid identity, no graph: soft-fail with build guidance and canonical outDir.
  const missing = facade.mcpGraphifyStatus(root, 'app');
  assert.equal(missing.contract, 'graphify_status/v1');
  assert.equal(missing.projectSlug, 'app');
  assert.equal(missing.exists, false);
  assert.equal(missing.freshness, 'missing');
  assert.equal(missing.nodes, null);
  assert.equal(missing.edges, null);
  assert.equal(missing.communities, null);
  assert.equal(missing.outDir, facade.graphifyOutputDir(root, 'app'));
  assert.match(missing.nextStep ?? '', /No graph built yet/);

  // Query soft-fails on the same missing graph and never invents nodes.
  const query = facade.mcpGraphifyQuery(root, { projectSlug: 'app', keyword: 'anything' });
  assert.equal(query.contract, 'graphify_query/v1');
  assert.equal(query.exists, false);
  assert.deepEqual(query.nodes, []);
  assert.deepEqual(query.edges, []);
  assert.equal(query.matched, 0);
  assert.equal(query.query.limit, 40);
  assert.equal(query.mayTreatAsPassProof, false);
});

test('facade preserves evidence snippet gating and invalid-identity silence', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-facade-'));
  // Invalid slug returns empty string, never throws.
  assert.equal(facade.graphifyEvidenceSnippet(root, '../escape', 'show architecture flow'), '');
});
