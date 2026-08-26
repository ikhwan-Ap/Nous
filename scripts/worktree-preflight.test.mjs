import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  inspectCapsuleWorktree,
  loadCapsuleContract,
} from './worktree-preflight.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'nous-worktree-preflight-'));
  const repo = join(root, 'repo');
  const worktree = join(root, 'candidate');
  mkdirSync(repo);
  git(repo, 'init', '--initial-branch=authority');
  git(repo, 'config', 'user.email', 'nous-preflight@example.invalid');
  git(repo, 'config', 'user.name', 'Nous Preflight Test');
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'owned.ts'), 'export const value = 1;\n');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git(repo, 'add', 'README.md', 'src/owned.ts');
  git(repo, 'commit', '-m', 'fixture base');
  const checkpointSha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '--detach', worktree, checkpointSha);

  const wavePath = join(root, 'wave.md');
  writeFileSync(wavePath, `\`\`\`json\n${JSON.stringify({
    checkpointSha,
    knownLaneIds: ['K4'],
    acceptedLanes: [],
    capsules: [{
      capsuleId: 'candidate-k4',
      baseSha: checkpointSha,
      goal: 'Exercise exact-base preflight',
      laneId: 'K4',
      prerequisiteLaneIds: [],
      laneStatus: 'executable',
      readOnly: false,
      claimsAcceptance: true,
      ownedPaths: ['src/owned.ts'],
      readDependencies: [],
      frozenInterfaces: [],
      forbiddenPaths: [],
      forbiddenOperations: [],
      inputs: [],
      outputs: [],
      dependsOn: [],
      integrationOrder: 1,
      redChecks: [],
      greenChecks: [],
      integrationChecks: [],
      deleteWhenNoCaller: true,
    }],
  }, null, 2)}\n\`\`\`\n`);

  return {
    root,
    repo,
    worktree,
    wavePath,
    checkpointSha,
    cleanup() {
      try {
        git(repo, 'worktree', 'remove', '--force', worktree);
      } catch {
        // The temporary root removal below is the final cleanup fallback.
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function inspect(fixture, overrides = {}) {
  const contract = loadCapsuleContract({
    wavePath: fixture.wavePath,
    capsuleId: 'candidate-k4',
  });
  return inspectCapsuleWorktree({
    contract,
    authorityRepo: fixture.repo,
    authorityRef: 'authority',
    worktree: fixture.worktree,
    mode: 'pre-edit',
    gates: [],
    ...overrides,
  });
}

test('accepts a clean worktree at the exact authority checkpoint', () => {
  const fixture = createFixture();
  try {
    const report = inspect(fixture);
    assert.equal(report.checkpointSha, fixture.checkpointSha);
    assert.equal(report.baseSha, fixture.checkpointSha);
    assert.equal(report.authoritySha, fixture.checkpointSha);
    assert.equal(report.headSha, fixture.checkpointSha);
    assert.equal(report.mode, 'pre-edit');
    assert.equal(report.clean, true);
    assert.deepEqual(report.changedPaths, []);
  } finally {
    fixture.cleanup();
  }
});

test('fails closed when the authority ref no longer equals the checkpoint', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.repo, 'README.md'), '# authority advanced\n');
    git(fixture.repo, 'add', 'README.md');
    git(fixture.repo, 'commit', '-m', 'advance authority');

    assert.throws(
      () => inspect(fixture),
      /authority ref .* does not equal checkpoint/i,
    );
  } finally {
    fixture.cleanup();
  }
});

test('fails closed instead of moving a stale pinned worktree', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'README.md'), '# candidate commit\n');
    git(fixture.worktree, 'add', 'README.md');
    git(fixture.worktree, 'commit', '-m', 'candidate moved');

    assert.throws(
      () => inspect(fixture),
      /worktree HEAD .* does not equal checkpoint/i,
    );
    assert.notEqual(git(fixture.worktree, 'rev-parse', 'HEAD'), fixture.checkpointSha);
  } finally {
    fixture.cleanup();
  }
});

test('pre-edit mode rejects any dirty candidate state', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'src', 'owned.ts'), 'export const value = 2;\n');
    assert.throws(() => inspect(fixture), /pre-edit worktree must be clean/i);
  } finally {
    fixture.cleanup();
  }
});

test('handoff mode reports owned changes and gate evidence', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'src', 'owned.ts'), 'export const value = 2;\n');
    const report = inspect(fixture, {
      mode: 'handoff',
      gates: ['focused=pass', 'typecheck=pass'],
    });

    assert.equal(report.clean, false);
    assert.deepEqual(report.changedPaths, ['src/owned.ts']);
    assert.deepEqual(report.gates, [
      { name: 'focused', status: 'pass' },
      { name: 'typecheck', status: 'pass' },
    ]);
  } finally {
    fixture.cleanup();
  }
});

test('handoff mode rejects changes outside declared owned paths', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'README.md'), '# unauthorized change\n');
    assert.throws(
      () => inspect(fixture, { mode: 'handoff', gates: ['focused=pass'] }),
      /outside capsule owned paths: README\.md/i,
    );
  } finally {
    fixture.cleanup();
  }
});

test('handoff mode reports committed changes since the checkpoint', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'src', 'owned.ts'), 'export const value = 3;\n');
    git(fixture.worktree, 'add', 'src/owned.ts');
    git(fixture.worktree, 'commit', '-m', 'commit owned change');

    const report = inspect(fixture, {
      mode: 'handoff',
      gates: ['focused=pass'],
    });
    assert.notEqual(report.headSha, fixture.checkpointSha);
    assert.deepEqual(report.changedPaths, ['src/owned.ts']);
  } finally {
    fixture.cleanup();
  }
});

test('handoff mode rejects committed changes outside declared owned paths', () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.worktree, 'README.md'), '# committed unauthorized change\n');
    git(fixture.worktree, 'add', 'README.md');
    git(fixture.worktree, 'commit', '-m', 'commit unauthorized change');

    assert.throws(
      () => inspect(fixture, { mode: 'handoff', gates: ['focused=pass'] }),
      /outside capsule owned paths: README\.md/i,
    );
  } finally {
    fixture.cleanup();
  }
});

test('handoff gate evidence uses a closed status vocabulary', () => {
  const fixture = createFixture();
  try {
    assert.throws(
      () => inspect(fixture, { mode: 'handoff', gates: ['focused=probably'] }),
      /gate status must be pass, fail, or skipped/i,
    );
  } finally {
    fixture.cleanup();
  }
});
