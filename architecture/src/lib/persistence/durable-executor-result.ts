import { createHash } from 'node:crypto';
import { enforcePayloadCap, redactPayload } from '../events/redact.js';
import { isRequiredSignalLine } from '../integrations/omni-signal-sandwich.js';
import { findForbiddenPayloadKey } from '../lifecycle/contracts.js';

type RecordValue = Record<string, unknown>;

type DurableCommandResult = {
  commandDigest: string;
  exitCode: number;
  allowed: boolean;
  durationMs: number | null;
  stdoutBytes: number;
  stderrBytes: number;
  signalCount: number;
  signalDigest: string;
  errorCode: string | null;
};

type DurablePatchResult = {
  path: string;
  applied: boolean;
  originalChars?: number;
  newChars?: number;
  backupDigest?: string;
  errorCode?: string;
};

export type DurableExecutorResult = {
  schemaVersion: '1';
  status: string;
  patchesApplied: DurablePatchResult[];
  commandsRun: DurableCommandResult[];
  judge: { verdict: string; clean: boolean; conflictCount: number };
  workerJudge?: { verdict: string; clean: boolean; conflictCount: number };
  gate: { verdict: string };
  errorCode: string | null;
  artifacts: string[];
  workersCount: number;
  omitted: { patches: number; commands: number; artifacts: number };
};

export type DurableExternalWorkerEvidence = {
  schemaVersion: '1';
  batchId: string;
  role: string;
  tool: string;
  model: string;
  commandDigest: string;
  argsDigest: string;
  exitCode: number | null;
  durationMs: number;
  stdoutBytes: number;
  stderrBytes: number;
  outputDigest: string;
  signalCount: number;
  signalDigest: string;
  parseStatus: 'ok' | 'error';
  verdict?: string;
  confidence?: number;
  errorCode: string | null;
};

export type DurableComposerResult = {
  schemaVersion: '1';
  mode: string;
  projectSlug: string;
  filesMatched: number;
  roleCount: number;
  findingCount: number;
  pipelineNoteCount: number;
  taskCount: number;
  finalVerdict: string;
  finalScore: number | null;
  severityCounts: Record<string, number>;
  artifactPath: string | null;
  contextLock: {
    frozen: boolean;
    digest: string | null;
    snapshotPath: string | null;
  } | null;
  execution: {
    timeoutMs: number;
    globalTimeoutMs: number;
    staggerMs: number;
    maxRetries: number;
    enableFallback: boolean;
  } | null;
  liveEvidenceAppended: boolean;
  contextTruncated: boolean;
  degraded: boolean;
  errorCode: string | null;
};

export type DurableAdvisorStage = {
  schemaVersion: '1';
  status: string;
  role: string;
  model: string;
  durationMs: number;
  answerDigest: string | null;
  parseStatus: 'ok' | 'error' | 'not_requested';
  parseDigest: string | null;
  errorCode: string | null;
  errorDigest: string | null;
  artifactPath: string | null;
  attempts: Array<{ model: string; status: string; durationMs: number; errorCode: string | null }>;
  commands: DurableCommandResult[];
  patches: DurablePatchResult[];
  attemptCount: number;
  commandCount: number;
  patchCount: number;
};

const MAX_ITEMS = 50;
const MAX_PATH_CHARS = 500;
const DIGEST_RE = /^[a-f0-9]{64}$/;

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function text(value: unknown): string {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return typeof value === 'string' ? value : '';
}

function int(value: unknown, fallback = 0): number {
  return Number.isFinite(value) ? Math.trunc(Number(value)) : fallback;
}

function object(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue
    : {};
}

function digestSignals(stdout: string, stderr: string): { count: number; digest: string } {
  const signals = `${stdout}\n${stderr}`.split(/\r?\n/).filter(isRequiredSignalLine);
  return { count: signals.length, digest: sha256(signals.join('\n')) };
}

function projectCommand(value: unknown): DurableCommandResult {
  const command = object(value);
  const stdout = text(command.stdout);
  const stderr = text(command.stderr || command.stderrTail);
  const signals = digestSignals(stdout, stderr);
  const allowed = command.allowed === true;
  const exitCode = int(command.exitCode, -1);
  return {
    commandDigest: sha256(text(command.command)),
    exitCode,
    allowed,
    durationMs: Number.isFinite(command.durationMs) ? Math.max(0, int(command.durationMs)) : null,
    stdoutBytes: Buffer.byteLength(stdout, 'utf8'),
    stderrBytes: Buffer.byteLength(stderr, 'utf8'),
    signalCount: signals.count,
    signalDigest: signals.digest,
    errorCode: allowed ? (exitCode === 0 ? null : 'command_failed') : 'command_not_allowed',
  };
}

function projectPatch(value: unknown): DurablePatchResult {
  const patch = object(value);
  const result: DurablePatchResult = {
    path: text(patch.path).slice(0, MAX_PATH_CHARS),
    applied: patch.applied === true,
  };
  if (Number.isFinite(patch.originalChars)) result.originalChars = Math.max(0, int(patch.originalChars));
  if (Number.isFinite(patch.newChars)) result.newChars = Math.max(0, int(patch.newChars));
  if (typeof patch.backupDigest === 'string' && DIGEST_RE.test(patch.backupDigest)) {
    result.backupDigest = patch.backupDigest;
  }
  if (!result.applied) result.errorCode = 'patch_not_applied';
  return result;
}

function projectJudge(value: unknown): { verdict: string; clean: boolean; conflictCount: number } {
  const judge = object(value);
  return {
    verdict: text(judge.verdict).slice(0, 40) || 'unknown',
    clean: judge.clean === true,
    conflictCount: Array.isArray(judge.conflicts) ? judge.conflicts.length : 0,
  };
}

function finalize<T extends RecordValue>(value: T): T {
  const redacted = redactPayload(value);
  if (findForbiddenPayloadKey(redacted)) throw new Error('durable_result_forbidden_key');
  const capped = enforcePayloadCap(redacted);
  if (!capped.ok) throw new Error('durable_result_too_large');
  return capped.payload;
}

export function projectDurableExecutorResult(value: unknown): DurableExecutorResult {
  const result = object(value);
  const patches = Array.isArray(result.patchesApplied) ? result.patchesApplied : [];
  const commands = Array.isArray(result.commandsRun) ? result.commandsRun : [];
  const artifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
  const workers = Array.isArray(result.workers) ? result.workers : [];
  const projected: DurableExecutorResult = {
    schemaVersion: '1',
    status: text(result.status).slice(0, 40) || 'unknown',
    patchesApplied: patches.slice(0, MAX_ITEMS).map(projectPatch),
    commandsRun: commands.slice(0, MAX_ITEMS).map(projectCommand),
    judge: projectJudge(result.judge),
    ...(result.workerJudge ? { workerJudge: projectJudge(result.workerJudge) } : {}),
    gate: { verdict: text(object(result.gate).verdict).slice(0, 40) || 'unknown' },
    errorCode: result.status === 'error' || result.status === 'blocked' ? 'executor_not_completed' : null,
    artifacts: artifacts
      .filter((item): item is string => typeof item === 'string')
      .slice(0, MAX_ITEMS)
      .map((item) => item.slice(0, MAX_PATH_CHARS)),
    workersCount: workers.length,
    omitted: {
      patches: Math.max(0, patches.length - MAX_ITEMS),
      commands: Math.max(0, commands.length - MAX_ITEMS),
      artifacts: Math.max(0, artifacts.length - MAX_ITEMS),
    },
  };
  try {
    return finalize(projected);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'durable_result_too_large') throw error;
    return finalize({
      ...projected,
      patchesApplied: [],
      commandsRun: [],
      artifacts: [],
      omitted: { patches: patches.length, commands: commands.length, artifacts: artifacts.length },
    });
  }
}

export function projectDurableComposerResult(value: unknown): DurableComposerResult {
  const result = object(value);
  const finalJudge = object(result.finalJudge ?? object(result.aggregated).judge);
  const roles = Array.isArray(result.roles) ? result.roles : [];
  const findings = Array.isArray(result.findings) ? result.findings : [];
  const notes = Array.isArray(result.pipelineNotes) ? result.pipelineNotes : [];
  const tasks = Array.isArray(result.tasks) ? result.tasks : [];
  const contextLock = object(result.contextLock);
  const execution = object(result.execution);
  const severityCounts = Object.fromEntries(
    Object.entries(object(result.severityCounts))
      .slice(0, 20)
      .map(([key, count]) => [key.slice(0, 40), Math.max(0, int(count))]),
  );
  return finalize({
    schemaVersion: '1',
    mode: text(result.mode).slice(0, 80) || 'unknown',
    projectSlug: text(result.projectSlug).slice(0, 160),
    filesMatched: Math.max(0, int(result.filesMatched)),
    roleCount: roles.length,
    findingCount: findings.length,
    pipelineNoteCount: notes.length,
    taskCount: tasks.length,
    finalVerdict: text(finalJudge.verdict).slice(0, 40) || 'unknown',
    finalScore: Number.isFinite(finalJudge.score) ? Number(finalJudge.score) : null,
    severityCounts,
    artifactPath: text(result.artifactPath).slice(0, MAX_PATH_CHARS) || null,
    contextLock: result.contextLock ? {
      frozen: contextLock.frozen === true,
      digest: text(contextLock.digest).slice(0, 80) || null,
      snapshotPath: text(contextLock.snapshotPath).slice(0, MAX_PATH_CHARS) || null,
    } : null,
    execution: result.execution ? {
      timeoutMs: Math.max(0, int(execution.timeoutMs)),
      globalTimeoutMs: Math.max(0, int(execution.globalTimeoutMs)),
      staggerMs: Math.max(0, int(execution.staggerMs)),
      maxRetries: Math.max(0, int(execution.maxRetries)),
      enableFallback: execution.enableFallback === true,
    } : null,
    liveEvidenceAppended: result.liveEvidenceAppended === true,
    contextTruncated: result.contextTruncated === true,
    degraded: result.degraded === true,
    errorCode: result.error ? 'composer_failed' : null,
  });
}

export function projectDurableAdvisorStage(value: unknown): DurableAdvisorStage {
  const stage = object(value);
  const answer = text(stage.answer);
  const parseError = text(stage.parseError);
  const reason = text(stage.reason);
  const attempts = Array.isArray(stage.attempts) ? stage.attempts : [];
  const commands = Array.isArray(stage.executorResults) ? stage.executorResults : [];
  const patches = Array.isArray(stage.patchResults) ? stage.patchResults : [];
  return finalize({
    schemaVersion: '1',
    status: text(stage.status).slice(0, 40) || 'unknown',
    role: text(stage.role).slice(0, 80),
    model: text(stage.model).slice(0, 160),
    durationMs: Math.max(0, int(stage.durationMs)),
    answerDigest: answer ? sha256(answer) : null,
    parseStatus: parseError ? 'error' : answer ? 'ok' : 'not_requested',
    parseDigest: parseError ? sha256(parseError) : null,
    errorCode: reason ? 'advisor_stage_failed' : null,
    errorDigest: reason ? sha256(reason) : null,
    artifactPath: text(stage.artifactPath).slice(0, MAX_PATH_CHARS) || null,
    attempts: attempts.slice(0, MAX_ITEMS).map((value) => {
      const attempt = object(value);
      return {
        model: text(attempt.model).slice(0, 160),
        status: text(attempt.status).slice(0, 40) || 'unknown',
        durationMs: Math.max(0, int(attempt.durationMs)),
        errorCode: attempt.reason || attempt.parseError ? 'advisor_stage_attempt_failed' : null,
      };
    }),
    commands: commands.slice(0, MAX_ITEMS).map(projectCommand),
    patches: patches.slice(0, MAX_ITEMS).map(projectPatch),
    attemptCount: attempts.length,
    commandCount: commands.length,
    patchCount: patches.length,
  });
}

export function projectDurableExternalWorkerEvidence(value: unknown): DurableExternalWorkerEvidence {
  const evidence = object(value);
  const batch = object(evidence.batch);
  const parsed = object(evidence.parsed);
  const contract = object(parsed.contract);
  const stdout = text(evidence.stdout ?? evidence.stdoutTail);
  const stderr = text(evidence.stderr ?? evidence.stderrTail);
  const signals = digestSignals(stdout, stderr);
  return finalize({
    schemaVersion: '1',
    batchId: text(batch.id).slice(0, 160),
    role: text(batch.role).slice(0, 80),
    tool: text(batch.tool).slice(0, 80),
    model: text(batch.model).slice(0, 160),
    commandDigest: sha256(text(evidence.command)),
    argsDigest: sha256(JSON.stringify(Array.isArray(evidence.args) ? evidence.args : [])),
    exitCode: evidence.exitCode === null ? null : int(evidence.exitCode, -1),
    durationMs: Math.max(0, int(evidence.durationMs)),
    stdoutBytes: Buffer.byteLength(stdout, 'utf8'),
    stderrBytes: Buffer.byteLength(stderr, 'utf8'),
    outputDigest: sha256(`${stdout.length}:${stdout}${stderr.length}:${stderr}`),
    signalCount: signals.count,
    signalDigest: signals.digest,
    parseStatus: parsed.ok === true ? 'ok' : 'error',
    ...(parsed.ok === true ? {
      verdict: text(contract.verdict).slice(0, 40),
      confidence: Number.isFinite(contract.confidence) ? Number(contract.confidence) : 0,
    } : {}),
    errorCode: evidence.exitCode === 0 ? null : 'external_worker_failed',
  });
}

export function digestLabel(value: string): string {
  return `sha256:${sha256(value)}`;
}

export function taskDigestLabel(task: string): string {
  return digestLabel(task);
}
