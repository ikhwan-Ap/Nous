#!/usr/bin/env tsx
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateOmniExperimentGate,
  runOmniExperiment,
  spawnOmni,
  verifyRawRecoveryAtGate,
  type OmniExperimentOutcome,
  type OmniRunner,
} from '../lib/integrations/omni.js';
import type { OmniExperimentRecord } from '../lib/lifecycle/contracts.js';

export const OMNI_V074_EXE_SHA256 =
  '9ffc2985e761479db893dd451d0deb681cd182b01414d2fb3b854938a2f03537';

export function verifyPinnedOmniBinary(
  binary: string,
): { ok: true } | { ok: false; error: string } {
  if (!existsSync(binary)) {
    return { ok: false, error: 'pinned_omni_binary_missing' };
  }
  const actual = createHash('sha256')
    .update(readFileSync(binary))
    .digest('hex');
  return actual === OMNI_V074_EXE_SHA256
    ? { ok: true }
    : { ok: false, error: 'pinned_omni_digest_mismatch' };
}

export type OmniSampleSpec = {
  runId: string;
  testFile: string;
};

export const OMNI_REAL_SAMPLE_SPECS: OmniSampleSpec[] = [
  'architecture/src/lib/tools/__tests__/action-gate.test.ts',
  'architecture/src/lib/tools/__tests__/ownership.test.ts',
  'architecture/src/lib/search/__tests__/reconcile.test.ts',
  'architecture/src/lib/search/__tests__/critic.test.ts',
  'architecture/src/lib/tools/__tests__/gate.test.ts',
  'architecture/src/lib/conversation/__tests__/workspace-state.test.ts',
  'architecture/src/lib/persistence/__tests__/job-progress.test.ts',
  'architecture/src/lib/tools/__tests__/mission-classifier.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-contracts.test.ts',
  'architecture/src/lib/security/__tests__/redaction.test.ts',
  'architecture/src/lib/core/__tests__/domain.test.ts',
  'architecture/src/lib/analysis/__tests__/risk-heuristic.test.ts',
  'architecture/src/lib/core/__tests__/runtime-config.test.ts',
  'architecture/src/lib/core/__tests__/runtime-state.test.ts',
  'architecture/src/lib/tools/__tests__/signal-policy.test.ts',
  'architecture/src/lib/context/__tests__/tokenizer.test.ts',
  'architecture/src/lib/integrations/__tests__/worker-contract.test.ts',
].map((testFile, index) => ({
  runId: `real-${String(index + 1).padStart(2, '0')}`,
  testFile,
}));

export type RawTestResult = {
  status: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  terminalState: 'succeeded' | 'failed' | 'killed' | 'timeout' | 'oom';
};

export type RawTestRunner = (
  spec: OmniSampleSpec,
  input: { nousRoot: string; timeoutMs: number },
) => RawTestResult;

export type OmniSampleRunReport =
  | {
      ok: true;
      runId: string;
      testFile: string;
      rawExitCode: number;
      rawTerminalState: RawTestResult['terminalState'];
      rawDurationMs: number;
      record: OmniExperimentRecord;
      distilledOutput: string | null;
      distilledOutputRetained: boolean;
      rewindResolved: boolean | null;
    }
  | {
      ok: false;
      runId: string;
      testFile: string;
      rawExitCode: number;
      rawTerminalState: RawTestResult['terminalState'];
      rawDurationMs: number;
      error: string;
      rawDigest: string | null;
      rawRecoveryVerifiedAtGate: boolean;
      rawRecoveryAvailableAfterGate: false;
    };

export type OmniSampleReport = {
  contract: 'omni_real_sample/v1';
  generatedAt: string;
  sampleSize: number;
  publicMcpToolsAdded: 0;
  durablePersistencePolicy: 'validated_postgres_metadata';
  durablePersistenceObserved: false;
  runs: OmniSampleRunReport[];
  gate: ReturnType<typeof evaluateOmniExperimentGate>;
  notes: string[];
};

const TEST_FILE_RE =
  /^architecture\/src\/lib\/[a-z0-9-]+\/__tests__\/[a-z0-9-]+\.test\.ts$/;
const RUN_ID_RE = /^real-\d{2}$/;
const ALLOWED_TEST_FILES = new Set(
  OMNI_REAL_SAMPLE_SPECS.map((spec) => spec.testFile),
);

export function validateOmniSampleSpecs(
  specs: OmniSampleSpec[],
): { ok: true } | { ok: false; error: string } {
  if (specs.length === 0 || specs.length > 100) {
    return { ok: false, error: 'invalid_sample_size' };
  }
  const runIds = new Set<string>();
  const testFiles = new Set<string>();
  for (const spec of specs) {
    if (!RUN_ID_RE.test(spec.runId)) {
      return { ok: false, error: `invalid_run_id:${spec.runId}` };
    }
    if (!TEST_FILE_RE.test(spec.testFile)) {
      return { ok: false, error: `test_file_not_allowed:${spec.testFile}` };
    }
    if (!ALLOWED_TEST_FILES.has(spec.testFile)) {
      return {
        ok: false,
        error: `test_file_not_allowlisted:${spec.testFile}`,
      };
    }
    if (runIds.has(spec.runId)) {
      return { ok: false, error: `duplicate_run_id:${spec.runId}` };
    }
    if (testFiles.has(spec.testFile)) {
      return { ok: false, error: `duplicate_test_file:${spec.testFile}` };
    }
    runIds.add(spec.runId);
    testFiles.add(spec.testFile);
  }
  return { ok: true };
}

export const spawnRawTest: RawTestRunner = (spec, input) => {
  const testPath = resolve(input.nousRoot, spec.testFile);
  if (!existsSync(testPath)) {
    return {
      status: 2,
      stdout: '',
      stderr: 'allowlisted test file is missing',
      durationMs: 0,
      terminalState: 'failed',
    };
  }
  const tsxCli = resolve(input.nousRoot, 'node_modules/tsx/dist/cli.mjs');
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [tsxCli, '--test', spec.testFile],
    {
      cwd: input.nousRoot,
      env: process.env,
      shell: false,
      encoding: 'utf8',
      timeout: input.timeoutMs,
      windowsHide: true,
      maxBuffer: 16_000_000,
    },
  );
  const durationMs = Math.max(0, Date.now() - started);
  const error = result.error as NodeJS.ErrnoException | undefined;
  const timedOut = error?.code === 'ETIMEDOUT';
  const status = typeof result.status === 'number'
    ? result.status
    : timedOut
      ? 124
      : 127;
  const terminalState: RawTestResult['terminalState'] = timedOut
    ? 'timeout'
    : result.signal
      ? 'killed'
      : status === 137
        ? 'oom'
        : status === 0
          ? 'succeeded'
          : 'failed';
  return {
    status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? error?.message ?? ''),
    durationMs,
    terminalState,
  };
};

export function runOmniSampleWithCleanup<T>(
  tempRoot: string,
  run: () => T,
): T {
  mkdirSync(tempRoot, { recursive: false });
  try {
    return run();
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function runOmniSample(input: {
  specs: OmniSampleSpec[];
  nousRoot: string;
  omniBinary: string;
  tempRoot: string;
  rawRunner?: RawTestRunner;
  omniRunner?: OmniRunner;
  timeoutMs?: number;
  now?: () => Date;
}): OmniSampleReport {
  const validation = validateOmniSampleSpecs(input.specs);
  if (!validation.ok) throw new Error(validation.error);
  mkdirSync(input.tempRoot, { recursive: true });
  const rawRunner = input.rawRunner ?? spawnRawTest;
  const omniRunner = input.omniRunner ?? spawnOmni;
  const timeoutMs = input.timeoutMs ?? 120_000;
  const runs: OmniSampleRunReport[] = [];
  const outcomes: OmniExperimentOutcome[] = [];

  for (const spec of input.specs) {
    const raw = rawRunner(spec, {
      nousRoot: input.nousRoot,
      timeoutMs,
    });
    const command = `node tsx --test ${spec.testFile}`;
    const result = runOmniExperiment({
      runId: spec.runId,
      taskId: `real-sample-${spec.runId}`,
      attemptId: '1',
      commandClass: 'test_runner_output',
      command,
      rawStdout: raw.stdout,
      rawStderr: raw.stderr,
      exitCode: raw.status,
      terminalState: raw.terminalState,
      rawDurationMs: raw.durationMs,
      cwd: input.nousRoot,
      tempRoot: input.tempRoot,
      runner: omniRunner,
      omniBinary: input.omniBinary,
      timeoutMs: Math.min(timeoutMs, 30_000),
    });

    if (result.ok) {
      const distilledOutputRetained =
        result.record.bytesAfter < result.record.bytesBefore;
      runs.push({
        ok: true,
        runId: spec.runId,
        testFile: spec.testFile,
        rawExitCode: raw.status,
        rawTerminalState: raw.terminalState,
        rawDurationMs: raw.durationMs,
        record: result.record,
        distilledOutput: distilledOutputRetained
          ? result.distilledOutput
          : null,
        distilledOutputRetained,
        rewindResolved: result.rewindResolved,
      });
      outcomes.push({
        ok: true,
        record: result.record,
        rawExitCode: raw.status,
        rawTerminalState: raw.terminalState,
        rawDurationMs: raw.durationMs,
        rewindResolved: result.rewindResolved,
      });
    } else {
      const rawRecoveryVerifiedAtGate =
        result.rawRecoveryAvailable === true
        && verifyRawRecoveryAtGate(
          raw.stdout,
          raw.stderr,
          result.rawDigest,
        );
      runs.push({
        ok: false,
        runId: spec.runId,
        testFile: spec.testFile,
        rawExitCode: raw.status,
        rawTerminalState: raw.terminalState,
        rawDurationMs: raw.durationMs,
        error: result.error,
        rawDigest: result.rawDigest ?? null,
        rawRecoveryVerifiedAtGate,
        rawRecoveryAvailableAfterGate: false,
      });
      outcomes.push({
        ok: false,
        error: result.error,
        rawRecoveryAvailable: rawRecoveryVerifiedAtGate,
      });
    }
  }

  return {
    contract: 'omni_real_sample/v1',
    generatedAt: (input.now?.() ?? new Date()).toISOString(),
    sampleSize: input.specs.length,
    publicMcpToolsAdded: 0,
    durablePersistencePolicy: 'validated_postgres_metadata',
    durablePersistenceObserved: false,
    runs,
    gate: evaluateOmniExperimentGate(outcomes, {
      publicMcpToolsAdded: 0,
    }),
    notes: [
      'Raw stdout/stderr existed only in-process and are absent from this report.',
      'Exit code and terminal state come from the raw test runner, not Omni.',
      'Omni rewind handles are verified only when emitted; no handle is reported as not applicable.',
      'durablePersistence is a frozen policy label; this local report did not contact PostgreSQL.',
    ],
  };
}

async function main(): Promise<void> {
  const nousRoot = resolve(process.cwd());
  const evidenceRoot = join(
    nousRoot,
    'projects/nous/runtime/evidence/lifecycle-mvp/omni',
  );
  const omniBinary = join(
    evidenceRoot,
    'bin/v0.7.4/extracted/omni.exe',
  );
  const binaryVerification = verifyPinnedOmniBinary(omniBinary);
  if (!binaryVerification.ok) {
    throw new Error(binaryVerification.error);
  }
  const tempRoot = join(evidenceRoot, 'runs/real-sample-v0.7.4');
  if (existsSync(tempRoot)) {
    throw new Error(`refusing existing sample directory: ${tempRoot}`);
  }
  const report = runOmniSampleWithCleanup(
    tempRoot,
    () => runOmniSample({
      specs: OMNI_REAL_SAMPLE_SPECS,
      nousRoot,
      omniBinary,
      tempRoot,
    }),
  );
  const reportPath = join(
    evidenceRoot,
    'reports/real-sample-v0.7.4.json',
  );
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(JSON.stringify({
    reportPath,
    sampleSize: report.sampleSize,
    gate: report.gate,
  }, null, 2));
  if (!report.gate.ok) process.exitCode = 1;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) {
  void main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
