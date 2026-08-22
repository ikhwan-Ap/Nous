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
 *  - Unknown predecessors, self-supersession, and supersession cycles
 *    fail closed before any write (the whole batch rolls back).
 *  - A SUPERSEDES transition marks exactly the graph-reachable dependents
 *    `stale_requires_revalidation` and never deletes history.
 */

import {
  applySupersession,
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
  dependent_kind TEXT NOT NULL CHECK (dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence')),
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
CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters (
  project_id TEXT NOT NULL,
  event_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_dead_letters_project
  ON decision_invalidation_dead_letters (project_id, created_at DESC);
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

const DEPENDENT_KINDS: readonly DecisionDependentKind[] = ['plan', 'checkpoint', 'capsule', 'decision', 'evidence'];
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
 * A poison event (malformed payload, dependency cycle, unknown predecessor,
 * or other fail-closed reason) is quarantined with a bounded stable code —
 * never raw payload/driver text or IDs. The cursor still advances past it so
 * later valid events are not permanently stalled. The blast radius of later
 * valid events is never silently truncated: quarantine isolates the poison
 * event only.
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
  let lastEventId = '0';

  for (const event of [...events].sort((left, right) =>
    BigInt(left.id) < BigInt(right.id) ? -1 : BigInt(left.id) > BigInt(right.id) ? 1 : 0)) {
    const plan = planDecisionInvalidation(
      { eventId: event.id, projectId: event.projectId ?? '', payload: event.payload },
      state,
    );
    if (!plan.ok) {
      // Quarantine the poison event: record a bounded stable code (no IDs/paths)
      // and advance the cursor past it. Later valid events in the same batch
      // still process — the blast radius of a later valid supersession is never
      // silently truncated by an earlier poison event.
      quarantined.push({ eventId: event.id, reason: quarantineReason(plan.error) });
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

/**
 * Recall quarantined poison events for a project. A failed event remains
 * auditable with a bounded stable code — never raw payload/driver text or IDs.
 * Ordered by event id ascending so the audit trail is deterministic.
 */
export async function recallDecisionInvalidationDeadLetters(opts: {
  projectId: string;
  databaseUrl?: string;
  client?: QueryClient;
}): Promise<{ ok: true; deadLetters: DecisionInvalidationDeadLetterRow[] } | { ok: false; error: string }> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  const result = await withNousEventClient(async (client) => {
    const rows = await client.query(
      `SELECT project_id, event_id::text AS event_id, reason
       FROM decision_invalidation_dead_letters
       WHERE project_id = $1
       ORDER BY event_id ASC`,
      [opts.projectId],
    );
    return rows.rows.map((row): DecisionInvalidationDeadLetterRow => ({
      projectId: String(row.project_id),
      eventId: String(row.event_id),
      reason: String(row.reason),
    }));
  }, opts.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '', opts.client);
  return result.ok ? { ok: true, deadLetters: result.value } : result;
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
        'SELECT last_event_id::text AS last_event_id FROM decision_invalidation_cursor WHERE project_id = $1 FOR UPDATE',
        [projectId],
      );
      const cursor = cursorRows.rows[0]?.last_event_id ?? '0';

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
         WHERE e.project_id = $1
           AND e.event_class = $2
           AND e.event_type = $3
           AND e.id > $4::bigint
         ORDER BY e.id ASC
         LIMIT $5
         FOR UPDATE OF e`,
        [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE, cursor, limit],
      );
      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        await client.query('COMMIT');
        return { eventsProcessed: 0, decisionsApplied: 0, deduped: 0, quarantined: 0, lastEventId: cursor };
      }

      for (const event of events) {
        if (event.projectId !== projectId) throw new Error('mixed_project_ids');
      }
      const stored = await loadStoredState(client, projectId);
      const writes = projectDecisionInvalidationEvents(events, stored);
      await writeBatch(client, projectId, writes);
      await client.query('COMMIT');
      return {
        eventsProcessed: events.length,
        decisionsApplied: writes.applied,
        deduped: writes.deduped,
        quarantined: writes.quarantined.length,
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
