#!/usr/bin/env npx tsx
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { closeNousEventPool } from '../lib/events/store.js';
import type { OrchestrationPlan } from '../lib/lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../lib/orchestration/host-dispatch-receipt.js';
import {
  registerActiveSubmission,
  type RegisterSubmissionResult,
} from '../lib/persistence/orchestration-submissions.js';

const RUN_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

type DispatchInput = {
  projectId: string;
  // ponytail: the dispatch envelope declares the run it believes it dispatched,
  // so the host-produced receipt is checked against an independently supplied
  // value instead of against itself. This is same-trust-boundary consistency
  // intent, NOT authority — the caller supplies both halves. A future canonical
  // run/admission record replaces where this value comes from without changing
  // this field or the check downstream.
  runId: string;
  plan: OrchestrationPlan;
  receipt: HostDispatchReceipt;
  coordinatorHolderId: string;
  leaseTtlMs: number;
};

type CliOptions = {
  databaseUrl?: string;
  register?: (
    input: DispatchInput,
    options: { databaseUrl: string },
  ) => Promise<RegisterSubmissionResult>;
  closePool?: () => Promise<void>;
};

function failure(error: string): {
  exitCode: 1;
  stdout: '';
  stderr: string;
} {
  return {
    exitCode: 1,
    stdout: '',
    stderr: `orchestration_dispatch_failed:${error}\n`,
  };
}

export async function runOrchestrationDispatchCli(
  raw: string,
  options: CliOptions = {},
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const databaseUrl = options.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const closePool = options.closePool ?? closeNousEventPool;
  try {
    if (!databaseUrl) return failure('no_database_url');
    let input: DispatchInput;
    try {
      input = JSON.parse(raw) as DispatchInput;
    } catch {
      return failure('invalid_input');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return failure('invalid_input');
    }
    // typeof first: RegExp.test would stringify an absent runId to "undefined"
    // and accept it. The envelope and the receipt must then name the same run.
    if (typeof input.runId !== 'string' || !RUN_ID_RE.test(input.runId)) {
      return failure('invalid_input');
    }
    if (input.receipt?.runId !== input.runId) return failure('invalid_input');
    const register = options.register ?? registerActiveSubmission;
    const result = await register(input, { databaseUrl });
    if (!result.ok) return failure(result.error);
    return {
      exitCode: 0,
      stdout: `${JSON.stringify(result)}\n`,
      stderr: '',
    };
  } catch {
    return failure('registration_failed');
  } finally {
    await closePool().catch(() => undefined);
  }
}

async function readStdin(maxBytes = 10 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > maxBytes) throw new Error('dispatch_input_too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const output = await runOrchestrationDispatchCli(
    await readStdin().catch(() => ''),
  );
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) void main();
