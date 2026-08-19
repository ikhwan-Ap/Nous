/**
 * project-name-drift.test.ts — drift guard for the project-name generalized generic layer.
 *
 * Ratified invariant: ZERO project names compiled into generic-layer code. Project binding
 * enters only at runtime via registered-project config (NOUS_PROJECT_SLUG / project registry).
 *
 * This test walks the generic code layer (architecture/src, scripts, dashboard assets) and fails
 * if a registered real-project slug is compiled into generic code. Synthetic project fixtures and
 * historical product vocabulary belong to their owning boundary tests, not this project-name guard.
 *
 * Runs standalone (node:test, no runtime config needed) and stays fast (<2s): it only walks the
 * few files under the scanned roots and skips node_modules/.git/dist.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Test file: <repo>/architecture/src/__tests__/guards/project-name-drift.test.ts
// Repo root: ../../../../
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));

const FORBIDDEN = ['my-monorepo', 'mymonorepo'];

const SCANNED_ROOTS: Array<{ dir: string; label: string }> = [
  { dir: join(REPO_ROOT, 'architecture', 'src'), label: 'architecture/src' },
  { dir: join(REPO_ROOT, 'scripts'), label: 'scripts' },
  { dir: join(REPO_ROOT, 'src'), label: 'src' },
];

const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', '.claude', 'runtime', 'evidence', '__pycache__']);

const SELF = 'architecture/src/__tests__/guards/project-name-drift.test.ts';

function walk(dir: string, out: string[]): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function relToRepo(p: string): string {
  return relative(REPO_ROOT, p).split(sep).join('/');
}

function scanFile(file: string, rel: string, hits: string[]): void {
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return; // unreadable file — not a drift failure
  }
  for (const token of FORBIDDEN) {
    const lower = content.toLowerCase();
    let idx = lower.indexOf(token);
    while (idx >= 0) {
      const lineStart = lower.lastIndexOf('\n', idx - 1) + 1;
      const lineEnd = lower.indexOf('\n', idx);
      const line = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd).trim();
      hits.push(`${rel}:${content.slice(0, idx).split('\n').length}: ${line.slice(0, 200)}`);
      idx = lower.indexOf(token, idx + token.length);
    }
  }
}

test('generic layer contains zero unallowed real-project literals', () => {
  const files: string[] = [];
  for (const root of SCANNED_ROOTS) {
    const before = files.length;
    walk(root.dir, files);
    assert.ok(files.length > before, `scanned root ${root.label} is missing or empty: ${root.dir}`);
  }

  const hits: string[] = [];
  for (const file of files) {
    const rel = relToRepo(file);
    if (rel === SELF) continue;
    scanFile(file, rel, hits);
  }

  assert.deepEqual(
    hits,
    [],
    [
      `Found ${hits.length} compiled real-project slug(s) in the generic layer:`,
      ...hits,
      '',
      `Scanned ${files.length} files under: ${SCANNED_ROOTS.map((r) => r.label).join(', ')}`,
      'Fix: bind project at runtime (NOUS_PROJECT_SLUG / project registry / DEMO_PROJECT_SLUG).',
    ].join('\n'),
  );
});
