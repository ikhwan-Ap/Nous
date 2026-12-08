import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { runGraphifyBuild } from '../graphify.js';

// The ad-hoc (HTTP / user-triggered) build writes into projects/<slug>/runtime/graphify,
// which is the SAME lifecycle-owned directory that holds bundles/<preparedFingerprint>/graph.json
// staged by the Graphify schedule worker and read later by the publication worker.
// This test pins the isolation invariant: an ad-hoc build must never clean content it does not own.

// Stub a minimal CLI inside a temp root so isolation behavior is proven without
// requiring @sentropic/engram in devDependencies (removed in CUT-4).
function createStubCliRoot(workspace: string): string {
  const cliRoot = join(workspace, 'stub-cli-root');
  const pkgDir = join(cliRoot, 'node_modules', '@sentropic', 'engram');
  const cliPath = join(pkgDir, 'dist', 'cli.js');
  mkdirSync(dirname(cliPath), { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@sentropic/engram', type: 'commonjs' }));
  writeFileSync(
    cliPath,
    [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const staging = process.argv[3] || process.cwd();",
      "const outDir = path.join(staging, '.engram');",
      "fs.mkdirSync(outDir, { recursive: true });",
      "fs.writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify({ nodes: [{ id: 'a.ts' }, { id: 'b.ts' }], links: [{ source: 'a.ts', target: 'b.ts' }] }));",
      "process.stdout.write('2 nodes, 1 edges\\n');",
    ].join('\n'),
  );
  return cliRoot;
}

const PREPARED_FINGERPRINT = 'a'.repeat(64);
const BUNDLE_GRAPH = JSON.stringify({ nodes: [{ id: 'lifecycle-prepared' }], links: [] });

test('ad-hoc graphify build preserves lifecycle-owned bundles under runtime/graphify', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graphify-isolation-'));
  const cliRoot = createStubCliRoot(workspace);
  const nousRoot = join(workspace, 'nous');
  const app = join(workspace, 'app');

  // Minimal external project to scan (small enough to skip the .graphifyignore preflight gate).
  mkdirSync(join(app, 'src'), { recursive: true });
  writeFileSync(join(app, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(app, 'src', 'b.ts'), 'import { a } from "./a.js";\nexport const b = a + 1;\n');

  // Seed a prepared lifecycle bundle plus an unrelated worker-owned sibling file.
  const runtimeGraphifyDir = join(nousRoot, 'projects', 'app', 'runtime', 'graphify');
  const bundleGraph = join(runtimeGraphifyDir, 'bundles', PREPARED_FINGERPRINT, 'graph.json');
  mkdirSync(dirname(bundleGraph), { recursive: true });
  writeFileSync(bundleGraph, BUNDLE_GRAPH);
  const workerOwned = join(runtimeGraphifyDir, 'publication-state.json');
  writeFileSync(workerOwned, '{"state":"prepared"}');

  const previousNousRoot = process.env.NOUS_ROOT;
  process.env.NOUS_ROOT = cliRoot;
  let result: Awaited<ReturnType<typeof runGraphifyBuild>>;
  try {
    result = await runGraphifyBuild(nousRoot, app, 'app', 300000);
  } finally {
    if (previousNousRoot === undefined) delete process.env.NOUS_ROOT;
    else process.env.NOUS_ROOT = previousNousRoot;
  }

  // The prepared bundle and other worker-owned content must survive byte-for-byte.
  assert.equal(existsSync(bundleGraph), true, 'prepared lifecycle bundle was destroyed by an ad-hoc build');
  assert.equal(readFileSync(bundleGraph, 'utf8'), BUNDLE_GRAPH);
  assert.equal(readFileSync(workerOwned, 'utf8'), '{"state":"prepared"}');

  // The ad-hoc build still publishes its own artifacts and keeps its public return contract.
  assert.equal(result.runtimePath, runtimeGraphifyDir);
  assert.equal(existsSync(join(runtimeGraphifyDir, 'graph.json')), true);
  assert.equal(result.slug, 'app');
  assert.ok(result.nodes > 0, 'expected a non-empty graph from the ad-hoc build');
});

test('ad-hoc artifact copy replaces its own files instead of cleaning the destination', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'graphify.ts'), 'utf8');
  const copyFn = source.slice(source.indexOf('function copyGraphifyArtifacts'));
  const body = copyFn.slice(0, copyFn.indexOf('\n}\n'));
  assert.doesNotMatch(body, /rmSync\(toDir/, 'copyGraphifyArtifacts must not wipe the lifecycle-owned destination');
});

test('ad-hoc build refuses invalid project identity before any runtime or staging write', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graphify-build-badslug-'));
  const nousRoot = join(workspace, 'nous');
  const app = join(workspace, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'a.ts'), 'export const a = 1;\n');

  // A missing GRAPHIFY_BIN would produce a spawn/ENOENT error if validation were
  // reached after CLI invocation. Slug refusal must happen first and create no
  // projects/<laundered-slug>/runtime or staging tree.
  const previousBin = process.env.GRAPHIFY_BIN;
  process.env.GRAPHIFY_BIN = join(workspace, 'must-not-run-graphify');
  try {
    for (const bad of ['has space', '../escape', '..\\escape']) {
      await assert.rejects(
        runGraphifyBuild(nousRoot, app, bad, 100),
        /invalid slug/i,
        `slug "${bad}" must refuse before build side effects`,
      );
      assert.equal(existsSync(join(nousRoot, 'projects')), false,
        `slug "${bad}" created a runtime or staging tree`);
    }
  } finally {
    if (previousBin === undefined) delete process.env.GRAPHIFY_BIN;
    else process.env.GRAPHIFY_BIN = previousBin;
  }
});

test('ad-hoc build normalizes a valid slug once and returns the validated identity', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graphify-build-trimmed-slug-'));
  const cliRoot = createStubCliRoot(workspace);
  const nousRoot = join(workspace, 'nous');
  const app = join(workspace, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'a.ts'), 'export const a = 1;\n');

  const previousNousRoot = process.env.NOUS_ROOT;
  process.env.NOUS_ROOT = cliRoot;
  try {
    const result = await runGraphifyBuild(nousRoot, app, '  App_v2-beta  ', 300000);
    const expected = join(nousRoot, 'projects', 'App_v2-beta', 'runtime', 'graphify');
    assert.equal(result.slug, 'App_v2-beta');
    assert.equal(result.runtimePath, expected);
    assert.equal(existsSync(join(expected, 'graph.json')), true);
    // Raw whitespace must never become a second runtime identity.
    assert.equal(existsSync(join(nousRoot, 'projects', '  App_v2-beta  ')), false);
  } finally {
    if (previousNousRoot === undefined) delete process.env.NOUS_ROOT;
    else process.env.NOUS_ROOT = previousNousRoot;
  }
});
