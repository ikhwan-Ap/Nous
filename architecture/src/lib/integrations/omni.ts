import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { redactSecrets } from '../security/redaction.js';
import {
  OMNI_EXPERIMENT_CONTRACT_VERSION,
  validateOmniExperimentRecord,
  type OmniExperimentRecord,
} from '../lifecycle/contracts.js';
import {
  composeSandwich,
  verifyNoRequiredSignalLoss,
  type ComposeSignalProof,
} from './omni-signal-sandwich.js';

type TerminalState = OmniExperimentRecord['terminalState'];

type OmniRunnerResult = {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  signal?: string | null;
  timedOut?: boolean;
};

export type OmniRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; shell: false; input: string },
) => OmniRunnerResult;

export const spawnOmni: OmniRunner = (command, args, options) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    timeout: options.timeout,
    shell: false,
    input: options.input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16_000_000,
  });
  if (result.error) {
    const error = result.error as NodeJS.ErrnoException;
    return {
      status: error.code === 'ETIMEDOUT' ? null : 127,
      stderr: redactSecrets(error.message).redacted,
      signal: result.signal,
      timedOut: error.code === 'ETIMEDOUT',
    };
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    signal: result.signal,
  };
};

const OMNI_PROCESS_ENV_ALLOWLIST = new Set([
  'lang',
  'lc_all',
  'path',
  'pathext',
  'systemroot',
  'temp',
  'tmp',
  'tmpdir',
  'windir',
]);

function allowlistedOmniProcessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        value !== undefined
        && OMNI_PROCESS_ENV_ALLOWLIST.has(key.toLowerCase()),
    ),
  );
}

export type OmniExperimentInput = {
  runId: string;
  taskId: string;
  attemptId: string;
  commandClass: 'test_runner_output';
  command: string;
  rawStdout: string;
  rawStderr: string;
  exitCode: number;
  terminalState: TerminalState;
  rawDurationMs: number;
  cwd: string;
  tempRoot: string;
  runner: OmniRunner;
  omniBinary?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
};

export type OmniExperimentResult =
  | {
      ok: true;
      record: OmniExperimentRecord;
      distilledOutput: string;
      rewindResolved: boolean | null;
    }
  | {
      ok: false;
      error: string;
      rawDigest?: string;
      exitCode?: number;
      terminalState?: TerminalState;
      rawRecoveryAvailable?: true;
    };

export type OmniExperimentOutcome =
  | {
      ok: true;
      record: OmniExperimentRecord;
      rawExitCode: number;
      rawTerminalState: TerminalState;
      rawDurationMs: number;
      rewindResolved: boolean | null;
    }
  | { ok: false; error: string; rawRecoveryAvailable?: boolean };

export type OmniExperimentGateResult = {
  ok: boolean;
  sampleSize: number;
  meanTokenReduction: number;
  failureRate: number;
  failures: string[];
};

export function evaluateOmniExperimentGate(
  outcomes: OmniExperimentOutcome[],
  options: { publicMcpToolsAdded: number },
): OmniExperimentGateResult {
  const successful = outcomes.filter(
    (outcome): outcome is Extract<OmniExperimentOutcome, { ok: true }> => outcome.ok,
  );
  const meanTokenReduction = successful.length === 0
    ? 0
    : successful.reduce((total, outcome) => {
        const before = outcome.record.tokensBeforeEstimate;
        return total + (before > 0 ? 1 - outcome.record.tokensAfterEstimate / before : 0);
      }, 0) / successful.length;
  const failureRate = outcomes.length === 0 ? 1 : (outcomes.length - successful.length) / outcomes.length;
  const failures: string[] = [];

  if (outcomes.length < 20) failures.push('sample_size');
  if (!(meanTokenReduction > 0.2)) failures.push('token_reduction');
  if (successful.some((outcome) => !outcome.record.signalPreserved)) failures.push('signal_loss');
  if (successful.some((outcome) => outcome.record.exitCode !== outcome.rawExitCode)) failures.push('exit_mismatch');
  if (successful.some((outcome) => outcome.record.terminalState !== outcome.rawTerminalState)) failures.push('terminal_mismatch');
  if (successful.some((outcome) => outcome.record.rewindPointer !== null && !outcome.rewindResolved)) failures.push('rewind_unresolved');
  if (successful.some((outcome) =>
    !(outcome.record.latencyMs < 500 || outcome.record.latencyMs < outcome.rawDurationMs * 0.2))) {
    failures.push('latency');
  }
  if (!(failureRate < 0.05)) failures.push('failure_rate');
  if (outcomes.some((outcome) => !outcome.ok && outcome.rawRecoveryAvailable !== true)) {
    failures.push('raw_recovery_unavailable');
  }
  if (options.publicMcpToolsAdded !== 0) failures.push('public_mcp_added');

  return {
    ok: failures.length === 0,
    sampleSize: outcomes.length,
    meanTokenReduction: Number(meanTokenReduction.toFixed(6)),
    failureRate: Number(failureRate.toFixed(6)),
    failures,
  };
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function verifyRawRecoveryAtGate(
  rawStdout: string,
  rawStderr: string,
  expectedDigest: string | undefined,
): boolean {
  if (!expectedDigest) return false;
  const redacted = redactSecrets(`${rawStdout}\n${rawStderr}`).redacted;
  return digest(redacted) === expectedDigest;
}

export function classifyOmniTerminalState(status: number | null, signal: string | null, timedOut: boolean): TerminalState {
  if (timedOut) return 'timeout';
  if (signal) return 'killed';
  return status === 0 ? 'succeeded' : 'failed';
}

/**
 * Legacy vocabulary kept for diagnostics. NOT used for the pass/fail decision:
 * token counting cannot see line multiplicity semantics (a single
 * `warning: x [nous x3]` marker legitimately represents three occurrences).
 */
export const SIGNALS = [
  /\b(?:FAIL|FAILED|failure|assert(?:ion)?)\b/gi,
  /\b(?:warn(?:ing)?)\b/gi,
  /\b(?:error|fatal|exception|traceback|segmentation fault|segfault|SIGSEGV|SIGABRT|panic)\b/gi,
  /\b(?:killed|oom|out of memory|timeout)\b/gi,
];

/**
 * Raw output authority: group multiplicity is accepted ONLY from a trusted
 * compose proof that re-binds against this exact raw/distilled pair. Marker
 * text alone never grants multiplicity; caller maps are ignored.
 */
export function compareOmniSignals(
  raw: string,
  distilled: string,
  signalProof?: ComposeSignalProof,
): boolean {
  return verifyNoRequiredSignalLoss({ raw, distilled, signalProof }).ok;
}

export function verifyOmniSignal(
  raw: string,
  distilled: string,
  signalProof?: ComposeSignalProof,
): boolean {
  return verifyNoRequiredSignalLoss({ raw, distilled, signalProof }).ok;
}

const IDENTITY_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const ATTEMPT_DIGEST_LENGTH = 24;

export function validateOmniIdentity(input: {
  runId: string;
  taskId: string;
  attemptId: string;
}): { ok: true } | { ok: false; error: string } {
  for (const field of ['runId', 'taskId', 'attemptId'] as const) {
    const value = input[field];
    if (typeof value !== 'string' || !IDENTITY_RE.test(value)) {
      // Preserve the pre-hardening error code for runId; taskId/attemptId are new.
      return { ok: false, error: field === 'runId' ? 'invalid_run_id' : `invalid_${field}` };
    }
  }
  return { ok: true };
}

function assertValidIdentity(input: {
  runId: string;
  taskId: string;
  attemptId: string;
}): void {
  const validation = validateOmniIdentity(input);
  if (!validation.ok) throw new Error(validation.error);
}

export function deriveAttemptIdentity(input: {
  runId: string;
  taskId: string;
  attemptId: string;
}): string {
  assertValidIdentity(input);
  const canonical = `${input.runId}\0${input.taskId}\0${input.attemptId}`;
  return digest(canonical).slice(0, ATTEMPT_DIGEST_LENGTH);
}

export function deriveAttemptDir(input: {
  tempRoot: string;
  runId: string;
  taskId: string;
  attemptId: string;
}): string {
  assertValidIdentity(input);
  return join(input.tempRoot, `omni-${deriveAttemptIdentity(input)}`);
}

export function removeAttemptDir(input: {
  experimentDir: string;
  tempRoot: string;
  runId: string;
  taskId: string;
  attemptId: string;
}): void {
  const expected = deriveAttemptDir(input);
  const actualResolved = resolve(input.experimentDir);
  const expectedResolved = resolve(expected);
  if (actualResolved !== expectedResolved) {
    throw new Error('cleanup_refused_foreign_path');
  }
  rmSync(expectedResolved, { recursive: true, force: true });
}

/**
 * Trusted compose step used by real runOmniSample wiring: builds the
 * signal-preserving sandwich AND returns the immutable proof the verifier
 * requires. The proof is produced HERE, internally — never accepted from a
 * caller — and carried opaquely into verifyNoRequiredSignalLoss.
 */
export function composeOmniSignalSandwich(input: {
  raw: string;
  head: string;
  tail: string;
}): ComposeSignalProof {
  return composeSandwich(input).proof;
}

/**
 * rev9 production seam: deterministic signal extraction/composition over raw
 * BEFORE Omni is invoked. Omni is given the sandwich text (head + preserved
 * signals + tail) instead of the full raw output; the internally produced
 * proof is carried so the verifier can re-bind exactly.
 */
const DEFAULT_SANDWICH_HEAD_LINES = 40;
const DEFAULT_SANDWICH_TAIL_LINES = 40;

function buildSignalSandwich(redacted: string): {
  sandwich: string;
  proof: ComposeSignalProof;
  composed: boolean;
} {
  const rawLines = redacted.split('\n');
  if (rawLines.length <= DEFAULT_SANDWICH_HEAD_LINES + DEFAULT_SANDWICH_TAIL_LINES + 1) {
    return { sandwich: redacted, proof: composeSandwich({ head: '', tail: '', raw: redacted }).proof, composed: true };
  }
  const head = rawLines.slice(0, DEFAULT_SANDWICH_HEAD_LINES).join('\n');
  const tail = rawLines.slice(-DEFAULT_SANDWICH_TAIL_LINES).join('\n');
  const composed = composeSandwich({ head, tail, raw: redacted });
  return { sandwich: composed.text, proof: composed.proof, composed: true };
}

export function runOmniExperiment(input: OmniExperimentInput): OmniExperimentResult {
  if (input.commandClass !== 'test_runner_output') return { ok: false, error: 'unsupported_command_class' };
  const identity = validateOmniIdentity(input);
  if (!identity.ok) return { ok: false, error: identity.error };

  const raw = `${input.rawStdout}\n${input.rawStderr}`;
  const redacted = redactSecrets(raw).redacted;
  const rawDigest = digest(redacted);
  // rev9: deterministic signal extraction/composition over raw BEFORE Omni.
  const sandwich = buildSignalSandwich(redacted);
  const experimentDir = deriveAttemptDir(input);
  const omniHome = join(experimentDir, 'home');

  try {
    const omniConfigHome = join(experimentDir, 'config');
    const omniDataHome = join(experimentDir, 'data');
    const xdgConfigHome = join(experimentDir, 'xdg-config');
    const xdgDataHome = join(experimentDir, 'xdg-data');
    for (const directory of [
      omniHome,
      omniConfigHome,
      omniDataHome,
      xdgConfigHome,
      xdgDataHome,
    ]) {
      mkdirSync(directory, { recursive: true });
    }

    const binary = input.omniBinary ?? 'omni';
    const options = {
      cwd: experimentDir,
      env: {
        ...allowlistedOmniProcessEnv(input.env ?? process.env),
        OMNI_HOME: omniHome,
        OMNI_DB_PATH: join(omniHome, 'omni.db'),
        OMNI_CONFIG_HOME: omniConfigHome,
        OMNI_DATA_HOME: omniDataHome,
        XDG_CONFIG_HOME: xdgConfigHome,
        XDG_DATA_HOME: xdgDataHome,
        OMNI_CMD: redactSecrets(input.command).redacted,
      },
      timeout: input.timeoutMs ?? 30_000,
      shell: false as const,
      input: sandwich.sandwich,
    };
    const started = input.now?.() ?? Date.now();
    const result = input.runner(binary, [], options);
    const latencyMs = Math.max(
      0,
      (input.now?.() ?? Date.now()) - started,
    );
    if (result.status !== 0 || result.timedOut || result.signal) {
      return {
        ok: false,
        error: result.timedOut ? 'omni_timeout' : 'omni_failed',
        rawDigest,
        exitCode: input.exitCode,
        terminalState: input.terminalState,
        rawRecoveryAvailable: true,
      };
    }

    const omniDistilled = redactSecrets(String(result.stdout ?? '')).redacted;
    // rev9: Omni was fed the sandwich; if it dropped mid-stream signals the
    // proof re-bind fails and signalPreserved=false. If Omni passed the
    // sandwich through untouched, proof re-bind succeeds.
    const distilledOutput = omniDistilled;
    const handles = [...new Set(
      [...distilledOutput.matchAll(/\bomni retrieve ([0-9a-f]{16})\b/gi)]
        .map((match) => match[1].toLowerCase()),
    )];
    const rewindResolved = handles.length === 0
      ? null
      : handles.every((handle) => {
          const retrieved = input.runner(binary, ['retrieve', handle], {
            ...options,
            input: '',
          });
          return retrieved.status === 0
            && !retrieved.timedOut
            && !retrieved.signal;
        });

    const bytesBefore = Buffer.byteLength(redacted, 'utf8');
    const bytesAfter = Buffer.byteLength(distilledOutput, 'utf8');
    const record: OmniExperimentRecord = {
      schemaVersion: OMNI_EXPERIMENT_CONTRACT_VERSION,
      runId: input.runId,
      taskId: input.taskId,
      attemptId: input.attemptId,
      commandClass: input.commandClass,
      commandDigest: digest(input.command),
      rawDigest,
      exitCode: input.exitCode,
      terminalState: input.terminalState,
      bytesBefore,
      bytesAfter,
      tokensBeforeEstimate: Math.ceil(bytesBefore / 4),
      tokensAfterEstimate: Math.ceil(bytesAfter / 4),
      latencyMs,
      signalPreserved: compareOmniSignals(redacted, distilledOutput, sandwich.proof),
      storage: 'ephemeral_sqlite',
      durablePersistence: 'validated_postgres_metadata',
      rawRetention: 'delete_after_gate',
      rewindPointer: handles.length === 0 ? null : {
        uri: `omni-rewind://${input.runId}/${handles[0]}`,
        trust: 'ephemeral',
        freshness: 'missing',
        durable: false,
        maySupportCurrentState: false,
      },
    };
    const validation = validateOmniExperimentRecord(record);
    if (!validation.ok) {
      return {
        ok: false,
        error: validation.errors.map((item) => item.code).join(','),
        rawDigest,
        exitCode: input.exitCode,
        terminalState: input.terminalState,
        rawRecoveryAvailable: true,
      };
    }
    return { ok: true, record, distilledOutput, rewindResolved };
  } catch (error) {
    return {
      ok: false,
      error: redactSecrets(
        error instanceof Error ? error.message : String(error),
      ).redacted,
      rawDigest,
      exitCode: input.exitCode,
      terminalState: input.terminalState,
      rawRecoveryAvailable: true,
    };
  } finally {
    if (existsSync(experimentDir)) {
      removeAttemptDir({ experimentDir, ...input });
    }
  }
}
