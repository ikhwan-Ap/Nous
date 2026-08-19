import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';
import test from 'node:test';

// Focused TDD guard for the legacy artifact-retention deletion kit (rev2).
// These are the smallest source/package boundary regressions for deleting:
//   architecture/src/cli/artifact-retention.ts
//   architecture/src/lib/persistence/artifact-retention.ts
// and the three package scripts
//   artifact:retention:dry | artifact:retention | artifact:retention:delete
// while preserving the accepted lifecycle-worker retention lane.

const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const packageJson = JSON.parse(
  readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };

const cliRetention = join(REPO_ROOT, 'architecture/src/cli/artifact-retention.ts');
const libRetention = join(REPO_ROOT, 'architecture/src/lib/persistence/artifact-retention.ts');
const barrel = join(REPO_ROOT, 'architecture/src/lib/persistence/executor-persistence.ts');
const lifecycleWorker = join(REPO_ROOT, 'architecture/src/cli/lifecycle-worker.ts');

const SCAN_DIRS = ['architecture/src', 'scripts'];
const SCAN_EXTENSIONS = new Set(['.ts', '.mjs', '.cjs', '.js', '.ps1', '.bat']);
const SELF = 'architecture/src/__tests__/guards/artifact-retention-deletion.test.ts';

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkSourceFiles(full, out);
    } else if (SCAN_EXTENSIONS.has(extname(entry).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

test('legacy artifact-retention package scripts are removed and nous:worker is preserved', () => {
  const scripts = packageJson.scripts;
  // No hardcoded total script count: only the three deletions plus the exact
  // preserved worker lane are asserted.
  assert.equal('artifact:retention:dry' in scripts, false);
  assert.equal('artifact:retention' in scripts, false);
  assert.equal('artifact:retention:delete' in scripts, false);
  assert.equal(scripts['nous:worker'], 'tsx architecture/src/cli/lifecycle-worker.ts');
});

test('legacy artifact-retention CLI and persistence helper files no longer exist', () => {
  assert.equal(existsSync(cliRetention), false);
  assert.equal(existsSync(libRetention), false);
});

test('executor-persistence barrel no longer re-exports legacy retention helpers', () => {
  const source = readFileSync(barrel, 'utf8');
  assert.doesNotMatch(
    source,
    /batchExpireArtifacts|purgeArchivedArtifacts|backfillRetention|expireStaleArtifacts|expireOrphanedPatchBackups/,
  );
  assert.doesNotMatch(source, /from '\.\/artifact-retention\.js'/);
});

test('no source or package-script caller references the legacy artifact-retention surface', () => {
  const offenders: string[] = [];

  const packageOffenders = Object.entries(packageJson.scripts)
    .filter(([, value]) => /artifact[-:]retention/.test(value))
    .map(([name]) => `package.json#${name}`);

  for (const dir of SCAN_DIRS) {
    const absolute = join(REPO_ROOT, dir);
    if (!existsSync(absolute)) continue;
    for (const file of walkSourceFiles(absolute)) {
      const relativePath = relative(REPO_ROOT, file).replaceAll('\\', '/');
      // The test file necessarily contains the deleted path in its assertions,
      // and apply-kit backup debris is transient — never treated as a source caller.
      if (relativePath === SELF || relativePath.includes('.applykit-backup')) continue;
      const source = readFileSync(file, 'utf8');
      if (/artifact[-:]retention/.test(source)) offenders.push(relativePath);
    }
  }

  assert.deepEqual([...packageOffenders, ...offenders], []);
});

test('accepted lifecycle-worker retention lane and worker-scoped URL survive', () => {
  const scripts = packageJson.scripts;
  assert.equal(scripts['nous:worker'], 'tsx architecture/src/cli/lifecycle-worker.ts');
  const source = readFileSync(lifecycleWorker, 'utf8');
  assert.match(source, /NOUS_WORKER_DATABASE_URL/);
  assert.match(source, /'retention'/);
  // The lifecycle-worker negative MCP assertion stays intact in the existing suite.
  const workerTest = readFileSync(
    join(REPO_ROOT, 'architecture/src/cli/__tests__/lifecycle-worker.test.ts'),
    'utf8',
  );
  assert.match(workerTest, /assert\.doesNotMatch\(source, \/batchExpireArtifacts\/\)/);
});
