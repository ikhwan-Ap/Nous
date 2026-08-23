/**
 * Milestone worker (continuity memory projection).
 *
 * Consumes durable lifecycle events from the immutable nous_events ledger
 * and stores BOUNDED continuity memory ONLY when projected lifecycle state
 * changes meaningfully: started | blocked | resumed | completed | decision
 * ratified | evidence verified | session ended with progress. NEVER on reads,
 * polls, grep, routine tool calls, or unchanged status.
 *
 * Design (mirrors decision-invalidation-worker.ts):
 *  - LLM-free, deterministic, idempotent. Replay of the same event is inert.
 *  - Worker-owned per-project cursor (`milestone_projection_cursor`) is the
 *    only position; nous_events.consumed_at is NEVER touched. The cursor
 *    advances only up to a SETTLED commit-visibility watermark — see
 *    `ledger-watermark.ts` for why an id-ordered read alone loses events.
 *  - Milestone rows reuse the EXISTING memory_records table (same
 *    idempotency_key unique index that memory_retain uses). No new memory
 *    table. The worker writes directly via withNousEventClient (worker-
 *    scoped NOUS_WORKER_DATABASE_URL only) — it does NOT call memoryRetain,
 *    which uses the shared NOUS_DATABASE_URL pool and would violate worker
 *    isolation. The idempotency_key ON CONFLICT DO NOTHING pattern is the
 *    same machinery.
 *  - Idempotency key = milestone:<projectId>:<eventId>:<transitionKind> —
 *    derived from event identity, NEVER timestamps or randomness.
 *  - Summary ≤500 chars; larger bodies become truncated pointers, never
 *    inline. Raw prompt/transcript/stdout/stderr bodies are rejected (no
 *    write). Secret-bearing content is redacted via existing redactSecrets.
 *
 * Anti-halu: memory is continuity only, never PASS proof.
 */

import { randomUUID } from 'node:crypto';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';
import { findForbiddenPayloadKey } from '../lifecycle/contracts.js';
import { redactSecrets } from '../security/redaction.js';
import {
  planWatermarkConsumption,
  watermarkDrained,
  WATERMARK_CURSOR_SELECT_SQL,
  WATERMARK_PROBE_SELECT_SQL,
} from './ledger-watermark.js';

export const MILESTONE_SUMMARY_MAX_CHARS = 500;

export const MILESTONE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS milestone_projection_cursor (
  project_id TEXT PRIMARY KEY,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE milestone_projection_cursor
  ADD COLUMN IF NOT EXISTS watermark_event_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watermark_snapshot_xmax xid8;
`;

/** Event types that COULD produce a milestone (noise filtering happens in classify). */
export const MILESTONE_MEANINGFUL_EVENT_TYPES = [
  'lifecycle:task:updated',
  'lifecycle:decision:ratified',
  'host:session:ended',
  'lifecycle:evidence:verified',
] as const;

export type MilestoneTransitionKind =
  | 'started'
  | 'blocked'
  | 'resumed'
  | 'completed'
  | 'decision_ratified'
  | 'evidence_verified'
  | 'session_ended_with_progress';

export type MilestoneWrite = {
  projectId: string;
  eventId: string;
  taskId: string | null;
  sessionId: string | null;
  transitionKind: MilestoneTransitionKind;
  /** The raw task status from the payload (null for non-task transitions). */
  taskStatus: string | null;
  /** Bounded, secret-redacted summary (≤500 chars). */
  content: string;
  /** True when the original body exceeded 500 chars and was truncated to a pointer. */
  isPointer: boolean;
  /** Stable replay key derived from event identity + transition. */
  idempotencyKey: string;
};

export type MilestonePlan =
  | { ok: true; deduped: boolean; write: MilestoneWrite | null }
  | { ok: false; error: string };

/**
 * Stable, bounded quarantine categories. A poison event NEVER stalls the lane:
 * it is skipped under one of these codes and the cursor advances past it.
 * These are the ONLY values ever recorded — never raw payloads, error text, or
 * subject/decision ids.
 *
 * Commit visibility — why quarantine-and-advance is safe for ALL of these:
 *   `nous_events.id` is BIGSERIAL and nextval() is evaluated during INSERT,
 *   before the writer is assigned an xid and long before it commits. Id order
 *   is therefore independent of commit order, so a reader can see id 11 while
 *   id 10 is still in flight. Advancing the cursor past a quarantined event is
 *   a PERMANENT verdict, so it is only safe when that verdict cannot change
 *   once other rows commit.
 *
 *   Every code below is decided from the event's OWN identity or payload:
 *   a missing project id, a non-numeric ledger id, and a payload that cannot
 *   be projected are all self-contained properties of the row in hand. None is
 *   derived from the ABSENCE of another row, so no later commit can revise
 *   them. This mirrors the decision-invalidation worker, which must classify
 *   `unknown_predecessor` as transient precisely because it IS absence-derived
 *   ("no such decision is visible to this transaction") and would otherwise
 *   turn a not-yet-committed predecessor into a permanent wrong verdict. This
 *   worker has no absence-derived code, so it needs no transient class.
 *   `projectMilestoneEvents` is pinned to that property by test.
 *
 *   The general skip-ahead loss — a batch that sees id 11 while 10 is still in
 *   flight loses 10 whether 11 was written or quarantined, because the valid
 *   path advances the cursor identically — is now closed by the settled
 *   watermark in `ledger-watermark.ts`. `projectPendingMilestones` consumes
 *   only up to a range every then-in-flight transaction has left, so absence
 *   below the cursor is stable and quarantine-and-advance stays safe on top of
 *   it, for the same reason it always was.
 */
export const MILESTONE_QUARANTINE_REASONS = [
  'missing_project_id',
  'invalid_event_id',
  'unprojectable_payload',
] as const;

export type MilestoneQuarantineReason = (typeof MILESTONE_QUARANTINE_REASONS)[number];

export type MilestoneQuarantine = {
  eventId: string;
  reason: MilestoneQuarantineReason;
};

/** Map any plan failure / thrown projection error onto a bounded category. */
function quarantineReason(error: unknown): MilestoneQuarantineReason {
  const code = typeof error === 'string' ? error : (error as { message?: unknown })?.message;
  return (MILESTONE_QUARANTINE_REASONS as readonly unknown[]).includes(code)
    ? (code as MilestoneQuarantineReason)
    : 'unprojectable_payload';
}

export type MilestoneBatchResult =
  | {
      ok: true;
      eventsProcessed: number;
      milestonesWritten: number;
      deduped: number;
      quarantined: number;
      /**
       * Events are waiting but none were provably safe to consume — the lane
       * is holding behind an unsettled watermark. Zero work is otherwise
       * indistinguishable from an idle lane, and an operator must be able to
       * tell "nothing to do" from "waiting".
       */
      halted: boolean;
      lastEventId: string;
    }
  | { ok: false; error: string };

const EVENT_ID_RE = /^\d+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function compareEventIds(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Derive a stable idempotency key from event identity — NEVER timestamps or
 * randomness. Same (projectId, eventId, transitionKind) always converges to
 * one key, so replays are inert.
 */
export function milestoneIdempotencyKey(
  projectId: string,
  eventId: string,
  transitionKind: MilestoneTransitionKind,
): string {
  return `milestone:${projectId}:${eventId}:${transitionKind}`;
}

/**
 * Classify whether an event represents a meaningful lifecycle transition.
 * Returns the raw transition kind, or null for noise (routine tool calls,
 * polls, reads, pending/failed/cancelled statuses).
 *
 * Note: `started` may be upgraded to `resumed` by planMilestone when the
 * prior task status was `blocked`.
 */
export function classifyMilestoneEvent(event: {
  eventType: string;
  payload: unknown;
}): MilestoneTransitionKind | null {
  if (event.eventType === 'lifecycle:decision:ratified') return 'decision_ratified';
  if (event.eventType === 'lifecycle:evidence:verified') return 'evidence_verified';
  if (event.eventType === 'host:session:ended') return 'session_ended_with_progress';

  if (event.eventType === 'lifecycle:task:updated') {
    const payload = asRecord(event.payload);
    const status = payload?.status;
    if (status === 'started') return 'started';
    if (status === 'blocked') return 'blocked';
    if (status === 'completed') return 'completed';
    // pending / failed / cancelled / unknown = noise
    return null;
  }

  // All other event types are noise for milestone continuity.
  return null;
}

/**
 * Build a bounded, secret-redacted summary for a milestone write.
 * Bodies larger than 500 chars are truncated to a pointer; the full body is
 * never stored inline.
 */
function buildMilestoneContent(
  event: StoredNousEvent,
  transitionKind: MilestoneTransitionKind,
): { content: string; isPointer: boolean } {
  const payload = asRecord(event.payload) ?? {};
  const taskId = event.taskId ?? event.subjectId ?? 'unknown';

  let body: string;
  switch (transitionKind) {
    case 'decision_ratified': {
      const decisionId = String(payload?.decisionId ?? event.subjectId ?? 'unknown');
      const rationale = String(payload?.rationale ?? '');
      body = `Decision ${decisionId} ratified: ${rationale}`;
      break;
    }
    case 'evidence_verified': {
      const evidenceId = String(payload?.evidenceId ?? event.subjectId ?? taskId);
      body = `Evidence ${evidenceId} verified`;
      break;
    }
    case 'session_ended_with_progress': {
      body = `Session ${event.sessionId ?? 'unknown'} ended with progress`;
      break;
    }
    default: {
      body = `Task ${taskId} transitioned to ${transitionKind}`;
      break;
    }
  }

  // Redact secrets via existing machinery (same as boundedStorableContent).
  const { redacted } = redactSecrets(body);

  if (redacted.length <= MILESTONE_SUMMARY_MAX_CHARS) {
    return { content: redacted, isPointer: false };
  }
  // Oversized: truncate to pointer, never inline the full body.
  const pointer = `${redacted.slice(0, MILESTONE_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
  return { content: pointer, isPointer: true };
}

/**
 * Pure, replay-idempotent plan for one lifecycle event against the current
 * task-status state. Noise events (routine tool calls, unchanged status,
 * raw prompt/transcript bodies) produce no write. Replays of an already-seen
 * event return `deduped: true` with no write.
 */
export function planMilestone(
  event: StoredNousEvent,
  state: {
    taskStatuses: Map<string, string>;
    seenEventIds: Set<string>;
    seenKeys: Set<string>;
  },
): MilestonePlan {
  if (!event.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(event.id)) return { ok: false, error: 'invalid_event_id' };

  // Replay dedup by ledger event identity FIRST — before classification, so a
  // replayed event is never mistaken for "unchanged status" noise (its own
  // write already updated the task status) and never double-counts.
  if (state.seenEventIds.has(event.id)) {
    return { ok: true, deduped: true, write: null };
  }

  const rawKind = classifyMilestoneEvent(event);
  if (!rawKind) return { ok: true, deduped: false, write: null };

  // Reject raw prompt/transcript/stdout/stderr bodies (defensive — these
  // should not produce continuity memory).
  if (findForbiddenPayloadKey(event.payload) !== null) {
    return { ok: true, deduped: false, write: null };
  }

  let transitionKind = rawKind;
  let taskStatus: string | null = null;
  const taskId = event.taskId ?? event.subjectId;

  if (rawKind === 'started' || rawKind === 'blocked' || rawKind === 'completed') {
    const payload = asRecord(event.payload);
    const status = payload?.status;
    taskStatus = typeof status === 'string' ? status : null;

    const prior = taskId ? state.taskStatuses.get(taskId) : undefined;
    // Unchanged status = no meaningful transition → no write.
    if (prior === taskStatus) {
      return { ok: true, deduped: false, write: null };
    }
    // State-aware mapping: blocked → started = resumed.
    if (rawKind === 'started' && prior === 'blocked') {
      transitionKind = 'resumed';
    }
  }

  const idempotencyKey = milestoneIdempotencyKey(event.projectId, event.id, transitionKind);

  // Replay dedup: same event identity already produced a milestone.
  if (state.seenKeys.has(idempotencyKey)) {
    return { ok: true, deduped: true, write: null };
  }

  const { content, isPointer } = buildMilestoneContent(event, transitionKind);

  const write: MilestoneWrite = {
    projectId: event.projectId,
    eventId: event.id,
    taskId,
    sessionId: event.sessionId,
    transitionKind,
    taskStatus,
    content,
    isPointer,
    idempotencyKey,
  };

  return { ok: true, deduped: false, write };
}

/**
 * Project a batch of stored lifecycle events (already ordered by ledger id)
 * into planned milestone writes. Pure and replay-safe: applies each event to
 * the running in-memory state so that a batch containing both a `blocked`
 * and its `started` (resumed) converges. Noise events advance the cursor
 * without producing writes.
 *
 * Poison events (malformed identity, or payloads that cannot be projected) are
 * QUARANTINED under a bounded category rather than thrown: throwing rolled the
 * whole transaction back, which reverted the cursor and made the same event be
 * reselected forever, permanently stalling every later valid event. Quarantined
 * events advance the cursor exactly like noise, so the lane always progresses.
 * Replay is idempotent — the same batch yields the same quarantines.
 */
export function projectMilestoneEvents(
  events: StoredNousEvent[],
  initial: { taskStatuses: Map<string, string> },
): {
  writes: MilestoneWrite[];
  applied: number;
  deduped: number;
  quarantined: number;
  quarantines: MilestoneQuarantine[];
  lastEventId: string;
  state: { taskStatuses: Map<string, string> };
} {
  const taskStatuses = new Map(initial.taskStatuses);
  const seenEventIds = new Set<string>();
  const seenKeys = new Set<string>();
  const writes: MilestoneWrite[] = [];
  const quarantines: MilestoneQuarantine[] = [];
  let applied = 0;
  let deduped = 0;
  let lastEventId = '0';

  // Partition BEFORE sorting: compareEventIds uses BigInt, which throws on a
  // non-numeric id and would escape the per-event try/catch below — reproducing
  // the very rollback/stall this quarantine exists to prevent. A malformed id
  // also can never be a cursor value (bound as ::bigint), so it is quarantined
  // without advancing lastEventId.
  const ordered: StoredNousEvent[] = [];
  for (const event of events) {
    if (EVENT_ID_RE.test(event.id)) ordered.push(event);
    else quarantines.push({ eventId: event.id, reason: 'invalid_event_id' });
  }
  ordered.sort((left, right) => compareEventIds(left.id, right.id));

  for (const event of ordered) {
    let plan: MilestonePlan;
    try {
      plan = planMilestone(event, { taskStatuses, seenEventIds, seenKeys });
    } catch (error) {
      // Unprojectable payload (e.g. values that throw on string coercion).
      plan = { ok: false, error: quarantineReason(error) };
    }

    if (!plan.ok) {
      quarantines.push({ eventId: event.id, reason: quarantineReason(plan.error) });
      seenEventIds.add(event.id);
      lastEventId = event.id;
      continue;
    }

    if (plan.deduped) {
      deduped++;
      lastEventId = event.id;
      continue;
    }

    if (plan.write) {
      writes.push(plan.write);
      seenKeys.add(plan.write.idempotencyKey);
      if (plan.write.taskStatus && plan.write.taskId) {
        taskStatuses.set(plan.write.taskId, plan.write.taskStatus);
      }
      applied++;
    }
    // Track every processed event id so replays within the batch dedupe by
    // identity even when the write is suppressed as noise/unchanged-status.
    seenEventIds.add(event.id);

    // Cursor advances past ALL processed events (including noise), so they
    // are never re-selected on the next run.
    lastEventId = event.id;
  }

  return {
    writes,
    applied,
    deduped,
    quarantined: quarantines.length,
    quarantines,
    lastEventId,
    state: { taskStatuses },
  };
}

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

/**
 * Consume the next batch of lifecycle events for a project using the
 * worker-owned cursor. Serializes workers with an advisory lock, advances
 * the cursor only after memory writes commit, and never touches
 * nous_events.consumed_at. Writes milestone rows to the existing
 * memory_records table via idempotency_key ON CONFLICT DO NOTHING.
 */
export async function projectPendingMilestones(opts: {
  projectId: string;
  databaseUrl?: string;
  limit?: number;
  client?: QueryClient;
}): Promise<MilestoneBatchResult> {
  const projectId = opts.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nous:milestone:v1'))");

      const cursorRows = await client.query(
        `SELECT last_event_id::text AS last_event_id,
                ${WATERMARK_CURSOR_SELECT_SQL}
         FROM milestone_projection_cursor WHERE project_id = $1 FOR UPDATE`,
        [projectId],
      );
      const cursor = cursorRows.rows[0]?.last_event_id ?? '0';
      const storedWatermark = cursorRows.rows[0]?.watermark_event_id ?? '0';
      const observed = cursorRows.rows[0]?.watermark_snapshot_xmax != null;
      const settled = cursorRows.rows[0]?.settled === true;

      // Re-observe only when the current watermark is fully drained. Refreshing
      // an unsettled watermark on every run would reset the settle clock and
      // starve the lane under a steady write stream.
      let probedMax: string | null = null;
      let probedXmax: unknown = null;
      if (watermarkDrained(cursor, storedWatermark, observed)) {
        const probe = await client.query(
          `SELECT ${WATERMARK_PROBE_SELECT_SQL}
           FROM nous_events e
           WHERE e.project_id = $1 AND e.event_type = ANY($2::varchar[])`,
          [projectId, [...MILESTONE_MEANINGFUL_EVENT_TYPES]],
        );
        probedMax = String(probe.rows[0]?.max_id ?? '0');
        probedXmax = probe.rows[0]?.xmax ?? null;
      }
      const plan = planWatermarkConsumption({ cursor, storedWatermark, settled, probedMax });
      if (plan.persist) {
        await client.query(
          `INSERT INTO milestone_projection_cursor
             (project_id, last_event_id, watermark_event_id, watermark_snapshot_xmax, updated_at)
           VALUES ($1, $2::bigint, $3::bigint, $4, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             watermark_event_id = EXCLUDED.watermark_event_id,
             watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
             updated_at = NOW()`,
          [projectId, cursor, probedMax, probedXmax],
        );
      }

      // Consume only up to a SETTLED watermark. Below it, absence is stable:
      // every transaction in flight when the watermark was observed has since
      // ended, so no lower id can still materialise. Consuming the live tail
      // instead would advance the cursor past ids that are allocated but not
      // yet committed, losing them permanently (see ledger-watermark.ts).
      if (BigInt(plan.consumeTo) <= BigInt(cursor)) {
        // Commit so the watermark observation above is durable.
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, milestonesWritten: 0, deduped: 0,
          quarantined: 0, halted: plan.pendingAbove, lastEventId: cursor,
        };
      }

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         WHERE e.project_id = $1
           AND e.event_type = ANY($2::varchar[])
           AND e.id > $3::bigint
           AND e.id <= $4::bigint
         ORDER BY e.id ASC
         LIMIT $5
         FOR UPDATE OF e`,
        [projectId, [...MILESTONE_MEANINGFUL_EVENT_TYPES], cursor, plan.consumeTo, limit],
      );
      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        // The settled range holds no matching events; the cursor may still
        // advance to it, since nothing below it can appear any more.
        await client.query(
          `INSERT INTO milestone_projection_cursor (project_id, last_event_id, updated_at)
           VALUES ($1, $2::bigint, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             last_event_id = EXCLUDED.last_event_id,
             updated_at = NOW()`,
          [projectId, plan.consumeTo],
        );
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, milestonesWritten: 0, deduped: 0,
          quarantined: 0, halted: false, lastEventId: plan.consumeTo,
        };
      }

      for (const event of events) {
        if (event.projectId !== projectId) throw new Error('mixed_project_ids');
      }

      const projected = projectMilestoneEvents(events, { taskStatuses: new Map() });

      let milestonesWritten = 0;
      for (const write of projected.writes) {
        const id = `mem_${randomUUID().replace(/-/g, '')}`;
        const inserted = await client.query(
          `INSERT INTO memory_records (
             id, idempotency_key, project_id, project_slug, kind, content, evidence_ref,
             verification_level, trust_tier, session_id, metadata, created_at, updated_at
           ) VALUES ($1,$2,NULL,$3,'turn',$4,NULL,'informational','continuity',$5,$6::jsonb,NOW(),NOW())
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id`,
          [
            id,
            write.idempotencyKey,
            projectId,
            write.content,
            write.sessionId,
            JSON.stringify({
              source: 'milestone_worker',
              transitionKind: write.transitionKind,
              eventId: write.eventId,
              taskId: write.taskId,
              taskStatus: write.taskStatus,
              isPointer: write.isPointer,
              recordClass: 'continuity',
              claimsLivePass: false,
            }),
          ],
        );
        let recordId = inserted.rows[0]?.id ? String(inserted.rows[0].id) : '';
        if (!recordId) {
          // Deduped by idempotency_key — existing row, no new write.
          const existing = await client.query(
            'SELECT id FROM memory_records WHERE idempotency_key = $1',
            [write.idempotencyKey],
          );
          recordId = existing.rows[0]?.id ? String(existing.rows[0].id) : '';
        } else {
          // New row: acknowledge outbox as sent (matches memory-hybrid pattern).
          const outboxId = `mob_${randomUUID().replace(/-/g, '')}`;
          await client.query(
            `INSERT INTO memory_outbox (
               id, record_id, target, status, attempts, last_error, created_at, updated_at, sent_at
             ) VALUES ($1,$2,'postgres','sent',1,NULL,NOW(),NOW(),NOW())`,
            [outboxId, recordId],
          );
          milestonesWritten++;
        }
      }

      if (projected.lastEventId !== '0') {
        await client.query(
          `INSERT INTO milestone_projection_cursor (project_id, last_event_id, updated_at)
           VALUES ($1, $2::bigint, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             last_event_id = EXCLUDED.last_event_id,
             updated_at = NOW()`,
          [projectId, projected.lastEventId],
        );
      }

      await client.query('COMMIT');
      return {
        eventsProcessed: events.length,
        milestonesWritten,
        deduped: projected.deduped,
        quarantined: projected.quarantined,
        // A batch capped by `limit` leaves the rest of the settled range for
        // the next run: still work waiting, so not idle.
        halted: BigInt(projected.lastEventId) < BigInt(plan.consumeTo),
        lastEventId: projected.lastEventId,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);

  return result.ok
    ? { ok: true, ...result.value }
    : { ok: false, error: result.error };
}
