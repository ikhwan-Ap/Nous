import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanProjectFiles } from '../search/file-scanner.js';

function fakeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'hermes-file-scanner-'));
  mkdirSync(join(repo, 'src/components'), { recursive: true });
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'src/index.ts'), 'export const value = 1;\n');
  writeFileSync(join(repo, 'src/components/App.svelte'), '<script>export let value;</script>\n');
  writeFileSync(join(repo, 'docs/plan.md'), '# Plan\n');
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
  return repo;
}

test('file-scanner: matches glob patterns and exact files', () => {
  const repo = fakeRepo();
  try {
    const targetResult = scanProjectFiles(repo, { targets: ['src/index.ts'] });
    assert.deepEqual(targetResult.files, ['src/index.ts']);
    assert.deepEqual(targetResult.scope.requested.targets, ['src/index.ts']);
    assert.deepEqual(targetResult.scope.normalized.includePaths, ['src/index.ts']);
    assert.deepEqual(scanProjectFiles(repo, { includePaths: ['src/index.ts'] }).files, ['src/index.ts']);
    assert.deepEqual(scanProjectFiles(repo, { includePaths: ['.'], patterns: ['*.ts'] }).files, ['src/index.ts']);
    assert.deepEqual(scanProjectFiles(repo, { includePaths: ['.'], patterns: ['**/*.svelte'] }).files, ['src/components/App.svelte']);
    assert.deepEqual(scanProjectFiles(repo, { includePaths: ['src'], patterns: ['App'] }).files, ['src/components/App.svelte']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('file-scanner: reports zero files for non-matching scoped globs', () => {
  const repo = fakeRepo();
  try {
    assert.deepEqual(scanProjectFiles(repo, { includePaths: ['src'], patterns: ['*.php'] }).files, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('file-scanner: marks truncated file evidence', () => {
  const repo = fakeRepo();
  try {
    const result = scanProjectFiles(repo, { targets: ['src/index.ts'], maxFileChars: 6 });
    assert.match(result.evidence, /\[truncated: \d+ chars omitted\]/);
    assert.equal(result.completeness.complete, false);
    assert.ok(result.completeness.truncatedFiles + result.completeness.summarizedFiles > 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
