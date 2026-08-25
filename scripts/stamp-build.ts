/**
 * Records which sources a build came from.
 *
 * Run immediately after `vite build`. It writes a content hash of the build
 * inputs to `dist/.source-stamp`, so a later test run can tell whether the
 * bytes in dist/ still correspond to the tree.
 *
 * Content, not timestamps: mtimes are coarse, are not preserved by checkouts
 * or archive extraction, and can move backwards between machines. A hash of
 * the input bytes behaves identically everywhere.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectBuildInputs, hashSources } from '../src/lib/build-freshness.js';

const root = process.cwd();
const dist = join(root, 'dist');

/** Root-level files that affect the bundle, when present. */
const ROOT_INPUTS = ['index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js'];

function main(): void {
  if (!existsSync(join(dist, 'index.html'))) {
    console.error('stamp-build: no dist/index.html — run `vite build` first.');
    process.exit(1);
  }

  const inputs = [
    ...collectBuildInputs(root, join(root, 'src')),
    ...ROOT_INPUTS.filter((file) => existsSync(join(root, file))),
  ];
  const hash = hashSources(inputs.map((path) => ({
    path,
    content: readFileSync(join(root, path), 'utf8'),
  })));

  writeFileSync(join(dist, '.source-stamp'), `${hash}\n`, 'utf8');
  console.log(`stamp-build: ${inputs.length} inputs → ${hash.slice(0, 12)}…`);
}

main();
