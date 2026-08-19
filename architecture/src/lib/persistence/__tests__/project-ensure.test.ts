import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PROJECT_ENSURE_CONTRACT,
  PROJECT_ENSURE_DIRS,
  PROJECT_ENSURE_DO_NOT,
  PROJECT_ENSURE_NEXT_TOOLS,
  buildWorkspaceTemplate,
  ensureProject,
  normalizeProjectSlug,
  projectEnsurePaths,
} from '../project-ensure.js';

function tempNousRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-project-ensure-'));
  mkdirSync(join(root, 'projects'), { recursive: true });
  return root;
}

test('normalizeProjectSlug rejects empty/invalid', () => {
  assert.throws(() => normalizeProjectSlug(''), /required/);
  assert.throws(() => normalizeProjectSlug('../evil'), /invalid/);
  assert.throws(() => normalizeProjectSlug('has space'), /invalid/);
  assert.equal(normalizeProjectSlug(' my-app '), 'my-app');
});

test('new projects do not scaffold removed product-era artifact lanes', () => {
  assert.equal(PROJECT_ENSURE_DIRS.includes('runtime/evidence/advisor' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('runtime/evidence/composer/.registry' as never), false);
});

test('buildWorkspaceTemplate points to AGENTS.md and empty active plans', () => {
  const md = buildWorkspaceTemplate({
    slug: 'demo',
    displayName: 'Demo App',
    sourceRoot: 'D:/code/demo',
    manualOverride: 'nous',
    seededAt: '2026-08-06',
  });
  assert.match(md, /AGENTS\.md/);
  assert.match(md, /_\(none\)_/);
  assert.match(md, /project_ensure\/v1/);
  assert.match(md, /D:\/code\/demo/);
  assert.match(md, /manualOverride: `nous`/);
});

test('ensureProject creates full tree and playbook (created=true)', async () => {
  const root = tempNousRoot();
  try {
    const result = await ensureProject(
      { slug: 'acme', displayName: 'Acme Co', sourceRoot: 'D:/acme' },
      {
        nousRoot: root,
        upsertDb: async () => ({ status: 'skipped', note: 'db: skipped — test inject' }),
      },
    );

    assert.equal(result.ok, true);
    assert.equal(result.contract, PROJECT_ENSURE_CONTRACT);
    assert.equal(result.slug, 'acme');
    assert.equal(result.created, true);
    assert.equal(result.displayName, 'Acme Co');
    assert.deepEqual(result.nextTools, [...PROJECT_ENSURE_NEXT_TOOLS]);
    assert.deepEqual(result.doNot, [...PROJECT_ENSURE_DO_NOT]);
    assert.equal(result.db.status, 'skipped');
    assert.match(result.db.note, /db: skipped/);

    const paths = projectEnsurePaths('acme');
    assert.equal(result.paths.workspace, paths.workspace);
    assert.equal(result.paths.evidence, paths.evidence);
    assert.equal(result.paths.plans, paths.plans);

    for (const rel of PROJECT_ENSURE_DIRS) {
      assert.ok(existsSync(join(root, 'projects', 'acme', ...rel.split('/'))), `missing ${rel}`);
    }

    const workspaceMd = join(root, 'projects', 'acme', 'nous-workspace', 'WORKSPACE.md');
    assert.ok(existsSync(workspaceMd));
    const body = readFileSync(workspaceMd, 'utf8');
    assert.match(body, /AGENTS\.md/);
    assert.match(body, /Acme Co/);
    assert.match(body, /D:\/acme/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureProject is idempotent: second call created=false, never deletes plans/evidence', async () => {
  const root = tempNousRoot();
  try {
    const deps = {
      nousRoot: root,
      upsertDb: async () => ({ status: 'upserted' as const, note: 'db: upserted — test' }),
    };

    const first = await ensureProject({ slug: 'keepme' }, deps);
    assert.equal(first.created, true);

    const planPath = join(root, 'projects', 'keepme', 'nous-workspace', 'plans', 'KEEP.md');
    const evidencePath = join(
      root,
      'projects',
      'keepme',
      'runtime',
      'evidence',
      'composer',
      '.registry',
      'R001',
      'out.json',
    );
    mkdirSync(join(evidencePath, '..'), { recursive: true });
    writeFileSync(planPath, '# keep\n', 'utf8');
    writeFileSync(evidencePath, '{"ok":true}\n', 'utf8');

    const originalWorkspace = readFileSync(
      join(root, 'projects', 'keepme', 'nous-workspace', 'WORKSPACE.md'),
      'utf8',
    );

    const second = await ensureProject(
      { slug: 'keepme', displayName: 'Should Not Overwrite' },
      deps,
    );
    assert.equal(second.ok, true);
    assert.equal(second.created, false);
    assert.equal(second.contract, PROJECT_ENSURE_CONTRACT);
    assert.ok(second.nextTools.includes('detect_signal'));
    assert.ok(existsSync(planPath));
    assert.ok(existsSync(evidencePath));
    assert.equal(
      readFileSync(join(root, 'projects', 'keepme', 'nous-workspace', 'WORKSPACE.md'), 'utf8'),
      originalWorkspace,
    );
    assert.equal(readdirSync(join(root, 'projects', 'keepme', 'nous-workspace', 'plans')).includes('KEEP.md'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureProject soft-fails DB error but still scaffolds FS', async () => {
  const root = tempNousRoot();
  try {
    const result = await ensureProject(
      { slug: 'nodb' },
      {
        nousRoot: root,
        upsertDb: async () => ({
          status: 'error',
          note: 'db: error — connection refused; filesystem scaffold still applied',
        }),
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.db.status, 'error');
    assert.match(result.db.note, /db: error/);
    assert.ok(existsSync(join(root, 'projects', 'nodb', 'nous-workspace', 'WORKSPACE.md')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
