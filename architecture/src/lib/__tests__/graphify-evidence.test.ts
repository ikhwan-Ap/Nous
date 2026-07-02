import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { graphifyEvidenceSnippet } from '../integrations/graphify.js';

test('graphify evidence snippet reads existing graph.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-evidence-'));
  const project = join(root, 'projects', 'app', '.graphify');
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
