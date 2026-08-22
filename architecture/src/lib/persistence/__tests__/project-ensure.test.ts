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
  buildWorkspaceIndexTemplate,
  buildWorkspaceReadmeTemplate,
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

test('PROJECT_ENSURE_DIRS contains only minimal lazy workspace directory', () => {
  assert.deepEqual(PROJECT_ENSURE_DIRS, ['nous-workspace']);
  assert.equal(PROJECT_ENSURE_DIRS.includes('nous-workspace/plans' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('nous-workspace/achieved' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('runtime/evidence/tool-outputs' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('runtime/evidence/jobs' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('runtime/graphify' as never), false);
  assert.equal(PROJECT_ENSURE_DIRS.includes('test' as never), false);
});

test('buildWorkspaceReadmeTemplate points to AGENTS.md, project slug, and canonical sourceRoot', () => {
  const md = buildWorkspaceReadmeTemplate({
    slug: 'demo',
    displayName: 'Demo App',
    sourceRoot: 'D:/code/demo',
    manualOverride: 'nous',
    seededAt: '2026-08-06',
  });
  assert.match(md, /AGENTS\.md/);
  assert.match(md, /# Nous Workspace — Demo App/);
  assert.match(md, /project_ensure\/v1/);
  assert.match(md, /D:\/code\/demo/);
  assert.match(md, /manualOverride: `nous`/);
});

test('buildWorkspaceIndexTemplate provides human-readable navigation index', () => {
  const md = buildWorkspaceIndexTemplate({
    slug: 'demo',
    displayName: 'Demo App',
    sourceRoot: 'D:/code/demo',
  });
  assert.match(md, /# Index — Demo App/);
  assert.match(md, /README\.md/);
  assert.match(md, /AGENTS\.md/);
});

test('ensureProject creates only nous-workspace/README.md and INDEX.md (created=true)', async () => {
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
    assert.equal(result.paths.achieved, paths.achieved);
    assert.equal(result.paths.test, paths.test);
    assert.equal(result.paths.projectRoot, paths.projectRoot);

    // Only nous-workspace is scaffolded
    assert.ok(existsSync(join(root, 'projects', 'acme', 'nous-workspace')));
    assert.equal(existsSync(join(root, 'projects', 'acme', 'nous-workspace', 'plans')), false);
    assert.equal(existsSync(join(root, 'projects', 'acme', 'nous-workspace', 'achieved')), false);
    assert.equal(existsSync(join(root, 'projects', 'acme', 'runtime')), false);
    assert.equal(existsSync(join(root, 'projects', 'acme', 'test')), false);
    assert.equal(existsSync(join(root, 'projects', 'acme', 'nous-workspace', 'WORKSPACE.md')), false);

    const readmeMd = join(root, 'projects', 'acme', 'nous-workspace', 'README.md');
    assert.ok(existsSync(readmeMd));
    const readmeBody = readFileSync(readmeMd, 'utf8');
    assert.match(readmeBody, /AGENTS\.md/);
    assert.match(readmeBody, /Acme Co/);
    assert.match(readmeBody, /D:\/acme/);

    const indexMd = join(root, 'projects', 'acme', 'nous-workspace', 'INDEX.md');
    assert.ok(existsSync(indexMd));
    const indexBody = readFileSync(indexMd, 'utf8');
    assert.match(indexBody, /Acme Co/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureProject is idempotent: second invocation inert (created=false), existing canonical documents untouched', async () => {
  const root = tempNousRoot();
  try {
    const deps = {
      nousRoot: root,
      upsertDb: async () => ({ status: 'upserted' as const, note: 'db: upserted — test' }),
    };

    const first = await ensureProject({ slug: 'keepme', displayName: 'Original Name' }, deps);
    assert.equal(first.created, true);

    const readmePath = join(root, 'projects', 'keepme', 'nous-workspace', 'README.md');
    const indexPath = join(root, 'projects', 'keepme', 'nous-workspace', 'INDEX.md');
    const customDocPath = join(root, 'projects', 'keepme', 'nous-workspace', 'CUSTOM.md');
    const existingWorkspaceMd = join(root, 'projects', 'keepme', 'nous-workspace', 'WORKSPACE.md');

    // Simulate custom edits and existing canonical files
    writeFileSync(readmePath, '# Customized README\n', 'utf8');
    writeFileSync(indexPath, '# Customized INDEX\n', 'utf8');
    writeFileSync(customDocPath, '# Custom Doc\n', 'utf8');
    writeFileSync(existingWorkspaceMd, '# Existing Canonical WORKSPACE.md\n', 'utf8');

    const second = await ensureProject(
      { slug: 'keepme', displayName: 'Different Name' },
      deps,
    );
    assert.equal(second.ok, true);
    assert.equal(second.created, false);
    assert.equal(second.contract, PROJECT_ENSURE_CONTRACT);
    assert.ok(second.nextTools.includes('detect_signal'));

    // Existing canonical documents remain untouched
    assert.equal(readFileSync(readmePath, 'utf8'), '# Customized README\n');
    assert.equal(readFileSync(indexPath, 'utf8'), '# Customized INDEX\n');
    assert.equal(readFileSync(customDocPath, 'utf8'), '# Custom Doc\n');
    assert.equal(readFileSync(existingWorkspaceMd, 'utf8'), '# Existing Canonical WORKSPACE.md\n');

    // Still no eager directories scaffolded on second call
    assert.equal(existsSync(join(root, 'projects', 'keepme', 'nous-workspace', 'plans')), false);
    assert.equal(existsSync(join(root, 'projects', 'keepme', 'runtime')), false);
    assert.equal(existsSync(join(root, 'projects', 'keepme', 'test')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureProject soft-fails DB error but still scaffolds minimal FS', async () => {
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
    assert.ok(existsSync(join(root, 'projects', 'nodb', 'nous-workspace', 'README.md')));
    assert.ok(existsSync(join(root, 'projects', 'nodb', 'nous-workspace', 'INDEX.md')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
