import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
  for (const name of ['FeedbackRequest', 'BrowserTool', 'ArtifactPromoteResponse', 'N8nStatus', 'N8nWorkflow']) {
    assert.doesNotMatch(types, new RegExp(`export (?:interface|type) ${name}\\b`));
  }
});

test('removed secondary pages stay absent from src/pages', () => {
  for (const pageDir of ['alerts', 'artifacts', 'graphify', 'health', 'smoke']) {
    assert.equal(existsSync(join(srcDir, 'pages', pageDir)), false, `src/pages/${pageDir} must remain removed`);
  }
});

test('bootstrap retry control exposes an accessible name', () => {
  const source = readSrc('App.tsx');
  assert.match(source, />Retry connection</);
  assert.match(source, /aria-label=["']Retry connection["']/);
  assert.match(source, /type=["']button["']/);
});
