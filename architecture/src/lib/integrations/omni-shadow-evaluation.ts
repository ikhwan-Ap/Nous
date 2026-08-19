/**
 * S5 Omni metadata-only shadow evaluation.
 *
 * Default-off. Runs ONLY after durable eligible completion identity AND allowed
 * command class. Raw command output is ephemeral; the deterministic scanner
 * (omni-signal-sandwich) is required-signal authority. Omni is a shadow
 * candidate; SQLite is internal/ephemeral and never queried by Nous.
 *
 * PostgreSQL projection: bounded identities, versions, digests, byte/token
 * counts, exit/terminal parity, signal counts/parity, latency, fallback,
 * cleanup status, verdict, reason. No raw stdout/stderr/transcript/source.
 *
 * Attempt dir removed after each evaluation; failed cleanup leaves a bounded
 * detectable stale-attempt marker (NEVER canonical evidence).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from '../security/redaction.js';
import {
  runOmniExperiment,
  spawnOmni,
  type OmniRunner,
} from './omni.js';
import { isRequiredSignalLine } from './omni-signal-sandwich.js';

export const OMNI_SHADOW_VERSION = '1.0.0' as const;
export const OMNI_SCANNER_VERSION = '2' as const;
export const STALE_MARKER_BASENAME = '.omni-stale-attempt-marker' as const;

export type OmniShadowFixture = {
  runId: string;
  taskId: string;
  attemptId: string;
  commandClass: 'test_runner_output';
  command: string;
  rawStdout: string;
  rawStderr: string;
  exitCode: number;
  terminalState: 'succeeded' | 'failed' | 'killed' | 'timeout' | 'oom';
};

export type OmniShadowCorpusRun = {
  runId: string;
  taskId: string;
  attemptId: string;
  rawDigest: string;
  omniDigest: string | null;
  scannerDigest: string;
  rawExitCode: number;
  omniExitCode: number;
  rawTerminalState: string;
  omniTerminalState: string;
  exitParity: boolean;
  terminalParity: boolean;
  signalPreserved: boolean;
  signalCount: number;
  bytesBefore: number;
  bytesAfter: number;
  latencyMs: number;
  fallback: boolean;
  cleanupStatus: 'cleaned' | 'stale_marker';
  verdict: 'pass' | 'fail';
  reason: string | null;
  omniVersion: string;
  adapterVersion: string;
  scannerVersion: string;
};

export type OmniShadowGateResult = {
  ok: boolean;
  sampleSize: number;
  passCount: number;
  failCount: number;
  signalPreservationRate: number;
  exitParityRate: number;
  terminalParityRate: number;
  cleanupSuccessRate: number;
  fallbackRate: number;
  zeroRawScanOk: boolean;
  failures: string[];
};

const IDENTITY_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

export type ShadowEligibilityInput = {
  runId?: string;
  taskId?: string;
  attemptId?: string;
  commandClass?: string;
};

export function validateShadowEligibility(
  input: ShadowEligibilityInput,
): { ok: true } | { ok: false; error: string } {
  for (const field of ['runId', 'taskId', 'attemptId'] as const) {
    const value = input[field];
    if (typeof value !== 'string' || value.length === 0) {
      return { ok: false, error: `missing_${field}` };
    }
    if (!IDENTITY_RE.test(value)) {
      return { ok: false, error: `invalid_${field}` };
    }
  }
  if (input.commandClass !== 'test_runner_output') {
    return { ok: false, error: 'unsupported_command_class' };
  }
  return { ok: true };
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function digestFile(path: string): string {
  // ponytail: readFileSync — sync is fine for the temp binary size (<1MB).
  // Upgrade to streaming hash if binaries exceed 100MB.
  const bytes = readFileSync(path);
  return createHash('sha256').update(bytes).digest('hex');
}

const RAW_FORBIDDEN_KEYS = /"raw(stdout|stderr|output|transcript|prompt|source|secret|token)/i;

export function scanForRawLeak(value: unknown): boolean {
  const json = JSON.stringify(value);
  return !RAW_FORBIDDEN_KEYS.test(json);
}

export function runOmniShadowFixture(
  fixture: OmniShadowFixture,
  options: {
    tempRoot: string;
    omniBinary: string;
    runner?: OmniRunner;
    timeoutMs?: number;
    now?: () => number;
  },
): OmniShadowCorpusRun {
  const runner = options.runner ?? spawnOmni;
  const omniBinaryDigest = existsSync(options.omniBinary)
    ? digestFile(options.omniBinary)
    : null;
  const omniVersion = omniBinaryDigest
    ? `v0.7.4:${omniBinaryDigest.slice(0, 16)}`
    : 'binary_missing';

  const experimentResult = runOmniExperiment({
    runId: fixture.runId,
    taskId: fixture.taskId,
    attemptId: fixture.attemptId,
    commandClass: fixture.commandClass,
    command: fixture.command,
    rawStdout: fixture.rawStdout,
    rawStderr: fixture.rawStderr,
    exitCode: fixture.exitCode,
    terminalState: fixture.terminalState,
    rawDurationMs: 0,
    cwd: options.tempRoot,
    tempRoot: options.tempRoot,
    runner,
    omniBinary: options.omniBinary,
    timeoutMs: options.timeoutMs ?? 30_000,
    now: options.now,
  });

  const raw = `${fixture.rawStdout}\n${fixture.rawStderr}`;
  const redacted = redactSecrets(raw).redacted;
  const rawDigest = digest(redacted);

  let cleanupStatus: 'cleaned' | 'stale_marker' = 'cleaned';
  // Check for stale-attempt marker: the experimentDir should be gone.
  // If runOmniExperiment's finally block failed to remove it, we leave a marker.
  try {
    const attemptDir = join(
      options.tempRoot,
      `omni-${digest(`${fixture.runId}\0${fixture.taskId}\0${fixture.attemptId}`).slice(0, 24)}`,
    );
    if (existsSync(attemptDir)) {
      // Attempt dir still exists - cleanup failed.
      // Leave a detectable stale marker for janitor.
      mkdirSync(join(attemptDir, STALE_MARKER_BASENAME), { recursive: false });
      cleanupStatus = 'stale_marker';
    }
  } catch {
    cleanupStatus = 'stale_marker';
  }

  if (!experimentResult.ok) {
    const fallbackReason = experimentResult.error;
    return {
      runId: fixture.runId,
      taskId: fixture.taskId,
      attemptId: fixture.attemptId,
      rawDigest,
      omniDigest: null,
      scannerDigest: digest(redacted),
      rawExitCode: fixture.exitCode,
      omniExitCode: -1,
      rawTerminalState: fixture.terminalState,
      omniTerminalState: 'failed',
      exitParity: false,
      terminalParity: false,
      signalPreserved: false,
      signalCount: 0,
      bytesBefore: Buffer.byteLength(redacted, 'utf8'),
      bytesAfter: 0,
      latencyMs: 0,
      fallback: true,
      cleanupStatus,
      verdict: 'fail',
      reason: fallbackReason,
      omniVersion,
      adapterVersion: OMNI_SHADOW_VERSION,
      scannerVersion: OMNI_SCANNER_VERSION,
    };
  }

  const record = experimentResult.record;
  const omniOutput = experimentResult.distilledOutput;

  const omniDigestResolved = digest(redactSecrets(omniOutput).redacted);
  // runOmniExperiment owns the trusted compose/proof pair; consume its validated
  // parity result rather than rebuilding a proof against different bytes here.
  const signalPreserved = record.signalPreserved;

  const signalCount = redacted.split('\n').filter(isRequiredSignalLine).length;

  return {
    runId: fixture.runId,
    taskId: fixture.taskId,
    attemptId: fixture.attemptId,
    rawDigest,
    omniDigest: omniDigestResolved,
    scannerDigest: digest(redacted),
    rawExitCode: fixture.exitCode,
    omniExitCode: record.exitCode,
    rawTerminalState: fixture.terminalState,
    omniTerminalState: record.terminalState,
    exitParity: record.exitCode === fixture.exitCode,
    terminalParity: record.terminalState === fixture.terminalState,
    signalPreserved: signalPreserved,
    signalCount,
    bytesBefore: record.bytesBefore,
    bytesAfter: record.bytesAfter,
    latencyMs: record.latencyMs,
    fallback: false,
    cleanupStatus,
    verdict: signalPreserved ? 'pass' : 'fail',
    reason: signalPreserved ? null : 'signal_loss',
    omniVersion,
    adapterVersion: OMNI_SHADOW_VERSION,
    scannerVersion: OMNI_SCANNER_VERSION,
  };
}

export function runOmniShadowCorpus(
  fixtures: OmniShadowFixture[],
  options: {
    tempRoot: string;
    omniBinary: string;
    runner?: OmniRunner;
    timeoutMs?: number;
    now?: () => number;
  },
): OmniShadowCorpusRun[] {
  mkdirSync(options.tempRoot, { recursive: true });
  const results: OmniShadowCorpusRun[] = [];
  for (const fixture of fixtures) {
    results.push(runOmniShadowFixture(fixture, options));
  }
  return results;
}

export function evaluateOmniShadowGate(
  runs: OmniShadowCorpusRun[],
): OmniShadowGateResult {
  const sampleSize = runs.length;
  const passCount = runs.filter((r) => r.verdict === 'pass').length;
  const failCount = runs.filter((r) => r.verdict === 'fail').length;
  const signalPreserved = runs.filter((r) => r.signalPreserved).length;
  const exitMatch = runs.filter((r) => r.exitParity).length;
  const terminalMatch = runs.filter((r) => r.terminalParity).length;
  const cleaned = runs.filter((r) => r.cleanupStatus === 'cleaned').length;
  const fallbacks = runs.filter((r) => r.fallback).length;

  const failures: string[] = [];
  if (signalPreserved < sampleSize) failures.push('signal_preservation');
  if (exitMatch < sampleSize) failures.push('exit_parity');
  if (terminalMatch < sampleSize) failures.push('terminal_parity');
  if (cleaned < sampleSize) failures.push('cleanup');
  if (fallbacks / sampleSize > 0.1) failures.push('fallback_rate');

  // Zero-raw scan: all corpus runs must be free of raw output keys.
  const zeroRawScanOk = runs.every((run) => scanForRawLeak(run));

  if (!zeroRawScanOk) failures.push('zero_raw_scan');

  return {
    ok: failures.length === 0,
    sampleSize,
    passCount,
    failCount,
    signalPreservationRate: sampleSize === 0 ? 0 : signalPreserved / sampleSize,
    exitParityRate: sampleSize === 0 ? 0 : exitMatch / sampleSize,
    terminalParityRate: sampleSize === 0 ? 0 : terminalMatch / sampleSize,
    cleanupSuccessRate: sampleSize === 0 ? 0 : cleaned / sampleSize,
    fallbackRate: sampleSize === 0 ? 0 : fallbacks / sampleSize,
    zeroRawScanOk,
    failures,
  };
}

// ── Representative local corpus (no network, no developer services) ──
// Success, known error, unknown error spelling, warning+diagnostic, dense
// output, collision/ambiguous signal, secret-bearing sentinel, nonzero exit
// with terminal mismatch.

export const SHADOW_FIXTURES: OmniShadowFixture[] = [
  {
    runId: 'shadow-success',
    taskId: 'task-success',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --success',
    rawStdout: [
      'ok 1 - test passes',
      'ok 2 - test passes',
      '# tests 2',
      '# pass 2',
      '# fail 0',
    ].join('\n'),
    rawStderr: '',
    exitCode: 0,
    terminalState: 'succeeded',
  },
  {
    runId: 'shadow-known-error',
    taskId: 'task-known-error',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --error',
    rawStdout: [
      'ok 1 - passes',
      'not ok 2 - expected failure',
      '  ---',
      '  Error: assertion failed: expected 1 to equal 2',
      '  ...',
    ].join('\n'),
    rawStderr: '',
    exitCode: 1,
    terminalState: 'failed',
  },
  {
    runId: 'shadow-unknown-error',
    taskId: 'task-unknown-error',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --panic',
    rawStdout: [
      'ok 1 - passes',
      'panic: runtime error: invalid memory address',
      'SIGSEGV: segmentation violation',
      'traceback: goroutine 1 [running]:',
      'main.main()',
    ].join('\n'),
    rawStderr: '',
    exitCode: 2,
    terminalState: 'killed',
  },
  {
    runId: 'shadow-warning-diag',
    taskId: 'task-warning-diag',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --warn',
    rawStdout: [
      'ok 1 - passes',
      'warning: low memory condition detected',
      'warning: low memory condition detected',
      'warning: low memory condition detected',
      'warning: unique diagnostic',
      'ok 2 - passes',
      '# tests 2',
      '# pass 2',
      '# fail 0',
    ].join('\n'),
    rawStderr: 'warning: connection pool near limit',
    exitCode: 0,
    terminalState: 'succeeded',
  },
  {
    runId: 'shadow-dense-output',
    taskId: 'task-dense-output',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --dense',
    rawStdout: Array.from({ length: 100 }, (_, i) =>
      `line ${i}: ${i % 5 === 0 ? 'Error: mid-stream signal at line ' + i : 'ok ' + i}`
    ).join('\n'),
    rawStderr: '',
    exitCode: 1,
    terminalState: 'failed',
  },
  {
    runId: 'shadow-collision',
    taskId: 'task-collision',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --collision',
    rawStdout: [
      'warning: foo',
      'warning: foo',
      'warning: foo [nous x2]',
      'ok 1 - passes',
    ].join('\n'),
    rawStderr: '',
    exitCode: 0,
    terminalState: 'succeeded',
  },
  {
    runId: 'shadow-secret-bearing',
    taskId: 'task-secret-bearing',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --secret',
    rawStdout: 'FAIL token check\nok 1 - passes',
    rawStderr: 'TOKEN=abcdefghijklmnop\nAPI_SECRET=1234567890abcdef',
    exitCode: 1,
    terminalState: 'failed',
  },
  {
    runId: 'shadow-exit-mismatch',
    taskId: 'task-exit-mismatch',
    attemptId: 'att-1',
    commandClass: 'test_runner_output',
    command: 'node test.js --mismatch',
    rawStdout: 'FAIL assertion failed\nprocess exited with code 2',
    rawStderr: '',
    exitCode: 2,
    terminalState: 'failed',
  },
];
