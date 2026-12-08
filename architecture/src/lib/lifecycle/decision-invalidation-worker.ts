/**
 * Task 3 — Decision invalidation worker (persistence seam).
 *
 * Schema DDL, SQL statements, and durable batch read/write helpers live in
 * `decision-invalidation-sql.ts`. All public symbols remain re-exported here
 * with zero public API changes.
 */

import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import {
  UNKNOWN_PREDECESSOR_HALT_EXPIRED,
  UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS,
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  type QueryClient,
} from './decision-rows.js';
import {
  advanceResumableInvalidation,
  MAX_INVALIDATIONS_PER_PASS,
  normalizeInvalidationPendingRow,
  openInvalidationRadius,
} from './decision-invalidation-frontier.js';
import { projectDecisionInvalidationEvents } from './decision-invalidation-plan.js';
import {
  ADVANCE_CURSOR_CLEAR_HALT_SQL,
  ADVANCE_CURSOR_GREATEST_SQL,
  CLEAR_HALT_STATE_SQL,
  DECISION_INVALIDATION_ADVISORY_LOCK_SQL,
  INSERT_DEAD_LETTER_SQL,
  PROBE_WATERMARK_SQL,
  SELECT_CURSOR_STATE_SQL,
  SELECT_OPEN_PENDING_SQL,
  SELECT_PENDING_EVENTS_SQL,
  UPSERT_HALT_STATE_SQL,
  UPSERT_WATERMARK_SQL,
  loadStoredState,
  writeBatch,
  writeInvalidatedEdges,
} from './decision-invalidation-sql.js';

export {
  authorityFromRow,
  AGGREGATE_ID_RE,
  decisionIdempotencyKey,
  edgeKey,
  EVENT_ID_RE,
  isTransientInvalidationFailure,
  normalizeDecisionAuthorityRow,
  normalizeDecisionEdgeRow,
  quarantineReason,
  UNKNOWN_PREDECESSOR_HALT_EXPIRED,
  UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS,
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  validDependentKind,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type DecisionDependencyEdgeState,
} from './decision-rows.js';

export {
  recallActiveDecisionAuthorities,
  recallDecisionAuthority,
  recallDecisionInvalidationDeadLetters,
  DEAD_LETTER_RECALL_DEFAULT_LIMIT,
  DEAD_LETTER_RECALL_MAX_LIMIT,
  type DecisionAuthorityRecallResult,
  type DecisionInvalidationDeadLetterRow,
} from './decision-authority-recall.js';

export { DECISION_INVALIDATION_SCHEMA_SQL } from './decision-invalidation-sql.js';

export {
  advanceResumableInvalidation,
  MAX_INVALIDATIONS_PER_PASS,
  normalizeInvalidationPendingNodeRow,
  normalizeInvalidationPendingRow,
  openInvalidationRadius,
  type InvalidationPendingNodeRow,
  type InvalidationPendingRow,
  type ResumableInvalidationPass,
} from './decision-invalidation-frontier.js';

export {
  planDecisionInvalidation,
  projectDecisionInvalidationEvents,
  type InvalidationPlan,
  type InvalidationWrites,
  type QuarantinedEvent,
  type RatifiedDecisionEventInput,
} from './decision-invalidation-plan.js';

export const DECISION_RATIFIED_EVENT_TYPE = 'lifecycle:decision:ratified' as const;
export const DECISION_EVENT_CLASS = 'DECISION_EVENT' as const;

export type DecisionInvalidationBatchResult =
  | {
      ok: true;
      eventsProcessed: number;
      decisionsApplied: number;
      deduped: number;
      quarantined: number;
      /** A transient failure stopped the batch early; the cursor stayed below that event. */
      halted: boolean;
      /**
       * §6 `invalidation_pending`: a blast radius exceeded this pass's bound and
       * is durably resumable. The cursor stays below its event until it closes.
       */
      invalidationPending: boolean;
      /** Dependents marked non-current by the resumable radius pass. */
      invalidated: number;
      lastEventId: string;
    }
  | { ok: false; error: string };

/**
 * Consume the next batch of ratified decision events for a project using the
 * worker-owned cursor. Serializes workers with an advisory lock, advances the
 * cursor only after authority/edge writes commit, and never touches
 * `nous_events.consumed_at`.
 */
export async function projectPendingDecisionInvalidations(opts: {
  projectId: string;
  databaseUrl?: string;
  limit?: number;
  /** Blast-radius ceiling for ONE pass. Distinct from `limit`, which caps events. */
  maxInvalidationsPerPass?: number;
  client?: QueryClient;
}): Promise<DecisionInvalidationBatchResult> {
  const projectId = opts.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const maxInvalidationsPerPass = Math.max(
    1,
    Math.min(opts.maxInvalidationsPerPass ?? MAX_INVALIDATIONS_PER_PASS, MAX_INVALIDATIONS_PER_PASS),
  );
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(DECISION_INVALIDATION_ADVISORY_LOCK_SQL);

      // --- §6 invalidation_pending: finish an OPEN radius before consuming any
      // new event.
      const openRows = await client.query(SELECT_OPEN_PENDING_SQL, [projectId]);
      if (openRows.rows.length > 0) {
        const open = normalizeInvalidationPendingRow(openRows.rows[0]);
        if (!open.ok) throw new Error(open.error);

        const continued = await advanceResumableInvalidation(client, {
          projectId,
          eventId: open.value.eventId,
          decisionId: open.value.decisionId,
          maxNodes: maxInvalidationsPerPass,
        });
        if (!continued.ok) throw new Error(continued.error);

        await writeInvalidatedEdges(client, continued.invalidated);
        if (!continued.invalidationPending) {
          await client.query(ADVANCE_CURSOR_GREATEST_SQL, [projectId, open.value.eventId]);
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: continued.invalidationPending ? 0 : 1,
          decisionsApplied: 0,
          deduped: 0,
          quarantined: 0,
          halted: false,
          invalidationPending: continued.invalidationPending,
          invalidated: continued.invalidated.length,
          lastEventId: continued.invalidationPending ? '0' : open.value.eventId,
        };
      }

      const cursorRows = await client.query(
        SELECT_CURSOR_STATE_SQL,
        [projectId, UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS],
      );
      const cursor = cursorRows.rows[0]?.last_event_id ?? '0';
      const storedWatermark = cursorRows.rows[0]?.watermark_event_id ?? '0';
      const observed = cursorRows.rows[0]?.watermark_snapshot_xmax ?? null;
      const haltedEventId = cursorRows.rows[0]?.halted_event_id ?? null;
      const haltedAttempts = Number(cursorRows.rows[0]?.halted_attempts ?? 0);
      const haltAgeExpired = cursorRows.rows[0]?.halt_age_expired === true;

      // Consume only up to a SETTLED watermark.
      const watermark = cursorRows.rows[0]?.settled === true ? storedWatermark : '0';

      // Re-observe only when the current watermark is fully drained.
      let pendingAbove = false;
      if (observed === null || BigInt(cursor) >= BigInt(storedWatermark)) {
        const probe = await client.query(
          PROBE_WATERMARK_SQL,
          [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE],
        );
        const nextWatermark = String(probe.rows[0]?.max_id ?? '0');
        pendingAbove = BigInt(nextWatermark) > BigInt(cursor);
        if (BigInt(nextWatermark) > BigInt(storedWatermark)) {
          await client.query(
            UPSERT_WATERMARK_SQL,
            [projectId, cursor, nextWatermark, probe.rows[0]?.xmax ?? null],
          );
        }
      } else {
        pendingAbove = true;
      }

      if (BigInt(watermark) <= BigInt(cursor)) {
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: pendingAbove, invalidationPending: false,
          invalidated: 0, lastEventId: cursor,
        };
      }

      const selected = await client.query(
        SELECT_PENDING_EVENTS_SQL,
        [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE, cursor, watermark, limit],
      );
      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        if (BigInt(watermark) > BigInt(cursor)) {
          await client.query(ADVANCE_CURSOR_CLEAR_HALT_SQL, [projectId, watermark]);
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: false, invalidationPending: false,
          invalidated: 0, lastEventId: watermark,
        };
      }

      for (const event of events) {
        if (event.projectId !== projectId) throw new Error('mixed_project_ids');
      }
      const stored = await loadStoredState(client, projectId);
      const writes = projectDecisionInvalidationEvents(events, stored, {
        maxInvalidationsPerEvent: maxInvalidationsPerPass,
      });
      await writeBatch(client, projectId, writes);

      if (writes.openRadius) {
        const opened = await openInvalidationRadius(client, {
          projectId,
          eventId: writes.openRadius.eventId,
          decisionId: writes.openRadius.decisionId,
        });
        if (!opened.ok) throw new Error(opened.error);
        const first = await advanceResumableInvalidation(client, {
          projectId,
          eventId: writes.openRadius.eventId,
          decisionId: writes.openRadius.decisionId,
          maxNodes: maxInvalidationsPerPass,
        });
        if (!first.ok) throw new Error(first.error);
        await writeInvalidatedEdges(client, first.invalidated);

        if (!first.invalidationPending) {
          await client.query(ADVANCE_CURSOR_GREATEST_SQL, [projectId, writes.openRadius.eventId]);
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length
            - (first.invalidationPending ? 1 : 0),
          decisionsApplied: writes.applied,
          deduped: writes.deduped,
          quarantined: writes.quarantined.length,
          halted: false,
          invalidationPending: first.invalidationPending,
          invalidated: writes.edgeInvalidations.length + first.invalidated.length,
          lastEventId: first.invalidationPending ? writes.lastEventId : writes.openRadius.eventId,
        };
      }

      if (writes.halted) {
        const stuckEventId = events
          .map((event) => event.id)
          .filter((id) => BigInt(id) > BigInt(writes.lastEventId))
          .sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1))[0];

        const sameEvent = haltedEventId !== null && stuckEventId === haltedEventId;
        const nextAttempts = sameEvent ? haltedAttempts + 1 : 1;
        const attemptsExpired = nextAttempts >= UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS;
        const ageExpired = sameEvent && haltAgeExpired;

        if (attemptsExpired || ageExpired) {
          await client.query(
            INSERT_DEAD_LETTER_SQL,
            [projectId, stuckEventId, UNKNOWN_PREDECESSOR_HALT_EXPIRED],
          );
          await client.query(ADVANCE_CURSOR_CLEAR_HALT_SQL, [projectId, stuckEventId]);
          await client.query('COMMIT');
          return {
            eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length + 1,
            decisionsApplied: writes.applied,
            deduped: writes.deduped,
            quarantined: writes.quarantined.length + 1,
            halted: false,
            invalidationPending: false,
            invalidated: writes.edgeInvalidations.length,
            lastEventId: stuckEventId,
          };
        }

        await client.query(
          UPSERT_HALT_STATE_SQL,
          [projectId, writes.lastEventId, stuckEventId, nextAttempts, sameEvent],
        );
        await client.query('COMMIT');
        return {
          eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length,
          decisionsApplied: writes.applied,
          deduped: writes.deduped,
          quarantined: writes.quarantined.length,
          halted: true,
          invalidationPending: false,
          invalidated: writes.edgeInvalidations.length,
          lastEventId: writes.lastEventId,
        };
      }

      if (haltedEventId !== null) {
        await client.query(CLEAR_HALT_STATE_SQL, [projectId]);
      }
      await client.query('COMMIT');
      return {
        eventsProcessed: events.length,
        decisionsApplied: writes.applied,
        deduped: writes.deduped,
        quarantined: writes.quarantined.length,
        halted: writes.halted,
        invalidationPending: false,
        invalidated: writes.edgeInvalidations.length,
        lastEventId: writes.lastEventId,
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
