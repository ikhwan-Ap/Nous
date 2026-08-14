import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from '../security/redaction.js';
import {
  LIFECYCLE_CONTRACT_VERSION,
  validateOmniExperimentRecord,
  type OmniExperimentRecord,
} from '../lifecycle/contracts.js';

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

export type OmniExperimentInput = {
  runId: string;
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
  | { ok: true; record: OmniExperimentRecord; distilledOutput: string }
  | { ok: false; error: string; rawDigest?: string; exitCode?: number; terminalState?: TerminalState };

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function classifyOmniTerminalState(status: number | null, signal: string | null, timedOut: boolean): TerminalState {
  if (timedOut) return 'timeout';
  if (signal) return 'killed';
  return status === 0 ? 'succeeded' : 'failed';
}

const SIGNALS = [
  /\b(?:FAIL|FAILED|failure|assert(?:ion)?)\b/gi,
  /\b(?:warn(?:ing)?)\b/gi,
  /\b(?:error|fatal|exception|traceback|segmentation fault|segfault|SIGSEGV|SIGABRT|panic)\b/gi,
  /\b(?:killed|oom|out of memory|timeout)\b/gi,
];

export function compareOmniSignals(raw: string, distilled: string): boolean {
  return SIGNALS.every((pattern) =>
    (raw.match(pattern)?.length ?? 0) <= (distilled.match(pattern)?.length ?? 0));
}

export function runOmniExperiment(input: OmniExperimentInput): OmniExperimentResult {
  if (input.commandClass !== 'test_runner_output') return { ok: false, error: 'unsupported_command_class' };
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(input.runId)) return { ok: false, error: 'invalid_run_id' };

  const raw = `${input.rawStdout}\n${input.rawStderr}`;
  const redacted = redactSecrets(raw).redacted;
  const rawDigest = digest(redacted);
  const experimentDir = join(input.tempRoot, `omni-${input.runId}`);
  const omniHome = join(experimentDir, 'home');
  mkdirSync(omniHome, { recursive: true });

  try {
    const started = input.now?.() ?? Date.now();
    const result = input.runner(input.omniBinary ?? 'omni', ['distill', '--input', '-'], {
      cwd: input.cwd,
      env: {
        ...(input.env ?? process.env),
        OMNI_HOME: omniHome,
        OMNI_DB_PATH: join(omniHome, 'omni.db'),
      },
      timeout: input.timeoutMs ?? 30_000,
      shell: false,
      input: redacted,
    });
    if (result.status !== 0 || result.timedOut || result.signal) {
      return { ok: false, error: result.timedOut ? 'omni_timeout' : 'omni_failed', rawDigest, exitCode: input.exitCode, terminalState: input.terminalState };
    }
    const distilledOutput = redactSecrets(String(result.stdout ?? '')).redacted;
    const bytesBefore = Buffer.byteLength(redacted, 'utf8');
    const bytesAfter = Buffer.byteLength(distilledOutput, 'utf8');
    const record: OmniExperimentRecord = {
      schemaVersion: LIFECYCLE_CONTRACT_VERSION,
      runId: input.runId,
      commandClass: input.commandClass,
      commandDigest: digest(input.command),
      rawDigest,
      exitCode: input.exitCode,
      terminalState: input.terminalState,
      bytesBefore,
      bytesAfter,
      tokensBeforeEstimate: Math.ceil(bytesBefore / 4),
      tokensAfterEstimate: Math.ceil(bytesAfter / 4),
      latencyMs: Math.max(0, (input.now?.() ?? Date.now()) - started),
      signalPreserved: compareOmniSignals(redacted, distilledOutput),
      storage: 'ephemeral_sqlite',
      durablePersistence: 'validated_postgres_metadata',
      rawRetention: 'delete_after_gate',
      rewindPointer: null,
    };
    const validation = validateOmniExperimentRecord(record);
    if (!validation.ok) return { ok: false, error: validation.errors.map((item) => item.code).join(','), rawDigest, exitCode: input.exitCode, terminalState: input.terminalState };
    return { ok: true, record, distilledOutput };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      rawDigest,
      exitCode: input.exitCode,
      terminalState: input.terminalState,
    };
  } finally {
    rmSync(experimentDir, { recursive: true, force: true });
  }
}
