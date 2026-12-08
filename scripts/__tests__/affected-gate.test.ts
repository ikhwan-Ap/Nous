// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { describe } from 'node:test';

const ROOT = process.cwd();
const SCRIPT = resolve(ROOT, 'scripts/affected-gate.mjs');

function runDry(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
  cwd: string = ROOT,
): { status: number | null; stdout: string; stderr: string; lines: string[] } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NOUS_ACCEPTANCE_DATABASE_URL;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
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

    for (const integrationFile of [
      'src/integrations/antigravity/AgySettingsFields.tsx',
      'src/integrations/claude/ClaudeLoginNotice.tsx',
      'src/components/workspace/AgentConfigOptionsPicker.tsx',
      'src/components/workspace/AgentDeskHeader.tsx',
      'src/components/workspace/AgentThreadToolbar.tsx',
      'src/components/workspace/AgentFallbackReplayBar.tsx',
      'src/components/workspace/AgentPromptComposer.tsx',
    ]) {
      const intRes = runDry(['--files', integrationFile, '--dry-run']);
      assert.equal(intRes.status, 0, `${integrationFile} should exit 0`);
      assert.equal(intRes.lines[0], '[gate] mode=FK files=1', `${integrationFile} should run FK mode`);
      assert.ok(intRes.lines.includes('npm run typecheck'), `${integrationFile} must run typecheck`);
      assert.ok(intRes.lines.includes('npm run build'), `${integrationFile} must run build`);
      const intTestLine = intRes.lines.find((l) => l.startsWith('node --import tsx --test '));
      assert.ok(intTestLine, `${integrationFile} must select targeted tests`);
      assert.match(intTestLine, /src\/lib\/acp-desk\.browser\.test\.ts/);
      assert.match(intTestLine, /src\/pages\/WorkPage\.acp\.test\.ts/);
    }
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

    for (const acpLibFile of [
      'src/lib/acp-desk.ts',
      'src/lib/acp-desk-types.ts',
      'src/lib/acp-desk-options.ts',
      'src/lib/acp-desk-actions.ts',
    ]) {
      const libRes = runDry(['--files', acpLibFile, '--dry-run']);
      assert.equal(libRes.status, 0, `${acpLibFile} should exit 0`);
      assert.equal(libRes.lines[0], '[gate] mode=PK-Node files=1', `${acpLibFile} should run PK-Node`);
      assert.ok(libRes.lines.includes('npm run typecheck'));
      assert.ok(libRes.lines.includes('npm run build'));
      assert.ok(libRes.lines.includes('npm test'));
      assert.ok(!libRes.lines.some((l) => l.startsWith('cargo ')));
    }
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

  test('I1: unknown, unclassified, deleted non-doc paths, and non-.rs src-tauri files widen to PK-Global', () => {
    for (const path of [
      'config/graphify-presets/default.gitignore',
      '.mcp.json',
      '.claude/settings.json',
      'eslint.config.mjs',
      'public/favicon.svg',
      'deleted-root.ts',
      'Makefile',
      'src-tauri/icons/make-icon.mjs',
      'src-tauri/icons/icon.png',
      'docs/plans/contracts/fixtures/nous_local_host_v1/fixtures.json',
      'docs/design/mockups/nous-product-workspace.html',
    ]) {
      const res = runDry(['--files', path, '--dry-run']);
      assert.equal(res.status, 0, `${path} should exit 0`);
      assert.equal(res.lines[0], '[gate] mode=PK-Global files=1', `${path} must widen to PK-Global`);
    }

    const deletedRs = runDry(['--files', 'src-tauri/src/acp/deleted_module.rs', '--dry-run']);
    assert.equal(deletedRs.status, 0);
    assert.equal(deletedRs.lines[0], '[gate] mode=PK-Rust files=1');

    const docsNotice = runDry(['--files', 'NOTICE', '--dry-run']);
    assert.equal(docsNotice.status, 0);
    assert.equal(docsNotice.lines[0], '[gate] mode=Docs files=1');
  });

  test('I2: zero-match Node seeds, acceptance-only production modules without DB URL, and 0-test Rust modules widen', () => {
    const fixtureRes = runDry(['--files', 'src/integrations/antigravity/__fixtures__/agy-init-new.jsonl', '--dry-run']);
    assert.equal(fixtureRes.status, 0);
    assert.equal(fixtureRes.lines[0], '[gate] mode=PK-Node files=1');

    const zeroTmp = mkdtempSync(join(tmpdir(), 'nous-gate-zero-node-'));
    try {
      mkdirSync(join(zeroTmp, 'src/hooks'), { recursive: true });
      mkdirSync(join(zeroTmp, 'src/lib'), { recursive: true });
      writeFileSync(join(zeroTmp, 'src/hooks/untested-leaf.ts'), 'export const leaf = 1;\n');
      writeFileSync(join(zeroTmp, 'src/lib/tested-leaf.ts'), 'export const ok = 1;\n');
      writeFileSync(
        join(zeroTmp, 'src/lib/tested-leaf.test.ts'),
        "import { ok } from './tested-leaf';\nvoid ok;\n",
      );

      const testedOnly = runDry(['--files', 'src/lib/tested-leaf.ts', '--dry-run'], {}, zeroTmp);
      assert.equal(testedOnly.status, 0);
      assert.equal(testedOnly.lines[0], '[gate] mode=FK files=1');

      for (const path of [
        'src/hooks/untested-leaf.ts',
        'src/lib/tested-leaf.ts,src/hooks/untested-leaf.ts',
      ]) {
        const res = runDry(['--files', path, '--dry-run'], {}, zeroTmp);
        assert.equal(res.status, 0, `${path} should exit 0`);
        assert.match(res.lines[0]!, /^\[gate\] mode=PK-Node files=\d+$/, `${path} must widen to PK-Node`);
      }
    } finally {
      rmSync(zeroTmp, { recursive: true, force: true });
    }

    const accTmp = mkdtempSync(join(tmpdir(), 'nous-gate-acc-only-'));
    try {
      mkdirSync(join(accTmp, 'architecture/src/lib/sample/__tests__'), { recursive: true });
      writeFileSync(
        join(accTmp, 'architecture/src/lib/sample/acc-only.ts'),
        'export const sample = 1;\n',
      );
      writeFileSync(
        join(accTmp, 'architecture/src/lib/sample/__tests__/acc-only.acceptance.test.ts'),
        "import { sample } from '../acc-only.js';\nvoid sample;\n",
      );

      const accOnlyWithoutDb = runDry(
        ['--files', 'architecture/src/lib/sample/acc-only.ts', '--dry-run'],
        {},
        accTmp,
      );
      assert.equal(accOnlyWithoutDb.status, 0);
      assert.equal(accOnlyWithoutDb.lines[0], '[gate] mode=PK-Node files=1');

      const accOnlyWithDb = runDry(
        ['--files', 'architecture/src/lib/sample/acc-only.ts', '--dry-run'],
        { NOUS_ACCEPTANCE_DATABASE_URL: 'postgres://127.0.0.1:55433/nous_acceptance' },
        accTmp,
      );
      assert.equal(accOnlyWithDb.status, 0);
      assert.equal(accOnlyWithDb.lines[0], '[gate] mode=FK files=1');
      assert.match(accOnlyWithDb.stdout, /acc-only\.acceptance\.test\.ts/);
    } finally {
      rmSync(accTmp, { recursive: true, force: true });
    }

    const claudeRes = runDry(['--files', 'src-tauri/src/acp/integrations/claude/mod.rs', '--dry-run']);
    assert.equal(claudeRes.status, 0);
    assert.equal(claudeRes.lines[0], '[gate] mode=FK files=1');
    assert.ok(
      claudeRes.lines.includes('cargo test --manifest-path src-tauri/Cargo.toml --test acp_claude_us25'),
    );

    const grokXaiRes = runDry(['--files', 'src-tauri/src/acp/integrations/grok/xai_ext.rs', '--dry-run']);
    assert.equal(grokXaiRes.status, 0);
    assert.equal(grokXaiRes.lines[0], '[gate] mode=FK files=1');
    const grokLibLine = grokXaiRes.lines.find((l) => l.includes('cargo test') && l.includes('--lib'));
    assert.ok(grokLibLine, 'editing xai_ext.rs must run targeted Rust lib tests');
    assert.match(grokLibLine, /acp::integrations::grok::tests/);

    const removedDiscoveryRes = runDry(['--files', 'src-tauri/src/discovery.rs', '--dry-run']);
    assert.equal(removedDiscoveryRes.status, 0);
    assert.equal(removedDiscoveryRes.lines[0], '[gate] mode=PK-Rust files=1');

    const tmp = mkdtempSync(join(tmpdir(), 'nous-gate-rust-'));
    try {
      mkdirSync(join(tmp, 'src-tauri/src/acp'), { recursive: true });
      writeFileSync(join(tmp, 'src-tauri/src/acp/no_inline_tests.rs'), 'pub fn ping() -> u8 { 1 }\n');
      const noTestsRs = runDry(
        ['--files', 'src-tauri/src/acp/no_inline_tests.rs', '--dry-run'],
        {},
        tmp,
      );
      assert.equal(noTestsRs.status, 0);
      assert.equal(noTestsRs.lines[0], '[gate] mode=PK-Rust files=1');
      assert.ok(noTestsRs.lines.includes('cargo test --manifest-path src-tauri/Cargo.toml'));
      assert.ok(noTestsRs.lines.some((l) => l.includes('src/lib/acp-desk.test.ts')));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('I3: bad or missing --base/--files values, flag-prefixed option values, and git failures exit loudly', () => {
    for (const args of [
      ['--base'],
      ['--base', ''],
      ['--base', '--dry-run'],
      ['--files'],
      ['--files', '--dry-run'],
      ['--base', 'nonexistent-ref-12345', '--dry-run'],
    ]) {
      const res = runDry(args);
      assert.equal(res.status, 2, `${args.join(' ')} must exit 2`);
      assert.equal(res.stdout.trim(), '', `${args.join(' ')} must not print mode=None`);
      assert.ok(res.stderr.trim().length > 0, `${args.join(' ')} must report error to stderr`);
    }

    const tmp = mkdtempSync(join(tmpdir(), 'nous-gate-nogit-'));
    try {
      for (const args of [['--dry-run'], ['--base', 'HEAD', '--dry-run']]) {
        const res = runDry(args, {}, tmp);
        assert.equal(res.status, 1, `${args.join(' ')} outside git repo must exit 1`);
        assert.equal(res.stdout.trim(), '', 'git failure must not print mode=None');
        assert.ok(res.stderr.trim().length > 0, 'git failure must report error to stderr');
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
