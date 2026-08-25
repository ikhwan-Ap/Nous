import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { autoWriteGraphifyIgnore, generateGraphifyNotes, graphifyEvidenceSnippet, graphifyOutputDir } from '../graphify.js';

const INTEGRATIONS_DIR = dirname(fileURLToPath(new URL('../graphify.ts', import.meta.url)));

test('graphify keeps stack detection and ignore management in a cohesive sibling', () => {
  assert.equal(existsSync(join(INTEGRATIONS_DIR, 'graphify-stack-detect.ts')), true);
  const entrypoint = readFileSync(join(INTEGRATIONS_DIR, 'graphify.ts'), 'utf8');
  assert.match(entrypoint, /from ['"]\.\/graphify-stack-detect\.js['"]/);
  assert.doesNotMatch(entrypoint, /function detectStackDetailed|function resolveGraphifyIgnore|function autoWriteGraphifyIgnore/);
});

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

/**
 * The index writer iterates the plural counter keys (`modules`, `routes`, …)
 * but indexes `byType`, which is keyed by the singular node categories
 * (`module`, `route`, …). Every plural key therefore reads back `undefined`, and
 * the `for…of` over it throws before a single note is written — so the whole
 * notes endpoint fails for any graph, not just an unusual one.
 */
test('notes generation survives the plural index categories and writes real notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'src/app.ts', label: 'app', kind: 'module', path: 'src/app.ts' },
      { id: 'GET /health', label: 'health', kind: 'route', path: 'src/routes.ts' },
      { id: 'Button', label: 'Button', kind: 'component', path: 'src/Button.tsx' },
      { id: 'PayService', label: 'PayService', kind: 'service', path: 'src/pay.ts' },
    ],
    links: [{ source: 'src/app.ts', target: 'Button', label: 'renders' }],
  }));

  const result = generateGraphifyNotes(root, 'app');

  // The index is the entry point; without it the notes tree is unusable.
  assert.ok(result.files.includes('index.md'), 'the index must be produced');
  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');

  // Each plural heading must list the nodes its singular category collected.
  assert.match(index, /## Modules/);
  assert.match(index, /## Routes/);
  assert.match(index, /\[\[module\/app\|app\]\]/, 'a module must be linked under its own category');
  assert.match(index, /\[\[route\/health\|health\]\]/);
  assert.match(index, /\[\[component\/Button\|Button\]\]/);

  // Counts are reported per category and must reflect the nodes actually written.
  assert.equal(result.counts.modules, 1);
  assert.equal(result.counts.routes, 1);
  assert.equal(result.counts.components, 1);
  assert.equal(result.counts.services, 1);
  assert.equal(result.counts.callflows, 0);

  // A linked note must exist on disk rather than dangling from the index.
  assert.equal(existsSync(join(result.notesDir, 'module', 'app.md')), true);
});

test('graphify runtime boundary uses Nous-owned paths and does not write target ignore', () => {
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
