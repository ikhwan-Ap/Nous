import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { autoWriteGraphifyIgnore, checkGraphifyStatus, generateGraphifyNotes, graphifyEvidenceSnippet, graphifyOutputDir } from '../graphify.js';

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

test('graphify evidence invalid project identity returns empty instead of throwing', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-evidence-invalid-'));
  assert.doesNotThrow(() => graphifyEvidenceSnippet(root, '../escape', 'show architecture flow'));
  assert.equal(graphifyEvidenceSnippet(root, '../escape', 'show architecture flow'), '');
});

test('graphify status invalid project identity returns bounded unavailable result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-status-invalid-'));
  const previous = process.env.GRAPHIFY_BIN;
  // Existing executable lets version probing complete, reaching project validation.
  process.env.GRAPHIFY_BIN = process.execPath;
  try {
    const status = await checkGraphifyStatus(root, '../escape');
    assert.equal(status.available, false);
    assert.equal(status.version, null);
    assert.match(status.error ?? '', /invalid project/i);
    assert.doesNotMatch(JSON.stringify(status), /escape|projects|runtime|graph\.json/);
  } finally {
    if (previous === undefined) delete process.env.GRAPHIFY_BIN;
    else process.env.GRAPHIFY_BIN = previous;
  }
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

test('notes generation classifies current Graphify nodes by specific node_type before coarse file_type', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-v017-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{
      id: 'route:GET:/health',
      label: 'GET /health',
      node_type: 'route',
      file_type: 'code',
      source_file: 'src/routes/health.ts',
    }],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.routes, 1);
  assert.equal(result.counts.modules, 0);
  assert.equal(existsSync(join(result.notesDir, 'route', 'GET _health.md')), true);
  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  assert.match(index, /## Routes\n\n- \[\[route\/GET _health\|GET \/health\]\]/);
});

test('notes generation normalizes project identity once for reads, writes, result, and index bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-slug-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({ nodes: [], links: [] }));

  const canonical = generateGraphifyNotes(root, 'app');
  const canonicalIndex = readFileSync(join(canonical.notesDir, 'index.md'), 'utf8');
  assert.match(canonicalIndex, /^# app — Graphify Notes\n/);

  const result = generateGraphifyNotes(root, '  app  ');
  const normalizedIndex = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  assert.equal(result.projectSlug, 'app');
  assert.equal(result.notesDir, join(root, 'projects', 'app', 'graphify-notes'));
  assert.equal(normalizedIndex, canonicalIndex,
    'raw and normalized spellings must produce byte-identical canonical index');
  assert.match(normalizedIndex, /^# app — Graphify Notes\n/);
  assert.equal(existsSync(join(root, 'projects', '  app  ')), false);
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

/**
 * The output directory is the lifecycle-owned canonical path and nothing else.
 *
 * The previous implementation probed four legacy locations before falling back to
 * canonical, so a stale `projects/<slug>/.graphify/graph.json` or
 * `projects/<slug>/graphify-out/graph.json` left over from the 0.8.x binary would
 * WIN over the canonical directory the schedule/publication workers actually write.
 * A reader would then be served an old graph while publication reported success
 * against a directory nobody was reading.
 */
test('graphify output dir resolves to canonical runtime path only, ignoring legacy siblings', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-canonical-'));
  const canonical = join(root, 'projects', 'app', 'runtime', 'graphify');

  // Legacy Nous-side locations carrying a graph the old fallback ladder preferred.
  for (const legacy of ['.graphify', 'graphify-out']) {
    const dir = join(root, 'projects', 'app', legacy);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'graph.json'), JSON.stringify({ nodes: [{ id: 'legacy' }], links: [] }));
    writeFileSync(join(dir, 'GRAPH_REPORT.md'), '# legacy\n');
  }

  // No canonical artifact exists yet: the legacy ladder would have returned a
  // legacy directory here, which is exactly the drift being removed.
  assert.equal(graphifyOutputDir(root, 'app'), canonical);

  // With a canonical artifact present the answer is unchanged.
  mkdirSync(canonical, { recursive: true });
  writeFileSync(join(canonical, 'graph.json'), JSON.stringify({ nodes: [], links: [] }));
  assert.equal(graphifyOutputDir(root, 'app'), canonical);
});

test('graphify output dir refuses traversal and malformed slugs instead of laundering them', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-slug-'));
  // The old lossy normalization rewrote `../evil` into `__evil`, inventing a
  // project identity the caller never named. Strict normalization refuses.
  for (const bad of ['../evil', '..\\evil', 'a/../b', 'has space', '', '   ', '_leading', 'x'.repeat(81)]) {
    assert.throws(() => graphifyOutputDir(root, bad), /slug/i, `slug "${bad}" must be refused`);
  }
});
