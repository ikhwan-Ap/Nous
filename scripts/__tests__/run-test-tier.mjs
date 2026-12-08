// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = process.cwd();
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'target', '.review-scratch']);

/** Non-suffix test files that require a real PostgreSQL acceptance database. */
const EXTRA_PG_ACCEPTANCE_TESTS = new Set([
  'architecture/src/lib/browser-tasks/__tests__/browser-tasks-concurrency.test.ts',
  'architecture/src/lib/lifecycle/__tests__/graphify-publication-reconcile.test.ts',
  'architecture/src/lib/lifecycle/__tests__/main-resume-delivery.test.ts',
]);

/** Non-suffix test files that launch a real Playwright Chromium browser. */
const EXTRA_BROWSER_TESTS = new Set([
  'architecture/src/lib/browser/__tests__/browser-launch.test.ts',
  'architecture/src/lib/browser/__tests__/browser-smoke.test.ts',
]);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && /\.(?:test)\.(?:ts|tsx|mjs)$/.test(entry.name)) {
      out.push(relative(ROOT, full).split(sep).join('/'));
    }
  }
  return out;
}

function inSuiteScope(rel) {
  if (/^architecture\/src\/(?:.*\/)?__tests__\/.+\.test\.(?:ts|tsx|mjs)$/.test(rel)) return true;
  if (/^src\/(?:lib|pages|components)\/.+\.test\.(?:ts|tsx|mjs)$/.test(rel)) return true;
  if (/^scripts\/[^/]+\.test\.(?:ts|mjs)$/.test(rel)) return true;
  if (/^scripts\/__tests__\/[^/]+\.test\.(?:ts|mjs)$/.test(rel)) return true;
  if (/^scripts\/acceptance\/__tests__\/[^/]+\.test\.(?:ts|mjs)$/.test(rel)) return true;
  if (/^scripts\/evals\/(?:.*\/)?__tests__\/[^/]+\.test\.(?:ts|mjs)$/.test(rel)) return true;
  return false;
}

function isAcceptance(rel) {
  return rel.endsWith('.acceptance.test.ts') || EXTRA_PG_ACCEPTANCE_TESTS.has(rel);
}

function isBrowser(rel) {
  return rel.endsWith('.browser.test.ts') || EXTRA_BROWSER_TESTS.has(rel);
}

function isGuard(rel) {
  return /^architecture\/src\/__tests__\/guards\/[^/]+\.test\.ts$/.test(rel);
}

function selectFiles(tier) {
  const all = [
    ...walk(join(ROOT, 'architecture', 'src')),
    ...walk(join(ROOT, 'src')),
    ...walk(join(ROOT, 'scripts')),
  ]
    .filter(inSuiteScope)
    .sort();

  const unique = [...new Set(all)];
  switch (tier) {
    case 'unit':
      return unique.filter((rel) => !isAcceptance(rel) && !isBrowser(rel));
    case 'acceptance':
      return unique.filter(isAcceptance);
    case 'browser':
      return unique.filter(isBrowser);
    case 'guards':
      return unique.filter(isGuard);
    default:
      throw new Error(`Unknown test tier "${tier}". Expected one of: unit, acceptance, browser, guards.`);
  }
}

const [tier, ...extraArgs] = process.argv.slice(2);
if (!tier) {
  console.error('Usage: node scripts/__tests__/run-test-tier.mjs <unit|acceptance|browser|guards> [-- extra node --test flags]');
  process.exit(2);
}

const files = selectFiles(tier);
if (files.length === 0) {
  console.error(`No test files matched tier "${tier}".`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', ...extraArgs, ...files],
  { cwd: ROOT, stdio: 'inherit' },
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
