/**
 * Task 3 — Decision supersession and dependency invalidation (pure logic).
 *
 * This module is deliberately free of any database I/O. It owns the
 * deterministic rules the decision-invalidation worker enforces:
 *
 *  - LLM extraction stays candidate-only; only a ratified decision event
 *    (`lifecycle:decision:ratified`, event_class DECISION_EVENT) activates
 *    authority.
 *  - A SUPERSEDES transition preserves predecessor/rationale, activates the
 *    replacement, and invalidates exactly the graph-reachable dependents.
 *  - Unknown predecessors and dependency cycles fail closed before any write.
 *  - Recall returns the active authority plus an auditable predecessor chain;
 *    superseded decisions are never served as current.
 */

export const STALE_REQUIRES_REVALIDATION = 'stale_requires_revalidation' as const;
export const DECISION_RATIFIED_EVENT_TYPE = 'lifecycle:decision:ratified' as const;

export const DECISION_DEPENDENT_KINDS = ['plan', 'checkpoint', 'capsule', 'decision', 'evidence'] as const;
export type DecisionDependentKind = (typeof DECISION_DEPENDENT_KINDS)[number];

export type DecisionDependencyEdge = {
  dependentKind: DecisionDependentKind;
  dependentId: string;
  decisionId: string;
};

export type StaleDependent = DecisionDependencyEdge & {
  state: typeof STALE_REQUIRES_REVALIDATION;
};

export type DecisionAuthorityRef = {
  decisionId: string;
  eventId: string;
  supersedesDecisionId: string | null;
};

export type StoredDecisionAuthority = DecisionAuthorityRef & {
  state: 'active' | 'superseded';
  supersededByDecisionId: string | null;
  rationale: string;
};

export type RatifiedDecision = {
  decisionId: string;
  rationale: string;
  supersedesId: string | null;
  dependents: DecisionDependencyEdge[];
};

export type ParsedRatifiedDecision =
  | { ok: true; decision: RatifiedDecision }
  | { ok: false; error: string };

const DECISION_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const MAX_DEPENDENTS = 200;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validDependentKind(value: unknown): value is DecisionDependentKind {
  return typeof value === 'string' && (DECISION_DEPENDENT_KINDS as readonly string[]).includes(value);
}

/**
 * Parse and validate an untrusted ratified-decision event payload.
 * Fails closed on malformed/unknown shapes and on oversized dependency lists.
 */
export function parseRatifiedDecisionPayload(payload: unknown): ParsedRatifiedDecision {
  const record = asRecord(payload);
  if (!record) return { ok: false, error: 'invalid_decision_payload' };
  const decisionId = record.decisionId;
  if (typeof decisionId !== 'string' || !DECISION_ID_RE.test(decisionId)) {
    return { ok: false, error: 'invalid_decision_id' };
  }
  const rationale = typeof record.rationale === 'string' ? record.rationale.slice(0, 4000) : '';
  const supersedesId = record.supersedesId ?? null;
  if (supersedesId !== null && (typeof supersedesId !== 'string' || !DECISION_ID_RE.test(supersedesId))) {
    return { ok: false, error: 'invalid_supersedes_id' };
  }
  const rawDependents = Array.isArray(record.dependents) ? record.dependents : [];
  if (rawDependents.length > MAX_DEPENDENTS) return { ok: false, error: 'too_many_dependents' };
  const dependents: DecisionDependencyEdge[] = [];
  for (const item of rawDependents) {
    const dependent = asRecord(item);
    if (!dependent || !validDependentKind(dependent.kind)) return { ok: false, error: 'invalid_dependent_kind' };
    if (typeof dependent.id !== 'string' || dependent.id.length < 1 || dependent.id.length > 160) {
      return { ok: false, error: 'invalid_dependent_id' };
    }
    dependents.push({
      dependentKind: dependent.kind,
      dependentId: dependent.id,
      decisionId,
    });
  }
  return { ok: true, decision: { decisionId, rationale, supersedesId, dependents } };
}

/**
 * Deterministic reachability from one superseded decision through the
 * dependency graph. A decision-kind dependent is traversed transitively so
 * that dependents-of-dependents are invalidated exactly once.
 */
export function collectReachableDependents(
  edges: DecisionDependencyEdge[],
  rootDecisionId: string,
): StaleDependent[] {
  const byAuthority = new Map<string, DecisionDependencyEdge[]>();
  for (const edge of edges) {
    const list = byAuthority.get(edge.decisionId) ?? [];
    list.push(edge);
    byAuthority.set(edge.decisionId, list);
  }
  for (const list of byAuthority.values()) {
    list.sort((left, right) =>
      left.dependentKind.localeCompare(right.dependentKind)
      || left.dependentId.localeCompare(right.dependentId),
    );
  }

  const seen = new Set<string>();
  const queue: string[] = [rootDecisionId];
  const invalidated: StaleDependent[] = [];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const edge of byAuthority.get(current) ?? []) {
      const key = `${edge.dependentKind}\0${edge.dependentId}\0${edge.decisionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      invalidated.push({ ...edge, state: STALE_REQUIRES_REVALIDATION });
      if (edge.dependentKind === 'decision') queue.push(edge.dependentId);
    }
  }
  return invalidated;
}

/**
 * Detects a cycle in the supersession chain (decision -> its predecessor).
 * Returns the offending cycle path (first node repeats) or null when acyclic.
 */
export function detectSupersessionCycle(
  decisions: Array<Pick<DecisionAuthorityRef, 'decisionId' | 'supersedesDecisionId'>>,
  proposed?: { decisionId: string; supersedesDecisionId: string },
): string[] | null {
  const next = new Map<string, string | null>();
  for (const decision of decisions) next.set(decision.decisionId, decision.supersedesDecisionId);
  if (proposed) next.set(proposed.decisionId, proposed.supersedesDecisionId);

  const visitPath: string[] = [];
  const states = new Map<string, 0 | 1 | 2>(); // 0=unseen 1=active 2=done

  const visit = (id: string): string[] | null => {
    const state = states.get(id) ?? 0;
    if (state === 2) return null;
    if (state === 1) {
      const start = visitPath.indexOf(id);
      return [...visitPath.slice(start >= 0 ? start : 0), id];
    }
    states.set(id, 1);
    visitPath.push(id);
    const ancestor = next.get(id);
    if (ancestor) {
      const found = visit(ancestor);
      if (found) return found;
    }
    visitPath.pop();
    states.set(id, 2);
    return null;
  };

  for (const id of next.keys()) {
    const found = visit(id);
    if (found) return found;
  }
  return null;
}

export type SupersessionApplication =
  | {
      ok: true;
      replacement: StoredDecisionAuthority;
      predecessor: StoredDecisionAuthority;
      predecessorChain: StoredDecisionAuthority[];
      invalidated: StaleDependent[];
    }
  | { ok: false; error: string };

function authorityRefOf(decision: StoredDecisionAuthority): DecisionAuthorityRef {
  return {
    decisionId: decision.decisionId,
    eventId: decision.eventId,
    supersedesDecisionId: decision.supersedesDecisionId,
  };
}

/**
 * Pure SUPERSEDES transition. Validates unknown predecessor, self-supersession,
 * and chain cycles before computing the invalidated dependent set. Replaying
 * the same input returns the same output (idempotent).
 */
export function applySupersession(input: {
  decisions: StoredDecisionAuthority[];
  edges: DecisionDependencyEdge[];
  replacement: RatifiedDecision;
  eventId: string;
  now?: () => Date;
}): SupersessionApplication {
  const supersedesId = input.replacement.supersedesId;
  if (!supersedesId) return { ok: false, error: 'supersedes_id_required' };
  if (supersedesId === input.replacement.decisionId) return { ok: false, error: 'self_supersession' };

  const predecessor = input.decisions.find((decision) => decision.decisionId === supersedesId);
  if (!predecessor) return { ok: false, error: 'unknown_predecessor' };

  const cycle = detectSupersessionCycle(
    input.decisions.map(authorityRefOf),
    { decisionId: input.replacement.decisionId, supersedesDecisionId: supersedesId },
  );
  if (cycle) return { ok: false, error: `decision_cycle:${cycle.join('->')}` };
  if (predecessor.state === 'superseded' || predecessor.supersededByDecisionId) {
    return {
      ok: false,
      error: `predecessor_already_superseded:${predecessor.decisionId}:${predecessor.supersededByDecisionId ?? 'unknown'}`,
    };
  }

  const replacement: StoredDecisionAuthority = {
    decisionId: input.replacement.decisionId,
    eventId: input.eventId,
    supersedesDecisionId: supersedesId,
    supersededByDecisionId: null,
    state: 'active',
    rationale: input.replacement.rationale,
  };

  // Auditable predecessor chain (replacement -> predecessor -> ...), bounded by the visited set.
  const byId = new Map(input.decisions.map((decision) => [decision.decisionId, decision]));
  const predecessorChain: StoredDecisionAuthority[] = [];
  const visited = new Set<string>([input.replacement.decisionId]);
  let cursor: StoredDecisionAuthority | undefined = predecessor;
  while (cursor && !visited.has(cursor.decisionId)) {
    visited.add(cursor.decisionId);
    predecessorChain.push(cursor);
    const ancestorId: string | null | undefined = cursor.supersedesDecisionId;
    cursor = ancestorId ? byId.get(ancestorId) : undefined;
  }

  const invalidated = collectReachableDependents(input.edges, supersedesId);
  return { ok: true, replacement, predecessor, predecessorChain, invalidated };
}

export type AuthorityChainResolution =
  | {
      ok: true;
      decision: StoredDecisionAuthority;
      isActive: boolean;
      activeAuthority: StoredDecisionAuthority;
      predecessorChain: StoredDecisionAuthority[];
      supersedingDecision: StoredDecisionAuthority | null;
    }
  | { ok: false; error: string };

/**
 * Recall resolution: returns the requested decision plus the active authority
 * and the auditable predecessor chain. A superseded decision is reported with
 * `isActive=false` and its successor — never silently served as current.
 */
export function resolveAuthorityChain(
  decisions: StoredDecisionAuthority[],
  decisionId: string,
): AuthorityChainResolution {
  const byId = new Map(decisions.map((decision) => [decision.decisionId, decision]));
  const requested = byId.get(decisionId);
  if (!requested) return { ok: false, error: 'unknown_decision' };

  // Walk forward through supersededBy links to the current authority.
  const visited = new Set<string>();
  let current = requested;
  while (current.supersededByDecisionId) {
    if (visited.has(current.decisionId)) {
      return { ok: false, error: `authority_chain_cycle:${current.decisionId}` };
    }
    visited.add(current.decisionId);
    const successorId = current.supersededByDecisionId;
    const next = byId.get(successorId);
    if (!next) {
      return { ok: false, error: `broken_authority_chain:${current.decisionId}:${successorId}` };
    }
    current = next;
  }
  if (current.state !== 'active') {
    return { ok: false, error: `authority_chain_has_no_active_decision:${current.decisionId}` };
  }

  // Walk backward from the active authority to build the auditable chain.
  const predecessorChain: StoredDecisionAuthority[] = [];
  const chainVisited = new Set<string>([current.decisionId]);
  let cursor = current.supersedesDecisionId ? byId.get(current.supersedesDecisionId) : undefined;
  while (cursor && !chainVisited.has(cursor.decisionId)) {
    chainVisited.add(cursor.decisionId);
    predecessorChain.push(cursor);
    const ancestorId: string | null | undefined = cursor.supersedesDecisionId;
    cursor = ancestorId ? byId.get(ancestorId) : undefined;
  }

  return {
    ok: true,
    decision: requested,
    isActive: requested.decisionId === current.decisionId,
    activeAuthority: current,
    predecessorChain,
    supersedingDecision: requested.decisionId === current.decisionId ? null : current,
  };
}
