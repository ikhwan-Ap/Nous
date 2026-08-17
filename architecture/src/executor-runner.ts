#!/usr/bin/env tsx
/**
 * Executor Runner — standalone child process for async executor dispatch.
 *
 * Spawned detached by executor-dispatch.ts. Runs runExecutorPool (blocking,
 * spawnSync) in a SEPARATE OS process so the MCP server event loop stays free.
 *
 * argv: [jobId, inputPath]
 * Input JSON shape = ExecutorDispatchInput + { resultPath }.
 * Writes result JSON to resultPath + persists to executor_jobs (best-effort).
 */
import { readFileSync, writeFileSync, existsSync, rmdirSync, unlinkSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const HERMES_ROOT = process.env.HERMES_ROOT || resolve(__dirname, '..', '..', '..');
process.env.HERMES_ROOT = HERMES_ROOT;
dotenv.config({ path: resolve(HERMES_ROOT, '.env'), quiet: true });

import { writeExecutorJobStatus } from './lib/persistence/executor-dispatch.js';
import { runExecutorPool, type WorkerPatch } from './lib/persistence/executor-pool.js';
import { DEFAULT_JOB_POLL_INTERVAL_MS, EXTERNAL_WORKER_PROGRESS, IN_PROCESS_PROGRESS } from './lib/persistence/job-progress.js';
import { digestLabel, projectDurableExecutorResult, taskDigestLabel } from './lib/persistence/durable-executor-result.js';
import {
  persistExecutorJobRunning,
  persistExecutorJobFinished,
  persistExecutorJobFailed,
} from './lib/persistence/executor-persistence.js';

type RunnerInput = {
  task?: string;
  patches: WorkerPatch[];
  allowedFiles: string[];
  pmApproved: boolean;
  approvalScope: string;
  safeExecutor: boolean;
  commands?: string[];
  repoRoot: string;
  hermesRoot?: string;
  runId?: string;
  projectSlug: string;
  externalWorkers?: boolean;
  workerCount?: number;
  workerTools?: string[];
  resultPath?: string;
  statusPath?: string;
  createdAt?: string;
};

async function main(): Promise<void> {
  const [jobId, inputPath] = process.argv.slice(2);
  if (!jobId || !inputPath) {
    console.error('Usage: executor-runner.ts <jobId> <inputPath>');
    process.exit(2);
  }
  if (!existsSync(inputPath)) {
    console.error(`[executor-runner] input file not found: ${inputPath}`);
    process.exit(2);
  }

  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as RunnerInput;
  const resultPath = input.resultPath || resolve(dirname(inputPath), `${jobId}.result.json`);
  const startedAt = new Date().toISOString();
  const createdAt = input.createdAt || startedAt;
  const startedMs = Date.now();

  const writeStatus = (payload: Record<string, unknown>): void => {
    if (!input.statusPath) return;
    try { writeExecutorJobStatus(input.statusPath, payload); } catch { /* */ }
  };

  // Mark running (best-effort)
  try { await persistExecutorJobRunning(jobId); } catch { /* */ }
  writeStatus({
    jobId,
    status: 'running',
    projectSlug: input.projectSlug,
    taskDigest: taskDigestLabel(input.task ?? ''),
    allowedFiles: input.allowedFiles,
    createdAt,
    updatedAt: startedAt,
    startedAt,
    resultPath,
    progress: {
      phase: input.externalWorkers ? 'external_worker' : 'preflight',
      progress: input.externalWorkers ? EXTERNAL_WORKER_PROGRESS : IN_PROCESS_PROGRESS,
      message: input.externalWorkers ? 'Executor worker running.' : 'Executor running.',
      pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS,
    },
  });

  let exitCode = 0;
  try {
    const result = await runExecutorPool({
      task: input.task,
      patches: input.patches,
      allowedFiles: input.allowedFiles,
      pmApproved: input.pmApproved,
      approvalScope: input.approvalScope,
      safeExecutor: input.safeExecutor,
      commands: input.commands,
      repoRoot: input.repoRoot,
      hermesRoot: input.hermesRoot || HERMES_ROOT,
      runId: input.runId,
      projectSlug: input.projectSlug,
      externalWorkers: input.externalWorkers,
      workerCount: input.workerCount,
      workerTools: input.workerTools as any,
    });

    const finishedAt = new Date().toISOString();
    const terminalStatus = result.status === 'error' || result.status === 'blocked' ? 'failed' : 'finished';
    const durableResult = projectDurableExecutorResult(result);
    const payload = {
      jobId,
      status: result.status,
      projectSlug: input.projectSlug,
      taskDigest: taskDigestLabel(input.task ?? ''),
      allowedFiles: input.allowedFiles,
      result: durableResult,
      workerJudgeVerdict: durableResult.workerJudge?.verdict ?? null,
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
    };
    writeFileSync(resultPath, JSON.stringify(payload, null, 2));
    writeStatus({
      jobId,
      status: terminalStatus,
      projectSlug: input.projectSlug,
      taskDigest: taskDigestLabel(input.task ?? ''),
      allowedFiles: input.allowedFiles,
      createdAt,
      updatedAt: finishedAt,
      startedAt,
      finishedAt,
      result: durableResult,
      resultPath,
      progress: {
        phase: terminalStatus === 'finished' ? 'completed' : 'failed',
        progress: 1,
        message: terminalStatus === 'finished' ? `Executor job completed with status: ${result.status}.` : `Executor job failed with status: ${result.status}.`,
        pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS,
        lastArtifact: result.artifacts?.[result.artifacts.length - 1],
        filesChanged: result.patchesApplied?.map((patch) => patch.path).filter(Boolean).slice(0, 50),
      },
    });
    try {
      if (terminalStatus === 'finished') await persistExecutorJobFinished(jobId, input.projectSlug, durableResult);
      else await persistExecutorJobFailed(jobId, result.reason || `Executor ended with status: ${result.status}`);
    } catch { /* */ }
    console.info(`[executor-runner] job ${jobId} finished status=${result.status}`);
  } catch (err) {
    exitCode = 1;
    const reason = err instanceof Error ? err.message : String(err);
    const errorPayload = {
      jobId,
      status: 'failed',
      projectSlug: input.projectSlug,
      errorCode: 'executor_failed',
      errorDigest: digestLabel(reason),
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    try { writeFileSync(resultPath, JSON.stringify(errorPayload, null, 2)); } catch { /* */ }
    writeStatus({
      jobId,
      status: 'failed',
      projectSlug: input.projectSlug,
      taskDigest: taskDigestLabel(input.task ?? ''),
      allowedFiles: input.allowedFiles,
      createdAt,
      updatedAt: errorPayload.finishedAt,
      startedAt,
      finishedAt: errorPayload.finishedAt,
      errorCode: errorPayload.errorCode,
      errorDigest: errorPayload.errorDigest,
      resultPath,
      progress: { phase: 'failed', progress: 1, message: 'Executor job failed.', pollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS },
    });
    try { await persistExecutorJobFailed(jobId, reason); } catch { /* */ }
    console.error(`[executor-runner] job ${jobId} failed errorCode=executor_failed`);
  } finally {
    try { unlinkSync(inputPath); } catch { /* best-effort cleanup */ }
    try { rmdirSync(dirname(inputPath)); } catch { /* best-effort cleanup */ }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('[executor-runner] fatal:', err);
  process.exit(1);
});
