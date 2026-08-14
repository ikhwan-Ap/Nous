#!/usr/bin/env npx tsx
import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendHermesEvent, closeHermesEventPool } from '../lib/events/store.js';
import type { EventPersistResult } from '../lib/events/types.js';
import { mapClaudeCodeHook, type ClaudeHookInput } from '../lib/integrations/claude-code-adapter.js';
import type { LifecycleEventEnvelope } from '../lib/lifecycle/contracts.js';

export type HookIngestResult =
  | { status: 'ignored' }
  | { status: 'success' | 'deduped'; eventIds: string[] }
  | { status: 'degraded' | 'failed'; error: string; eventIds: string[] };

type IngestOptions = {
  projectId: string;
  receivedAt: string;
  databaseUrl?: string;
  changedFile?: { path: string; digest: string };
  append?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export async function ingestClaudeHook(input: ClaudeHookInput, options: IngestOptions): Promise<HookIngestResult> {
  const mapped = mapClaudeCodeHook(input, options);
  if (mapped.status === 'ignored') return mapped;
  if (mapped.status === 'failed') return { ...mapped, eventIds: [] };
  const append = options.append ?? ((event) => appendHermesEvent(event, { databaseUrl: options.databaseUrl }));
  const eventIds: string[] = [];
  let deduped = true;
  for (const event of mapped.envelopes) {
    const result = await append(event);
    if (!result.ok) return { status: result.status, error: result.error, eventIds };
    eventIds.push(result.eventId);
    if (result.status === 'success') deduped = false;
  }
  return { status: deduped ? 'deduped' : 'success', eventIds };
}

export async function digestBoundedFile(path: string, maxBytes = 10 * 1024 * 1024): Promise<string | undefined> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes) return undefined;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytes = 0;
    for (;;) {
      const read = await file.read(buffer, 0, Math.min(buffer.length, maxBytes - bytes + 1), null);
      if (read.bytesRead === 0) break;
      bytes += read.bytesRead;
      if (bytes > maxBytes) return undefined;
      hash.update(buffer.subarray(0, read.bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}

export async function fingerprintChangedFile(input: ClaudeHookInput): Promise<IngestOptions['changedFile']> {
  if (input.hook_event_name !== 'PostToolUse' || (input.tool_name !== 'Edit' && input.tool_name !== 'Write')) return undefined;
  const suppliedPath = input.tool_input?.file_path;
  if (typeof suppliedPath !== 'string' || !suppliedPath || typeof input.cwd !== 'string' || !input.cwd) return undefined;
  const cwd = await realpath(input.cwd).catch(() => '');
  if (!cwd) return undefined;
  const candidate = resolve(cwd, suppliedPath);
  const resolved = await realpath(candidate).catch(() => '');
  if (!resolved) return undefined;
  const localPath = relative(cwd, resolved).replace(/\\/g, '/');
  if (!localPath || localPath === '..' || localPath.startsWith('../') || isAbsolute(localPath)) return undefined;
  const digest = await digestBoundedFile(resolved);
  return digest ? { path: localPath.slice(0, 500), digest } : undefined;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > 10 * 1024 * 1024) throw new Error('hook_input_too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runClaudeHookCli(
  raw: string,
  ingest: typeof ingestClaudeHook = ingestClaudeHook,
  closePool: () => Promise<void> = closeHermesEventPool,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const input = JSON.parse(raw) as ClaudeHookInput;
    const changedFile = await fingerprintChangedFile(input);
    await ingest(input, {
      projectId: process.env.HERMES_PROJECT_ID || 'hermes',
      receivedAt: new Date().toISOString(),
      databaseUrl: process.env.HERMES_DATABASE_URL || '',
      changedFile,
    });
  } catch {
    // Pure observer: hook delivery must never block host execution or echo private input.
  } finally {
    await closePool().catch(() => undefined);
  }
  return { exitCode: 0, stdout: '', stderr: '' };
}

async function main(): Promise<void> {
  const output = await runClaudeHookCli(await readStdin().catch(() => ''));
  process.exitCode = output.exitCode;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) void main();
