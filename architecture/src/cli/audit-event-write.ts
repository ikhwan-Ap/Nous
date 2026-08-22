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
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { validateAuditEvent, writeAuditEvent } from '../lib/reporting/control-room.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const SUMMARY_MAX = 320;

function fail(reason: string): never {
  // Never echo the submitted event back: a malformed payload may still carry secrets.
  console.error(`AUDIT_EVENT_REJECTED: ${reason}`);
  process.exit(2);
}

let raw: string;
try {
  raw = readFileSync(0, 'utf8');
} catch {
  fail('event JSON must be supplied on stdin');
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
