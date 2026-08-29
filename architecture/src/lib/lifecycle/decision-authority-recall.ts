import { withNousEventClient } from '../events/store.js';
import {
  authorityFromRow,
  EVENT_ID_RE,
  normalizeDecisionAuthorityRow,
  type DecisionAuthorityRow,
  type QueryClient,
} from './decision-rows.js';
import {
  resolveAuthorityChain,
  type StoredDecisionAuthority,
} from './invalidation.js';

export type DecisionAuthorityRecallResult =
  | {
      ok: true;
      requested: StoredDecisionAuthority;
      isActive: boolean;
      activeAuthority: StoredDecisionAuthority;
      predecessorChain: StoredDecisionAuthority[];
      supersedingDecision: StoredDecisionAuthority | null;
    }
  | { ok: false; error: string };

/** Read every currently active, ratified authority for one project. */
export async function recallActiveDecisionAuthorities(opts: {
  projectId: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<{ ok: true; authorities: DecisionAuthorityRow[] } | { ok: false; error: string }> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  const result = await withNousEventClient(async (client) => {
    const rows = await client.query(
      `SELECT * FROM decision_authority_store
       WHERE project_id = $1
         AND state = 'active'
         AND superseded_by_decision_id IS NULL
       ORDER BY decision_id ASC`,
      [opts.projectId],
    );
    return rows.rows.map((row) => normalizeDecisionAuthorityRow(row));
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);
  return result.ok ? { ok: true, authorities: result.value } : result;
}

export async function recallDecisionAuthority(opts: {
  projectId: string;
  decisionId: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<DecisionAuthorityRecallResult> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  if (!opts.decisionId) return { ok: false, error: 'missing_decision_id' };

  const result = await withNousEventClient(async (client) => {
    const rows = await client.query(
      'SELECT * FROM decision_authority_store WHERE project_id = $1',
      [opts.projectId],
    );
    return resolveAuthorityChain(
      rows.rows.map((row) => authorityFromRow(normalizeDecisionAuthorityRow(row))),
      opts.decisionId,
    );
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);

  if (!result.ok) return { ok: false, error: result.error };
  if (!result.value.ok) return result.value;
  return {
    ok: true,
    requested: result.value.decision,
    isActive: result.value.isActive,
    activeAuthority: result.value.activeAuthority,
    predecessorChain: result.value.predecessorChain,
    supersedingDecision: result.value.supersedingDecision,
  };
}

export type DecisionInvalidationDeadLetterRow = {
  projectId: string;
  eventId: string;
  reason: string;
};

/** Default page size for a dead-letter read when the caller names none. */
export const DEAD_LETTER_RECALL_DEFAULT_LIMIT = 100;
/** Hard ceiling: no caller may request an unbounded dead-letter read. */
export const DEAD_LETTER_RECALL_MAX_LIMIT = 500;

/**
 * Recall quarantined poison events for a project. A failed event remains
 * auditable with a bounded stable code — never raw payload/driver text or IDs.
 *
 * Bounded by default: a poison storm can quarantine an unbounded number of
 * events, so this read is always capped and never streams a project's whole
 * quarantine history into memory. `truncated` reports when rows were withheld,
 * so a caller can never mistake a capped page for the complete set. Ordering is
 * event_id ascending, making the capped page deterministic across calls.
 *
 * An out-of-range limit is rejected rather than clamped: silently returning
 * fewer rows than asked for is how a caller ends up trusting a partial audit.
 *
 * Keyset continuation: pass the previous page's `nextCursor` as `afterId` to
 * resume. The predicate is `dl.event_id > $after` on the numeric BIGINT column,
 * so paging is gap-free and duplicate-free even as new rows quarantine below the
 * cursor. `nextCursor` is the last returned row's event id, and ONLY when the
 * page is truncated — a complete page returns `null` so a caller never re-reads
 * an empty tail. The cursor is validated as a bare digit string (no sign, radix,
 * decimal, or whitespace) so it maps cleanly onto ::bigint and cannot smuggle
 * expression text into the predicate.
 *
 * ponytail: no retention/eviction policy — rows accumulate until an operator
 * removes them. Add a retention lane when E5's parent acceptance ratifies a
 * dead-letter retention contract.
 */
export async function recallDecisionInvalidationDeadLetters(opts: {
  projectId: string;
  limit?: number;
  afterId?: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<
  | { ok: true; deadLetters: DecisionInvalidationDeadLetterRow[]; truncated: boolean; nextCursor: string | null }
  | { ok: false; error: string }
> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  const limit = opts.limit ?? DEAD_LETTER_RECALL_DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DEAD_LETTER_RECALL_MAX_LIMIT) {
    return { ok: false, error: 'invalid_limit' };
  }
  if (opts.afterId !== undefined && !EVENT_ID_RE.test(opts.afterId)) {
    return { ok: false, error: 'invalid_cursor' };
  }
  const afterId = opts.afterId;
  const result = await withNousEventClient(async (client) => {
    // The table is aliased and ORDER BY is qualified as `dl.event_id` on
    // purpose. PostgreSQL resolves a bare ORDER BY name against the OUTPUT
    // column list first, so `event_id::text AS event_id` + `ORDER BY event_id`
    // sorts the TEXT projection: '10' < '2' < '3'. With a cap applied, that
    // does not merely reorder the page — it returns the wrong rows entirely.
    // Qualifying with the alias forces the numeric BIGINT column.
    //
    // One row over the cap distinguishes "exactly full" from "more remain".
    const sql = afterId === undefined
      ? `SELECT dl.project_id, dl.event_id::text AS event_id, dl.reason
         FROM decision_invalidation_dead_letters dl
         WHERE dl.project_id = $1
         ORDER BY dl.event_id ASC
         LIMIT $2`
      : `SELECT dl.project_id, dl.event_id::text AS event_id, dl.reason
         FROM decision_invalidation_dead_letters dl
         WHERE dl.project_id = $1
           AND dl.event_id > $2::bigint
         ORDER BY dl.event_id ASC
         LIMIT $3`;
    const params = afterId === undefined
      ? [opts.projectId, limit + 1]
      : [opts.projectId, afterId, limit + 1];
    const rows = await client.query(sql, params);
    const truncated = rows.rows.length > limit;
    const deadLetters = rows.rows.slice(0, limit).map((row): DecisionInvalidationDeadLetterRow => ({
      projectId: String(row.project_id),
      eventId: String(row.event_id),
      reason: String(row.reason),
    }));
    return {
      truncated,
      deadLetters,
      // A cursor only when rows were withheld — the last returned id resumes the walk.
      nextCursor: truncated ? deadLetters[deadLetters.length - 1].eventId : null,
    };
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);
  if (!result.ok) return result;
  return {
    ok: true,
    deadLetters: result.value.deadLetters,
    truncated: result.value.truncated,
    nextCursor: result.value.nextCursor,
  };
}
