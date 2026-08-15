import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  repoFileSize,
  repoHead,
  repoReadFile,
  repoReadFileBytes,
  repoSearch,
} from '../security/repo-tools.js';

function tempRepo(): { root: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'hermes-repo-tools-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '--quiet'], { cwd: repo });
  return { root, repo };
}

test('repoReadFile rejects traversal outside the resolved repository root', () => {
  const { root, repo } = tempRepo();
  try {
    writeFileSync(join(root, 'outside-marker.txt'), 'benign outside marker', 'utf8');
    assert.equal(repoReadFile(repo, '../outside-marker.txt'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repoReadFile rejects a symlink escape but permits a legal dotted filename', () => {
  const { root, repo } = tempRepo();
  try {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'marker.txt'), 'benign outside marker', 'utf8');
    writeFileSync(join(repo, '..marker.txt'), 'legal dotted filename', 'utf8');
    symlinkSync(outside, join(repo, 'linked-outside'), 'junction');

    assert.equal(repoReadFile(repo, 'linked-outside/marker.txt'), null);
    assert.equal(repoReadFile(repo, '..marker.txt'), 'legal dotted filename');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repoSearch treats shell environment syntax as a literal query', () => {
  const { root, repo } = tempRepo();
  try {
    const literal = process.platform === 'win32' ? '%PATH%' : '$HOME';
    writeFileSync(join(repo, 'literal.txt'), `value=${literal}\n`, 'utf8');
    execFileSync('git', ['add', '--', 'literal.txt'], {
      cwd: repo,
      stdio: 'ignore',
    });

    assert.deepEqual(repoSearch(repo, literal), [{
      path: 'literal.txt',
      line: 1,
      content: `value=${literal}`,
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repoHead resolves the current commit and byte reads preserve non-UTF8 content', () => {
  const { root, repo } = tempRepo();
  try {
    writeFileSync(join(repo, 'binary.dat'), Buffer.from([0xff, 0x00, 0x61]));
    execFileSync('git', ['add', '--', 'binary.dat'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Repo Test', '-c', 'user.email=repo@example.invalid', 'commit', '--quiet', '-m', 'fixture'], { cwd: repo });

    const expected = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    assert.equal(repoHead(repo), expected);
    assert.deepEqual(repoReadFileBytes(repo, 'binary.dat'), Buffer.from([0xff, 0x00, 0x61]));
    assert.equal(repoFileSize(repo, 'binary.dat'), 3);
    assert.equal(repoReadFileBytes(repo, 'binary.dat', 2), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
