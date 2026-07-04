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
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const HERMES_ROOT = process.env.HERMES_ROOT || resolve(__dirname, '..', '..', '..');
process.env.HERMES_ROOT = HERMES_ROOT;
dotenv.config({ path: resolve(HERMES_ROOT, '.env'), quiet: true });

import { runExecutorPool, type WorkerPatch } from './lib/persistence/executor-pool.js';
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
  const startedMs = Date.now();

  const writeStatus = (payload: Record<string, unknown>): void => {
    if (!input.statusPath) return;
    try { writeFileSync(input.statusPath, JSON.stringify(payload, null, 2), 'utf8'); } catch { /* */ }
  };

  // Mark running (best-effort)
  try { await persistExecutorJobRunning(jobId); } catch { /* */ }
  writeStatus({ jobId, status: 'running', projectSlug: input.projectSlug, task: (input.task ?? '').slice(0, 4000), allowedFiles: input.allowedFiles, createdAt: startedAt, updatedAt: startedAt, startedAt, resultPath });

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
    const payload = {
      jobId,
      status: result.status,
      projectSlug: input.projectSlug,
      task: (input.task ?? '').slice(0, 80),
      allowedFiles: input.allowedFiles,
      result,
      workerJudgeVerdict: result.workerJudge?.verdict ?? null,
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
    };
    writeFileSync(resultPath, JSON.stringify(payload, null, 2));
    writeStatus({ jobId, status: result.status === 'executed' ? 'finished' : 'failed', projectSlug: input.projectSlug, task: (input.task ?? '').slice(0, 4000), allowedFiles: input.allowedFiles, createdAt: startedAt, updatedAt: finishedAt, startedAt, finishedAt, result, resultPath });
    try { await persistExecutorJobFinished(jobId, input.projectSlug, result as any); } catch { /* */ }
    console.info(`[executor-runner] job ${jobId} finished status=${result.status}`);
  } catch (err) {
    exitCode = 1;
    const reason = err instanceof Error ? err.message : String(err);
    const errorPayload = {
      jobId,
      status: 'failed',
      projectSlug: input.projectSlug,
      error: reason,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    try { writeFileSync(resultPath, JSON.stringify(errorPayload, null, 2)); } catch { /* */ }
    writeStatus({ jobId, status: 'failed', projectSlug: input.projectSlug, task: (input.task ?? '').slice(0, 4000), allowedFiles: input.allowedFiles, createdAt: startedAt, updatedAt: errorPayload.finishedAt, startedAt, finishedAt: errorPayload.finishedAt, error: reason, resultPath });
    try { await persistExecutorJobFailed(jobId, reason); } catch { /* */ }
    console.error(`[executor-runner] job ${jobId} failed: ${reason.slice(0, 200)}`);
  } finally {
    try { unlinkSync(inputPath); } catch { /* best-effort cleanup */ }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('[executor-runner] fatal:', err);
  process.exit(1);
});
