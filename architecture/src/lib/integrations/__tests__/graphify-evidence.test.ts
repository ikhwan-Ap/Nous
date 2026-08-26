import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { autoWriteGraphifyIgnore, checkGraphifyStatus, generateGraphifyNotes, graphifyEvidenceSnippet, graphifyOutputDir } from '../graphify.js';

const INTEGRATIONS_DIR = dirname(fileURLToPath(new URL('../graphify.ts', import.meta.url)));

/**
 * An unpaired surrogate — a high one with no low following, or a low one with no
 * high before it. A correctly paired surrogate (any astral character, e.g. an
 * emoji) is well-formed and must not match.
 */
const LONE_SURROGATE_RE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;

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

/**
 * Two distinct nodes whose labels sanitize to the same string (`/` and `\` both
 * become `_`) previously produced the same `<label>.md` path, so the second write
 * silently overwrote the first: one note for two classified nodes, an index with
 * two links pointing at one file, and a count that claimed both were written.
 */
test('notes generation keeps distinct nodes whose labels sanitize identically', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-sanitize-collision-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'node:posix', label: 'src/app.ts', node_type: 'module' },
      { id: 'node:win', label: 'src\\app.ts', node_type: 'module' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.modules, 2);
  const written = result.files.filter((f) => f !== 'index.md');
  assert.equal(new Set(written).size, 2, 'each classified node needs its own note path');

  const bodies = written.map((f) => readFileSync(join(result.notesDir, f), 'utf8'));
  assert.ok(bodies.some((b) => b.includes('node:posix')), 'first node must survive');
  assert.ok(bodies.some((b) => b.includes('node:win')), 'second node must not overwrite the first');

  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  for (const file of written) {
    const link = file.replace(/\\/g, '/').replace(/\.md$/, '');
    assert.ok(index.includes(`[[${link}|`), `index must link the real note path ${link}`);
  }
});

/**
 * Long labels sharing a 120-char prefix truncate to the same stem. The suffix has
 * to keep them apart while the filename stays bounded — a longer name is not an
 * acceptable fix, and neither is dropping one of the notes.
 */
test('notes generation keeps distinct nodes whose long labels truncate to the same stem', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-truncation-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  const prefix = 'x'.repeat(140);
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'node:alpha', label: `${prefix}-alpha`, node_type: 'service' },
      { id: 'node:beta', label: `${prefix}-beta`, node_type: 'service' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.services, 2);
  const written = result.files.filter((f) => f !== 'index.md');
  assert.equal(new Set(written).size, 2, 'truncated labels must not share one note file');
  for (const file of written) {
    const stem = file.replace(/\\/g, '/').split('/').pop() ?? '';
    assert.ok(stem.length <= 123, `note filename must stay bounded, got ${stem.length} chars`);
    assert.equal(existsSync(join(result.notesDir, file)), true);
  }
  const bodies = written.map((f) => readFileSync(join(result.notesDir, f), 'utf8'));
  assert.ok(bodies.some((b) => b.includes('node:alpha')));
  assert.ok(bodies.some((b) => b.includes('node:beta')));
});

/**
 * The same graph delivered in a different node order is the same graph. If a
 * filename depended on arrival position, a rebuild would rename notes and break
 * every link that already pointed at them.
 */
test('notes generation resolves identical filenames regardless of node order', () => {
  const nodes = [
    { id: 'node:posix', label: 'src/app.ts', node_type: 'module' },
    { id: 'node:win', label: 'src\\app.ts', node_type: 'module' },
    { id: 'node:third', label: 'other', node_type: 'module' },
  ];

  function run(order: typeof nodes): { files: string[]; index: string } {
    const root = mkdtempSync(join(tmpdir(), 'graphify-notes-order-'));
    const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'graph.json'), JSON.stringify({ nodes: order, links: [] }));
    const result = generateGraphifyNotes(root, 'app');
    return {
      files: result.files.slice().sort(),
      index: readFileSync(join(result.notesDir, 'index.md'), 'utf8'),
    };
  }

  const forward = run(nodes);
  const reversed = run(nodes.slice().reverse());

  assert.deepEqual(reversed.files, forward.files, 'note paths must not depend on input order');
  assert.equal(reversed.index, forward.index, 'index bytes must not depend on input order');
});

/**
 * Filenames and Related links are addressed by stable node identity. Without one,
 * or with one shared by several nodes, no addressing scheme is truthful — so the
 * generator must refuse rather than fabricate an identity from position or label.
 */
test('notes generation fails closed when a classified node has no stable id', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-noid-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ label: 'orphan', node_type: 'service' }],
    links: [],
  }));

  assert.throws(() => generateGraphifyNotes(root, 'app'), /stable id/i);
});

test('notes generation fails closed when several classified nodes share one id', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-dupid-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'svc:pay', label: 'PayA', node_type: 'service' },
      { id: 'svc:pay', label: 'PayB', node_type: 'service' },
    ],
    links: [],
  }));

  assert.throws(() => generateGraphifyNotes(root, 'app'), /reuses one stable node id/i);
});

/**
 * `relation` is the current producer's typed edge; the note previously read only
 * the legacy `label`, so every 0.17 edge displayed the neutral `related` and the
 * typed edge was lost. A non-scalar relation must not reach the note either — a
 * raw object stringifies to `[object Object]` in an operator-facing document.
 */
test('notes generation shows the current relation before legacy edge names', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-relation-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
      { id: 'ui:button', label: 'Button', node_type: 'component' },
      { id: 'route:health', label: 'health', node_type: 'route' },
    ],
    links: [
      // 0.17 typed edge must win over every legacy name present on the same link.
      { source: 'mod:app', target: 'svc:pay', relation: 'CALLS', kind: 'legacy-kind', label: 'legacy-label', type: 'legacy-type' },
      // Legacy graphs keep working: kind, then label, then type.
      { source: 'mod:app', target: 'ui:button', kind: 'RENDERS', label: 'legacy-label' },
      // Neither a scalar relation nor any legacy scalar: neutral, never stringified.
      { source: 'mod:app', target: 'route:health', relation: { via: 'router' } },
    ],
  }));

  const result = generateGraphifyNotes(root, 'app');
  const moduleNote = result.files.find((f) => f.replace(/\\/g, '/').startsWith('module/'));
  assert.ok(moduleNote, 'the module note must exist');
  const body = readFileSync(join(result.notesDir, moduleNote), 'utf8');

  assert.match(body, /\(CALLS\)/, 'link.relation must be preferred');
  assert.doesNotMatch(body, /legacy-label|legacy-type|legacy-kind/);
  assert.match(body, /\(RENDERS\)/, 'legacy kind stays readable when relation is absent');
  assert.match(body, /\(related\)/, 'a non-scalar relation falls back to the neutral word');
  assert.doesNotMatch(body, /\[object Object\]|\{"via"/, 'never stringify a relation object into the note');
});

/**
 * A Related link must address a note that exists. Targets that were never
 * classified get no note, so linking them produced a dead wiki link — and the
 * old writer emitted a category-less `[[label]]` that could not resolve at all.
 */
test('notes generation never links a Related target whose note was not written', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-dangling-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      // Classified as `other`: no note directory, so no link may address it.
      { id: 'blob:data', label: 'data', node_type: 'asset' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [
      { source: 'mod:app', target: 'blob:data', relation: 'READS' },
      // A target absent from the node list entirely.
      { source: 'mod:app', target: 'ghost:missing', relation: 'CALLS' },
      { source: 'mod:app', target: 'svc:pay', relation: 'USES' },
    ],
  }));

  const result = generateGraphifyNotes(root, 'app');
  const moduleNote = result.files.find((f) => f.replace(/\\/g, '/').startsWith('module/'));
  assert.ok(moduleNote, 'the module note must exist');
  const body = readFileSync(join(result.notesDir, moduleNote), 'utf8');

  // Every wiki link in the note must resolve to a file that was actually written.
  const links = [...body.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]);
  assert.ok(links.length > 0, 'the classified neighbour must still be linked');
  for (const link of links) {
    assert.equal(existsSync(join(result.notesDir, `${link}.md`)), true, `link [[${link}]] must resolve to a written note`);
    assert.match(link, /^[a-z]+\//, 'links must carry the category directory they live in');
  }
  assert.ok(links.some((l) => l.startsWith('service/')), 'the classified service neighbour must be linked');
  assert.doesNotMatch(body, /\[\[[^\]]*ghost:missing/);
  assert.doesNotMatch(body, /\[\[[^\]]*blob:data/);
});

/**
 * "Fail closed" has to mean no filesystem effect at all. Creating the notes
 * directory before validating identity leaves an empty generated tree behind for
 * a graph that was refused, which reads to an operator as a build that produced
 * nothing rather than a build that was rejected.
 */
test('notes generation touches no filesystem state when the graph is refused', () => {
  for (const nodes of [
    [{ label: 'orphan', node_type: 'service' }],
    [
      { id: 'svc:pay', label: 'PayA', node_type: 'service' },
      { id: 'svc:pay', label: 'PayB', node_type: 'service' },
    ],
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'graphify-notes-nowrite-'));
    const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'graph.json'), JSON.stringify({ nodes, links: [] }));

    assert.throws(() => generateGraphifyNotes(root, 'app'));
    assert.equal(existsSync(join(root, 'projects', 'app', 'graphify-notes')), false,
      'a refused graph must not leave a generated notes directory behind');
  }
});

/**
 * Windows and macOS resolve `Foo.md` and `foo.md` to the same file, and NFC/NFD
 * spellings of the same label are canonically equivalent on macOS. A
 * case-sensitive, form-sensitive collision key therefore reports "no collision"
 * and the second note overwrites the first on exactly the platforms Nous runs on.
 */
test('notes generation separates note filenames that differ only by case', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-case-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'node:upper', label: 'Payment', node_type: 'service' },
      { id: 'node:lower', label: 'payment', node_type: 'service' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.services, 2);
  const written = result.files.filter((f) => f !== 'index.md');
  const caseFolded = written.map((f) => f.replace(/\\/g, '/').toLowerCase());
  assert.equal(new Set(caseFolded).size, 2,
    'case-insensitive filesystems must still see two distinct note paths');
  for (const file of written) {
    assert.equal(existsSync(join(result.notesDir, file)), true);
  }
});

test('notes generation separates note filenames that differ only by Unicode form', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-nfc-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  // Composed vs decomposed "é": canonically equivalent, so a form-sensitive key
  // treats them as different names while the filesystem treats them as one.
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'node:nfc', label: 'café', node_type: 'module' },
      { id: 'node:nfd', label: 'café', node_type: 'module' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.modules, 2);
  const written = result.files.filter((f) => f !== 'index.md');
  const canonical = written.map((f) => f.replace(/\\/g, '/').normalize('NFC').toLowerCase());
  assert.equal(new Set(canonical).size, 2,
    'canonically equivalent labels must resolve to distinct note paths');
});

/**
 * The index is the entry point to the tree. Publishing it before the notes it
 * links means any later write failure leaves a visible index whose links all
 * dangle — the exact dangling-link state the resolver exists to prevent.
 */
test('notes generation publishes the index only after every note it links exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-order-publish-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');
  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');

  const links = [...index.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]);
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.equal(existsSync(join(result.notesDir, `${link}.md`)), true,
      `index link [[${link}]] must already resolve once the index is visible`);
  }

  // The index is the last file published, so its mtime never precedes a note it links.
  const indexTime = statSync(join(result.notesDir, 'index.md')).mtimeMs;
  for (const link of links) {
    assert.ok(statSync(join(result.notesDir, `${link}.md`)).mtimeMs <= indexTime,
      'every linked note must be published before the index that advertises it');
  }
});

/**
 * Notes are generated evidence, not a sink for raw producer strings. A label,
 * property, or relation carrying newlines and Markdown/wiki syntax could
 * otherwise forge headings, inject links, and break out of the structure the
 * generator owns.
 */
test('notes generation neutralizes hostile Markdown in labels, properties, and relations', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-hostile-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      {
        id: 'mod:evil',
        label: 'app\n# Forged Heading\n[[forged/link]]',
        node_type: 'module',
        'weird\nkey': 'value\n## Injected Section\n- **fake**: x',
        note: '`code` and [[wiki/link]] and | pipe',
      },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [{ source: 'mod:evil', target: 'svc:pay', relation: 'CALLS\n# Nope\n[[bad/link]]' }],
  }));

  const result = generateGraphifyNotes(root, 'app');
  const moduleNote = result.files.find((f) => f.replace(/\\/g, '/').startsWith('module/'));
  assert.ok(moduleNote, 'the module note must exist');
  const body = readFileSync(join(result.notesDir, moduleNote), 'utf8');

  // Exactly the three headings the generator owns render, and nothing else. A
  // hostile value may survive as inert characters inside one of them, but it must
  // never open a heading line of its own.
  const headings = [...body.matchAll(/^#+ .*$/gm)].map((m) => m[0]);
  assert.equal(headings.length, 3, 'only the generator opens rendered headings');
  assert.match(headings[0], /^# /, 'the note title');
  assert.equal(headings[1], '## Properties');
  assert.equal(headings[2], '## Related');
  assert.doesNotMatch(body, /^#+ *(Forged|Injected|Nope)/m,
    'no injected heading may start a line in a generated note');

  // Only links the resolver produced may appear, and each must resolve.
  const links = [...body.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]);
  for (const link of links) {
    assert.equal(existsSync(join(result.notesDir, `${link}.md`)), true,
      `link [[${link}]] must resolve to a written note`);
  }
  assert.doesNotMatch(body, /\[\[forged\/link\]\]|\[\[bad\/link\]\]|\[\[wiki\/link\]\]/);

  // A relation carrying line breaks is not a bounded scalar, so it is reported as
  // the neutral word rather than smuggled in as a typed edge.
  assert.match(body, /\(related\)/);
  assert.doesNotMatch(body, /Nope/);

  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  const indexHeadings = [...index.matchAll(/^#+ .*$/gm)].map((m) => m[0]);
  assert.deepEqual(indexHeadings.filter((h) => /Forged|Injected/.test(h)), [],
    'the index must not carry an injected heading either');
});

test('notes generation bounds oversized graph scalars instead of dumping them', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-oversize-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  const huge = 'y'.repeat(50_000);
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:big', label: huge, node_type: 'module', blob: huge }],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');
  const moduleNote = result.files.find((f) => f.replace(/\\/g, '/').startsWith('module/'));
  assert.ok(moduleNote, 'the module note must exist');
  const body = readFileSync(join(result.notesDir, moduleNote), 'utf8');

  assert.ok(body.length < 5_000, `note must stay bounded, got ${body.length} chars`);
  assert.doesNotMatch(body, /y{5000}/, 'an oversized scalar must never be dumped whole');
});

/**
 * `Object.entries(null)` throws a raw TypeError, and a malformed entry must not
 * reach the filesystem at all. Nous refuses the graph with a stable bounded
 * message instead of leaking an internal stack.
 */
test('notes generation refuses malformed node and link entries with a bounded error', () => {
  for (const graph of [
    { nodes: [null], links: [] },
    { nodes: ['not-an-object'], links: [] },
    { nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }], links: [null] },
    { nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }], links: ['nope'] },
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'graphify-notes-malformed-'));
    const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'graph.json'), JSON.stringify(graph));

    assert.throws(() => generateGraphifyNotes(root, 'app'), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.doesNotMatch(err.message, /Cannot convert|is not iterable|undefined is not/,
        'a malformed graph must not surface a raw TypeError');
      assert.match(err.message, /malformed/i);
      return true;
    });
    assert.equal(existsSync(join(root, 'projects', 'app', 'graphify-notes')), false,
      'a malformed graph must not leave a generated notes directory behind');
  }
});

/**
 * The generator has no ownership marker proving a file under `graphify-notes/`
 * was produced by a previous run. Anything already sitting on a target path is
 * therefore unknown content: overwriting it destroys it, and the rollback that
 * follows a later failure would then delete the original outright. Until an
 * ownership contract exists, a target conflict is refused.
 */
test('notes generation refuses to overwrite a pre-existing note target', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-conflict-note-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  mkdirSync(join(notesDir, 'module'), { recursive: true });
  const target = join(notesDir, 'module', 'app.md');
  const original = '# hand written, not generated\n';
  writeFileSync(target, original, 'utf8');

  assert.throws(() => generateGraphifyNotes(root, 'app'), /conflict|refus/i);
  assert.equal(readFileSync(target, 'utf8'), original,
    'pre-existing note bytes must survive the refusal unchanged');
  assert.equal(existsSync(join(notesDir, 'index.md')), false,
    'a refused run must not publish an index');
});

test('notes generation refuses when an index is already present', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-conflict-index-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  mkdirSync(notesDir, { recursive: true });
  const original = '# someone else\'s index\n';
  writeFileSync(join(notesDir, 'index.md'), original, 'utf8');

  assert.throws(() => generateGraphifyNotes(root, 'app'), /conflict|refus/i);
  assert.equal(readFileSync(join(notesDir, 'index.md'), 'utf8'), original,
    'a pre-existing index must survive the refusal unchanged');
  assert.equal(existsSync(join(notesDir, 'module')), false,
    'a refused run must not create category directories');
});

/**
 * `existsSync` asks about one exact spelling. On a case-sensitive dev host it
 * answers "absent" for `APP.md` when the target is `app.md`, and no filesystem
 * normalizes NFD to NFC on lookup — so the conflict is missed and the unknown
 * file is destroyed on the very platforms the resolver already canonicalizes for.
 */
test('notes generation detects target conflicts that differ only by case or Unicode form', () => {
  for (const [label, existingName] of [
    ['app', 'APP.md'],
    // Decomposed "é" on disk vs the composed spelling the resolver produces.
    ['café', 'café.md'],
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'graphify-notes-conflict-canon-'));
    const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
      nodes: [{ id: 'mod:app', label, node_type: 'module' }],
      links: [],
    }));

    const notesDir = join(root, 'projects', 'app', 'graphify-notes');
    mkdirSync(join(notesDir, 'module'), { recursive: true });
    const target = join(notesDir, 'module', existingName);
    const original = `# unknown content ${existingName}\n`;
    writeFileSync(target, original, 'utf8');

    assert.throws(() => generateGraphifyNotes(root, 'app'), /conflict|refus/i,
      `an existing ${existingName} must be recognized as a conflict`);
    assert.equal(readFileSync(target, 'utf8'), original,
      `${existingName} must survive the refusal unchanged`);
  }
});

/**
 * Rollback may only undo what this call created. A note written by this run is
 * removed; a directory that already existed, and any file this run did not
 * create, must be left exactly as found.
 */
test('notes generation rollback removes only the files it newly created', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-rollback-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [],
  }));

  // Unrelated content already living in the notes tree, on no planned path.
  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  mkdirSync(notesDir, { recursive: true });
  const keep = join(notesDir, 'keep-me.md');
  writeFileSync(keep, 'operator notes\n', 'utf8');

  // Fail on the second note, after the first has really been written.
  let writes = 0;
  assert.throws(() => generateGraphifyNotes(root, 'app', {
    writeFile: (path: string, data: string) => {
      writes += 1;
      if (writes === 2) throw new Error('injected write fault');
      writeFileSync(path, data, 'utf8');
    },
  }), /injected write fault/);

  assert.equal(readFileSync(keep, 'utf8'), 'operator notes\n',
    'unrelated pre-existing content must survive rollback');
  assert.equal(existsSync(notesDir), true, 'a pre-existing notes directory must not be removed');
  assert.equal(existsSync(join(notesDir, 'index.md')), false,
    'no index may be left behind by a failed run');
  // Directories this run created are removed outright, so their absence is the
  // assertion — guarding on `existsSync` would make it vacuous.
  for (const stray of ['module', 'service']) {
    assert.equal(existsSync(join(notesDir, stray)), false,
      `rollback must remove the ${stray} directory it created`);
  }
});

test('notes generation succeeds and publishes the index last when no target conflicts exist', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-noconflict-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [],
  }));

  // An existing notes directory holding unrelated content is not a conflict:
  // no planned path addresses it, so it is left untouched.
  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  mkdirSync(notesDir, { recursive: true });
  writeFileSync(join(notesDir, 'keep-me.md'), 'operator notes\n', 'utf8');

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(readFileSync(join(notesDir, 'keep-me.md'), 'utf8'), 'operator notes\n');
  assert.equal(result.counts.modules, 1);
  assert.equal(result.counts.services, 1);
  const indexTime = statSync(join(notesDir, 'index.md')).mtimeMs;
  for (const file of result.files.filter((f) => f !== 'index.md')) {
    assert.equal(existsSync(join(notesDir, file)), true);
    assert.ok(statSync(join(notesDir, file)).mtimeMs <= indexTime,
      'the index is published only after the notes it links');
  }
});

/**
 * Regeneration is the normal case: a rebuild must replace the notes an earlier
 * run produced. Ownership is proven from the provenance line this function itself
 * writes into every file, so a replaced file is one Nous demonstrably generated —
 * not one whose ownership was assumed from its location.
 */
test('notes generation replaces notes a previous run generated', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-regen-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const first = generateGraphifyNotes(root, 'app');
  const notePath = join(first.notesDir, first.files.find((f) => f !== 'index.md') as string);
  assert.equal(existsSync(notePath), true);

  // A second build of the same graph succeeds and produces the same bytes.
  const firstBytes = readFileSync(notePath, 'utf8');
  const second = generateGraphifyNotes(root, 'app');
  assert.deepEqual(second.files.slice().sort(), first.files.slice().sort());
  assert.equal(readFileSync(notePath, 'utf8'), firstBytes);

  // A changed graph replaces the previous generated note rather than refusing.
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module', extra: 'added' }],
    links: [],
  }));
  generateGraphifyNotes(root, 'app');
  assert.match(readFileSync(notePath, 'utf8'), /added/,
    'a regenerated note must carry the new graph content');
});

/**
 * A symlink, junction, or reparse point on any component of a target path
 * redirects the write outside `graphify-notes/`. `existsSync` follows links, so
 * the conflict check sees a normal file and the generator writes through the link
 * into content it was never allowed to touch. Every component is checked with
 * `lstat`, which describes the link itself, before any mutation.
 */
test('notes generation refuses a category directory that is a junction or symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-linkdir-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  // The escape target holds unrelated content and NO file on a planned path, so
  // the ownership check has nothing to catch: only a link check can refuse this.
  const outside = join(root, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'unrelated.md'), 'private\n', 'utf8');

  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  mkdirSync(notesDir, { recursive: true });
  try {
    symlinkSync(outside, join(notesDir, 'module'), 'junction');
  } catch {
    return; // link creation unavailable on this host; nothing to assert
  }

  assert.throws(() => generateGraphifyNotes(root, 'app'), /link|reparse|refus/i);
  assert.deepEqual(readdirSync(outside), ['unrelated.md'],
    'nothing may be written through the link into outside content');
});

test('notes generation refuses a notes directory that is a junction or symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-linkroot-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const outside = join(root, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'keep.md'), 'private\n', 'utf8');

  mkdirSync(join(root, 'projects', 'app'), { recursive: true });
  try {
    symlinkSync(outside, join(root, 'projects', 'app', 'graphify-notes'), 'junction');
  } catch {
    return;
  }

  assert.throws(() => generateGraphifyNotes(root, 'app'), /link|reparse|refus/i);
  assert.deepEqual(readdirSync(outside), ['keep.md'],
    'a linked notes directory must not be written into');
});

/**
 * `String.prototype.slice` cuts UTF-16 code units, so a 120-unit cap can split a
 * surrogate pair and leave a lone surrogate — an ill-formed filename. Two
 * different emoji sharing a 119-char prefix both truncate to the same broken
 * stem, so the notes must still be two real files with a truthful index.
 */
test('notes generation truncates filenames by code point and keeps emoji labels distinct', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-emoji-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  const prefix = 'x'.repeat(119);
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'node:grin', label: `${prefix}\u{1F600}`, node_type: 'module' },
      { id: 'node:beam', label: `${prefix}\u{1F601}`, node_type: 'module' },
      // A label that collides with nothing still gets truncated, so it exercises
      // the plain path where no digest suffix trims the split surrogate away.
      { id: 'node:solo', label: `${'y'.repeat(119)}\u{1F602}`, node_type: 'module' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.modules, 3, 'counts must match the notes actually written');
  const written = result.files.filter((f) => f !== 'index.md');
  assert.equal(new Set(written).size, 3);
  for (const file of written) {
    assert.equal(existsSync(join(result.notesDir, file)), true, `${file} must be a real file`);
    // A lone surrogate is an ill-formed filename; a correctly paired one (a real
    // emoji) is fine, so the check targets unpaired surrogates only.
    assert.doesNotMatch(file, LONE_SURROGATE_RE, 'no lone surrogate in a filename');
  }
  // The index must name exactly the files on disk.
  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  const links = [...index.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]);
  assert.equal(links.length, 3);
  for (const link of links) {
    assert.equal(existsSync(join(result.notesDir, `${link}.md`)), true,
      `index link [[${link}]] must resolve`);
    assert.doesNotMatch(link, LONE_SURROGATE_RE, 'no lone surrogate in an index link');
  }
});

/**
 * Directory rollback used `rmSync(dir, { recursive: false })`, which always
 * raises EISDIR on a directory — so a directory this run created was never
 * actually removed and the swallowed error hid it.
 */
test('notes generation rollback removes directories it newly created', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-dirrollback-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const notesDir = join(root, 'projects', 'app', 'graphify-notes');
  assert.throws(() => generateGraphifyNotes(root, 'app', {
    writeFile: () => { throw new Error('injected write fault'); },
  }), /injected write fault/);

  assert.equal(existsSync(join(notesDir, 'module')), false,
    'a category directory this run created must be removed on rollback');
  assert.equal(existsSync(notesDir), false,
    'a notes directory this run created must be removed on rollback');
});

/**
 * A malformed top-level graph must be refused with a bounded message before any
 * filesystem mutation, exactly like a malformed node or link entry.
 */
test('notes generation refuses a malformed top-level graph before writing', () => {
  for (const raw of ['null', '[]', '"text"', '42', '{"nodes":{},"links":[]}', '{"nodes":[],"links":{}}']) {
    const root = mkdtempSync(join(tmpdir(), 'graphify-notes-topmalformed-'));
    const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'graph.json'), raw);

    assert.throws(() => generateGraphifyNotes(root, 'app'), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /malformed/i, `"${raw}" must be refused as malformed`);
      return true;
    });
    assert.equal(existsSync(join(root, 'projects', 'app', 'graphify-notes')), false,
      `"${raw}" must not leave a notes directory behind`);
  }
});

test('notes generation regenerates byte-identical notes and index', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-bytes-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      { id: 'mod:app', label: 'app', node_type: 'module' },
      { id: 'svc:pay', label: 'PayService', node_type: 'service' },
    ],
    links: [{ source: 'mod:app', target: 'svc:pay', relation: 'CALLS' }],
  }));
  writeFileSync(join(outDir, 'GRAPH_REPORT.md'), '# report\n\nsome detail\n');

  const first = generateGraphifyNotes(root, 'app');
  const snapshot = first.files.map((f) => readFileSync(join(first.notesDir, f), 'utf8'));

  const second = generateGraphifyNotes(root, 'app');
  assert.deepEqual(second.files, first.files);
  assert.deepEqual(second.counts, first.counts);
  second.files.forEach((f, i) => {
    assert.equal(readFileSync(join(second.notesDir, f), 'utf8'), snapshot[i],
      `${f} must regenerate byte-identically`);
  });
});

/**
 * Preflight proves a target absent, but the write happens afterwards. A file that
 * appears in that window must not be clobbered, so a target proven absent is
 * created exclusively and a replaced generator-owned file is not.
 */
test('notes generation creates proven-absent targets exclusively', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-exclusive-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [{ id: 'mod:app', label: 'app', node_type: 'module' }],
    links: [],
  }));

  const seen: Array<{ name: string; exclusive: boolean }> = [];
  const record = (path: string, data: string, exclusive: boolean) => {
    seen.push({ name: path.replace(/\\/g, '/').split('/').pop() as string, exclusive });
    writeFileSync(path, data, 'utf8');
  };

  generateGraphifyNotes(root, 'app', { writeFile: record });
  assert.deepEqual(seen.map((s) => s.exclusive), [true, true],
    'a first build writes every target exclusively');

  // Second build replaces files it owns, so exclusive creation no longer applies.
  seen.length = 0;
  generateGraphifyNotes(root, 'app', { writeFile: record });
  assert.deepEqual(seen.map((s) => s.exclusive), [false, false],
    'regenerating an owned file must not demand exclusive creation');

  // And the exclusive flag the default writer uses really does refuse a file that
  // appeared after preflight, rather than silently truncating it.
  const raced = join(root, 'raced.md');
  writeFileSync(raced, 'appeared after preflight\n', 'utf8');
  assert.throws(() => writeFileSync(raced, 'clobber', { encoding: 'utf8', flag: 'wx' }), /EEXIST/);
  assert.equal(readFileSync(raced, 'utf8'), 'appeared after preflight\n');
});

/**
 * A code-point cap is not a filesystem cap. ext4 and APFS bound a single name at
 * 255 *bytes*, and one astral code point costs four UTF-8 bytes — so 120 code
 * points is 480 bytes and the write fails outright on Linux/macOS while passing
 * on Windows, which counts UTF-16 units. The stem is bounded in bytes, trimmed
 * only at whole code-point boundaries so no surrogate pair is ever split.
 */
test('notes generation bounds filenames by UTF-8 bytes for astral and CJK labels', () => {
  const root = mkdtempSync(join(tmpdir(), 'graphify-notes-bytecap-'));
  const outDir = join(root, 'projects', 'app', 'runtime', 'graphify');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'graph.json'), JSON.stringify({
    nodes: [
      // 4 bytes per code point.
      { id: 'node:astral', label: '\u{1F600}'.repeat(200), node_type: 'module' },
      // 3 bytes per code point.
      { id: 'node:cjk', label: '你好'.repeat(150), node_type: 'module' },
      // Two astral labels sharing a long prefix must still collide and separate.
      { id: 'node:mixA', label: `${'\u{1F4A9}'.repeat(150)}alpha`, node_type: 'service' },
      { id: 'node:mixB', label: `${'\u{1F4A9}'.repeat(150)}beta`, node_type: 'service' },
    ],
    links: [],
  }));

  const result = generateGraphifyNotes(root, 'app');

  assert.equal(result.counts.modules, 2);
  assert.equal(result.counts.services, 2);

  const written = result.files.filter((f) => f !== 'index.md');
  assert.equal(new Set(written).size, 4, 'every node keeps its own note');

  const encoder = new TextEncoder();
  for (const file of written) {
    const basename = file.replace(/\\/g, '/').split('/').pop() as string;
    // The whole basename, `.md` included, must fit a POSIX NAME_MAX of 255 bytes.
    assert.ok(encoder.encode(basename).length <= 255,
      `${basename} is ${encoder.encode(basename).length} UTF-8 bytes, over NAME_MAX`);
    assert.doesNotMatch(basename, LONE_SURROGATE_RE,
      'byte trimming must cut at code-point boundaries');
    assert.equal(existsSync(join(result.notesDir, file)), true, `${file} must be a real file`);
  }

  // The index must name exactly the files on disk.
  const index = readFileSync(join(result.notesDir, 'index.md'), 'utf8');
  const links = [...index.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]);
  assert.equal(links.length, 4);
  for (const link of links) {
    assert.equal(existsSync(join(result.notesDir, `${link}.md`)), true,
      `index link [[${link}]] must resolve`);
  }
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
