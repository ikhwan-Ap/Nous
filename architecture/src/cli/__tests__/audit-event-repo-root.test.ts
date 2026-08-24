import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { projectRuntimeAuditLedgerPath } from '../../lib/reporting/control-room.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SEAM = join(REPO_ROOT, 'scripts', 'audit-event.ps1');

/**
 * The regression under test: `Write-NousAuditEvent` takes a mandatory -RepoRoot but only
 * uses it to locate the CLI file. It never tells the child process where the workspace is,
 * so `audit-event-write.ts` falls back to `process.cwd()`. When a maintenance script runs
 * from a non-repo working directory — a scheduled DB backup, log rotation, or off-machine
 * backup launched from anywhere but the repo — the ledger is written under the caller's cwd
 * instead of under -RepoRoot. Every pre-existing test pre-set NOUS_ROOT in the child env,
 * which supplied the missing value and hid the defect.
 *
 * The workspace is staged as a temp directory with a junction to the real `architecture`
 * tree, so -RepoRoot is a genuinely different path from both the caller's cwd and the repo.
 * That keeps the assertion honest without writing a ledger into the working repository.
 */
function stageWorkspace(t: { skip: (reason: string) => void }): { root: string; callerCwd: string } | null {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-reporoot-'));
  const callerCwd = mkdtempSync(join(tmpdir(), 'nous-audit-callercwd-'));
  try {
    // A junction (not a copy) keeps the staged root cheap; it is unlinked, never followed, on cleanup.
    symlinkSync(join(REPO_ROOT, 'architecture'), join(root, 'architecture'), 'junction');
  } catch {
    rmSync(root, { recursive: true, force: true });
    rmSync(callerCwd, { recursive: true, force: true });
    t.skip('cannot create a directory junction on this host');
    return null;
  }
  return { root, callerCwd };
}

function cleanupWorkspace(root: string, callerCwd: string): void {
  // Unlink the junction itself first. Removing the link must never recurse into the real
  // `architecture` tree, so the junction is dropped before the recursive delete runs.
  try {
    rmdirSync(join(root, 'architecture'));
  } catch { /* already gone */ }
  assert.ok(
    existsSync(join(REPO_ROOT, 'architecture', 'src', 'cli', 'audit-event-write.ts')),
    'cleanup followed the junction into the real repository',
  );
  rmSync(root, { recursive: true, force: true });
  rmSync(callerCwd, { recursive: true, force: true });
}

/** Child env with every workspace-root hint stripped, so -RepoRoot is the only source of truth. */
function envWithoutRootHints(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'NOUS_ROOT' || key === 'NOUS_PROJECT_SLUG') continue;
    if (typeof value === 'string') env[key] = value;
  }
  return { ...env, ...extra };
}

test('the wrapper routes the event to -RepoRoot when invoked from a foreign cwd with no NOUS_ROOT', (t) => {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', shell: false, timeout: 60_000 });
  if (probe.status !== 0) return t.skip('powershell not available on this host');

  const staged = stageWorkspace(t);
  if (!staged) return;
  const { root, callerCwd } = staged;

  try {
    // Paths travel as env vars rather than interpolated command text, so no quoting in the
    // temp path can change how the command parses.
    const script = [
      '. $env:NOUS_TEST_SEAM',
      "Write-NousAuditEvent -RepoRoot $env:NOUS_TEST_REPOROOT -ProjectSlug 'rootprop'",
      "  -Source 'scripts/rotate-logs.ps1' -EventType 'log_rotation' -Severity 'low'",
      "  -Summary 'repo root propagation' -Payload @{ rotatedCount = 0 }",
      // Proves the fix scopes the variable to the child instead of mutating the caller's session.
      'Write-Output ("POST_CALL_NOUS_ROOT=[" + $env:NOUS_ROOT + "]")',
    ].join('\n').replace(/\n {2}/g, ' ');

    const run = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      cwd: callerCwd,
      env: envWithoutRootHints({ NOUS_TEST_SEAM: SEAM, NOUS_TEST_REPOROOT: root }),
      shell: false,
      timeout: 180_000,
    });
    assert.equal(run.status, 0, `wrapper failed: ${run.stderr}${run.stdout}`);

    // The event must land under the caller-provided -RepoRoot.
    const canonical = projectRuntimeAuditLedgerPath(root, 'rootprop');
    assert.ok(existsSync(canonical), `event was not written under -RepoRoot (${canonical})`);
    assert.match(readFileSync(canonical, 'utf8'), /repo root propagation/);

    // ...and nothing may be written under the caller's working directory.
    assert.equal(
      existsSync(join(callerCwd, 'projects')),
      false,
      'wrapper wrote a project ledger under the caller cwd instead of -RepoRoot',
    );
    assert.equal(
      existsSync(join(callerCwd, 'audit')),
      false,
      'wrapper wrote an aggregate ledger under the caller cwd instead of -RepoRoot',
    );

    // The fix must not leak a permanent NOUS_ROOT into the calling session.
    assert.match(run.stdout, /POST_CALL_NOUS_ROOT=\[\]/, 'wrapper leaked NOUS_ROOT into the caller session');
  } finally {
    cleanupWorkspace(root, callerCwd);
  }
});

/**
 * -RepoRoot replaces the CLI's `process.cwd()` fallback, not an explicitly supplied
 * NOUS_ROOT. Every CLI in the workspace treats NOUS_ROOT as the deliberate override
 * (`process.env.NOUS_ROOT || process.cwd()`), so a caller that points at another workspace
 * must keep winning — and the wrapper must leave that value exactly as it found it.
 */
test('an ambient NOUS_ROOT still wins over -RepoRoot and is left unmodified', (t) => {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', shell: false, timeout: 60_000 });
  if (probe.status !== 0) return t.skip('powershell not available on this host');

  const staged = stageWorkspace(t);
  if (!staged) return;
  const { root, callerCwd } = staged;
  // A second staged root standing in for a NOUS_ROOT the caller already had set.
  const preset = mkdtempSync(join(tmpdir(), 'nous-audit-preset-'));

  try {
    const script = [
      '$env:NOUS_ROOT = $env:NOUS_TEST_PRESET',
      '. $env:NOUS_TEST_SEAM',
      "Write-NousAuditEvent -RepoRoot $env:NOUS_TEST_REPOROOT -ProjectSlug 'rootprop'",
      "  -Source 'scripts/db-backup.ps1' -EventType 'backup' -Severity 'low' -Summary 'preset restore'",
      // The caller's own value must survive the call unchanged.
      'Write-Output ("POST_CALL_NOUS_ROOT=[" + $env:NOUS_ROOT + "]")',
    ].join('\n').replace(/\n {2}/g, ' ');

    const run = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      cwd: callerCwd,
      env: envWithoutRootHints({ NOUS_TEST_SEAM: SEAM, NOUS_TEST_REPOROOT: root, NOUS_TEST_PRESET: preset }),
      shell: false,
      timeout: 180_000,
    });
    assert.equal(run.status, 0, `wrapper failed: ${run.stderr}${run.stdout}`);

    // The caller's explicit NOUS_ROOT is the destination; -RepoRoot must not displace it.
    assert.ok(
      existsSync(projectRuntimeAuditLedgerPath(preset, 'rootprop')),
      'an explicitly supplied NOUS_ROOT was overridden by -RepoRoot',
    );
    assert.equal(
      existsSync(projectRuntimeAuditLedgerPath(root, 'rootprop')),
      false,
      '-RepoRoot displaced an explicitly supplied NOUS_ROOT',
    );
    // Whichever root wins, nothing may ever land under the caller's working directory.
    assert.equal(existsSync(join(callerCwd, 'projects')), false, 'event leaked under the caller cwd');

    // Scoped, not permanent: the caller's pre-existing value is intact afterwards.
    assert.match(
      run.stdout,
      new RegExp(`POST_CALL_NOUS_ROOT=\\[${preset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`),
      'wrapper clobbered a caller-provided NOUS_ROOT instead of restoring it',
    );
  } finally {
    rmSync(preset, { recursive: true, force: true });
    cleanupWorkspace(root, callerCwd);
  }
});
