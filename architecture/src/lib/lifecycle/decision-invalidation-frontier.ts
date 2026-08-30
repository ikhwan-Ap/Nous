import {
  planFrontierStep,
  validDependentId,
  STALE_REQUIRES_REVALIDATION,
  type FrontierEdgeCursor,
} from './invalidation.js';
import {
  AGGREGATE_ID_RE,
  EVENT_ID_RE,
  normalizeDecisionEdgeRow,
  validDependentKind,
  type DecisionDependencyEdgeRow,
  type QueryClient,
} from './decision-rows.js';

/**
 * Durable §6 `invalidation_pending` frontier for ONE open blast radius.
 *
 * One row per project because the lane consumes one project's events serially
 * under an advisory lock and refuses to advance its cursor past an event whose
 * radius is still open — so two open radii cannot coexist.
 *
 * Bounded metadata only: an event id and a decision id. No payload, prose, or
 * driver text.
 */
export type InvalidationPendingRow = {
  projectId: string;
  eventId: string;
  decisionId: string;
};

/**
 * One decision inside an open radius, with its per-node adjacency keyset.
 *
 * `state` is §6's visited identity set: `pending` rows are the frontier and
 * `visited` rows are already expanded and never expanded again. `cursor` is
 * non-null only for a node whose adjacency is wider than one pass budget.
 */
export type InvalidationPendingNodeRow = {
  projectId: string;
  eventId: string;
  decisionId: string;
  state: 'pending' | 'visited';
  cursor: FrontierEdgeCursor | null;
};

/**
 * Ceiling on ONE PASS's write set. Deliberately NOT a ceiling on the radius.
 *
 * §6 bounds "maximum nodes per batch"; the radius itself may be any finite
 * size, and capping it would mean a project with a legitimately wide dependency
 * graph could never finish invalidating — the exact failure this lane's
 * normalized frontier exists to prevent.
 */
export const MAX_INVALIDATIONS_PER_PASS = 200;

/**
 * Read one durable frontier row, failing closed on malformed durable state.
 *
 * A corrupt frontier must never read as "nothing left to traverse": that would
 * silently drop the unreached half of a blast radius and leave those dependents
 * readable as current forever. Returning an error instead keeps the cursor
 * parked below the event until an operator resolves it.
 */
export function normalizeInvalidationPendingRow(
  row: Record<string, unknown>,
): { ok: true; value: InvalidationPendingRow } | { ok: false; error: string } {
  const projectId = typeof row.project_id === 'string' ? row.project_id : '';
  const eventId = row.event_id === null || row.event_id === undefined ? '' : String(row.event_id);
  const decisionId = typeof row.decision_id === 'string' ? row.decision_id : '';
  if (!projectId || !EVENT_ID_RE.test(eventId) || !AGGREGATE_ID_RE.test(decisionId)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  return { ok: true, value: { projectId, eventId, decisionId } };
}

/**
 * Read one frontier node row, failing closed for the same reason.
 *
 * A half-written keyset is refused rather than repaired: resuming from a forged
 * boundary would skip every edge between the real position and the forged one,
 * and those dependents would stay readable as current with no trace.
 */
export function normalizeInvalidationPendingNodeRow(
  row: Record<string, unknown>,
): { ok: true; value: InvalidationPendingNodeRow } | { ok: false; error: string } {
  const projectId = typeof row.project_id === 'string' ? row.project_id : '';
  const eventId = row.event_id === null || row.event_id === undefined ? '' : String(row.event_id);
  const decisionId = typeof row.decision_id === 'string' ? row.decision_id : '';
  const state = row.state;
  const kind = row.cursor_dependent_kind ?? null;
  const dependentId = row.cursor_dependent_id ?? null;

  // A frontier node names something to EXPAND, and expansion queries the edge
  // table by `decision_id` — a column every writer fills with an id Nous minted
  // under the strict charset. planFrontierStep therefore only ever discovers
  // conforming ids, so demanding the strict rule here cannot refuse a row this
  // worker wrote. It stays strict because a non-conforming node row would be
  // genuinely corrupt rather than merely unusual.
  if (!projectId || !EVENT_ID_RE.test(eventId) || !AGGREGATE_ID_RE.test(decisionId)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  if (state !== 'pending' && state !== 'visited') {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  // Either both keyset columns name an edge or neither does; a half-set
  // position is corrupt state, not a resumable one.
  if ((kind === null) !== (dependentId === null)) {
    return { ok: false, error: 'corrupt_invalidation_pending' };
  }
  let cursor: FrontierEdgeCursor | null = null;
  if (kind !== null && dependentId !== null) {
    if (!validDependentKind(kind)) return { ok: false, error: 'corrupt_invalidation_pending' };
    // The keyset names a DEPENDENT, so it is bound by the ingest id rule rather
    // than the decision-id charset — a stricter check here would refuse to
    // resume a radius stopped on a legitimately-stored id and pin the cursor.
    if (!validDependentId(dependentId)) {
      return { ok: false, error: 'corrupt_invalidation_pending' };
    }
    cursor = { dependentKind: kind, dependentId };
  }
  return { ok: true, value: { projectId, eventId, decisionId, state, cursor } };
}

export type ResumableInvalidationPass =
  | {
      ok: true;
      /** Dependents this pass marked. Never longer than the declared budget. */
      invalidated: DecisionDependencyEdgeRow[];
      /** True while the radius is INCOMPLETE and the cursor must not advance. */
      invalidationPending: boolean;
    }
  | { ok: false; error: string };

/**
 * Advance ONE open blast radius by at most `maxNodes` edge marks.
 *
 * This is the §6 `invalidation_pending` path, and it is deliberately separate
 * from `planDecisionInvalidation`: that function computes an EXHAUSTIVE radius
 * and fails closed when a caller-supplied bound is exceeded, which is correct
 * for a supersession that must know its whole blast radius before it commits.
 * A worker pass instead marks what fits, records where it stopped, and reports
 * the radius still open — "affected dependents cannot remain current merely
 * because traversal is incomplete".
 *
 * WHY THIS READS THE DATABASE INSTEAD OF TAKING AN EDGE ARRAY.
 *
 * An in-memory variant would have to load every edge in the project first,
 * which is precisely the unbounded work the pass budget exists to prevent — the
 * bound would apply only to what was WRITTEN, never to what was read. Paging
 * one node's adjacency through an indexed keyset query is what makes both sides
 * bounded, so this function owns its own reads.
 *
 * TERMINATION. Each iteration either marks at least one edge, or exhausts a
 * node's adjacency and moves it from `pending` to `visited`. A node reaches
 * `visited` exactly once (the frontier table's primary key enforces it), and
 * cycles are broken by that same set rather than by a separate check. So the
 * traversal terminates for every finite graph, across any number of passes, and
 * the union of all passes equals the exhaustive walk.
 *
 * Fails closed on corrupt frontier state and on a malformed adjacency row.
 * Re-marking an edge already stale is idempotent (the writes upsert), so a pass
 * replayed after a crash converges rather than duplicating work.
 */
export async function advanceResumableInvalidation(
  client: QueryClient,
  input: {
    projectId: string;
    eventId: string;
    decisionId: string;
    maxNodes: number;
  },
): Promise<ResumableInvalidationPass> {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };
  if (!AGGREGATE_ID_RE.test(input.decisionId)) return { ok: false, error: 'invalid_decision_id' };
  if (!Number.isSafeInteger(input.maxNodes) || input.maxNodes < 1
    || input.maxNodes > MAX_INVALIDATIONS_PER_PASS) {
    return { ok: false, error: 'invalid_traversal_bounds' };
  }

  const { projectId, eventId, decisionId, maxNodes } = input;
  const invalidated: DecisionDependencyEdgeRow[] = [];
  let budget = maxNodes;

  while (budget > 0) {
    // Claim the next frontier node. Deterministic by decision_id so two passes
    // over identical state do identical work, and FOR UPDATE because a second
    // worker must not expand the same node concurrently.
    const nodeRows = await client.query(
      `SELECT project_id, event_id::text AS event_id, decision_id, state,
              cursor_dependent_kind, cursor_dependent_id
         FROM decision_invalidation_pending_nodes
        WHERE project_id = $1::text AND event_id = $2::bigint AND state = 'pending'
        ORDER BY decision_id ASC
        LIMIT 1
        FOR UPDATE`,
      [projectId, eventId],
    );
    if (nodeRows.rows.length === 0) {
      // Frontier drained: the radius is closed. Dropping the root cascades the
      // node rows away, so no orphan frontier can outlive its radius.
      await client.query(
        'DELETE FROM decision_invalidation_pending WHERE project_id = $1::text',
        [projectId],
      );
      return { ok: true, invalidated, invalidationPending: false };
    }

    const node = normalizeInvalidationPendingNodeRow(nodeRows.rows[0]);
    if (!node.ok) return { ok: false, error: node.error };
    // A frontier row belonging to another radius must never be walked as if it
    // were this one; it would mark the wrong dependents.
    if (node.value.eventId !== eventId) {
      return { ok: false, error: 'invalidation_pending_mismatch' };
    }

    // One adjacency page, resumed from this node's keyset. `budget + 1` rows are
    // fetched so "there is more" is known without a second query; the extra row
    // is never marked. Ordering matches the edge primary key's (dependent_kind,
    // dependent_id) prefix, so the keyset predicate walks the index in order.
    const cursor = node.value.cursor;
    const pageRows = cursor === null
      ? await client.query(
          `SELECT project_id, dependent_kind, dependent_id, decision_id, state
             FROM decision_dependency_edges
            WHERE project_id = $1::text AND decision_id = $2::text
              AND length(dependent_id) BETWEEN 1 AND 160
            ORDER BY dependent_kind ASC, dependent_id ASC
            LIMIT $3`,
          [projectId, node.value.decisionId, budget + 1],
        )
      : await client.query(
          `SELECT project_id, dependent_kind, dependent_id, decision_id, state
             FROM decision_dependency_edges
            WHERE project_id = $1::text AND decision_id = $2::text
              AND length(dependent_id) BETWEEN 1 AND 160
              AND (dependent_kind, dependent_id) > ($3::text, $4::text)
            ORDER BY dependent_kind ASC, dependent_id ASC
            LIMIT $5`,
          [projectId, node.value.decisionId, cursor.dependentKind, cursor.dependentId, budget + 1],
        );

    const step = planFrontierStep({
      page: pageRows.rows.map((row) => normalizeDecisionEdgeRow(row)),
      budget,
    });
    if (!step.ok) return { ok: false, error: step.error };

    for (const mark of step.marks) {
      invalidated.push({
        dependentKind: mark.dependentKind,
        dependentId: mark.dependentId,
        decisionId: mark.decisionId,
        projectId,
        state: STALE_REQUIRES_REVALIDATION,
      });
    }
    budget -= step.marks.length;

    // Every decision-kind dependent found becomes a frontier node. ON CONFLICT
    // DO NOTHING is the cycle guard AND the visited guard in one: a decision
    // already recorded — pending or visited — is never re-admitted, so a cycle
    // cannot reopen a node a previous pass finished.
    for (const discovered of step.discovered) {
      await client.query(
        `INSERT INTO decision_invalidation_pending_nodes
           (project_id, event_id, decision_id, state)
         VALUES ($1::text, $2::bigint, $3::text, 'pending')
         ON CONFLICT (project_id, event_id, decision_id) DO NOTHING`,
        [projectId, eventId, discovered],
      );
    }

    if (step.cursor === null) {
      // Adjacency exhausted: the node joins the visited identity set and its
      // keyset is cleared, so it is never expanded again.
      await client.query(
        `UPDATE decision_invalidation_pending_nodes
            SET state = 'visited', cursor_dependent_kind = NULL,
                cursor_dependent_id = NULL, updated_at = NOW()
          WHERE project_id = $1::text AND event_id = $2::bigint AND decision_id = $3::text`,
        [projectId, eventId, node.value.decisionId],
      );
    } else {
      // Stopped MID-ADJACENCY. The node stays pending with a keyset position so
      // the next pass resumes strictly after the last edge actually marked.
      await client.query(
        `UPDATE decision_invalidation_pending_nodes
            SET cursor_dependent_kind = $4::text, cursor_dependent_id = $5::text,
                updated_at = NOW()
          WHERE project_id = $1::text AND event_id = $2::bigint AND decision_id = $3::text`,
        [projectId, eventId, node.value.decisionId, step.cursor.dependentKind, step.cursor.dependentId],
      );
    }
  }

  // Budget spent with frontier work still outstanding. Report the radius open so
  // the caller holds the cursor below its event.
  const remaining = await client.query(
    `SELECT 1 FROM decision_invalidation_pending_nodes
      WHERE project_id = $1::text AND event_id = $2::bigint AND state = 'pending'
      LIMIT 1`,
    [projectId, eventId],
  );
  if (remaining.rows.length === 0) {
    await client.query(
      'DELETE FROM decision_invalidation_pending WHERE project_id = $1::text',
      [projectId],
    );
    return { ok: true, invalidated, invalidationPending: false };
  }
  await client.query(
    `UPDATE decision_invalidation_pending SET updated_at = NOW() WHERE project_id = $1::text`,
    [projectId],
  );
  return { ok: true, invalidated, invalidationPending: true };
}

/**
 * Open a radius: record its root and seed the frontier with the superseded
 * decision. Idempotent, so a replayed pass re-opens the same radius rather than
 * a second one.
 */
export async function openInvalidationRadius(
  client: QueryClient,
  input: { projectId: string; eventId: string; decisionId: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };
  if (!AGGREGATE_ID_RE.test(input.decisionId)) return { ok: false, error: 'invalid_decision_id' };

  await client.query(
    `INSERT INTO decision_invalidation_pending (project_id, event_id, decision_id, updated_at)
     VALUES ($1::text, $2::bigint, $3::text, NOW())
     ON CONFLICT (project_id) DO UPDATE SET
       event_id = EXCLUDED.event_id,
       decision_id = EXCLUDED.decision_id,
       updated_at = NOW()`,
    [input.projectId, input.eventId, input.decisionId],
  );
  // The root decision itself is never a dependent of the radius, only its
  // expansion origin, so it is seeded pending rather than marked.
  await client.query(
    `INSERT INTO decision_invalidation_pending_nodes
       (project_id, event_id, decision_id, state)
     VALUES ($1::text, $2::bigint, $3::text, 'pending')
     ON CONFLICT (project_id, event_id, decision_id) DO NOTHING`,
    [input.projectId, input.eventId, input.decisionId],
  );
  return { ok: true };
}
