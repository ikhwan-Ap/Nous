// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Startup bundle & Cytoscape freeze-prototype static guards (US-14).
 *
 * Prevents regressions of the blank Tauri window bug:
 *  1. `src/App.tsx` must keep `WorkPage` eager and lazy-load secondary routes
 *     (`GraphifyPage`, `ArtifactsPage`, `HealthPage`, `AlertsPage`, `SmokePage`,
 *     `NotFound`) with `React.lazy` + `Suspense`.
 *  2. Walking the static import graph from `src/main.tsx` must never eagerly
 *     reach `cytoscape` or `src/pages/graphify/GraphView.tsx`.
 *  3. The Vite transform helper (`patchCytoscapeForFrozenPrototype`) must
 *     rewrite Cytoscape's `extend` and `generateBezier` `toString` writes so
 *     `/structure` stays compatible with Tauri `app.security.freezePrototype`.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test, { describe } from 'node:test';
import {
  isCytoscapeDistModule,
  patchCytoscapeForFrozenPrototype,
} from '../../vite.config.ts';

const root = process.cwd();
const srcDir = join(root, 'src');

/**
 * Extracts static (non-type, non-dynamic) import/re-export specifiers from a TS/TSX file.
 * Strips single-line and block comments first so comment mentions do not create false hits.
 */
function extractStaticImportSpecifiers(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  const specifiers: string[] = [];
  // Matches:
  //   import 'side-effect'
  //   import foo from 'pkg'
  //   import { a, b } from 'pkg'
  //   export { a } from 'pkg'
  //   export * from 'pkg'
  // Excludes: `import type ...` and `export type ...`.
  const staticImportRe =
    /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

  for (const match of withoutComments.matchAll(staticImportRe)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

/** Resolves a local `@/` or relative specifier to an absolute file path in `src/`. */
function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) {
    base = join(srcDir, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.js'),
    join(base, 'index.jsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Walks all static imports reachable from `entryFile`, returning visited files and external packages. */
function walkStaticImportGraph(entryFile: string): {
  localFiles: Set<string>;
  externalSpecifiers: Set<string>;
} {
  const localFiles = new Set<string>();
  const externalSpecifiers = new Set<string>();
  const queue: string[] = [resolve(entryFile)];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (localFiles.has(current)) continue;
    localFiles.add(current);

    if (!/\.(?:ts|tsx|js|jsx|mjs)$/.test(current)) continue;
    const source = readFileSync(current, 'utf8');
    for (const specifier of extractStaticImportSpecifiers(source)) {
      if (specifier.startsWith('.') || specifier.startsWith('@/')) {
        const resolved = resolveLocalModule(current, specifier);
        if (resolved && !localFiles.has(resolved)) {
          queue.push(resolved);
        }
      } else {
        externalSpecifiers.add(specifier);
      }
    }
  }

  return { localFiles, externalSpecifiers };
}

describe('startup bundle lazy-loading guard', () => {
  test('App.tsx keeps WorkPage eager and lazy-loads all secondary pages inside Suspense', () => {
    const appSource = readFileSync(join(srcDir, 'App.tsx'), 'utf8');
    const staticSpecs = extractStaticImportSpecifiers(appSource);

    assert.ok(
      staticSpecs.includes('@/pages/WorkPage'),
      'WorkPage must remain eagerly imported in src/App.tsx',
    );

    const lazyOnlyPages = [
      '@/pages/graphify',
      '@/pages/artifacts',
      '@/pages/health',
      '@/pages/alerts',
      '@/pages/smoke',
      '@/pages/NotFound',
    ];
    for (const pageSpec of lazyOnlyPages) {
      assert.equal(
        staticSpecs.includes(pageSpec),
        false,
        `${pageSpec} must NOT be statically imported in src/App.tsx`,
      );
      const escaped = pageSpec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(
        appSource,
        new RegExp(`lazy\\(\\s*\\(\\)\\s*=>\\s*import\\(['"]${escaped}['"]\\)`),
        `${pageSpec} must be loaded via React.lazy(() => import(...))`,
      );
    }

    assert.match(appSource, /<Suspense\b/, 'lazy routes must be rendered inside <Suspense>');
  });

  test('the static startup import graph from src/main.tsx never reaches cytoscape or GraphView', () => {
    const { localFiles, externalSpecifiers } = walkStaticImportGraph(join(srcDir, 'main.tsx'));

    assert.ok(
      localFiles.has(resolve(join(srcDir, 'pages', 'WorkPage.tsx'))),
      'WorkPage must be reachable in the eager startup import graph',
    );
    assert.equal(
      externalSpecifiers.has('cytoscape'),
      false,
      'cytoscape must never be eagerly reachable from src/main.tsx',
    );
    assert.equal(
      localFiles.has(resolve(join(srcDir, 'pages', 'graphify', 'GraphView.tsx'))),
      false,
      'src/pages/graphify/GraphView.tsx must never be eagerly reachable from src/main.tsx',
    );
    assert.equal(
      localFiles.has(resolve(join(srcDir, 'pages', 'graphify', 'index.tsx'))),
      false,
      'src/pages/graphify/index.tsx must never be eagerly reachable from src/main.tsx',
    );
  });

  test('built startup chunk in dist/index.html excludes cytoscape when dist/ is present', () => {
    const indexHtmlPath = join(root, 'dist', 'index.html');
    if (!existsSync(indexHtmlPath)) return;

    const indexHtml = readFileSync(indexHtmlPath, 'utf8');
    const match = indexHtml.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
    assert.ok(match?.[1], 'dist/index.html must reference a module entry script');

    const entryRel = match[1].replace(/^\.\//, '');
    const entryPath = join(root, 'dist', entryRel);
    assert.equal(existsSync(entryPath), true, `startup chunk ${entryRel} must exist`);

    const entryCode = readFileSync(entryPath, 'utf8');
    assert.equal(
      entryCode.includes('generateBezier('),
      false,
      'startup chunk must not contain Cytoscape bezier implementation',
    );
    assert.equal(
      entryCode.includes('A headless instance can not render images'),
      false,
      'startup chunk must not contain Cytoscape renderer code',
    );
  });
});

describe('cytoscape frozen-prototype Vite transform', () => {
  test('isCytoscapeDistModule matches cytoscape dist files across OS paths and query params', () => {
    assert.equal(
      isCytoscapeDistModule('/repo/node_modules/cytoscape/dist/cytoscape.esm.mjs'),
      true,
    );
    assert.equal(
      isCytoscapeDistModule('/repo/node_modules/cytoscape/dist/cytoscape.esm.mjs?v=1234abcd'),
      true,
    );
    assert.equal(
      isCytoscapeDistModule('C:\\repo\\node_modules\\cytoscape\\dist\\cytoscape.cjs.js'),
      true,
    );
    assert.equal(isCytoscapeDistModule('/repo/src/pages/graphify/GraphView.tsx'), false);
    assert.equal(isCytoscapeDistModule('/repo/node_modules/react/index.js'), false);
  });

  test('patchCytoscapeForFrozenPrototype patches the installed cytoscape ESM build cleanly', () => {
    const esmPath = join(root, 'node_modules', 'cytoscape', 'dist', 'cytoscape.esm.mjs');
    const original = readFileSync(esmPath, 'utf8');
    const patched = patchCytoscapeForFrozenPrototype(original);

    assert.notEqual(patched, original, 'patch must rewrite the cytoscape ESM build');
    assert.equal(
      patched.includes('Object.assign.bind(Object)'),
      false,
      'patched cytoscape must not bind Object.assign as extend',
    );
    assert.equal(
      patched.includes('f.toString = function ()'),
      false,
      'patched cytoscape must not assign f.toString directly',
    );
    assert.ok(
      patched.includes('Object.defineProperty(target, k,'),
      'patched extend must define Object.prototype-colliding keys via Object.defineProperty',
    );
    assert.ok(
      patched.includes("Object.defineProperty(f, 'toString',"),
      'patched generateBezier must define toString via Object.defineProperty',
    );
  });

  test('patchCytoscapeForFrozenPrototype fails closed if upstream anchors disappear', () => {
    assert.throws(
      () => patchCytoscapeForFrozenPrototype('export default function cytoscape() {}'),
      /expected Cytoscape `extend` helper not found/,
    );
  });
});
