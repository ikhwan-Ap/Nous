#!/usr/bin/env tsx
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
/**
 * Opt-in headless Cursor ACP turn.
 *
 * Default `npm test` and `cargo test` never reach this runner's live path.
 * The ignored Rust test runs only when this file is invoked with
 * `--confirm-real-cursor-turn`. A missing or unsigned `cursor-agent` stops
 * with BLOCKED. This file never runs `cursor-agent login`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHostEndpointHandoff } from '../../architecture/src/lib/integrations/host-endpoint-handoff.js';
import { ACCEPTANCE_URL_EXAMPLE } from './guard.js';

export const PROMPT_MARKER = 'NOUS_CURSOR_OK';
export const BLOCKED_AUTH = 'BLOCKED: cursor-agent auth_required — owner must sign in manually';
export const BLOCKED_MISSING = 'BLOCKED: cursor-agent missing — owner must install and sign in manually';

export const PREFERRED_CURSOR_MODELS = [
  'composer-2.5[fast=true]',
  'gemini-4-hydrogen[context=300k,reasoning_effort=high]',
] as const;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER_PORT = '45991';
const METRICS_PREFIX = 'NOUS_ACP_TURN_METRICS ';

export type ProcessRow = { pid: number; command: string };

export type TurnMetrics = {
  executionId: string;
  model: string;
  status: string;
  outcome: string;
  bytes: number;
};

/** Exact advertised slugs only. The bracketed suffix stays on the id. */
export function pickCheapestCursorModel(advertised: readonly string[]): string | null {
  for (const slug of PREFERRED_CURSOR_MODELS) {
    if (advertised.includes(slug)) return slug;
  }
  const fast = advertised.find((slug) => slug.includes('fast=true'));
  if (fast) return fast;
  return advertised.includes('default[]') ? 'default[]' : null;
}

export function classifyCursorAuthProbe(text: string): 'signed_in' | 'auth_required' | 'unknown' {
  const lower = text.toLowerCase();
  if (lower.includes('not logged in') || lower.includes('login required') || lower.includes('auth_required')) {
    return 'auth_required';
  }
  if (lower.includes('logged in')) return 'signed_in';
  return 'unknown';
}

function payloadText(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  try {
    return JSON.stringify(payload);
  } catch {
    return '';
  }
}

/** Count rows whose payload contains a prompt marker or other forbidden assistant text. */
export function countPayloadLeaks(payloads: readonly unknown[], markers: readonly string[]): number {
  const needles = markers.filter((marker) => marker.length > 0);
  let leaks = 0;
  for (const payload of payloads) {
    const text = payloadText(payload);
    if (needles.some((marker) => text.includes(marker))) leaks += 1;
  }
  return leaks;
}

export function isCursorAgentCommand(command: string): boolean {
  return command.split(/\s+/).some((token) => token === 'cursor-agent' || token.endsWith('/cursor-agent'));
}

export function cursorAgentPids(rows: readonly ProcessRow[]): number[] {
  return rows.filter((row) => isCursorAgentCommand(row.command)).map((row) => row.pid);
}

/** PIDs present after reap that were not present before the turn. */
export function leakedPids(before: readonly number[], after: readonly number[]): number[] {
  const prior = new Set(before);
  return after.filter((pid) => !prior.has(pid));
}

/**
 * `cargo test --test acp_real_turn` compiles the nous-host bin before the test
 * runs. With the default `custom-protocol` feature, `tauri::generate_context!`
 * requires `frontendDist` (`../dist`) at compile time. This runner creates an
 * empty `dist/` only when the worktree has none, then deletes that directory.
 * It does not depend on a committed `dist/`. A bare `cargo test` cannot create
 * the directory first, because the check happens while compiling `nous-host`.
 */
export type FrontendDistLease = { path: string; created: boolean };

export function acquireFrontendDist(repoRoot: string): FrontendDistLease {
  const path = join(repoRoot, 'dist');
  if (existsSync(path)) return { path, created: false };
  mkdirSync(path, { recursive: true });
  return { path, created: true };
}

export function releaseFrontendDist(lease: FrontendDistLease): void {
  if (lease.created) rmSync(lease.path, { recursive: true, force: true });
}

/** Copy the caller environment and pin the throwaway data dir. A set NOUS_PG_BIN stays. */
export function throwawayPgEnv(base: NodeJS.ProcessEnv, dataDir: string): NodeJS.ProcessEnv {
  return { ...base, NOUS_PG_DATA_DIR: dataDir };
}

export function turnSucceeded(metrics: TurnMetrics): boolean {
  return metrics.status === 'waiting' && metrics.outcome === 'succeeded' && metrics.bytes > 0;
}

export function redactCargoTail(output: string, limit = 800): string {
  const redacted = output
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-url]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  return redacted.length <= limit ? redacted : redacted.slice(-limit);
}

export function parseTurnMetrics(output: string): TurnMetrics | null {
  const line = output.split('\n').map((row) => row.trim()).find((row) => row.includes(METRICS_PREFIX));
  if (!line) return null;
  const json = line.slice(line.indexOf(METRICS_PREFIX) + METRICS_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.executionId !== 'string' || typeof record.model !== 'string') return null;
  if (typeof record.status !== 'string' || typeof record.outcome !== 'string') return null;
  if (typeof record.bytes !== 'number') return null;
  return {
    executionId: record.executionId,
    model: record.model,
    status: record.status,
    outcome: record.outcome,
    bytes: record.bytes,
  };
}

export function listProcessCommands(): ProcessRow[] {
  if (!existsSync('/proc')) return [];
  const rows: ProcessRow[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const command = readFileSync(join('/proc', entry, 'cmdline')).toString('utf8').replace(/\0/g, ' ').trim();
      if (command) rows.push({ pid: Number(entry), command });
    } catch {
      // The process exited between readdir and read.
    }
  }
  return rows;
}

function publicError(err: unknown): string {
  const message = err instanceof Error ? err.message : 'failed';
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-url]').split('\n')[0].slice(0, 240);
}

function whichCursorAgent(): string | null {
  const result = spawnSync('which', ['cursor-agent'], { encoding: 'utf8' });
  const found = (result.stdout ?? '').trim();
  return result.status === 0 && found ? found : null;
}

function cursorAuthProbe(binary: string): 'signed_in' | 'auth_required' | 'unknown' {
  const key = process.env.CURSOR_API_KEY?.trim();
  if (key) return 'signed_in';
  const result = spawnSync(binary, ['status'], {
    encoding: 'utf8',
    timeout: 8_000,
    env: { ...process.env, NO_OPEN_BROWSER: '1' },
  });
  return classifyCursorAuthProbe(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
}

function postJson(port: number, path: string, token: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk as Buffer));
      res.on('end', () => resolvePromise({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function applyAcceptanceSchema(databaseUrl: string): Promise<void> {
  const { Client } = await import('pg');
  const { NOUS_EVENTS_SCHEMA_SQL } = await import('../../architecture/src/lib/events/index.js');
  const { cleanAcceptanceSchema, orderMigrations } = await import('./run-acceptance.js');
  const migrationsDir = join(REPO_ROOT, 'architecture', 'db', 'migrations');
  const files = orderMigrations(readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')));
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await cleanAcceptanceSchema(client);
    await client.query(readFileSync(join(REPO_ROOT, 'architecture', 'db', 'schema.sql'), 'utf8'));
    await client.query(NOUS_EVENTS_SCHEMA_SQL);
    for (const file of files) {
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(migrationsDir, file), 'utf8'));
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`migration failed: ${file}: ${publicError(err)}`);
      }
    }
    await client.query(
      `INSERT INTO projects (slug, name) VALUES ('nous', 'Nous') ON CONFLICT (slug) DO NOTHING`,
    );
  } finally {
    await client.end();
  }
}

function startServer(localAppData: string, databaseUrl: string): ChildProcess {
  const tsx = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LOCALAPPDATA: localAppData,
    NOUS_DATABASE_URL: databaseUrl,
    NOUS_WORKER_DATABASE_URL: '',
    NOUS_PROJECT_SLUG: 'nous',
    NOUS_ROOT: REPO_ROOT,
    NOUS_V2_BIND: '127.0.0.1',
    NOUS_V2_PORT: SERVER_PORT,
    NOUS_V2_API_TOKEN: randomBytes(24).toString('hex'),
  };
  delete env.NOUS_ACCEPTANCE_DATABASE_URL;
  return spawn(tsx, [join(REPO_ROOT, 'architecture', 'src', 'server.ts')], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForServer(child: ChildProcess): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      reject(new Error('local server did not become ready'));
    }, 60_000);
    const onData = (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      if (buf.includes('NOUS_V2_SERVER_RUNNING')) {
        clearTimeout(timer);
        resolvePromise();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`local server exited ${code ?? 'null'} before ready`));
    });
  });
}

function runCargoTurn(localAppData: string, cwd: string, sessionToken: string): { status: number | null; output: string } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NOUS_HARNESS: 'cursor-agent',
    NOUS_HARNESS_CWD: cwd,
    LOCALAPPDATA: localAppData,
    NOUS_TEST_SESSION_TOKEN: sessionToken,
  };
  delete env.NOUS_CURSOR_MODEL;
  const result = spawnSync('cargo', [
    'test',
    '--manifest-path', 'src-tauri/Cargo.toml',
    '--test', 'acp_real_turn',
    '--',
    '--ignored',
    '--exact',
    'real_cursor_agent_single_turn',
    '--nocapture',
  ], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
  };
}

async function queryEvents(databaseUrl: string, executionId: string): Promise<{
  types: string[];
  leaks: number;
}> {
  const { Client } = await import('pg');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const rows = await client.query<{ event_type: string; subject_id: string | null; payload_text: string }>(
      `SELECT event_type, subject_id, payload::text AS payload_text FROM nous_events`,
    );
    const types = rows.rows
      .filter((row) => row.subject_id === executionId)
      .map((row) => row.event_type);
    const leaks = countPayloadLeaks(
      rows.rows.map((row) => row.payload_text),
      [PROMPT_MARKER, 'Reply with exactly'],
    );
    return { types, leaks };
  } finally {
    await client.end();
  }
}

function stopChild(child: ChildProcess | null): void {
  if (!child || child.killed || child.exitCode !== null) return;
  child.kill('SIGTERM');
}

async function runConfirmedTurn(): Promise<number> {
  const binary = whichCursorAgent();
  if (!binary) {
    process.stderr.write(`${BLOCKED_MISSING}\n`);
    return 2;
  }
  if (cursorAuthProbe(binary) === 'auth_required') {
    process.stderr.write(`${BLOCKED_AUTH}\n`);
    return 2;
  }

  const databaseUrl = ACCEPTANCE_URL_EXAMPLE;
  const localAppData = mkdtempSync(join(tmpdir(), 'nous-cursor-turn-'));
  const harnessCwd = mkdtempSync(join(tmpdir(), 'nous-cursor-cwd-'));
  const pgData = mkdtempSync(join(tmpdir(), 'nous-acceptance-pg-'));
  const pgEnv = throwawayPgEnv(process.env, pgData);
  const before = cursorAgentPids(listProcessCommands());
  let server: ChildProcess | null = null;
  let frontendDist: FrontendDistLease | null = null;
  try {
    const started = spawnSync('npx', ['tsx', 'scripts/acceptance/local-pg.ts', 'start'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: pgEnv,
    });
    if (started.status !== 0) {
      throw new Error(`local-pg start failed: ${publicError(new Error(started.stderr || started.stdout || 'start failed'))}`);
    }
    await applyAcceptanceSchema(databaseUrl);
    server = startServer(localAppData, databaseUrl);
    await waitForServer(server);
    const handoff = readHostEndpointHandoff(localAppData);
    if (!handoff) throw new Error('host-endpoint.json was not published');
    const boot = await postJson(handoff.port, '/api/host-control/session/bootstrap', handoff.token, '{}');
    if (boot.status !== 200) throw new Error(`session bootstrap failed (${boot.status})`);
    const session = JSON.parse(boot.body) as { sessionToken?: string };
    if (!session.sessionToken) throw new Error('session bootstrap returned no token');

    // Empty dist satisfies generate_context! only for this cargo invocation.
    frontendDist = acquireFrontendDist(REPO_ROOT);
    const cargo = runCargoTurn(localAppData, harnessCwd, session.sessionToken);
    if (cargo.output.includes('auth_required') || cargo.output.includes(BLOCKED_AUTH)) {
      process.stderr.write(`${BLOCKED_AUTH}\n`);
      return 2;
    }
    const metrics = parseTurnMetrics(cargo.output);
    if (cargo.status !== 0 || !metrics) {
      process.stderr.write(`real cursor turn failed\n${redactCargoTail(cargo.output)}\n`);
      return 1;
    }
    process.stdout.write(`${METRICS_PREFIX}${JSON.stringify(metrics)}\n`);
    const events = await queryEvents(databaseUrl, metrics.executionId);
    const startedEvent = events.types.includes('host:session:started');
    const completedEvent = events.types.includes('host:turn:completed');
    if (!startedEvent || !completedEvent) {
      throw new Error('nous_events is missing host:session:started or host:turn:completed');
    }
    if (events.leaks !== 0) throw new Error(`nous_events payload leaked raw turn text (${events.leaks})`);
    if (!turnSucceeded(metrics)) {
      throw new Error('turn metrics were not a non-empty succeeded reply');
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    const leaked = leakedPids(before, cursorAgentPids(listProcessCommands()));
    if (leaked.length !== 0) throw new Error(`surviving cursor-agent pids: ${leaked.join(',')}`);
    return 0;
  } finally {
    if (frontendDist) releaseFrontendDist(frontendDist);
    stopChild(server);
    spawnSync('npx', ['tsx', 'scripts/acceptance/local-pg.ts', 'stop'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: pgEnv,
    });
    rmSync(localAppData, { recursive: true, force: true });
    rmSync(harnessCwd, { recursive: true, force: true });
    rmSync(pgData, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (!process.argv.includes('--confirm-real-cursor-turn')) {
    process.stderr.write('refusing live cursor turn without --confirm-real-cursor-turn\n');
    process.exitCode = 2;
    return;
  }
  try {
    process.exitCode = await runConfirmedTurn();
  } catch (err) {
    process.stderr.write(`real cursor turn failed: ${publicError(err)}\n`);
    process.exitCode = 1;
  }
}

const isDirect = process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isDirect) void main();
