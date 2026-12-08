/**
 * G2 rev2 RED suite — graphify_schedule prepare-only scheduler.
 * Fake DB + OS temp only. No real DB/migrations. No live writes.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { StoredNousEvent } from '../../events/types.js';
import type { GraphifyStack } from '../../integrations/graphify-stack-detect.js';
import { GRAPHIFY_FILE_CHANGED_EVENT_TYPE } from '../graphify-schedule-worker.js';

export const DIGEST_A = 'a'.repeat(64);
export const DIGEST_B = 'b'.repeat(64);
export const DIGEST_C = 'c'.repeat(64);

/**
 * Task 556 commit-visibility watermark, as these fixtures see it.
 *
 * This suite asserts claim/cursor/CAS/quarantine law against a fake client; it
 * pre-dates the watermark and none of its cases are about visibility. Handing
 * every state row a settled watermark at the bigint ceiling makes the barrier
 * transparent: `watermarkDrained` is false so the lane never re-probes, and the
 * bounded page select (`AND e.id <= consumeTo`) keeps exactly the rows it
 * selected before the barrier existed. The suite therefore keeps testing what
 * it was written to test, and a regression in the barrier cannot be masked here
 * because here it is deliberately not under test.
 *
 * The barrier itself is proven in graphify-cursor-visibility.acceptance.test.ts
 * against a real cluster with real concurrent transactions — the only place it
 * CAN be proven. No fake reproduces BIGSERIAL allocation racing commit order,
 * because the whole defect is that ids are handed out before commit.
 */
export const WATERMARK_EVENT_ID = '9223372036854775807';
export const WATERMARK_XMAX = '100';

export type SqlCall = { sql: string; params: unknown[] };
export type Handler = { match: RegExp | ((sql: string) => boolean); respond: (call: SqlCall) => { rows: any[]; rowCount?: number } };

export function event(partial: Partial<StoredNousEvent> & { id: string; projectId: string }): StoredNousEvent {
  return {
    id: partial.id,
    eventType: partial.eventType ?? GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: partial.source ?? 'claude-code-hook',
    subjectType: partial.subjectType ?? 'file',
    subjectId: partial.subjectId ?? partial.id,
    taskId: partial.taskId ?? null,
    sessionId: partial.sessionId ?? 's1',
    payload: partial.payload ?? { path: 'src/a.ts', digest: DIGEST_A },
    createdAt: partial.createdAt ?? '2026-08-17T00:00:00.000Z',
    consumedAt: partial.consumedAt ?? null,
    idempotencyKey: partial.idempotencyKey ?? null,
    hostEventId: partial.hostEventId ?? null,
    projectId: partial.projectId,
    runId: partial.runId ?? null,
    eventClass: partial.eventClass ?? 'RAW_EVENT',
    causationId: partial.causationId ?? null,
    correlationId: partial.correlationId ?? null,
    generation: partial.generation ?? 0,
    trustLevel: partial.trustLevel ?? 'high',
    receivedAt: partial.receivedAt ?? '2026-08-17T00:00:00.000Z',
  };
}

export function fakeClient(handlers: Handler[] = []) {
  const calls: SqlCall[] = [];
  const client = {
    calls,
    async query(sql: string, params: unknown[] = []) {
      const call: SqlCall = { sql, params };
      calls.push(call);
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      if (trimmed.startsWith('SET LOCAL lock_timeout')) return { rows: [] };
      if (/pg_advisory_xact_lock/.test(trimmed)) return { rows: [{ pg_advisory_xact_lock: '' }] };
      for (const h of handlers) {
        const ok = typeof h.match === 'function' ? h.match(trimmed) : h.match.test(trimmed);
        if (ok) return h.respond(call);
      }
      // Watermark probe (task 556). `stateRow` hands every fixture an already
      // settled watermark at the bigint ceiling, so the lane never finds it
      // drained and never probes — this answers defensively and reports the
      // stored bound back, which keeps `plan.persist` false and leaves the
      // fixture's state row untouched. A genuinely unexpected query still
      // throws below.
      if (/COALESCE\(MAX\(e\.id\), 0\)/.test(trimmed)) {
        return { rows: [{ max_id: WATERMARK_EVENT_ID, xmax: WATERMARK_XMAX }] };
      }
      throw new Error('unexpected query: ' + sql.slice(0, 200));
    },
  };
  return client;
}

export function stateRow(overrides: Record<string, unknown> = {}) {
  return {
    project_id: 'life-1',
    pending_build_at: null,
    source_fingerprint: null,
    prepared_fingerprint: null,
    prepared_digest: null,
    last_published_digest: null,
    last_published_at: null,
    in_flight: false,
    cursor_last_event_id: '0',
    stale_queued: 0,
    attempts: 0,
    last_error: null,
    updated_at: new Date().toISOString(),
    // See WATERMARK_EVENT_ID: settled and effectively unbounded, so the task
    // 556 barrier is transparent to the law these fixtures assert.
    watermark_event_id: WATERMARK_EVENT_ID,
    watermark_snapshot_xmax: WATERMARK_XMAX,
    settled: true,
    ...overrides,
  };
}

export function fakeGraphifyPackage(root: string, version: string): string {
  const dir = join(root, 'node_modules', '@sentropic', 'graphify');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@sentropic/graphify', version }));
  writeFileSync(join(dir, 'dist', 'index.js'), 'export const detect = () => ({ files: {} });\n');
  return dir;
}

export function fakeCheckout(root: string): string {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'nous' }));
  return root;
}

/**
 * Build a git-linked worktree the way git does: a `.git` FILE in the worktree
 * pointing at `<primary>/.git/worktrees/<name>`, and a `gitdir` reverse pointer
 * in that admin directory pointing back at the worktree's `.git` file.
 */
export function fakeLinkedWorktree(
  primary: string,
  name: string,
  opts: { relativePointer?: boolean; reversePointsTo?: string | null } = {},
): string {
  const worktree = fakeCheckout(join(primary, '.claude', 'worktrees', name));
  const adminDir = join(primary, '.git', 'worktrees', name);
  mkdirSync(adminDir, { recursive: true });
  const pointer = opts.relativePointer
    ? relative(worktree, adminDir)
    : adminDir;
  writeFileSync(join(worktree, '.git'), `gitdir: ${pointer}\n`);
  const reverse = opts.reversePointsTo === undefined
    ? join(worktree, '.git')
    : opts.reversePointsTo;
  if (reverse !== null) writeFileSync(join(adminDir, 'gitdir'), `${reverse}\n`);
  return worktree;
}

// Exhaustive by construction: `satisfies Record<GraphifyStack, true>` fails to
// compile if a union member is missing, so a new stack cannot be added without
// this fixture materializing a preset for it. Keys are derived, not restated.
export const PRESET_STACKS = {
  default: true,
  laravel: true,
  'laravel-livewire': true,
  'laravel-vue': true,
  nextjs: true,
  'nextjs-monorepo': true,
  'nodejs-generic': true,
} satisfies Record<GraphifyStack, true>;

export function presetNousRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'g2-ladder-nous-'));
  const presets = join(root, 'config', 'graphify-presets');
  mkdirSync(presets, { recursive: true });
  for (const stack of Object.keys(PRESET_STACKS)) {
    writeFileSync(join(presets, `${stack}.gitignore`), `# preset:${stack}\n`);
  }
  return root;
}