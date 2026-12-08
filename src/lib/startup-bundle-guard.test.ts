// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Startup bundle & Cytoscape-removal static guards (US-14 / CUT-4).
 *
 * Ensures:
 *  1. `src/App.tsx` keeps `WorkPage` eager, lazy-loads `NotFound` inside
 *     `<Suspense>`, and never imports removed secondary pages.
 *  2. Walking the static import graph from `src/main.tsx` never reaches
 *     `cytoscape` and `package.json` does not depend on `cytoscape`.
 *  3. When `dist/` is present, zero JS chunks under `dist/assets/` contain
 *     Cytoscape code.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test, { describe } from 'node:test';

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
  test('App.tsx keeps WorkPage eager, lazy-loads NotFound inside Suspense, and omits cut secondary pages', () => {
    const appSource = readFileSync(join(srcDir, 'App.tsx'), 'utf8');
    const staticSpecs = extractStaticImportSpecifiers(appSource);

    assert.ok(
      staticSpecs.includes('@/pages/WorkPage'),
      'WorkPage must remain eagerly imported in src/App.tsx',
    );
    assert.equal(
      staticSpecs.includes('@/pages/NotFound'),
      false,
      '@/pages/NotFound must NOT be statically imported in src/App.tsx',
    );
    assert.match(
      appSource,
      /lazy\(\s*\(\)\s*=>\s*import\(['"]@\/pages\/NotFound['"]\)/,
      '@/pages/NotFound must be loaded via React.lazy(() => import(...))',
    );
    for (const removedPage of [
      '@/pages/graphify',
      '@/pages/artifacts',
      '@/pages/health',
      '@/pages/alerts',
      '@/pages/smoke',
    ]) {
      assert.equal(
        appSource.includes(removedPage),
        false,
        `removed secondary page ${removedPage} must not be imported in src/App.tsx`,
      );
    }

    assert.match(appSource, /<Suspense\b/, 'lazy routes must be rendered inside <Suspense>');
  });

  test('the static startup import graph from src/main.tsx and package.json never include cytoscape', () => {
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
    assert.equal(existsSync(join(srcDir, 'pages', 'graphify')), false);

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    assert.equal('cytoscape' in (pkg.dependencies ?? {}), false, 'cytoscape must be absent from dependencies');
    assert.equal('cytoscape' in (pkg.devDependencies ?? {}), false, 'cytoscape must be absent from devDependencies');
  });

  test('built dist/ bundle contains zero cytoscape chunks when dist/ is present', () => {
    const indexHtmlPath = join(root, 'dist', 'index.html');
    if (!existsSync(indexHtmlPath)) return;

    const indexHtml = readFileSync(indexHtmlPath, 'utf8');
    const match = indexHtml.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
    assert.ok(match?.[1], 'dist/index.html must reference a module entry script');

    const assetsDir = join(root, 'dist', 'assets');
    assert.equal(existsSync(assetsDir), true, 'dist/assets must exist');
    const jsAssets = readdirSync(assetsDir).filter((name) => name.endsWith('.js'));
    assert.ok(jsAssets.length > 0, 'dist/assets must contain at least one JS chunk');

    for (const file of jsAssets) {
      assert.equal(/cytoscape/i.test(file), false, `unexpected cytoscape chunk filename: ${file}`);
      const code = readFileSync(join(assetsDir, file), 'utf8');
      assert.equal(
        code.includes('generateBezier('),
        false,
        `dist/assets/${file} must not contain Cytoscape bezier implementation`,
      );
      assert.equal(
        code.includes('A headless instance can not render images'),
        false,
        `dist/assets/${file} must not contain Cytoscape renderer code`,
      );
    }
  });
});
