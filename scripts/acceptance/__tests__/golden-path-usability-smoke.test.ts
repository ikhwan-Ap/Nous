// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  auditGoldenNousEvents,
  mockHarnessPids,
  nousHostPids,
  parseGoldenPathArgs,
  parseGoldenRustMetrics,
  parseNodeTestSummary,
  verifyHandoffFileMode0600,
  type NousEventAuditRow,
} from '../golden-path-usability-smoke.js';

test('parseGoldenPathArgs accepts default, --help, --confirm-live-cursor and rejects unknown flags', () => {
  assert.deepEqual(parseGoldenPathArgs([]), { ok: true, help: false, confirmLiveCursor: false });
  assert.deepEqual(parseGoldenPathArgs(['--help']), { ok: true, help: true, confirmLiveCursor: false });
  assert.deepEqual(parseGoldenPathArgs(['--confirm-live-cursor']), { ok: true, help: false, confirmLiveCursor: true });
  assert.equal(parseGoldenPathArgs(['--bogus']).ok, false);
});

test('parseGoldenRustMetrics parses valid metrics line and rejects incomplete payloads', () => {
  const sample = {
    exec1: 'desktop.exec.1',
    exec2: 'desktop.exec.2',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    sessionToken1: 'tok-1',
    sessionToken2: 'tok-2',
    cwdDigest: 'c'.repeat(64),
    handoffBytes: 420,
    k5AttachedSession1: true,
    k5AttachedSession3: true,
    recentWorkReflectedExec1: true,
  };
  const parsed = parseGoldenRustMetrics(`noise\nNOUS_GOLDEN_E2E_METRICS ${JSON.stringify(sample)}\nmore`);
  assert.deepEqual(parsed, sample);
  assert.equal(parseGoldenRustMetrics('no metrics line here'), null);
  assert.equal(parseGoldenRustMetrics('NOUS_GOLDEN_E2E_METRICS {"exec1":"x"}'), null);
});

test('parseNodeTestSummary extracts tests/pass/fail/skipped counts', () => {
  const out = [
    '# tests 4',
    '# suites 1',
    '# pass 4',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
  ].join('\n');
  assert.deepEqual(parseNodeTestSummary(out), { tests: 4, pass: 4, fail: 0, skipped: 0 });
  assert.equal(parseNodeTestSummary('no summary'), null);
});

test('verifyHandoffFileMode0600 passes on 0600 regular file and rejects 0644 or symlink', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-handoff-mode-'));
  try {
    const okFile = join(dir, 'ok.json');
    writeFileSync(okFile, '{}', { mode: 0o600 });
    chmodSync(okFile, 0o600);
    assert.equal(verifyHandoffFileMode0600(okFile, 'linux'), 0o600);

    const wideFile = join(dir, 'wide.json');
    writeFileSync(wideFile, '{}', { mode: 0o644 });
    chmodSync(wideFile, 0o644);
    assert.throws(() => verifyHandoffFileMode0600(wideFile, 'linux'), /0600/);

    const linkFile = join(dir, 'link.json');
    symlinkSync(okFile, linkFile);
    assert.throws(() => verifyHandoffFileMode0600(linkFile, 'linux'), /symlink/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auditGoldenNousEvents verifies complete 3-session event set and fails on replay dupes or raw leaks', () => {
  const baseSha = '1'.repeat(40);
  const headSha = '2'.repeat(40);
  const row = (event_type: string, subject_id: string, payload: Record<string, unknown>): NousEventAuditRow => ({
    event_type,
    subject_id,
    payload,
    payload_text: JSON.stringify(payload),
  });
  const good: NousEventAuditRow[] = [
    row('host:session:started', 'exec1', { harness: 'cursor-agent', activeSource: 'cli_login' }),
    row('host:tool:completed', 'exec1', { harness: 'cursor-agent', toolName: 'read' }),
    row('host:tool:completed', 'exec1', { harness: 'cursor-agent', toolName: 'edit' }),
    row('host:file:changed', 'exec1', { harness: 'cursor-agent', path: 'src/edit-me.txt' }),
    row('host:permission:decided', 'exec1', { harness: 'cursor-agent', decision: 'allowed', toolKind: 'command' }),
    row('host:tool:completed', 'exec1', { harness: 'cursor-agent', toolName: 'command' }),
    row('host:turn:completed', 'exec1', { harness: 'cursor-agent', outcome: 'succeeded', byteCount: 42 }),
    row('host:tool:completed', 'exec1', { harness: 'cursor-agent', toolName: 'git_sha', baseSha, headSha }),
    row('host:session:resumed', 'exec1', { harness: 'cursor-agent', activeSource: 'cli_login' }),
    row('host:turn:completed', 'exec1', { harness: 'cursor-agent', outcome: 'succeeded', byteCount: 38 }),
    row('host:session:started', 'exec2', {
      harness: 'agy',
      fromHarness: 'cursor-agent',
      toHarness: 'agy',
      baseSha,
      headSha,
      activeSource: 'cli_login',
    }),
    row('host:turn:completed', 'exec2', { harness: 'agy', outcome: 'succeeded', byteCount: 31 }),
  ];

  const audited = auditGoldenNousEvents(good, { exec1: 'exec1', exec2: 'exec2', baseSha, headSha });
  assert.equal(audited.rawLeakCount, 0);
  assert.equal(audited.exec1Counts['host:turn:completed'], 2);
  assert.equal(audited.exec2Counts['host:turn:completed'], 1);

  // Duplicate tool event from replay must fail.
  assert.throws(
    () => auditGoldenNousEvents([...good, row('host:tool:completed', 'exec1', { toolName: 'read' })], {
      exec1: 'exec1',
      exec2: 'exec2',
      baseSha,
      headSha,
    }),
    /expected 4 host:tool:completed/,
  );

  // Raw prompt marker leak must fail.
  assert.throws(
    () => auditGoldenNousEvents([...good, row('lifecycle:note', 'other', { text: 'NOUS_GOLDEN_TURN_1' })], {
      exec1: 'exec1',
      exec2: 'exec2',
      baseSha,
      headSha,
    }),
    /leaked forbidden raw content/,
  );
});

test('nousHostPids and mockHarnessPids filter process rows accurately', () => {
  const rows = [
    { pid: 10, command: '/usr/bin/node server.ts' },
    { pid: 20, command: '/tmp/target/debug/nous-host' },
    { pid: 30, command: 'node /tmp/ws/mock-cursor-golden acp' },
    { pid: 40, command: 'node /tmp/ws/mock-agy-golden acp' },
  ];
  assert.deepEqual(nousHostPids(rows), [20]);
  assert.deepEqual(mockHarnessPids(rows), [30, 40]);
});
