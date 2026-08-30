import {
  applySupersession,
  parseRatifiedDecisionPayload,
  type DecisionDependencyEdge,
} from './invalidation.js';
import type { StoredNousEvent } from '../events/types.js';
import {
  authorityFromRow,
  decisionIdempotencyKey,
  edgeKey,
  EVENT_ID_RE,
  isTransientInvalidationFailure,
  quarantineReason,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
} from './decision-rows.js';
import type { InvalidationPendingRow } from './decision-invalidation-frontier.js';

export type RatifiedDecisionEventInput = {
  eventId: string;
  projectId: string;
  payload: unknown;
};

export type InvalidationWrites = {
  /** Newly active replacement authority to upsert. */
  authority: DecisionAuthorityRow;
  /** Immediate predecessor(s) to mark superseded (by the replacement). */
  predecessorsSuperseded: Array<{ decisionId: string; supersededByDecisionId: string }>;
  /** New dependency edges declared by the replacement (active). */
  edges: DecisionDependencyEdgeRow[];
  /** Graph-reachable dependents to mark stale_requires_revalidation. */
  invalidated: DecisionDependencyEdgeRow[];
};

/** A poison event quarantined by the batch projection: bounded stable code only. */
export type QuarantinedEvent = {
  eventId: string;
  reason: string;
};

export type InvalidationPlan =
  | { ok: true; deduped: boolean; writes: InvalidationWrites | null }
  | { ok: false; error: string };

/**
 * Pure, replay-idempotent plan for one ratified decision event against the
 * current authority + edge state. Unknown predecessor, self-supersession,
 * and chain cycles fail closed. Replaying an already-applied event returns
 * `deduped: true` with no writes.
 */
export function planDecisionInvalidation(
  input: RatifiedDecisionEventInput,
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
): InvalidationPlan {
  if (!input.projectId) return { ok: false, error: 'missing_project_id' };
  if (!EVENT_ID_RE.test(input.eventId)) return { ok: false, error: 'invalid_event_id' };

  const parsed = parseRatifiedDecisionPayload(input.payload);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const decision = parsed.decision;

  const existing = state.authorities.find((item) => item.decisionId === decision.decisionId);
  if (existing) {
    if (existing.eventId === input.eventId) return { ok: true, deduped: true, writes: null };
    return { ok: false, error: `decision_id_conflict:${decision.decisionId}` };
  }

  const idempotencyKey = decisionIdempotencyKey(input.projectId, decision.decisionId);
  const projectId = input.projectId;
  const activeEdges = (deps: DecisionDependencyEdge[]): DecisionDependencyEdgeRow[] =>
    deps.map((edge) => ({ ...edge, projectId, state: 'active' as const }));

  if (!decision.supersedesId) {
    const edges = activeEdges(decision.dependents);
    return {
      ok: true,
      deduped: false,
      writes: {
        authority: {
          projectId,
          decisionId: decision.decisionId,
          eventId: input.eventId,
          idempotencyKey,
          supersedesDecisionId: null,
          supersededByDecisionId: null,
          state: 'active',
          rationale: decision.rationale,
        },
        predecessorsSuperseded: [],
        edges,
        invalidated: [],
      },
    };
  }

  const applied = applySupersession({
    decisions: state.authorities.map(authorityFromRow),
    edges: state.edges,
    replacement: decision,
    eventId: input.eventId,
  });
  if (!applied.ok) return { ok: false, error: applied.error };

  const edges = activeEdges(decision.dependents);
  const invalidated = applied.invalidated.map((edge) => ({
    ...edge,
    projectId,
    state: 'stale_requires_revalidation' as const,
  }));

  return {
    ok: true,
    deduped: false,
    writes: {
      authority: {
        projectId,
        decisionId: applied.replacement.decisionId,
        eventId: applied.replacement.eventId,
        idempotencyKey,
        supersedesDecisionId: applied.replacement.supersedesDecisionId,
        supersededByDecisionId: null,
        state: 'active',
        rationale: applied.replacement.rationale,
      },
      predecessorsSuperseded: [{
        decisionId: applied.predecessor.decisionId,
        supersededByDecisionId: applied.replacement.decisionId,
      }],
      edges,
      invalidated,
    },
  };
}

function applyWritesToState(
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
  writes: InvalidationWrites,
): void {
  const authorityIndex = state.authorities.findIndex((item) => item.decisionId === writes.authority.decisionId);
  if (authorityIndex >= 0) state.authorities[authorityIndex] = writes.authority;
  else state.authorities.push(writes.authority);

  for (const mark of writes.predecessorsSuperseded) {
    const predecessor = state.authorities.find((item) => item.decisionId === mark.decisionId);
    if (predecessor) {
      predecessor.state = 'superseded';
      predecessor.supersededByDecisionId = mark.supersededByDecisionId;
    }
  }

  for (const edge of [...writes.edges, ...writes.invalidated]) {
    const key = edgeKey(edge);
    const index = state.edges.findIndex((item) => edgeKey(item) === key);
    if (index >= 0) state.edges[index] = edge;
    else state.edges.push(edge);
  }
}

/**
 * Project a batch of stored decision events (already ordered by ledger id)
 * into planned authority/edge writes. Pure and replay-safe: applies each
 * event to the running in-memory state so that a batch containing both a
 * predecessor and its replacement converges.
 *
 * A deterministically poison event (malformed payload, dependency cycle, id
 * conflict) is quarantined with a bounded stable code — never raw
 * payload/driver text or IDs. The cursor still advances past it so later valid
 * events are not permanently stalled, and their blast radius is never silently
 * truncated: quarantine isolates the poison event only.
 *
 * A TRANSIENT failure (`unknown_predecessor`) instead sets `halted` and stops
 * the batch at that event, leaving `lastEventId` below it. Writes already
 * accumulated stay valid and must still be committed; the halted event is
 * retried by a later run once the missing lower id becomes visible.
 */
export function projectDecisionInvalidationEvents(
  events: StoredNousEvent[],
  initial: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] },
  bounds: {
    /**
     * §6 blast-radius ceiling for ONE event. An exceeded radius is NOT a
     * failure: the batch stops at that event with a resumable frontier, exactly
     * as a transient halt stops it with the cursor below.
     */
    maxInvalidationsPerEvent?: number;
  } = {},
): {
  authorityWrites: DecisionAuthorityRow[];
  predecessorMarks: Array<{ decisionId: string; supersededByDecisionId: string }>;
  edgeActivations: DecisionDependencyEdgeRow[];
  edgeInvalidations: DecisionDependencyEdgeRow[];
  quarantined: QuarantinedEvent[];
  state: { authorities: DecisionAuthorityRow[]; edges: DecisionDependencyEdgeRow[] };
  applied: number;
  deduped: number;
  /** True when a transient failure stopped the batch early, leaving the cursor below that event. */
  halted: boolean;
  /**
   * A radius that exceeded the per-event bound. The batch stopped at its event
   * with `lastEventId` BELOW it, and this frontier must be persisted so a later
   * pass finishes the remaining dependents.
   */
  openRadius: InvalidationPendingRow | null;
  lastEventId: string;
} {
  const state = {
    authorities: initial.authorities.map((item) => ({ ...item })),
    edges: initial.edges.map((item) => ({ ...item })),
  };
  const authorityWrites: DecisionAuthorityRow[] = [];
  const predecessorMarks: Array<{ decisionId: string; supersededByDecisionId: string }> = [];
  const edgeActivations: DecisionDependencyEdgeRow[] = [];
  const edgeInvalidations: DecisionDependencyEdgeRow[] = [];
  const quarantined: QuarantinedEvent[] = [];
  let applied = 0;
  let deduped = 0;
  let halted = false;
  let openRadius: InvalidationPendingRow | null = null;
  let lastEventId = '0';
  /** The cursor position BEFORE the event being processed, for an open radius. */
  let previousEventId = '0';

  for (const event of [...events].sort((left, right) =>
    BigInt(left.id) < BigInt(right.id) ? -1 : BigInt(left.id) > BigInt(right.id) ? 1 : 0)) {
    const plan = planDecisionInvalidation(
      { eventId: event.id, projectId: event.projectId ?? '', payload: event.payload },
      state,
    );
    if (!plan.ok) {
      const reason = quarantineReason(plan.error);
      if (isTransientInvalidationFailure(reason)) {
        // Not a verdict — the predecessor may simply not be committed yet
        // (BIGSERIAL ids are allocated before commit; see the module header).
        // Halt HERE, leaving the cursor below this event, so a later run
        // reselects it once the lower id becomes visible. Everything applied
        // earlier in this batch still commits.
        halted = true;
        break;
      }
      // Deterministic failure: quarantine with a bounded stable code (no
      // IDs/paths) and advance past it. Later valid events in the same batch
      // still process — the blast radius of a later valid supersession is
      // never silently truncated by an earlier poison event.
      quarantined.push({ eventId: event.id, reason });
      lastEventId = event.id;
      continue;
    }
    if (plan.deduped) {
      deduped++;
      lastEventId = event.id;
      continue;
    }
    const writes = plan.writes as InvalidationWrites;
    applyWritesToState(state, writes);
    authorityWrites.push(writes.authority);
    predecessorMarks.push(...writes.predecessorsSuperseded);
    edgeActivations.push(...writes.edges);
    edgeInvalidations.push(...writes.invalidated);
    applied++;
    lastEventId = event.id;

    // §6: the radius this event produced exceeded the per-event bound. The
    // event's own authority/edge writes stay — they are what the resumable
    // passes traverse FROM — but the batch stops here with `lastEventId` below
    // this event, so its cursor cannot advance until the radius closes.
    //
    // Deliberately checked AFTER the exhaustive plan rather than replacing it:
    // the pure planner is unbounded, so a radius that fits is applied whole in
    // one pass and only an oversize one pays for continuation.
    //
    // The exhaustive marks are DROPPED rather than truncated. Writing them would
    // be exactly the unbounded write set the budget exists to prevent; the
    // durable frontier's own bounded passes mark every one of them instead, so
    // nothing is lost — only deferred.
    const maxNodes = bounds.maxInvalidationsPerEvent;
    if (maxNodes !== undefined && writes.invalidated.length > maxNodes
      && writes.authority.supersedesDecisionId !== null) {
      edgeInvalidations.length -= writes.invalidated.length;
      openRadius = {
        projectId: writes.authority.projectId,
        eventId: event.id,
        decisionId: writes.authority.supersedesDecisionId,
      };
      lastEventId = previousEventId;
      break;
    }
    previousEventId = event.id;
  }

  return {
    authorityWrites,
    predecessorMarks,
    edgeActivations,
    edgeInvalidations,
    quarantined,
    state,
    applied,
    deduped,
    halted,
    openRadius,
    lastEventId,
  };
}
