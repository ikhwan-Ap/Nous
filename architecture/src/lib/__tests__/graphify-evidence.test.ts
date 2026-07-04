import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { autoWriteGraphifyIgnore, graphifyEvidenceSnippet, graphifyOutputDir } from '../integrations/graphify.js';

test('graphify evidence snippet reads existing graph.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-evidence-'));
  const project = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'payment-service', label: 'PaymentService', kind: 'service' }],
    links: [],
  }));
  const snippet = graphifyEvidenceSnippet(root, 'app', 'show payment flow');
  assert.match(snippet, /Graphify Evidence/);
  assert.match(snippet, /PaymentService/);
});

test('graphify evidence ignores non-architecture questions', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-evidence-'));
  assert.equal(graphifyEvidenceSnippet(root, 'app', 'halo'), '');
});

test('graphify runtime boundary uses Hermes-owned paths and does not write target ignore', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-boundary-'));
  const app = mkdtempSync(join(tmpdir(), 'external-app-'));
  mkdirSync(join(root, 'config', 'graphify-presets'), { recursive: true });
  writeFileSync(join(root, 'config', 'graphify-presets', 'default.gitignore'), 'node_modules\n');
  const result = autoWriteGraphifyIgnore(root, app, null, 'external-app');
  assert.equal(result.written, true);
  assert.equal(result.path, join(root, 'projects', 'external-app', 'runtime', 'graphify', 'ignore.generated'));
  assert.equal(existsSync(join(app, '.graphifyignore')), false);
  assert.equal(graphifyOutputDir(root, 'external-app'), join(root, 'projects', 'external-app', 'runtime', 'graphify'));
});
