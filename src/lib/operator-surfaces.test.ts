import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const srcDir = join(process.cwd(), 'src');
const readSrc = (...parts: string[]) => readFileSync(join(srcDir, ...parts), 'utf8');

test('default npm test discovers frontend src/lib tests without dropping architecture or guard suites', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.match(pkg.scripts.test, /src\/lib\/\*\.test\.ts/);
  assert.match(pkg.scripts.test, /architecture\/src\/\*\*\/__tests__\/\*\.test\.ts/);
  assert.match(pkg.scripts.test, /architecture\/src\/__tests__\/guards\/\*\.test\.ts/);
  assert.doesNotMatch(pkg.scripts.test, /run-acceptance|local-pg|NOUS_ACCEPTANCE_DATABASE_URL/);
});

test('confirmed dead frontend types have no live callers and are not exported', () => {
  const types = readSrc('types.ts');
  for (const name of ['FeedbackRequest', 'BrowserTool', 'ArtifactPromoteResponse']) {
    assert.doesNotMatch(types, new RegExp(`export (?:interface|type) ${name}\\b`));
  }
});

test('graphify UI is structure-only and has no unsupported query, build, import, or window actions', async () => {
  const source = readSrc('pages', 'graphify', 'index.tsx');
  for (const token of [
    '/api/graphify/query',
    '/api/projects/build-graphify',
    '/api/graphify/tree',
    '/api/graphify/report',
    'window.open',
    'prompt(',
    'Query Graph',
    'Open Graph Tree',
    'View Report',
    'Build Graphify',
    'Project path override',
    'Import/update project registry',
    'executeQuery',
    'confirmBuild',
    'buildAndImport',
    'buildPath',
  ]) {
    assert.equal(source.includes(token), false, `graphify page must not contain "${token}"`);
  }
  // Assert the boundary is stated, not one exact sentence: structure is a hint,
  // never acceptance proof, and authority lives in the repo.
  assert.match(source, /Never proof|non-authoritative/i);
  assert.match(source, /remains the authority|read-only/i);
  const { GraphifyPage } = await import('../pages/graphify');
  assert.equal(typeof GraphifyPage, 'function');
});

test('health UI does not present n8n as an operator or runtime control surface', async () => {
  const source = readSrc('pages', 'health', 'index.tsx');
  for (const token of [
    'n8n',
    'N8nStatus',
    'N8nWorkflow',
    '/api/n8n',
    'n8nQuery',
    'n8n Workflows',
    'n8n online',
    'n8n offline',
  ]) {
    assert.equal(source.includes(token), false, `health page must not contain "${token}"`);
  }
  assert.match(source, /\/api\/health/);
  assert.match(source, /\/api\/governance\/gates/);
  const types = readSrc('types.ts');
  assert.doesNotMatch(types, /export interface N8nStatus\b/);
  assert.doesNotMatch(types, /export interface N8nWorkflow\b/);
  const { HealthPage } = await import('../pages/health');
  assert.equal(typeof HealthPage, 'function');
});

test('bootstrap retry control exposes an accessible name', () => {
  const source = readSrc('App.tsx');
  assert.match(source, />Retry connection</);
  assert.match(source, /aria-label=["']Retry connection["']/);
  assert.match(source, /type=["']button["']/);
});
