import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  computePrepareFingerprint,
  GRAPHIFY_PREPARE_CONTRACT_VERSION,
  loadIgnoreBytes,
  loadIgnoreRules,
  snapshotSource,
  projectPendingGraphifySchedule,
} from '../graphify-schedule-worker.js';
import { resolveGraphifyIgnore } from '../../integrations/graphify-stack-detect.js';
import {
  DIGEST_A,
  event,
  fakeClient,
  presetNousRoot,
  stateRow,
} from './graphify-schedule-worker.fixtures.js';
// ---------------------------------------------------------------------------
// I4: fingerprint files honor .graphifyignore the same way detect does
// ---------------------------------------------------------------------------

test('snapshotSource excludes .graphifyignore matches from fingerprint files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-ign-'));
  writeFileSync(join(root, 'keep.ts'), 'export const k = 1;\n');
  writeFileSync(join(root, 'skip.log'), 'noise\n');
  writeFileSync(join(root, '.graphifyignore'), '*.log\n');
  const staging = mkdtempSync(join(tmpdir(), 'g2-igns-'));
  // Rules are resolved by the caller: snapshotSource has no ladder of its own.
  const rules = loadIgnoreRules(readFileSync(join(root, '.graphifyignore')));
  const files = snapshotSource(root, staging, rules);
  const rels = files.map((f) => f.relPath);
  assert.ok(rels.includes('keep.ts'));
  assert.equal(rels.includes('skip.log'), false);
  rmSync(root, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
});

test('leading-slash .graphifyignore rule anchors to source root (root index.ts excluded, nested retained)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-ign-anchor-'));
  writeFileSync(join(root, 'index.ts'), 'export const rootIndex = 1;\n');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'index.ts'), 'export const srcIndex = 2;\n');
  writeFileSync(join(root, '.graphifyignore'), '/index.ts\n');
  const staging = mkdtempSync(join(tmpdir(), 'g2-ign-anchor-s-'));
  const rules = loadIgnoreRules(readFileSync(join(root, '.graphifyignore')));
  const files = snapshotSource(root, staging, rules);
  const rels = files.map((f) => f.relPath);
  assert.equal(rels.includes('index.ts'), false, `root index.ts must be excluded by /index.ts (got: ${rels.join(', ')})`);
  assert.ok(rels.includes('src/index.ts'), `src/index.ts must be retained (got: ${rels.join(', ')})`);
  rmSync(root, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// I5: sourceRoot must be the registered project root (no arbitrary tree)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// S3: prepare ignore selection follows the same ladder as the HTTP build path.
//
// Both paths must SELECT the `.graphifyignore` source the same way:
//   project file > profile.stack preset > auto-detect preset > default preset
// Before this, prepare only honored rungs 1 and 4, so a Laravel/Next project
// with no project-owned file silently fingerprinted against the default preset.
//
// Parity asserted here is ladder selection, not byte-equality with the staging
// artifact `writeStagingGraphifyIgnore` authors for the Graphify CLI (that adds
// a utf8 re-join and a `profile.extraIgnore[]` block). Only the worker computes
// a prepare fingerprint, so the ladder is the shared contract that matters.
// ---------------------------------------------------------------------------

test('loadIgnoreBytes rung 1: project .graphifyignore outranks profile.stack and detection', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, '.graphifyignore'), '# project-owned\n*.log\n');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const bytes = loadIgnoreBytes(source, nousRoot, 'laravel-livewire') as Buffer;
  assert.match(bytes.toString('utf8'), /project-owned/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 2: profile.stack preset is used when there is no project file', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# no manifest\n');

  const bytes = loadIgnoreBytes(source, nousRoot, 'laravel-livewire') as Buffer;
  assert.match(
    bytes.toString('utf8'),
    /preset:laravel-livewire/,
    'profile.stack must select its own preset, not the default preset',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 3: auto-detect selects the detected stack preset', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.match(
    bytes.toString('utf8'),
    /preset:nextjs-monorepo/,
    'detected stack must select its own preset, not the default preset',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes rung 4: unrecognizable source falls back to the default preset', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# nothing detectable\n');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.match(bytes.toString('utf8'), /preset:default/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes returns empty bytes when no preset exists at all', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-ladder-bare-'));
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'README.md'), '# nothing\n');

  const bytes = loadIgnoreBytes(source, nousRoot, null) as Buffer;
  assert.equal(bytes.byteLength, 0);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

test('loadIgnoreBytes ignores an unknown profile.stack and falls through to detection', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-ladder-src-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));

  const bytes = loadIgnoreBytes(source, nousRoot, 'rails-hotwire') as Buffer;
  assert.match(bytes.toString('utf8'), /preset:nextjs/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

// The synthetic presets above are LF-only; the committed presets are CRLF on a
// core.autocrlf checkout. Pin the ladder against the real bytes so a normalizing
// or re-encoding regression cannot hide behind tidy fixtures.
test('ladder selects byte-exact real preset bytes, line endings included', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const { resolveGraphifyIgnore } = await import('../../integrations/graphify-stack-detect.js');
  const repoRoot = process.cwd();
  const presetDir = join(repoRoot, 'config', 'graphify-presets');
  if (!existsSync(presetDir)) return; // preset dir is repo data, not a worker invariant

  const source = mkdtempSync(join(tmpdir(), 'g2-real-preset-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');

  const resolution = resolveGraphifyIgnore(repoRoot, source, null);
  assert.equal(resolution.stack, 'nextjs-monorepo');
  assert.ok(resolution.presetUsed, 'a real preset must be selected');

  const presetBytes = readFileSync(resolution.presetUsed!);
  const actual = loadIgnoreBytes(source, repoRoot, null) as Buffer;
  assert.ok(actual.equals(presetBytes), 'ladder must return the selected preset bytes verbatim');
  assert.equal(
    actual.toString('utf8'),
    presetBytes.toString('utf8'),
    'no line-ending normalization may be applied to the selected preset',
  );
  rmSync(source, { recursive: true, force: true });
});

test('prepare ignore bytes match the ladder-selected source for the same project and profile', async () => {
  const { loadIgnoreBytes } = await import('../graphify-schedule-worker.js') as any;
  const { resolveGraphifyIgnore } = await import('../../integrations/graphify-stack-detect.js');
  const nousRoot = presetNousRoot();

  const cases: Array<{ entries: Record<string, string>; profileStack: string | null }> = [
    { entries: { 'composer.json': JSON.stringify({ require: { 'livewire/livewire': '^3' } }), artisan: '' }, profileStack: null },
    { entries: { 'composer.json': JSON.stringify({ require: { 'inertiajs/inertia-laravel': '^1' } }), artisan: '' }, profileStack: null },
    { entries: { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }), artisan: '' }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { next: '^14' } }), 'nx.json': '{}' }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { next: '^14' } }) }, profileStack: null },
    { entries: { 'package.json': JSON.stringify({ dependencies: { express: '^4' } }) }, profileStack: null },
    { entries: { 'README.md': '# bare\n' }, profileStack: 'laravel-vue' },
    { entries: { 'README.md': '# bare\n' }, profileStack: null },
  ];

  for (const [i, testCase] of cases.entries()) {
    const source = mkdtempSync(join(tmpdir(), `g2-parity-${i}-`));
    for (const [rel, body] of Object.entries(testCase.entries)) writeFileSync(join(source, rel), body);

    const resolution = resolveGraphifyIgnore(nousRoot, source, testCase.profileStack);
    const expected = resolution.presetUsed ? readFileSync(resolution.presetUsed) : Buffer.alloc(0);
    const actual = loadIgnoreBytes(source, nousRoot, testCase.profileStack) as Buffer;

    assert.equal(
      actual.toString('utf8'),
      expected.toString('utf8'),
      `case ${i}: worker ignore bytes diverge from HTTP resolution (stack=${resolution.stack}, source=${resolution.source})`,
    );
    rmSync(source, { recursive: true, force: true });
  }
  rmSync(nousRoot, { recursive: true, force: true });
});

test('identical source and profile produce an identical prepare fingerprint from ladder-selected ignore bytes', async () => {
  const nousRoot = presetNousRoot();
  const source = mkdtempSync(join(tmpdir(), 'g2-fp-parity-'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ dependencies: { next: '^14' } }));
  writeFileSync(join(source, 'turbo.json'), '{}');
  writeFileSync(join(source, 'app.ts'), 'export const a = 1;\n');

  const common = { head: 'abc', graphifyVersion: '0.17.1', prepareContractVersion: GRAPHIFY_PREPARE_CONTRACT_VERSION };

  // Each side derives its walk rules from the ignore bytes it selected — the
  // same coupling prepare uses, now that snapshotSource cannot default them.
  const stagingA = mkdtempSync(join(tmpdir(), 'g2-fp-a-'));
  const workerBytes = loadIgnoreBytes(source, nousRoot, null);
  const fpWorker = computePrepareFingerprint({
    ...common,
    ignoreBytes: workerBytes,
    files: snapshotSource(source, stagingA, loadIgnoreRules(workerBytes)),
  });

  const stagingB = mkdtempSync(join(tmpdir(), 'g2-fp-b-'));
  const resolution = resolveGraphifyIgnore(nousRoot, source, null);
  const httpBytes = resolution.presetUsed ? readFileSync(resolution.presetUsed) : Buffer.alloc(0);
  const fpHttp = computePrepareFingerprint({
    ...common,
    ignoreBytes: httpBytes,
    files: snapshotSource(source, stagingB, loadIgnoreRules(httpBytes)),
  });

  assert.equal(fpWorker, fpHttp, 'prepare fingerprint inputs must be identical across ignore resolution paths');

  for (const dir of [nousRoot, source, stagingA, stagingB]) rmSync(dir, { recursive: true, force: true });
});