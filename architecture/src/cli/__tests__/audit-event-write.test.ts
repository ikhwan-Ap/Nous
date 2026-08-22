import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { projectRuntimeAuditLedgerPath, auditLedgerPath, refreshAuditAggregate } from '../../lib/reporting/control-room.js';

const CLI_PATH = fileURLToPath(new URL('../audit-event-write.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPTS = ['rotate-logs.ps1', 'off-machine-backup.ps1', 'db-backup.ps1'].map((name) => join(REPO_ROOT, 'scripts', name));

function runCli(nousRoot: string, event: unknown, extraEnv: Record<string, string | undefined> = {}) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, NOUS_ROOT: nousRoot, ...extraEnv })) {
    if (typeof value === 'string') env[key] = value;
  }
  return spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH], {
    input: typeof event === 'string' ? event : JSON.stringify(event),
    encoding: 'utf8',
    env,
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
}

/**
 * The regression under test: the three maintenance scripts used to append straight to the
 * aggregate `audit/ledger.jsonl`, which `refreshAuditAggregate` rebuilds from project-scoped
 * ledgers — so every script event was silently dropped by the next refresh.
 */
test('a script-originated event survives a subsequent aggregate refresh', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-cli-'));
  const run = runCli(root, {
    source: 'scripts/rotate-logs.ps1',
    eventType: 'log_rotation',
    severity: 'low',
    summary: 'rotated 2 file(s)',
    projectSlug: 'demo',
    payload: { maxSizeMb: 5, backupCount: 3, rotated: 2 },
  });
  assert.equal(run.status, 0, `CLI failed: ${run.stderr || run.stdout}`);

  // The canonical write is project-scoped, not aggregate-scoped.
  const canonical = projectRuntimeAuditLedgerPath(root, 'demo');
  assert.ok(existsSync(canonical), 'expected a project-scoped ledger write');
  assert.match(readFileSync(canonical, 'utf8'), /log_rotation/);

  // The aggregate is a projection and must still be a projection after a rebuild.
  refreshAuditAggregate(root);
  const aggregate = readFileSync(auditLedgerPath(root), 'utf8');
  assert.match(aggregate, /log_rotation/, 'script event was dropped by the aggregate refresh');
  assert.match(aggregate, /scripts\/rotate-logs\.ps1/);
});

test('project slug falls back to trusted environment context, never to a guess', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-cli-env-'));
  const run = runCli(root, { source: 'scripts/db-backup.ps1', eventType: 'backup', severity: 'low', summary: 'pg_dump ok' }, { NOUS_PROJECT_SLUG: 'envproj' });
  assert.equal(run.status, 0, `CLI failed: ${run.stderr || run.stdout}`);
  refreshAuditAggregate(root);
  assert.match(readFileSync(projectRuntimeAuditLedgerPath(root, 'envproj'), 'utf8'), /pg_dump ok/);
  assert.match(readFileSync(auditLedgerPath(root), 'utf8'), /"projectSlug":"envproj"/);
});

test('an untrusted slug or malformed event fails closed without writing a ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-cli-bad-'));
  const badSlug = runCli(root, { source: 'scripts/db-backup.ps1', eventType: 'backup', severity: 'low', summary: 'x', projectSlug: '../escape' });
  assert.equal(badSlug.status, 2);
  assert.match(badSlug.stderr, /AUDIT_EVENT_REJECTED/);

  const badSeverity = runCli(root, { source: 'scripts/db-backup.ps1', eventType: 'backup', severity: 'nuclear', summary: 'x' });
  assert.equal(badSeverity.status, 2);

  const notJson = runCli(root, 'this is not json');
  assert.equal(notJson.status, 2);

  assert.equal(existsSync(auditLedgerPath(root)), false, 'a rejected event must not create a ledger');
});

test('an oversized summary is bounded rather than losing a failure event', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-cli-long-'));
  const run = runCli(root, {
    source: 'scripts/db-backup.ps1',
    eventType: 'backup',
    severity: 'high',
    summary: `pg_dump failed: ${'x'.repeat(2000)}`,
    projectSlug: 'demo',
  });
  assert.equal(run.status, 0, `CLI failed: ${run.stderr || run.stdout}`);
  const entry = JSON.parse(readFileSync(projectRuntimeAuditLedgerPath(root, 'demo'), 'utf8').trim());
  assert.ok(entry.summary.length <= 320, `summary not bounded: ${entry.summary.length}`);
  assert.match(entry.summary, /^pg_dump failed:/);
});

test('the maintenance scripts no longer write the aggregate ledger directly', () => {
  for (const script of SCRIPTS) {
    const source = readFileSync(script, 'utf8');
    assert.doesNotMatch(source, /Add-Content[^\r\n]*auditFile/i, `${script} still appends to the aggregate ledger`);
    assert.doesNotMatch(source, /'audit\\ledger\.jsonl'/i, `${script} still targets the aggregate ledger path`);
    assert.match(source, /Write-NousAuditEvent/, `${script} does not route through the project-scoped audit writer`);
    assert.match(source, /audit-event\.ps1/, `${script} does not load the shared audit seam`);
  }
  // The shared seam is the single place that reaches the project-scoped CLI.
  const helper = readFileSync(join(REPO_ROOT, 'scripts', 'audit-event.ps1'), 'utf8');
  assert.match(helper, /audit-event-write\.ts/);
});

test('the maintenance scripts parse as valid PowerShell', (t) => {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', shell: false, timeout: 60_000 });
  if (probe.status !== 0) return t.skip('powershell not available on this host');

  const list = SCRIPTS.map((path) => `'${path.replace(/'/g, "''")}'`).join(',');
  const command = `$bad=@(); foreach($f in @(${list})){ $e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($f,[ref]$null,[ref]$e); if($e -and $e.Count){ $bad += "$f :: $($e[0].Message)" } }; if($bad.Count){ Write-Output ($bad -join ' | '); exit 1 }`;
  const run = spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8', shell: false, timeout: 120_000 });
  assert.equal(run.status, 0, `PowerShell parse errors: ${run.stdout}${run.stderr}`);
});

/**
 * End-to-end at the script boundary, not the CLI seam: an actual maintenance script run
 * must leave an event that survives a subsequent aggregate refresh. This is the real
 * regression — the script is the caller that used to lose its own events.
 */
test('a maintenance script run leaves an audit event that survives an aggregate refresh', (t) => {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', shell: false, timeout: 60_000 });
  if (probe.status !== 0) return t.skip('powershell not available on this host');

  const root = mkdtempSync(join(tmpdir(), 'nous-audit-script-'));
  // rotate-logs needs no external tooling and writes exactly one audit event.
  const run = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPTS[0], '-ProjectSlug', 'demo'], {
    encoding: 'utf8',
    env: { ...process.env, NOUS_ROOT: root, NOUS_PROJECT_SLUG: 'demo' },
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `rotate-logs.ps1 failed: ${run.stderr}${run.stdout}`);

  // The canonical event is project-scoped.
  const canonical = projectRuntimeAuditLedgerPath(root, 'demo');
  assert.ok(existsSync(canonical), 'script did not write a project-scoped ledger');
  assert.match(readFileSync(canonical, 'utf8'), /log_rotation/);

  // A subsequent aggregate refresh must not drop the script-originated event.
  refreshAuditAggregate(root);
  const aggregate = readFileSync(auditLedgerPath(root), 'utf8');
  assert.match(aggregate, /log_rotation/, 'script event was dropped by the aggregate refresh');
  assert.match(aggregate, /scripts\/rotate-logs\.ps1/);
  assert.match(aggregate, /"projectSlug":"demo"/);
});
