// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test, { describe } from 'node:test';

const ROOT = process.cwd();
const SCRIPT = resolve(ROOT, 'scripts/affected-gate.mjs');

function runDry(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string; lines: string[] } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NOUS_ACCEPTANCE_DATABASE_URL;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  const lines = r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines };
}

describe('scripts/affected-gate.mjs (--dry-run)', () => {
  test('line budget stays at or under 100 lines', () => {
    const count = readFileSync(SCRIPT, 'utf8').trimEnd().split(/\r?\n/).length;
    assert.ok(count <= 100, `expected <= 100 lines, got ${count}`);
  });

  test('case 1: README.md only runs the always-on floor (Docs)', () => {
    const res = runDry(['--files', 'README.md', '--dry-run']);
    assert.equal(res.status, 0);
    assert.deepEqual(res.lines, [
      '[gate] mode=Docs files=1',
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('case 2: AgentDesk.tsx runs typecheck, build, WorkPage.acp.test.ts, acp-desk.browser.test.ts, and floor', () => {
    const res = runDry(['--files', 'src/components/workspace/AgentDesk.tsx', '--dry-run']);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=FK files=1');
    const typecheckIdx = res.lines.indexOf('npm run typecheck');
    const buildIdx = res.lines.indexOf('npm run build');
    const testIdx = res.lines.findIndex((l) => l.startsWith('node --import tsx --test '));
    assert.ok(typecheckIdx > 0, 'must run typecheck');
    assert.ok(buildIdx > typecheckIdx, 'must auto-insert npm run build after typecheck');
    assert.ok(testIdx > buildIdx, 'must run build before browser test');
    assert.match(res.lines[testIdx]!, /src\/pages\/WorkPage\.acp\.test\.ts/);
    assert.match(res.lines[testIdx]!, /src\/lib\/acp-desk\.browser\.test\.ts/);
    assert.ok(!res.lines.some((l) => l.startsWith('cargo ')), 'must not run cargo for UI edit');
    assert.deepEqual(res.lines.slice(-3), [
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('case 3: architecture leaf runs typecheck + reverse-imported tests + floor with no build or cargo', () => {
    const res = runDry([
      '--files',
      'architecture/src/lib/lifecycle/decision-ledger-read.ts',
      '--dry-run',
    ]);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=FK files=1');
    assert.ok(res.lines.includes('npm run typecheck'));
    assert.ok(!res.lines.includes('npm run build'), 'must not run vite build for architecture leaf');
    assert.ok(!res.lines.some((l) => l.startsWith('cargo ')), 'must not run cargo');
    const testLine = res.lines.find((l) => l.startsWith('node --import tsx --test '));
    assert.ok(testLine, 'must select targeted tests');
    assert.match(
      testLine,
      /architecture\/src\/lib\/lifecycle\/__tests__\/decision-ledger-read\.test\.ts/,
    );
    assert.deepEqual(res.lines.slice(-3), [
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('case 4: handoff_capsule.rs runs clippy, targeted lib filters, acp_us05b integration test, and floor', () => {
    const res = runDry(['--files', 'src-tauri/src/acp/handoff_capsule.rs', '--dry-run']);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=FK files=1');
    assert.ok(
      res.lines.includes('cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings'),
    );
    const libLine = res.lines.find((l) => l.includes('cargo test') && l.includes('--lib'));
    assert.ok(libLine, 'must run targeted cargo test --lib');
    assert.match(libLine, /acp::handoff_capsule/);
    assert.match(libLine, /acp::tests::handoff_capsule/);
    assert.ok(
      res.lines.includes('cargo test --manifest-path src-tauri/Cargo.toml --test acp_us05b'),
    );
    assert.ok(!res.lines.includes('npm run typecheck'), 'must not run TS typecheck');
    assert.ok(!res.lines.includes('npm run build'), 'must not run vite build');
    assert.deepEqual(res.lines.slice(-3), [
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('case 5: acp/commands/settings.rs runs Rust tests plus the TS wire trio', () => {
    const res = runDry(['--files', 'src-tauri/src/acp/commands/settings.rs', '--dry-run']);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=FK files=1');
    assert.ok(
      res.lines.includes('cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings'),
    );
    const libLine = res.lines.find((l) => l.includes('cargo test') && l.includes('--lib'));
    assert.ok(libLine, 'must run targeted Rust lib tests');
    assert.match(libLine, /acp::commands::settings/);
    assert.match(libLine, /acp::tests::settings_and_secrets/);
    const wireLine = res.lines.find((l) => l.startsWith('node --import tsx --test '));
    assert.ok(wireLine, 'must run TS wire trio');
    assert.match(wireLine, /src\/lib\/acp-desk\.test\.ts/);
    assert.match(wireLine, /src\/lib\/settings-logic\.test\.ts/);
    assert.match(wireLine, /src\/pages\/WorkPage\.acp\.test\.ts/);
    assert.deepEqual(res.lines.slice(-3), [
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('case 6a: package.json promotes to PK-Global full gate plus npm audit', () => {
    const res = runDry(['--files', 'package.json', '--dry-run']);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=PK-Global files=1');
    assert.ok(res.lines.includes('npm run typecheck'));
    assert.ok(res.lines.includes('npm run build'));
    assert.ok(res.lines.includes('npm test'));
    assert.ok(
      res.lines.includes('cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings'),
    );
    assert.ok(res.lines.includes('cargo test --manifest-path src-tauri/Cargo.toml'));
    assert.ok(res.lines.includes('npm audit'));
    assert.ok(!res.lines.some((l) => l.startsWith('cargo audit')));
  });

  test('case 6b: redaction.ts promotes to PK-Node full Node gate without Cargo or npm audit', () => {
    const res = runDry(['--files', 'architecture/src/lib/security/redaction.ts', '--dry-run']);
    assert.equal(res.status, 0);
    assert.equal(res.lines[0], '[gate] mode=PK-Node files=1');
    assert.ok(res.lines.includes('npm run typecheck'));
    assert.ok(res.lines.includes('npm run build'));
    assert.ok(res.lines.includes('npm test'));
    assert.ok(!res.lines.some((l) => l.startsWith('cargo ')));
    assert.ok(!res.lines.includes('npm audit'));
    assert.deepEqual(res.lines.slice(-3), [
      'npm run test:guards',
      'npm run security:audit',
      'git diff --check',
    ]);
  });

  test('acceptance tests are skipped unless NOUS_ACCEPTANCE_DATABASE_URL is set, deleted files widen, and unknown flags exit 2', () => {
    const withoutDb = runDry(['--files', 'scripts/nous-desktop.ts', '--dry-run']);
    assert.equal(withoutDb.status, 0);
    assert.ok(
      !withoutDb.stdout.includes('.acceptance.test.ts'),
      'must skip *.acceptance.test.ts when NOUS_ACCEPTANCE_DATABASE_URL is unset',
    );

    const withDb = runDry(['--files', 'scripts/nous-desktop.ts', '--dry-run'], {
      NOUS_ACCEPTANCE_DATABASE_URL: 'postgres://127.0.0.1:55433/nous_acceptance',
    });
    assert.equal(withDb.status, 0);
    assert.match(withDb.stdout, /nous-desktop-pg\.acceptance\.test\.ts/);

    const deletedNode = runDry(['--files', 'src/components/workspace/DeletedFile.tsx', '--dry-run']);
    assert.equal(deletedNode.status, 0);
    assert.equal(deletedNode.lines[0], '[gate] mode=PK-Node files=1');

    const fanoutNode = runDry(['--files', 'architecture/src/lib/core/domain.ts', '--dry-run']);
    assert.equal(fanoutNode.status, 0);
    assert.equal(fanoutNode.lines[0], '[gate] mode=PK-Node files=1');

    const cargoLock = runDry(['--files', 'src-tauri/Cargo.toml', '--dry-run']);
    assert.equal(cargoLock.status, 0);
    assert.ok(cargoLock.lines.includes('cargo audit -f src-tauri/Cargo.lock'));
    assert.ok(!cargoLock.lines.includes('npm audit'));

    const scratchOnly = runDry(['--files', '.review-scratch/notes.md', '--dry-run']);
    assert.equal(scratchOnly.status, 0);
    assert.deepEqual(scratchOnly.lines, ['[gate] mode=None files=0']);

    const badFlag = runDry(['--unknown-flag']);
    assert.equal(badFlag.status, 2);
  });
});
