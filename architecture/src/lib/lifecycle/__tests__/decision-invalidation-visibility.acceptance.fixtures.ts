/**
 * E5 acceptance: commit-visibility safety for the decision invalidation cursor,
 * on disposable PostgreSQL with real concurrent transactions.
 *
 * The defect this suite pins is invisible to any in-memory fake, because it is
 * a property of how PostgreSQL allocates BIGSERIAL ids:
 *
 *   `nous_events.id` defaults to nextval(), which is evaluated during INSERT —
 *   BEFORE the inserting transaction is assigned an xid and long before it
 *   commits. Allocation order and commit order are therefore independent. A
 *   writer can take id 10, stall, and commit after another writer takes id 11
 *   and commits. A worker reading "everything above the cursor" then sees 11,
 *   never 10, and advances the cursor to 11. When 10 finally commits it is
 *   below the cursor and is excluded from the authority graph FOREVER — no
 *   error, no dead letter, no retry. Silent permanent loss.
 *
 * The reachable form of that loss is a supersession whose predecessor is merely
 * not-yet-committed: it is indistinguishable from one whose predecessor does
 * not exist. Quarantining it as `unknown_predecessor` and advancing past it
 * turns transient invisibility into a permanent, auditable-but-wrong verdict —
 * and moves the cursor past the in-flight lower id on the way.
 *
 * What must hold: `unknown_predecessor` is treated as TRANSIENT. The batch
 * stops at that event with the cursor left BELOW it, so a later run reselects
 * it alongside the now-committed predecessor and converges. Deterministic
 * verdicts (malformed payload, cycles, conflicts) stay poison and are
 * dead-lettered so they cannot stall the lane.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import {
  UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS,
  projectPendingDecisionInvalidations,
  recallDecisionInvalidationDeadLetters,
} from '../decision-invalidation-worker.js';
import { parseRatifiedDecisionPayload } from '../invalidation.js';

export const ratified = (decisionId: string, extra: Record<string, unknown> = {}): unknown => ({
  decisionId,
  rationale: 'e5 acceptance',
  dependents: [],
  ...extra,
});

export async function insertDecisionEvent(
  client: pg.Client,
  projectId: string,
  payload: unknown,
): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO nous_events (
       project_id, event_type, event_class, source, payload, idempotency_key
     ) VALUES ($1, 'lifecycle:decision:ratified', 'DECISION_EVENT', 'acceptance', $2::jsonb, $3)
     RETURNING id::text AS id`,
    [projectId, JSON.stringify(payload), `${projectId}:${randomUUID()}`],
  );
  return String(rows[0].id);
}

/**
 * Run the worker until it stops making progress.
 *
 * The watermark is observe-then-consume: a run that first sees new events
 * records the watermark and consumes nothing, so a single call is never
 * enough to drain. Looping to quiescence is what a scheduler does anyway.
 * Returns the aggregate so callers can assert on totals.
 */
export async function drain(
  projectId: string,
  client: pg.Client,
  maxRuns = 12,
): Promise<{ applied: number; quarantined: number; halted: boolean; runs: number }> {
  let applied = 0;
  let quarantined = 0;
  let halted = false;
  let runs = 0;
  for (; runs < maxRuns; runs += 1) {
    const result = await projectPendingDecisionInvalidations({
      projectId, client: client as never, limit: 100,
    });
    assert.equal(result.ok, true, `worker failed: ${result.ok ? '' : result.error}`);
    if (!result.ok) break;
    applied += result.decisionsApplied;
    quarantined += result.quarantined;
    halted = result.halted;
    // Quiescent: no work done and nothing waiting.
    if (result.eventsProcessed === 0 && !result.halted) break;
  }
  return { applied, quarantined, halted, runs };
}

export async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM decision_invalidation_dead_letters WHERE project_id = $1',
    'DELETE FROM decision_dependency_edges WHERE project_id = $1',
    'DELETE FROM decision_authority_store WHERE project_id = $1',
    'DELETE FROM decision_invalidation_cursor WHERE project_id = $1',
    'DELETE FROM decision_invalidation_pending WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) {
    await client.query(sql, [projectId]).catch(() => undefined);
  }
}
