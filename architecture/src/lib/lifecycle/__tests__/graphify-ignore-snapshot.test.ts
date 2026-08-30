/**
 * `snapshotSource` copies the tree G2 hands to Graphify. Its exclude list is a
 * containment boundary, not an optimization: every path it fails to exclude is
 * read into memory AND rewritten into staging, so a directory holding host
 * scratch or a nested checkout multiplies the copy until prepare exceeds its
 * timeout and G2 reports the flattened `graphify_prepare_failed`.
 *
 * Measured on the real checkout before this test existed: the walk reached
 * 18,335 files, of which 17,447 (95%) were `projects/` host scratch and
 * `.claude/` agent state. Product source is roughly 700 files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotSource } from '../graphify-ignore.js';

/** A source root carrying one real file per directory under test. */
function fixture(dirs: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-snapshot-fixture-'));
  writeFileSync(join(root, 'index.ts'), 'export const a = 1;\n');
  for (const dir of dirs) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'file.ts'), 'export const b = 2;\n');
  }
  return root;
}

test('snapshotSource excludes host scratch and nested agent checkouts', () => {
  // `.claude` holds agent state and, under `worktrees/`, entire nested
  // checkouts of this same repository. `projects` is the host's per-project
  // scratch. Neither is product source, and both are unbounded in size.
  const root = fixture(['.claude', '.claude/worktrees/agent-x', 'projects/p1', 'src']);
  const staging = mkdtempSync(join(tmpdir(), 'nous-snapshot-staging-'));
  try {
    const files = snapshotSource(root, staging, []);
    const paths = files.map((f) => f.relPath).sort();

    assert.deepEqual(paths, ['index.ts', 'src/file.ts']);
    // Excluded means never written, not merely absent from the return value:
    // the copy is the expensive half.
    assert.equal(existsSync(join(staging, '.claude')), false);
    assert.equal(existsSync(join(staging, 'projects')), false);
    assert.equal(existsSync(join(staging, 'src', 'file.ts')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(staging, { recursive: true, force: true });
  }
});

test('snapshotSource still excludes the pre-existing build and vendor set', () => {
  // Guards the exclusions this change must not drop while adding to the set.
  const root = fixture(['node_modules', '.git', 'vendor', 'dist', 'build', 'graphify-out', 'lib']);
  const staging = mkdtempSync(join(tmpdir(), 'nous-snapshot-staging-'));
  try {
    const paths = snapshotSource(root, staging, []).map((f) => f.relPath).sort();
    assert.deepEqual(paths, ['index.ts', 'lib/file.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(staging, { recursive: true, force: true });
  }
});

test('snapshotSource excludes a directory named like scratch at any depth', () => {
  // The walk compares basenames, so the boundary must hold for a nested
  // `.claude` too — a worktree contains its own, which is how one checkout
  // recursively pulled in another.
  const root = fixture(['src/nested/.claude', 'src/nested/keep']);
  const staging = mkdtempSync(join(tmpdir(), 'nous-snapshot-staging-'));
  try {
    const paths = snapshotSource(root, staging, []).map((f) => f.relPath).sort();
    assert.deepEqual(paths, ['index.ts', 'src/nested/keep/file.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(staging, { recursive: true, force: true });
  }
});
