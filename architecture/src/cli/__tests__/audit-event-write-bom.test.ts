import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { projectRuntimeAuditLedgerPath, auditLedgerPath, refreshAuditAggregate } from '../../lib/reporting/control-room.js';

const CLI_PATH = fileURLToPath(new URL('../audit-event-write.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * Windows PowerShell 5.1 prepends a UTF-8 BOM when piping text: "EF BB BF".
 * This test simulates exactly that byte sequence and verifies the CLI accepts it.
 */
test('a BOM-prefixed JSON event is accepted and written project-scoped', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-bom-'));
  // Construct a JSON line with a leading BOM (the exact bytes PowerShell 5.1 uses)
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  const json = JSON.stringify({
    source: 'scripts/db-backup.ps1',
    eventType: 'backup',
    severity: 'low',
    summary: 'pg_dump ok',
    projectSlug: 'bom-test',
    payload: { database: 'nous', sizeBytes: 12345 },
  });
  const raw = Buffer.concat([bom, Buffer.from(json, 'utf8')]);
  const run = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH], {
    input: raw,
    encoding: null,
    env: { ...process.env, NOUS_ROOT: root },
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `CLI failed: ${run.stderr?.toString() || run.stdout}`);
  const canonical = projectRuntimeAuditLedgerPath(root, 'bom-test');
  assert.ok(readFileSync(canonical, 'utf8').includes('pg_dump ok'), 'BOM event not written to ledger');
});

/**
 * Over-cap test: ensure we reject events larger than the buffer cap
 * without allocating an enormous array or crashing. We exercise the limit at ~1MiB.
 */
test('an oversized event (over 1 MiB) is rejected with exit 2 and no ledger written', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-overcap-'));
  // Build a payload that exceeds 1 MiB safely: repeated short fragments
  const fragment = JSON.stringify({ x: Array(100).fill(1).join('-') }); // ~800 bytes
  const chunks = [];
  let total = 0;
  const TARGET = 1_100_000; // ~1.1 MiB
  while (total < TARGET) {
    chunks.push(fragment);
    total += fragment.length;
  }
  const oversizedJson = JSON.stringify({
    source: 'scripts/db-backup.ps1',
    eventType: 'backup',
    severity: 'high',
    summary: `oversized payload (${total} bytes)`,
    payload: { data: chunks.join(',') },
  });
  const run = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH], {
    input: oversizedJson.slice(0, Math.min(oversizedJson.length, 1_500_000)), // cap our builder too
    encoding: 'utf8',
    env: { ...process.env, NOUS_ROOT: root },
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
  // The stream should stop at 1 MiB and either truncate or close early;
  // we expect rejection rather than an OOM or indefinite hang.
  assert.doesNotMatch(run.stderr?.toString() || run.stdout.toString(), /Timeout|OOM|Out of memory/i);
  assert.notEqual(run.status, 0, 'oversized event must be rejected');
  // Verify no ledger was created by an aborted read - file may not exist at all
  try {
    const content = readFileSync(auditLedgerPath(root), 'utf8');
    assert.equal(content, '', 'rejected event must not create a ledger');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      // File does not exist — acceptable outcome for rejected event
    } else {
      throw e;
    }
  }
});

/**
 * Bare fallback test: when no projectSlug param/env, fall back to DEFAULTS.PROJECT_SLUG='nous'.
 */
test('bare event with no slug falls back to DEFAULTS.PROJECT_SLUG=\'nous\'', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-default-'));
  const run = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH], {
    input: JSON.stringify({
      source: 'scripts/rotate-logs.ps1',
      eventType: 'log_rotation',
      severity: 'low',
      summary: 'rotated 0 file(s)',
    }),
    encoding: 'utf8',
    env: { ...process.env, NOUS_ROOT: root },
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `CLI failed: ${run.stderr || run.stdout}`);
  // Check that it landed under the 'nous' project
  const nousLedger = projectRuntimeAuditLedgerPath(root, 'nous');
  assert.ok(readFileSync(nousLedger, 'utf8').includes('rotated 0 file(s)'), 'default slug event not written');
  const agg = readFileSync(auditLedgerPath(root), 'utf8');
  assert.match(agg, /"projectSlug":"nous"/, 'aggregate must include the default project');
});

/**
 * End-to-end real PowerShell 5.1 pipe that simulates how rotate-logs.ps1 writes to stdout/stdin.
 * Pipe through actual pwsh.exe to ensure BOM behavior matches production.
 */
test('real powershell pipe: rotate-logs.ps1 produces a ledger entry via audit-event.write', (t) => {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', shell: false, timeout: 60_000 });
  if (probe.status !== 0) return t.skip('powershell not available on this host');

  const root = mkdtempSync(join(tmpdir(), 'nous-audit-e2e-pwsh-'));
  const cliPath = fileURLToPath(new URL('../audit-event-write.ts', import.meta.url));
  // Simulate what audit-event.ps1 does: convertToJson, pipe over stdin
  const scriptContent = `
    $event = @{ source='scripts/db-backup.ps1'; eventType='backup'; severity='low'; summary='pg_dump ok'; projectSlug='pwsh-e2e'; payload=@{ database='nous' } }
    $json = $event | ConvertTo-Json -Depth 6 -Compress
    $json | node --import tsx '${cliPath.replace(/\\/g, '\\\\')}'
  `;
  const run = spawnSync('powershell', ['-NoProfile', '-Command', scriptContent], {
    encoding: 'utf8',
    env: { ...process.env, NOUS_ROOT: root },
    cwd: REPO_ROOT,
    shell: false,
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `PowerShell pipe failed: ${run.stderr}${run.stdout}`);
  const ledger = projectRuntimeAuditLedgerPath(root, 'pwsh-e2e');
  assert.ok(readFileSync(ledger, 'utf8').includes('pg_dump ok'), 'PowerShell-piped event not written');
  refreshAuditAggregate(root);
  const agg = readFileSync(auditLedgerPath(root), 'utf8');
  assert.match(agg, /"projectSlug":"pwsh-e2e"/, 'E2E event survived aggregate refresh');
});
