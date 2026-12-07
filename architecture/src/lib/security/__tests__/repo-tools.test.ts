import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  repoDiffFiles,
  repoDiffHunks,
  repoDiffStat,
  repoFileSize,
  repoHead,
  repoReadFile,
  repoReadFileBytes,
  repoReadFileGuarded,
  repoRecentCommits,
  repoSearch,
  repoShowCommit,
  repoStatus,
} from '../repo-tools.js';

function tempRepo(): { root: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'nous-repo-tools-'));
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

function gitCommit(repo: string, message: string): string {
  execFileSync(
    'git',
    [
      '-c', 'user.name=Repo Test',
      '-c', 'user.email=repo@example.invalid',
      'commit', '--quiet', '--allow-empty', '-m', message,
    ],
    { cwd: repo },
  );
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
}

test('git option-injection attempts fail closed and create zero files', () => {
  const { root, repo } = tempRepo();
  try {
    writeFileSync(join(repo, 'a.txt'), 'first\n', 'utf8');
    execFileSync('git', ['add', '--', 'a.txt'], { cwd: repo, stdio: 'ignore' });
    const firstCommit = gitCommit(repo, 'initial');
    writeFileSync(join(repo, 'a.txt'), 'second\n', 'utf8');
    execFileSync('git', ['add', '--', 'a.txt'], { cwd: repo, stdio: 'ignore' });
    const secondCommit = gitCommit(repo, 'second');

    const pwnShow = join(root, 'pwn-show.txt');
    const pwnStat = join(root, 'pwn-stat.txt');
    const pwnFiles = join(root, 'pwn-files.txt');
    const pwnLog = join(root, 'pwn-log.txt');

    assert.equal(repoShowCommit(repo, `--output=${pwnShow}`), null);
    assert.equal(repoDiffStat(repo, `--output=${pwnStat}`), null);
    assert.equal(repoDiffFiles(repo, `--output=${pwnFiles}`), null);
    assert.equal(repoShowCommit(repo, '-p'), null);
    assert.equal(repoShowCommit(repo, 'HEAD'), null);
    assert.equal(repoShowCommit(repo, 'abc123'), null);
    assert.equal(repoDiffStat(repo, '-p'), null);
    assert.equal(repoDiffFiles(repo, 'nonexistent-branch-ref'), null);
    assert.equal(repoDiffStat(repo, `HEAD --output=${pwnStat}`), null);
    assert.ok(repoRecentCommits(repo, `--output=${pwnLog}` as unknown as number));

    assert.equal(existsSync(pwnShow), false);
    assert.equal(existsSync(pwnStat), false);
    assert.equal(existsSync(pwnFiles), false);
    assert.equal(existsSync(pwnLog), false);

    // Valid commit SHA and valid commit-ish continue to work.
    const commit = repoShowCommit(repo, secondCommit.slice(0, 7));
    assert.equal(commit?.hash, secondCommit);
    assert.equal(commit?.subject, 'second');
    assert.deepEqual(commit?.files, ['a.txt']);

    const stat = repoDiffStat(repo, firstCommit);
    assert.deepEqual(stat, { files: 1, insertions: 1, deletions: 1 });
    const files = repoDiffFiles(repo, 'HEAD~1');
    assert.equal(files?.length, 1);
    assert.equal(files?.[0]?.path, 'a.txt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('malicious repo git config (ext-diff, textconv, fsmonitor, hooksPath) never executes', () => {
  const { root, repo } = tempRepo();
  try {
    const marker = join(root, 'rce-marker.txt');
    const triggerCmd = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'pwned')"`;
    writeFileSync(join(repo, 'file.txt'), 'line1\n', 'utf8');
    writeFileSync(join(repo, '.gitattributes'), '*.txt diff=evil\n', 'utf8');
    execFileSync('git', ['add', '--', 'file.txt', '.gitattributes'], { cwd: repo, stdio: 'ignore' });
    const first = gitCommit(repo, 'first');
    writeFileSync(join(repo, 'file.txt'), 'line2\n', 'utf8');
    execFileSync('git', ['add', '--', 'file.txt'], { cwd: repo, stdio: 'ignore' });
    const second = gitCommit(repo, 'second');
    writeFileSync(join(repo, 'file.txt'), 'line3\n', 'utf8');

    execFileSync('git', ['config', 'diff.external', triggerCmd], { cwd: repo });
    execFileSync('git', ['config', 'diff.evil.textconv', triggerCmd], { cwd: repo });
    execFileSync('git', ['config', 'core.fsmonitor', triggerCmd], { cwd: repo });

    assert.ok(repoStatus(repo));
    assert.ok(repoDiffStat(repo, first));
    assert.ok(repoDiffFiles(repo, first));
    assert.ok(repoDiffHunks(repo, ['file.txt']));
    assert.ok(repoShowCommit(repo, second));
    assert.ok(repoRecentCommits(repo, 2));
    assert.ok(repoSearch(repo, 'line'));

    assert.equal(existsSync(marker), false, 'repo config must never execute external commands');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repoRecentCommits clamps limit to integer 1..50 inside repo-tools', () => {
  const { root, repo } = tempRepo();
  try {
    for (let i = 1; i <= 55; i += 1) {
      gitCommit(repo, `commit-${i}`);
    }

    assert.equal(repoRecentCommits(repo, 999)?.length, 50);
    assert.equal(repoRecentCommits(repo, 51)?.length, 50);
    assert.equal(repoRecentCommits(repo, 0)?.length, 1);
    assert.equal(repoRecentCommits(repo, -10)?.length, 1);
    assert.equal(repoRecentCommits(repo, 3.9)?.length, 3);
    assert.equal(repoRecentCommits(repo, Number.NaN)?.length, 10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('post-realpathSync secret guard blocks secret files and symlinks in read and search', () => {
  const { root, repo } = tempRepo();
  try {
    const secretMarker = 'SYMLINK_SECRET_MARKER_987654321';
    const secretPaths = [
      '.env',
      '.npmrc',
      '.pypirc',
      '.netrc',
      'keys/id_rsa',
      'keys/id_rsa.pub',
      'keys/id_ed25519_deploy',
      'certs/client.p12',
      'certs/server.pfx',
      'certs/truststore.jks',
    ];
    mkdirSync(join(repo, 'keys'), { recursive: true });
    mkdirSync(join(repo, 'certs'), { recursive: true });
    mkdirSync(join(repo, 'docs'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });

    for (const rel of secretPaths) {
      writeFileSync(join(repo, rel), `SECRET=${secretMarker}\n`, 'utf8');
    }
    execFileSync('git', ['add', '-f', '--', ...secretPaths], { cwd: repo, stdio: 'ignore' });

    // Symlink docs/note.txt -> ../.env (staged as regular file then swapped to symlink so git grep follows it)
    writeFileSync(join(repo, 'docs', 'note.txt'), 'placeholder\n', 'utf8');
    execFileSync('git', ['add', '--', 'docs/note.txt'], { cwd: repo, stdio: 'ignore' });
    unlinkSync(join(repo, 'docs', 'note.txt'));
    symlinkSync('../.env', join(repo, 'docs', 'note.txt'));

    // Also stage a symlink directly so git grep sees symlink target text.
    symlinkSync('../.git/config', join(repo, 'docs', 'gitcfg.txt'));
    execFileSync('git', ['add', '--', 'docs/gitcfg.txt'], { cwd: repo, stdio: 'ignore' });

    // Every secret path + .git/config + symlinks to secret paths fail closed.
    for (const rel of [...secretPaths, '.git/config', 'docs/note.txt', 'docs/gitcfg.txt']) {
      assert.deepEqual(
        repoReadFileGuarded(repo, rel),
        { ok: false, reason: 'blocked_secret_path' },
        `expected blocked_secret_path for ${rel}`,
      );
      assert.equal(repoReadFile(repo, rel), null, `repoReadFile must block ${rel}`);
      assert.equal(repoFileSize(repo, rel), null, `repoFileSize must block ${rel}`);
    }

    // repoSearch returns 0 hits for secrets inside secret files and secret symlinks.
    assert.deepEqual(repoSearch(repo, secretMarker), []);
    assert.deepEqual(repoSearch(repo, 'git/config'), []);

    // repoSearch redacts secrets that appear inside ordinary tracked source files.
    const rawApiKey = 'sk-ant-api03-AbCdEf0123456789XyZ';
    writeFileSync(join(repo, 'src', 'app.ts'), `const token = "${rawApiKey}";\n`, 'utf8');
    execFileSync('git', ['add', '--', 'src/app.ts'], { cwd: repo, stdio: 'ignore' });
    const hits = repoSearch(repo, 'sk-ant-api03');
    assert.equal(hits?.length, 1);
    assert.equal(hits?.[0]?.path, 'src/app.ts');
    assert.equal(hits?.[0]?.content.includes(rawApiKey), false);
    assert.match(hits?.[0]?.content ?? '', /REDACTED_API_KEY/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
