#!/usr/bin/env npx tsx
/**
 * audit-event-write.ts — bounded project-scoped audit write for maintenance scripts.
 *
 * The maintenance scripts used to append straight to the aggregate `audit/ledger.jsonl`,
 * which `refreshAuditAggregate` rebuilds from project-scoped ledgers — so their events
 * were silently dropped by the next refresh. Scripts now route through this seam, which
 * keeps ONE canonical project-scoped source and leaves the aggregate a pure projection.
 *
 * The event arrives on stdin as JSON so nothing ever lands in a command line or process table.
 * Stdin is bounded to 1 MiB; Windows PowerShell 5.1 UTF-8 BOM is stripped before parsing.
 */
import 'dotenv/config';
import { stdin } from 'node:process';
import { validateAuditEvent, writeAuditEvent } from '../lib/reporting/control-room.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const SUMMARY_MAX = 320;
const STDIN_MAX_BYTES = 1_048_576; // 1 MiB hard cap

function fail(reason: string): never {
  console.error(`AUDIT_EVENT_REJECTED: ${reason}`);
  process.exit(2);
}

// Read stdin with a 1 MiB byte cap using Node's stdin stream, which works reliably
// across environments (including Windows PowerShell pipes).
async function readStdinBounded(): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  return new Promise<string>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > STDIN_MAX_BYTES) {
        stdin.removeListener('data', onData);
        stdin.destroy();
        reject(new Error('STDIN_EXCEEDED'));
        return;
      }
      chunks.push(chunk);
    };

    stdin.on('data', onData);
    stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stdin.on('error', () => reject(new Error('STDIN_READ_ERROR')));
  });
}

let raw: string;
try {
  raw = await readStdinBounded();
} catch {
  fail('event JSON must be supplied on stdin');
}

// Strip exactly one leading UTF-8 BOM (U+FEFF) that Windows PowerShell 5.1 prepends.
if (raw.charCodeAt(0) === 0xFEFF) {
  raw = raw.slice(1);
}

let parsed: Record<string, unknown>;
try {
  parsed = JSON.parse(raw) as Record<string, unknown>;
} catch {
  fail('stdin was not valid JSON');
}

// Bound the summary instead of rejecting: an overlong failure message must still
// produce an audit event, never silently lose one.
if (typeof parsed.summary === 'string' && parsed.summary.length > SUMMARY_MAX) {
  parsed.summary = `${parsed.summary.slice(0, SUMMARY_MAX - 1)}…`;
}

// Slug precedence matches the existing CLI convention (impl-event-record, runtime-audit-migrate):
// an explicit validated value, then trusted environment project context, then the workspace default.
if (parsed.projectSlug === undefined) {
  parsed.projectSlug = process.env.NOUS_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
}

let event;
try {
  event = validateAuditEvent(parsed);
} catch (err) {
  fail(err instanceof Error ? err.message : 'invalid audit event');
}

const nousRoot = process.env.NOUS_ROOT || process.cwd();
const written = writeAuditEvent(nousRoot, event);
console.log(JSON.stringify({ status: 'AUDIT_EVENT_WRITTEN', path: written.path, projectSlug: written.event.projectSlug }));
