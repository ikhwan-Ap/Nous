/**
 * Task 3 — Decision invalidation worker (persistence seam).
 *
 * This module is the ONLY place that turns ratified decision events
 * (`lifecycle:decision:ratified`, event_class DECISION_EVENT) into
 * authoritative decision state and dependency-invalidation writes.
 *
 * Contracts enforced here:
 *  - LLM extraction stays candidate-only. Nothing in this module reads
 *    decision_candidates; only events already persisted in the immutable
 *    nous_events ledger may activate/supersede authority.
 *  - Stable, domain-derived idempotency: the authority row key is
 *    `decision-ratified:<projectId>:<decisionId>` — never timestamps or
 *    randomness. Replays are inert.
 *  - A worker-owned per-project cursor (`decision_invalidation_cursor`)
 *    is the only position. The shared `nous_events.consumed_at` column
 *    is NEVER consumed or written here.
 *  - Deterministic failures (malformed payload, dependency/supersession
 *    cycle, id conflict) fail closed per event: the event is quarantined
 *    with a bounded stable code and the cursor advances past it, so one
 *    poison event cannot stall the project's whole stream.
 *  - An unknown predecessor is NOT deterministic — see the commit-visibility
 *    note below — so it halts the batch instead, leaving the cursor below
 *    the event. Infrastructure errors still roll the batch back.
 *  - A SUPERSEDES transition marks exactly the graph-reachable dependents
 *    `stale_requires_revalidation` and never deletes history.
 *
 * Commit visibility (the settled watermark):
 *   `nous_events.id` is BIGSERIAL, and nextval() is evaluated during INSERT —
 *   before the inserting transaction is assigned an xid and long before it
 *   commits. Id allocation order is therefore INDEPENDENT of commit order: a
 *   writer can take id 10, stall, and commit after another writer takes id 11
 *   and commits. A reader selecting `id > cursor` then sees 11 without ever
 *   seeing 10, advances the cursor to 11, and when 10 commits it lands below
 *   the cursor and is excluded from the graph forever — silently.
 *
 *   This is not confined to supersession chains. An event nothing in the
 *   batch references cannot be noticed as missing by any consistency check,
 *   so per-event reasoning cannot close the gap. The worker therefore never
 *   consumes the live tail. It records a watermark — the highest visible id
 *   plus pg_snapshot_xmax at that instant — and consumes only up to it once
 *   pg_snapshot_xmin has reached that xmax, proving every transaction then in
 *   flight has ended. No id at or below a settled watermark can still appear,
 *   so absence below it is stable. An unsettled watermark is never
 *   re-observed, or a steady write stream would reset the settle clock and
 *   starve the lane.
 *
 *   `unknown_predecessor` remains classified TRANSIENT on top of that. The
 *   watermark makes a missing predecessor genuinely absent rather than merely
 *   invisible, but batches are bounded by `limit`, so a predecessor can still
 *   sit in the next batch. Halting (cursor left below the event) is the
 *   cheap, always-correct response; the run's earlier writes still commit.
 *
 * ponytail: a supersession whose predecessor never arrives at all (bad
 *   reference, or a producer that crashed after allocating an id) halts that
 *   project's lane indefinitely rather than failing loudly. The lane stalls
 *   visibly — `halted` is reported and the cursor stops advancing — instead
 *   of losing data, which is the right direction, but it is not a
 *   stall-detection contract. Add a bounded halt-age or attempt count that
 *   escalates to quarantine when E5's parent acceptance ratifies one.
 */

import {
  applySupersession,
  DECISION_DEPENDENT_KINDS,
  parseRatifiedDecisionPayload,
  resolveAuthorityChain,
  STALE_REQUIRES_REVALIDATION,
  type DecisionDependencyEdge,
  type DecisionDependentKind,
  type StaleDependent,
  type StoredDecisionAuthority,
} from './invalidation.js';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';

export const DECISION_RATIFIED_EVENT_TYPE = 'lifecycle:decision:ratified' as const;
export const DECISION_EVENT_CLASS = 'DECISION_EVENT' as const;

export const DECISION_INVALIDATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS decision_authority_store (
  project_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'superseded')),
  supersedes_decision_id TEXT,
  superseded_by_decision_id TEXT,
  rationale TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, decision_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_authority_idempotency
  ON decision_authority_store (project_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_decision_authority_state
  ON decision_authority_store (project_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_decision_authority_supersedes
  ON decision_authority_store (project_id, supersedes_decision_id)
  WHERE supersedes_decision_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decision_authority_superseded_by
  ON decision_authority_store (project_id, superseded_by_decision_id)
  WHERE superseded_by_decision_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS decision_dependency_edges (
  project_id TEXT NOT NULL,
  dependent_kind TEXT NOT NULL CHECK (dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge')),
  dependent_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'stale_requires_revalidation')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, dependent_kind, dependent_id, decision_id)
);
CREATE INDEX IF NOT EXISTS idx_decision_dependency_edges_decision
  ON decision_dependency_edges (project_id, decision_id, state);
CREATE INDEX IF NOT EXISTS idx_decision_dependency_edges_dependent
  ON decision_dependency_edges (project_id, dependent_kind, dependent_id, state);
CREATE TABLE IF NOT EXISTS decision_invalidation_cursor (
  project_id TEXT PRIMARY KEY,
  last_event_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE decision_invalidation_cursor
  ADD COLUMN IF NOT EXISTS watermark_event_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watermark_snapshot_xmax xid8,
  ADD COLUMN IF NOT EXISTS halted_event_id BIGINT,
  ADD COLUMN IF NOT EXISTS halted_first_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS halted_attempts INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters (
  project_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_dead_letters_project
  ON decision_invalidation_dead_letters (project_id, event_id);
`;

export type DecisionAuthorityRow = StoredDecisionAuthority & {
  projectId: string;
  idempotencyKey: string;
};

export type DecisionDependencyEdgeState = 'active' | typeof STALE_REQUIRES_REVALIDATION;

export type DecisionDependencyEdgeRow = DecisionDependencyEdge & {
  projectId: string;
  state: DecisionDependencyEdgeState;
};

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

const DEPENDENT_KINDS: readonly DecisionDependentKind[] = DECISION_DEPENDENT_KINDS;
const EVENT_ID_RE = /^\d+$/;

/**
 * Map a raw planDecisionInvalidation error to a bounded stable quarantine reason.
 * Raw errors may contain decision IDs or cycle paths (e.g.
 * `dependency_cycle:DEC-001->DEC-002->DEC-001`); the dead-letter table stores
 * only the typed category so no IDs or path details persist. The category is
 * sufficient for audit and operator triage without leaking identifiers.
 */
export function quarantineReason(rawError: string): string {
  // Prefix-matched categories — the colon suffix (IDs/paths/counts) is dropped.
  if (rawError.startsWith('dependency_cycle:')) return 'dependency_cycle';
  if (rawError.startsWith('dependency_depth_exceeded:')) return 'dependency_depth_exceeded';
  if (rawError.startsWith('dependency_nodes_exceeded:')) return 'dependency_nodes_exceeded';
  if (rawError.startsWith('decision_cycle:')) return 'decision_cycle';
  if (rawError.startsWith('predecessor_already_superseded:')) return 'predecessor_already_superseded';
  if (rawError.startsWith('decision_id_conflict:')) return 'decision_id_conflict';
  // Bounded codes with no suffix (no IDs) pass through directly.
  if (rawError === 'invalid_decision_payload' || rawError === 'invalid_decision_id'
    || rawError === 'invalid_supersedes_id' || rawError === 'invalid_dependent_kind'
    || rawError === 'invalid_dependent_id' || rawError === 'too_many_dependents'
    || rawError === 'unknown_predecessor' || rawError === 'self_supersession'
    || rawError === 'supersedes_id_required' || rawError === 'invalid_traversal_bounds') {
    return rawError;
  }
  // Unknown prefix: fail closed to a generic bounded category, never raw text.
  return 'unknown_invalidation_failure';
}

/**
 * Bounded codes that are NOT a durable verdict about the event.
 *
 * `unknown_predecessor` means only "no such decision is visible to this
 * transaction". Because BIGSERIAL ids are allocated before commit, the
 * predecessor may hold a lower id and still be in flight, so the absence is
 * not stable. Quarantining it — and advancing the cursor past it — would
 * permanently exclude that in-flight event once it commits below the cursor.
 * Every other bounded code is a property of the event's own payload or of
 * already-committed state, and so cannot change on a retry.
 */
const TRANSIENT_INVALIDATION_REASONS: ReadonlySet<string> = new Set(['unknown_predecessor']);

export function isTransientInvalidationFailure(reason: string): boolean {
  return TRANSIENT_INVALIDATION_REASONS.has(reason);
}

/**
 * Terminal reason recorded when a transient `unknown_predecessor` halt is
 * escalated to a dead letter. Bounded stable code, never raw text/IDs — it
 * marks the point at which the lane stops waiting for a predecessor that never
 * committed and advances past the stuck event so later events can proceed.
 */
export const UNKNOWN_PREDECESSOR_HALT_EXPIRED = 'unknown_predecessor_halt_expired' as const;

/**
 * Bounded escalation thresholds. Either fires:
 *   * after this many worker runs have halted on the SAME event, or
 *   * once the DB-authoritative age of the first halt reaches this bound.
 * Both are measured server-side (attempt count persisted on the cursor row,
 * age from now() - halted_first_seen_at) so a worker restart cannot reset them.
 */
export const UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS = 3;
export const UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function decisionIdempotencyKey(projectId: string, decisionId: string): string {
  return `decision-ratified:${projectId}:${decisionId}`;
}

export function edgeKey(edge: Pick<DecisionDependencyEdge, 'dependentKind' | 'dependentId' | 'decisionId'>): string {
  return `${edge.dependentKind}\0${edge.dependentId}\0${edge.decisionId}`;
}

export function validDependentKind(value: unknown): value is DecisionDependentKind {
  return typeof value === 'string' && (DEPENDENT_KINDS as readonly string[]).includes(value);
}

export function normalizeDecisionAuthorityRow(row: Record<string, unknown>): DecisionAuthorityRow {
  return {
    projectId: String(row.project_id),
    decisionId: String(row.decision_id),
    eventId: String(row.event_id),
    idempotencyKey: String(row.idempotency_key),
    state: row.state === 'superseded' ? 'superseded' : 'active',
    supersedesDecisionId: row.supersedes_decision_id ? String(row.supersedes_decision_id) : null,
    supersededByDecisionId: row.superseded_by_decision_id ? String(row.superseded_by_decision_id) : null,
    rationale: String(row.rationale ?? ''),
  };
}

export function normalizeDecisionEdgeRow(row: Record<string, unknown>): DecisionDependencyEdgeRow {
  return {
    projectId: String(row.project_id),
    dependentKind: String(row.dependent_kind) as DecisionDependentKind,
    dependentId: String(row.dependent_id),
    decisionId: String(row.decision_id),
    state: row.state === STALE_REQUIRES_REVALIDATION ? STALE_REQUIRES_REVALIDATION : 'active',
  };
}

function authorityFromRow(row: DecisionAuthorityRow): StoredDecisionAuthority {
  return {
    decisionId: row.decisionId,
    eventId: row.eventId,
    supersedesDecisionId: row.supersedesDecisionId,
    supersededByDecisionId: row.supersededByDecisionId,
    state: row.state,
    rationale: row.rationale,
  };
}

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
        edges: activeEdges(decision.dependents),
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
      edges: activeEdges(decision.dependents),
      invalidated: applied.invalidated.map((edge) => ({
        ...edge,
        projectId,
        state: 'stale_requires_revalidation' as const,
      })),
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
  let lastEventId = '0';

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
    lastEventId,
  };
}

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

export type DecisionInvalidationBatchResult =
  | {
      ok: true;
      eventsProcessed: number;
      decisionsApplied: number;
      deduped: number;
      quarantined: number;
      /** A transient failure stopped the batch early; the cursor stayed below that event. */
      halted: boolean;
      lastEventId: string;
    }
  | { ok: false; error: string };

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

async function loadStoredState(client: QueryClient, projectId: string): Promise<{
  authorities: DecisionAuthorityRow[];
  edges: DecisionDependencyEdgeRow[];
}> {
  const [authorityRows, edgeRows] = await Promise.all([
    client.query('SELECT * FROM decision_authority_store WHERE project_id = $1', [projectId]),
    client.query('SELECT * FROM decision_dependency_edges WHERE project_id = $1', [projectId]),
  ]);
  return {
    authorities: authorityRows.rows.map((row) => normalizeDecisionAuthorityRow(row)),
    edges: edgeRows.rows.map((row) => normalizeDecisionEdgeRow(row)),
  };
}

async function writeBatch(
  client: QueryClient,
  projectId: string,
  writes: ReturnType<typeof projectDecisionInvalidationEvents>,
): Promise<void> {
  for (const authority of writes.authorityWrites) {
    await client.query(
      `INSERT INTO decision_authority_store (
         project_id, decision_id, event_id, idempotency_key, state,
         supersedes_decision_id, superseded_by_decision_id, rationale, updated_at
       ) VALUES ($1,$2,$3::bigint,$4,$5,$6,$7,$8,NOW())
       ON CONFLICT (project_id, decision_id) DO UPDATE SET
         event_id = EXCLUDED.event_id,
         idempotency_key = EXCLUDED.idempotency_key,
         state = EXCLUDED.state,
         supersedes_decision_id = EXCLUDED.supersedes_decision_id,
         superseded_by_decision_id = EXCLUDED.superseded_by_decision_id,
         rationale = EXCLUDED.rationale,
         updated_at = NOW()`,
      [
        authority.projectId,
        authority.decisionId,
        authority.eventId,
        authority.idempotencyKey,
        authority.state,
        authority.supersedesDecisionId,
        authority.supersededByDecisionId,
        authority.rationale,
      ],
    );
  }

  for (const mark of writes.predecessorMarks) {
    await client.query(
      `UPDATE decision_authority_store
       SET state = 'superseded', superseded_by_decision_id = $3, updated_at = NOW()
       WHERE project_id = $1 AND decision_id = $2`,
      [projectId, mark.decisionId, mark.supersededByDecisionId],
    );
  }

  // Activations first, then invalidation marks — ON CONFLICT state update means
  // a dependent that is both re-declared and reachable ends up stale (correct:
  // it must revalidate against the new authority).
  for (const edge of writes.edgeActivations) {
    await client.query(
      `INSERT INTO decision_dependency_edges (
         project_id, dependent_kind, dependent_id, decision_id, state, updated_at
       ) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
         state = EXCLUDED.state,
         updated_at = NOW()`,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }
  for (const edge of writes.edgeInvalidations) {
    await client.query(
      `INSERT INTO decision_dependency_edges (
         project_id, dependent_kind, dependent_id, decision_id, state, updated_at
       ) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, dependent_kind, dependent_id, decision_id) DO UPDATE SET
         state = EXCLUDED.state,
         updated_at = NOW()`,
      [edge.projectId, edge.dependentKind, edge.dependentId, edge.decisionId, edge.state],
    );
  }

  // Quarantine poison events with a bounded stable code (no IDs/paths).
  // Exact replay is inert: ON CONFLICT DO NOTHING means a re-run that reselects
  // the same poison event (e.g. after a crash before cursor advance) does not
  // duplicate the row. Dead-letter insert and cursor advance share the same
  // transaction so a crash between them cannot leave an un-cursored quarantine.
  for (const item of writes.quarantined) {
    await client.query(
      `INSERT INTO decision_invalidation_dead_letters (project_id, event_id, reason, created_at)
       VALUES ($1, $2::bigint, $3, NOW())
       ON CONFLICT (project_id, event_id) DO NOTHING`,
      [projectId, item.eventId, item.reason],
    );
  }

  if (writes.lastEventId !== '0') {
    await client.query(
      `INSERT INTO decision_invalidation_cursor (project_id, last_event_id, updated_at)
       VALUES ($1, $2::bigint, NOW())
       ON CONFLICT (project_id) DO UPDATE SET
         last_event_id = EXCLUDED.last_event_id,
         updated_at = NOW()`,
      [projectId, writes.lastEventId],
    );
  }
}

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
  client?: QueryClient;
}): Promise<DecisionInvalidationBatchResult> {
  const projectId = opts.projectId;
  if (!projectId) return { ok: false, error: 'missing_project_id' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nous:decision-invalidation:v1'))");

      const cursorRows = await client.query(
        `SELECT last_event_id::text AS last_event_id,
                watermark_event_id::text AS watermark_event_id,
                watermark_snapshot_xmax,
                halted_event_id::text AS halted_event_id,
                halted_attempts,
                (halted_first_seen_at IS NOT NULL
                  AND now() - halted_first_seen_at
                      >= make_interval(secs => $2::double precision / 1000)) AS halt_age_expired,
                (watermark_snapshot_xmax IS NOT NULL
                  AND pg_snapshot_xmin(pg_current_snapshot()) >= watermark_snapshot_xmax) AS settled
         FROM decision_invalidation_cursor WHERE project_id = $1 FOR UPDATE`,
        [projectId, UNKNOWN_PREDECESSOR_HALT_MAX_AGE_MS],
      );
      const cursor = cursorRows.rows[0]?.last_event_id ?? '0';
      const storedWatermark = cursorRows.rows[0]?.watermark_event_id ?? '0';
      const observed = cursorRows.rows[0]?.watermark_snapshot_xmax ?? null;
      const haltedEventId = cursorRows.rows[0]?.halted_event_id ?? null;
      const haltedAttempts = Number(cursorRows.rows[0]?.halted_attempts ?? 0);
      const haltAgeExpired = cursorRows.rows[0]?.halt_age_expired === true;

      // Consume only up to a SETTLED watermark. Below it, absence is stable:
      // every transaction in flight when the watermark was observed has since
      // ended, so no lower id can still materialise. Consuming the live tail
      // instead would advance the cursor past ids that are allocated but not
      // yet committed, losing them permanently (see the module header).
      const watermark = cursorRows.rows[0]?.settled === true ? storedWatermark : '0';

      // Re-observe only when the current watermark is fully drained. Refreshing
      // an unsettled watermark on every run would reset the settle clock and
      // starve the lane under a steady write stream.
      let pendingAbove = false;
      if (observed === null || BigInt(cursor) >= BigInt(storedWatermark)) {
        const probe = await client.query(
          `SELECT COALESCE(MAX(e.id), 0)::text AS max_id,
                  pg_snapshot_xmax(pg_current_snapshot()) AS xmax
           FROM nous_events e
           WHERE e.project_id = $1 AND e.event_class = $2 AND e.event_type = $3`,
          [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE],
        );
        const nextWatermark = String(probe.rows[0]?.max_id ?? '0');
        pendingAbove = BigInt(nextWatermark) > BigInt(cursor);
        // A watermark never moves backwards: the settled range already proven
        // safe must stay consumable even if the probe races a cleanup.
        if (BigInt(nextWatermark) > BigInt(storedWatermark)) {
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, watermark_event_id, watermark_snapshot_xmax, updated_at)
             VALUES ($1, $2::bigint, $3::bigint, $4, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               watermark_event_id = EXCLUDED.watermark_event_id,
               watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
               updated_at = NOW()`,
            [projectId, cursor, nextWatermark, probe.rows[0]?.xmax ?? null],
          );
        }
      } else {
        // An undrained watermark is itself proof that events await consumption.
        pendingAbove = true;
      }

      if (BigInt(watermark) <= BigInt(cursor)) {
        // Nothing is provably safe to consume yet. Commit so the watermark
        // observation above is durable, and let the next run proceed.
        //
        // `halted` distinguishes "waiting for the watermark to settle" from
        // "genuinely idle": both do zero work, but only the first means events
        // are sitting unconsumed. Without it an operator cannot tell a lane
        // that is briefly waiting from one that is permanently stuck.
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: pendingAbove, lastEventId: cursor,
        };
      }

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         WHERE e.project_id = $1
           AND e.event_class = $2
           AND e.event_type = $3
           AND e.id > $4::bigint
           AND e.id <= $5::bigint
         ORDER BY e.id ASC
         LIMIT $6
         FOR UPDATE OF e`,
        [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE, cursor, watermark, limit],
      );
      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        // The settled range holds no matching events; the cursor may still
        // advance to it, since nothing below it can appear any more.
        if (BigInt(watermark) > BigInt(cursor)) {
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
             VALUES ($1, $2::bigint, NULL, NULL, 0, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = EXCLUDED.last_event_id,
               halted_event_id = NULL,
               halted_first_seen_at = NULL,
               halted_attempts = 0,
               updated_at = NOW()`,
            [projectId, watermark],
          );
        }
        await client.query('COMMIT');
        return {
          eventsProcessed: 0, decisionsApplied: 0, deduped: 0,
          quarantined: 0, halted: false, lastEventId: watermark,
        };
      }

      for (const event of events) {
        if (event.projectId !== projectId) throw new Error('mixed_project_ids');
      }
      const stored = await loadStoredState(client, projectId);
      const writes = projectDecisionInvalidationEvents(events, stored);
      await writeBatch(client, projectId, writes);

      if (writes.halted) {
        // The pure planner stopped at the first transient (unknown_predecessor)
        // event, leaving lastEventId at the last event it consumed below the
        // halt. The halted event is the next selected id above it — the batch
        // is already sorted ascending and bounded by the settled watermark.
        const stuckEventId = events
          .map((event) => event.id)
          .filter((id) => BigInt(id) > BigInt(writes.lastEventId))
          .sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1))[0];

        // Restart-safe attempt accounting on the DB-authoritative cursor row.
        // A halt on the same event increments; a halt on a new event (or none
        // recorded) resets first_seen to now() and the counter to 1.
        const sameEvent = haltedEventId !== null && stuckEventId === haltedEventId;
        const nextAttempts = sameEvent ? haltedAttempts + 1 : 1;
        const attemptsExpired = nextAttempts >= UNKNOWN_PREDECESSOR_HALT_MAX_ATTEMPTS;
        // Age only counts once a halt is already persisted for this event.
        const ageExpired = sameEvent && haltAgeExpired;

        if (attemptsExpired || ageExpired) {
          // Terminal: dead-letter the stuck event with a bounded reason and
          // advance the cursor past it, in this same transaction as the batch
          // writes. Clearing the halt columns lets the lane proceed.
          await client.query(
            `INSERT INTO decision_invalidation_dead_letters (project_id, event_id, reason, created_at)
             VALUES ($1, $2::bigint, $3, NOW())
             ON CONFLICT (project_id, event_id) DO NOTHING`,
            [projectId, stuckEventId, UNKNOWN_PREDECESSOR_HALT_EXPIRED],
          );
          await client.query(
            `INSERT INTO decision_invalidation_cursor
               (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
             VALUES ($1, $2::bigint, NULL, NULL, 0, NOW())
             ON CONFLICT (project_id) DO UPDATE SET
               last_event_id = EXCLUDED.last_event_id,
               halted_event_id = NULL,
               halted_first_seen_at = NULL,
               halted_attempts = 0,
               updated_at = NOW()`,
            [projectId, stuckEventId],
          );
          await client.query('COMMIT');
          return {
            eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length + 1,
            decisionsApplied: writes.applied,
            deduped: writes.deduped,
            quarantined: writes.quarantined.length + 1,
            halted: false,
            lastEventId: stuckEventId,
          };
        }

        // Not yet expired: persist/refresh the halt clock and counter so the
        // next run (even after a restart) resumes the same bounded escalation.
        // last_event_id must never regress. When the stuck event is the FIRST
        // of its batch the planner consumed nothing and reports '0'; writing
        // that verbatim would rewind the cursor to the start of the stream,
        // re-select already-applied events on the next run, and — because that
        // run would not halt — clear the halt metadata, resetting the
        // escalation clock forever. That is reachable whenever the backlog
        // below the stuck event exceeds one batch. GREATEST pins the cursor to
        // the furthest position already proven consumed.
        await client.query(
          `INSERT INTO decision_invalidation_cursor
             (project_id, last_event_id, halted_event_id, halted_first_seen_at, halted_attempts, updated_at)
           VALUES ($1, $2::bigint, $3::bigint, now(), $4, NOW())
           ON CONFLICT (project_id) DO UPDATE SET
             last_event_id = GREATEST(decision_invalidation_cursor.last_event_id, EXCLUDED.last_event_id),
             halted_event_id = EXCLUDED.halted_event_id,
             halted_first_seen_at = CASE WHEN $5 THEN decision_invalidation_cursor.halted_first_seen_at ELSE now() END,
             halted_attempts = EXCLUDED.halted_attempts,
             updated_at = NOW()`,
          [projectId, writes.lastEventId, stuckEventId, nextAttempts, sameEvent],
        );
        await client.query('COMMIT');
        return {
          // When a transient failure halts the batch, the events at and after
          // that point were NOT consumed — the cursor stayed below them and a
          // later run reselects them. Counting them as processed would report
          // progress the cursor never made.
          eventsProcessed: writes.applied + writes.deduped + writes.quarantined.length,
          decisionsApplied: writes.applied,
          deduped: writes.deduped,
          quarantined: writes.quarantined.length,
          halted: true,
          lastEventId: writes.lastEventId,
        };
      }

      // Not halted. If the lane had a recorded halt (e.g. the predecessor
      // finally arrived and the batch advanced), clear the halt metadata so a
      // future halt starts a fresh bounded escalation.
      if (haltedEventId !== null) {
        await client.query(
          `UPDATE decision_invalidation_cursor
           SET halted_event_id = NULL, halted_first_seen_at = NULL, halted_attempts = 0
           WHERE project_id = $1`,
          [projectId],
        );
      }
      await client.query('COMMIT');
      return {
        eventsProcessed: events.length,
        decisionsApplied: writes.applied,
        deduped: writes.deduped,
        quarantined: writes.quarantined.length,
        halted: writes.halted,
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
