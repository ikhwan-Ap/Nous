import {
  DECISION_DEPENDENT_KINDS,
  STALE_REQUIRES_REVALIDATION,
  type DecisionDependencyEdge,
  type DecisionDependentKind,
  type StoredDecisionAuthority,
} from './invalidation.js';

export type DecisionAuthorityRow = StoredDecisionAuthority & {
  projectId: string;
  idempotencyKey: string;
};

export type DecisionDependencyEdgeState = 'active' | typeof STALE_REQUIRES_REVALIDATION;

export type DecisionDependencyEdgeRow = DecisionDependencyEdge & {
  projectId: string;
  state: DecisionDependencyEdgeState;
};

export type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; release?(): void };

const DEPENDENT_KINDS: readonly DecisionDependentKind[] = DECISION_DEPENDENT_KINDS;
export const EVENT_ID_RE = /^\d+$/;
/** Matches the ingest-path identifier contract in invalidation.ts. */
export const AGGREGATE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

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

export function authorityFromRow(row: DecisionAuthorityRow): StoredDecisionAuthority {
  return {
    decisionId: row.decisionId,
    eventId: row.eventId,
    supersedesDecisionId: row.supersedesDecisionId,
    supersededByDecisionId: row.supersededByDecisionId,
    state: row.state,
    rationale: row.rationale,
  };
}
