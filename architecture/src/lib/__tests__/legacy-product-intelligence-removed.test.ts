import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const DELETED_PATHS = [
  'architecture/src/cli/matrix-run.ts',
  'architecture/src/cli/hybrid-test-matrix.ts',
  'architecture/src/cli/registry-build.ts',
  'architecture/src/cli/limited-rag-answer.ts',
  'architecture/src/cli/limited-rag-eval.ts',
  'architecture/src/cli/metadata-scaffold.ts',
  'architecture/src/cli/metadata-seed.ts',
  'architecture/src/cli/metadata-load.ts',
  'architecture/src/cli/metadata-query.ts',
  'architecture/src/cli/project-onboard-check.ts',
  'architecture/src/lib/core/constants.ts',
  'architecture/src/lib/search/brief-curated.ts',
  'architecture/src/lib/search/coverage.ts',
  'architecture/src/lib/search/metadata-source.ts',
  'architecture/src/lib/search/rag-format.ts',
  'architecture/src/lib/search/raw-rag.ts',
];

test('obsolete product-intelligence leaf modules are gone', () => {
  for (const path of DELETED_PATHS) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
});

test('package does not expose removed product-intelligence commands', () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  for (const name of [
    'metadata:scaffold',
    'metadata:seed',
    'metadata:seed:commit',
    'metadata:query',
    'metadata:load',
    'registry:build',
    'hermes:matrix',
    'rag:limited:eval',
    'rag:limited:answer',
  ]) {
    assert.equal(name in scripts, false, `${name} must not exist`);
  }
});

test('Mysterium runtime identity is gone', () => {
  const server = readFileSync(join(ROOT, 'architecture/src/server.ts'), 'utf8');
  const nineRouter = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/nine-router.ts'),
    'utf8',
  );
  assert.doesNotMatch(server, /mysterium/i);
  assert.doesNotMatch(nineRouter, /MYSTERIUM_PROXY_URL/);
});

test('help does not advertise removed product-intelligence commands', () => {
  const source = readFileSync(
    join(ROOT, 'architecture/src/lib/conversation/intent.ts'),
    'utf8',
  );
  for (const command of [
    '/brief all',
    '/source stock',
    '/rag stock',
    '/curated stock',
    '/validate curated',
    '/validate rag',
    '/validate source',
    '/validate brief',
    '/source all',
    '/coverage',
  ]) {
    assert.equal(source.includes(command), false, `${command} must not be advertised`);
  }
});
