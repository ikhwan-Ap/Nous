#!/usr/bin/env npx tsx
import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendNousEvent, closeNousEventPool, withNousEventClient } from '../lib/events/store.js';
import type { EventPersistResult } from '../lib/events/types.js';
import { validProjectedMainResume, type ProjectedMainResume } from '../lib/events/subscribers/host-event-projector.js';
import { mapClaudeCodeHook, type ClaudeHookInput } from '../lib/integrations/claude-code-adapter.js';
import { MAIN_RESUME_CAPSULE_MAX_TOKENS } from '../lib/context/resume-renderer.js';
import { countTokens, trimContextByTokensDetailed } from '../lib/context/tokenizer.js';
import { ID_RE, type LifecycleEventEnvelope } from '../lib/lifecycle/contracts.js';

export type HookIngestResult =
  | { status: 'ignored' }
  | { status: 'success' | 'deduped'; eventIds: string[] }
  | { status: 'degraded' | 'failed'; error: string; eventIds: string[] };

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

type IngestOptions = {
  projectId: string;
  receivedAt: string;
  databaseUrl?: string;
  changedFile?: { path: string; digest: string };
  append?: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export function isExplicitProjectId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

export function explicitHookDatabaseUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

export async function ingestClaudeHook(input: ClaudeHookInput, options: IngestOptions): Promise<HookIngestResult> {
  if (!isExplicitProjectId(options.projectId)) return { status: 'failed', error: 'invalid_project_id', eventIds: [] };
  const mapped = mapClaudeCodeHook(input, options);
  if (mapped.status === 'ignored') return mapped;
  if (mapped.status === 'failed') return { ...mapped, eventIds: [] };
  if (!options.append) {
    const databaseUrl = explicitHookDatabaseUrl(options.databaseUrl);
    if (!databaseUrl) return { status: 'degraded', error: 'no_database_url', eventIds: [] };
    const append = (event: LifecycleEventEnvelope) => appendNousEvent(event, { databaseUrl });
    return appendMapped(mapped.envelopes, append);
  }
  return appendMapped(mapped.envelopes, options.append);
}

async function appendMapped(
  envelopes: LifecycleEventEnvelope[],
  append: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>,
): Promise<HookIngestResult> {
  const eventIds: string[] = [];
  let deduped = true;
  for (const event of envelopes) {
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

export type SessionStartDeps = {
  readMainResume: (input: { projectId: string; databaseUrl: string }) => Promise<ProjectedMainResume | null>;
  claimMainResumeDelivery: (projectId: string, sessionId: string, digest: string, databaseUrl: string) => Promise<boolean>;
};

const RESUME_DISCLAIMER = '[Nous Nous — continuity only; revalidate live state.]';

async function defaultReadMainResume(input: { projectId: string; databaseUrl: string }): Promise<ProjectedMainResume | null> {
  const result = await withNousEventClient(async (client: QueryClient) => {
    const selected = await client.query(
      'SELECT state FROM lifecycle_projection_state WHERE project_id = $1',
      [input.projectId],
    );
    return validProjectedMainResume(selected.rows[0]?.state?.mainResume)
      ? selected.rows[0].state.mainResume
      : null;
  }, input.databaseUrl);
  return result.ok ? result.value : null;
}

async function defaultClaimMainResumeDelivery(
  projectId: string,
  sessionId: string,
  digest: string,
  databaseUrl: string,
): Promise<boolean> {
  const result = await withNousEventClient(async (client: QueryClient) => {
    const claimed = await client.query(
      `INSERT INTO main_resume_deliveries (project_id, session_id, resume_digest)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING
       RETURNING resume_digest`,
      [projectId, sessionId, digest],
    );
    return Boolean(claimed.rows[0]);
  }, databaseUrl);
  return result.ok && result.value;
}

export function renderSessionStartContext(
  summary: string,
  ops: {
    count: (text: string) => number;
    trim: (text: string, maxTokens: number) => string;
  } = {
    count: countTokens,
    trim: (text, maxTokens) => trimContextByTokensDetailed(text, maxTokens).text,
  },
): string {
  const prefix = `${RESUME_DISCLAIMER}\n`;
  const prefixTokens = ops.count(prefix);
  if (prefixTokens >= MAIN_RESUME_CAPSULE_MAX_TOKENS) return '';
  const direct = `${prefix}${summary}`;
  const directTokens = ops.count(direct);
  if (directTokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS) return direct;

  let budget = Math.max(1, MAIN_RESUME_CAPSULE_MAX_TOKENS - prefixTokens - (directTokens - MAIN_RESUME_CAPSULE_MAX_TOKENS) - 1);
  for (let attempt = 0; attempt < 8; attempt++) {
    const trimmed = ops.trim(summary, budget);
    const candidate = trimmed ? `${prefix}${trimmed}` : '';
    if (!candidate) return '';
    const tokens = ops.count(candidate);
    if (tokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS) return candidate;
    const nextBudget = Math.max(0, budget - (tokens - MAIN_RESUME_CAPSULE_MAX_TOKENS) - 1);
    if (nextBudget >= budget || nextBudget <= 0) return '';
    budget = nextBudget;
  }
  return '';
}

export async function runClaudeHookCli(
  raw: string,
  ingest: typeof ingestClaudeHook = ingestClaudeHook,
  closePool: () => Promise<void> = closeNousEventPool,
  env: Record<string, string | undefined> = process.env,
  fingerprint: typeof fingerprintChangedFile = fingerprintChangedFile,
  sessionStartDeps: SessionStartDeps = {
    readMainResume: defaultReadMainResume,
    claimMainResumeDelivery: defaultClaimMainResumeDelivery,
  },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const input = JSON.parse(raw) as ClaudeHookInput;
    const projectId = env.NOUS_PROJECT_ID;
    const hookDatabaseUrl = env.NOUS_HOOK_DATABASE_URL;
    if (!isExplicitProjectId(projectId)) throw new Error('missing_or_invalid_project_id');
    const databaseUrl = explicitHookDatabaseUrl(hookDatabaseUrl);
    if (!databaseUrl) throw new Error('missing_hook_database_url');
    if (input.hook_event_name === 'SessionStart' && typeof input.session_id === 'string' && input.session_id) {
      await ingest(input, {
        projectId,
        receivedAt: new Date().toISOString(),
        databaseUrl,
      });
      const projected = await sessionStartDeps.readMainResume({ projectId, databaseUrl });
      if (!projected || !validProjectedMainResume(projected)) return { exitCode: 0, stdout: '', stderr: '' };
      const context = renderSessionStartContext(projected.summary);
      if (!context) return { exitCode: 0, stdout: '', stderr: '' };
      // ponytail: delivery is at-most-once across DB claim → stdout; upgrade only if the host adds context acknowledgments.
      const claimed = await sessionStartDeps.claimMainResumeDelivery(
        projectId,
        input.session_id,
        projected.digest,
        databaseUrl,
      );
      return claimed
        ? { exitCode: 0, stdout: context, stderr: '' }
        : { exitCode: 0, stdout: '', stderr: '' };
    }
    const changedFile = await fingerprint(input);
    await ingest(input, {
      projectId,
      receivedAt: new Date().toISOString(),
      databaseUrl,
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
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) void main();
