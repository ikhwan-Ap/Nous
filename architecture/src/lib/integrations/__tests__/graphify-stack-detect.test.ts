/**
 * S3 — table-driven acceptance for currently supported Graphify stack detection
 * and the `.graphifyignore` resolution ladder.
 *
 * Only stacks that `GraphifyStack` / `config/graphify-presets/` already establish
 * are covered here. No speculative stacks are invented.
 *
 * Ladder under test (graphify-stack-detect.ts header contract):
 *   1. <projectRoot>/.graphifyignore   2. profile.stack preset
 *   3. detectStack() preset            4. default preset
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectStack,
  detectStackDetailed,
  resolveGraphifyIgnore,
  type GraphifyStack,
} from '../graphify-stack-detect.js';

// architecture/src/lib/integrations/__tests__ -> repo root
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const PRESET_DIR = join(REPO_ROOT, 'config', 'graphify-presets');

const temps: string[] = [];
test.after(() => {
  for (const dir of temps) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/** Materialize a project fixture. A `null` body creates a directory instead of a file. */
function fixture(entries: Record<string, string | null>): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-stack-'));
  temps.push(root);
  for (const [rel, body] of Object.entries(entries)) {
    const abs = join(root, rel);
    if (body === null) {
      mkdirSync(abs, { recursive: true });
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body, 'utf8');
  }
  return root;
}

const composer = (deps: Record<string, string>, dev: Record<string, string> = {}): string =>
  JSON.stringify({ require: deps, 'require-dev': dev });

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name: 'fx', dependencies: deps, ...extra });

// ---------------------------------------------------------------------------
// Detection matrix — every stack the current implementation can return.
// ---------------------------------------------------------------------------

type Row = {
  name: string;
  entries: Record<string, string | null>;
  stack: GraphifyStack;
  confidence: 'high' | 'medium' | 'low';
  /** Substring that must appear in at least one emitted signal. */
  signal: string;
};

const DETECTION_MATRIX: Row[] = [
  // --- Laravel family -------------------------------------------------------
  {
    name: 'laravel + livewire composer dep',
    entries: { artisan: '#!/usr/bin/env php\n', 'composer.json': composer({ 'livewire/livewire': '^3.0' }) },
    stack: 'laravel-livewire',
    confidence: 'high',
    signal: 'livewire',
  },
  {
    name: 'laravel + livewire declared in require-dev',
    entries: { artisan: '', 'composer.json': composer({ 'laravel/framework': '^11.0' }, { 'livewire/livewire': '^3.0' }) },
    stack: 'laravel-livewire',
    confidence: 'high',
    signal: 'livewire',
  },
  {
    name: 'laravel + inertia composer dep',
    entries: { artisan: '', 'composer.json': composer({ 'inertiajs/inertia-laravel': '^1.0' }) },
    stack: 'laravel-vue',
    confidence: 'high',
    signal: 'inertiajs',
  },
  {
    name: 'livewire outranks inertia when both are declared',
    entries: {
      artisan: '',
      'composer.json': composer({ 'livewire/livewire': '^3.0', 'inertiajs/inertia-laravel': '^1.0' }),
    },
    stack: 'laravel-livewire',
    confidence: 'high',
    signal: 'livewire',
  },
  {
    name: 'laravel SPA heuristic: resources/js + vite.config.js, no composer disambiguator',
    entries: {
      artisan: '',
      'composer.json': composer({ 'laravel/framework': '^11.0' }),
      'resources/js': null,
      'vite.config.js': 'export default {};\n',
    },
    stack: 'laravel-vue',
    confidence: 'medium',
    signal: 'resources/js',
  },
  {
    name: 'laravel SPA heuristic also accepts vite.config.ts',
    entries: {
      artisan: '',
      'composer.json': composer({ 'laravel/framework': '^11.0' }),
      'resources/js': null,
      'vite.config.ts': 'export default {};\n',
    },
    stack: 'laravel-vue',
    confidence: 'medium',
    signal: 'resources/js',
  },
  {
    name: 'plain laravel: no livewire, no inertia, no SPA fingerprint',
    entries: { artisan: '', 'composer.json': composer({ 'laravel/framework': '^11.0' }) },
    stack: 'laravel',
    confidence: 'medium',
    signal: 'no livewire/inertia disambiguator',
  },
  {
    name: 'laravel with resources/js but no vite config stays plain laravel',
    entries: { artisan: '', 'composer.json': composer({ 'laravel/framework': '^11.0' }), 'resources/js': null },
    stack: 'laravel',
    confidence: 'medium',
    signal: 'no livewire/inertia disambiguator',
  },
  {
    name: 'unreadable composer.json degrades to plain laravel rather than throwing',
    entries: { artisan: '', 'composer.json': '{ this is not json' },
    stack: 'laravel',
    confidence: 'medium',
    signal: 'no livewire/inertia disambiguator',
  },
  {
    name: 'composer.json without artisan is not laravel',
    entries: { 'composer.json': composer({ 'livewire/livewire': '^3.0' }) },
    stack: 'default',
    confidence: 'low',
    signal: 'no manifest',
  },

  // --- Next.js / node family ------------------------------------------------
  {
    name: 'next dep alone',
    entries: { 'package.json': pkg({ next: '^14.0.0' }) },
    stack: 'nextjs',
    confidence: 'high',
    signal: 'dep next',
  },
  {
    name: 'next.config.mjs without a next dependency',
    entries: { 'package.json': pkg({}), 'next.config.mjs': 'export default {};\n' },
    stack: 'nextjs',
    confidence: 'high',
    signal: 'next.config',
  },
  {
    name: 'next + turbo.json monorepo',
    entries: { 'package.json': pkg({ next: '^14.0.0' }), 'turbo.json': '{}' },
    stack: 'nextjs-monorepo',
    confidence: 'high',
    signal: 'turbo.json',
  },
  {
    name: 'next + pnpm-workspace.yaml monorepo',
    entries: { 'package.json': pkg({ next: '^14.0.0' }), 'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n" },
    stack: 'nextjs-monorepo',
    confidence: 'high',
    signal: 'pnpm-workspace.yaml',
  },
  {
    name: 'next + nx.json monorepo',
    entries: { 'package.json': pkg({ next: '^14.0.0' }), 'nx.json': '{}' },
    stack: 'nextjs-monorepo',
    confidence: 'high',
    signal: 'nx.json',
  },
  {
    name: 'next + package.json workspaces[] monorepo',
    entries: { 'package.json': pkg({ next: '^14.0.0' }, { workspaces: ['apps/*'] }) },
    stack: 'nextjs-monorepo',
    confidence: 'high',
    signal: 'workspaces[]',
  },
  {
    name: 'empty workspaces[] is not a monorepo signal',
    entries: { 'package.json': pkg({ next: '^14.0.0' }, { workspaces: [] }) },
    stack: 'nextjs',
    confidence: 'high',
    signal: 'dep next',
  },
  {
    name: 'monorepo without next stays generic node',
    entries: { 'package.json': pkg({ express: '^4.0.0' }), 'turbo.json': '{}' },
    stack: 'nodejs-generic',
    confidence: 'medium',
    signal: 'no next.js fingerprint',
  },
  {
    name: 'plain node package',
    entries: { 'package.json': pkg({ express: '^4.0.0' }) },
    stack: 'nodejs-generic',
    confidence: 'medium',
    signal: 'no next.js fingerprint',
  },
  {
    name: 'devDependency next still detects nextjs',
    entries: { 'package.json': JSON.stringify({ name: 'fx', devDependencies: { next: '^14.0.0' } }) },
    stack: 'nextjs',
    confidence: 'high',
    signal: 'dep next',
  },

  // --- Fallbacks ------------------------------------------------------------
  {
    name: 'no manifest at all',
    entries: { 'README.md': '# nothing\n' },
    stack: 'default',
    confidence: 'low',
    signal: 'no manifest',
  },
  {
    name: 'laravel beats package.json when artisan is present',
    entries: {
      artisan: '',
      'composer.json': composer({ 'laravel/framework': '^11.0' }),
      'package.json': pkg({ next: '^14.0.0' }),
    },
    stack: 'laravel',
    confidence: 'medium',
    signal: 'no livewire/inertia disambiguator',
  },
];

for (const row of DETECTION_MATRIX) {
  test(`detectStackDetailed: ${row.name}`, () => {
    const detection = detectStackDetailed(fixture(row.entries));
    assert.equal(detection.stack, row.stack);
    assert.equal(detection.confidence, row.confidence);
    assert.ok(
      detection.signals.some((s) => s.includes(row.signal)),
      `expected a signal containing "${row.signal}", got: ${detection.signals.join(' | ')}`,
    );
    assert.equal(detectStack(fixture(row.entries)), row.stack, 'detectStack must agree with detectStackDetailed');
  });
}

test('detectStackDetailed on a missing path is default/low, never a throw', () => {
  const detection = detectStackDetailed(join(tmpdir(), 'nous-stack-does-not-exist-4f2a'));
  assert.equal(detection.stack, 'default');
  assert.equal(detection.confidence, 'low');
  assert.ok(detection.signals.some((s) => s.includes('project path missing')));
});

// ---------------------------------------------------------------------------
// Every stack the matrix can select must own a real shipped preset.
// ---------------------------------------------------------------------------

// Exhaustive by construction: `satisfies Record<GraphifyStack, true>` fails to
// compile if a union member is missing, so adding a stack to `GraphifyStack`
// breaks typecheck until this table (and therefore every assertion below that
// iterates it) covers the new stack. Iteration keys are derived, never a second
// hand-maintained list that could drift from the table.
const SUPPORTED_STACKS = {
  'laravel-livewire': true,
  'laravel-vue': true,
  laravel: true,
  'nextjs-monorepo': true,
  nextjs: true,
  'nodejs-generic': true,
  default: true,
} satisfies Record<GraphifyStack, true>;

const SUPPORTED_STACK_KEYS = Object.keys(SUPPORTED_STACKS) as GraphifyStack[];

test('every supported stack ships a real preset file', () => {
  for (const stack of SUPPORTED_STACK_KEYS) {
    const preset = join(PRESET_DIR, `${stack}.gitignore`);
    assert.ok(existsSync(preset), `missing preset for supported stack "${stack}": ${preset}`);
  }
});

test('node preset excludes generated outputs that violate graph publication bounds', () => {
  const preset = join(PRESET_DIR, 'nodejs-generic.gitignore');
  const body = readFileSync(preset, 'utf8');
  assert.match(body, /^target\/$/m);
  assert.match(body, /^\.cache\/$/m);
  assert.match(body, /^\.tools\/$/m);
  assert.match(body, /^\*\*\/prisma\/generated\/$/m);
});

test('the detection matrix exercises every supported stack', () => {
  const covered = new Set(DETECTION_MATRIX.map((r) => r.stack));
  for (const stack of SUPPORTED_STACK_KEYS) {
    assert.ok(covered.has(stack), `no detection matrix row produces "${stack}"`);
  }
});

// ---------------------------------------------------------------------------
// Ladder: project file > profile.stack > auto-detect > default.
// ---------------------------------------------------------------------------

test('rung 2: each supported profile.stack resolves to its own shipped preset', () => {
  const source = fixture({ 'README.md': '# no manifest, so auto-detect would say default\n' });
  for (const stack of SUPPORTED_STACK_KEYS) {
    const resolution = resolveGraphifyIgnore(REPO_ROOT, source, stack);
    assert.equal(resolution.source, 'profile-stack', `profile.stack "${stack}" did not take rung 2`);
    assert.equal(resolution.stack, stack);
    assert.equal(resolution.presetUsed, join(PRESET_DIR, `${stack}.gitignore`));
    assert.ok(existsSync(resolution.presetUsed!), `selected preset does not exist: ${resolution.presetUsed}`);
    assert.equal(resolution.projectIgnore, false);
  }
});

test('rung 3: auto-detect selects an existing preset for every matrix fixture', () => {
  for (const row of DETECTION_MATRIX) {
    const resolution = resolveGraphifyIgnore(REPO_ROOT, fixture(row.entries), null);
    assert.equal(resolution.source, 'auto-detect', `${row.name}: expected rung 3`);
    assert.equal(resolution.stack, row.stack, `${row.name}: ladder stack must match detection`);
    assert.ok(existsSync(resolution.presetUsed!), `${row.name}: selected preset missing (${resolution.presetUsed})`);
  }
});

test('rung 1: a project-owned .graphifyignore outranks profile.stack and detection', () => {
  const source = fixture({
    'package.json': pkg({ next: '^14.0.0' }),
    'turbo.json': '{}',
    '.graphifyignore': '*.log\n',
  });
  const resolution = resolveGraphifyIgnore(REPO_ROOT, source, 'laravel-livewire');
  assert.equal(resolution.source, 'project-file');
  assert.equal(resolution.projectIgnore, true);
  assert.equal(resolution.presetUsed, null);
});

test('an unknown profile.stack is ignored and detection wins', () => {
  const source = fixture({ 'package.json': pkg({ next: '^14.0.0' }), 'turbo.json': '{}' });
  const resolution = resolveGraphifyIgnore(REPO_ROOT, source, 'rails-hotwire');
  assert.equal(resolution.source, 'auto-detect');
  assert.equal(resolution.stack, 'nextjs-monorepo');
});

test('rung 4: no preset directory at all falls back to default with no preset', () => {
  const emptyNousRoot = fixture({ 'placeholder.txt': 'x\n' });
  const source = fixture({ 'package.json': pkg({ next: '^14.0.0' }) });
  const resolution = resolveGraphifyIgnore(emptyNousRoot, source, 'nextjs');
  assert.equal(resolution.source, 'default');
  assert.equal(resolution.stack, 'default');
  assert.equal(resolution.presetUsed, null);
});
