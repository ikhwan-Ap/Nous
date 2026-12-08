import assert from 'node:assert/strict';
import type { StoredNousEvent } from '../../events/types.js';
import {
  DECISION_EVENT_CLASS,
  DECISION_RATIFIED_EVENT_TYPE,
  decisionIdempotencyKey,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type RatifiedDecisionEventInput,
} from '../decision-invalidation-worker.js';
export const PROJECT_ID = 'nous';

export function event(id: string, payload: unknown, overrides: Partial<StoredNousEvent> = {}): StoredNousEvent {
  return {
    id,
    eventType: DECISION_RATIFIED_EVENT_TYPE,
    source: 'nous-worker',
    subjectType: 'decision',
    subjectId: 'decision-1',
    taskId: null,
    sessionId: null,
    payload,
    createdAt: '2026-08-14T10:00:00.000Z',
    consumedAt: null,
    idempotencyKey: null,
    hostEventId: null,
    projectId: PROJECT_ID,
    runId: null,
    eventClass: DECISION_EVENT_CLASS,
    causationId: null,
    correlationId: null,
    generation: 1,
    trustLevel: 'high',
    receivedAt: '2026-08-14T10:00:00.000Z',
    ...overrides,
  };
}

export function ratifiedPayload(decisionId: string, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    decisionId,
    rationale: `Rationale for ${decisionId}`,
    supersedesId: null,
    dependents: [],
    ...overrides,
  };
}

export function emptyState() {
  return { authorities: [] as DecisionAuthorityRow[], edges: [] as DecisionDependencyEdgeRow[] };
}

export function planInput(eventId: string, payload: unknown): RatifiedDecisionEventInput {
  return { eventId, projectId: PROJECT_ID, payload };
}
/**
 * Fake client that serves events from a ledger keyed by id, persists cursor
 * and dead-letter rows into in-memory maps, and simulates SELECT ... FOR UPDATE.
 * Exposes internal maps for test seeding (edges, authorities).
 */
export function ledgerClient(opts: {
  events: StoredNousEvent[];
  expireHaltAge?: boolean;
}) {
  const cursor = new Map<string, string>([['nous', '0']]);
  const halted = new Map<string, { eventId: string; attempts: number }>();
  const deadLetters = new Map<string, { eventId: string; reason: string }[]>();
  const authorities = new Map<string, DecisionAuthorityRow[]>();
  const edges = new Map<string, DecisionDependencyEdgeRow[]>();
  /** Durable `invalidation_pending` root, one row per project. */
  type PendingRow = { eventId: string; decisionId: string };
  const pending = new Map<string, PendingRow>();
  /**
   * Durable `invalidation_pending_nodes` frontier. Keyed exactly as the table's
   * primary key is, so the fake cannot admit a duplicate the database would
   * refuse — the ON CONFLICT DO NOTHING that guards cycles depends on it.
   */
  type PendingNode = {
    projectId: string;
    eventId: string;
    decisionId: string;
    state: 'pending' | 'visited';
    cursorDependentKind: string | null;
    cursorDependentId: string | null;
  };
  const pendingNodes = new Map<string, PendingNode>();
  // Joined on a character the identifier charset forbids, so two different
  // triples can never collide into one key.
  const nodeKey = (proj: string, eventId: string, decisionId: string): string =>
    `${proj}\0${eventId}\0${decisionId}`;
  let events = [...opts.events];
  type LedgerSnapshot = {
    cursor: Map<string, string>;
    halted: Map<string, { eventId: string; attempts: number }>;
    deadLetters: Map<string, { eventId: string; reason: string }[]>;
    authorities: Map<string, DecisionAuthorityRow[]>;
    edges: Map<string, DecisionDependencyEdgeRow[]>;
    pending: Map<string, PendingRow>;
    pendingNodes: Map<string, PendingNode>;
  };
  let transactionSnapshot: LedgerSnapshot | null = null;

  const cloneRows = <T extends object>(source: Map<string, T[]>): Map<string, T[]> =>
    new Map([...source].map(([key, rows]) => [key, rows.map((row) => ({ ...row }))]));
  const restoreRows = <T extends object>(target: Map<string, T[]>, source: Map<string, T[]>): void => {
    target.clear();
    for (const [key, rows] of source) target.set(key, rows.map((row) => ({ ...row })));
  };
  const clonePending = (source: Map<string, PendingRow>): Map<string, PendingRow> =>
    new Map([...source].map(([key, row]) => [key, { ...row }]));
  const cloneNodes = (source: Map<string, PendingNode>): Map<string, PendingNode> =>
    new Map([...source].map(([key, row]) => [key, { ...row }]));
  const captureTransaction = (): LedgerSnapshot => ({
    cursor: new Map(cursor),
    halted: new Map([...halted].map(([key, value]) => [key, { ...value }])),
    deadLetters: cloneRows(deadLetters),
    authorities: cloneRows(authorities),
    edges: cloneRows(edges),
    pending: clonePending(pending),
    pendingNodes: cloneNodes(pendingNodes),
  });
  const rollbackTransaction = (snapshot: LedgerSnapshot): void => {
    cursor.clear();
    for (const [key, value] of snapshot.cursor) cursor.set(key, value);
    halted.clear();
    for (const [key, value] of snapshot.halted) halted.set(key, { ...value });
    restoreRows(deadLetters, snapshot.deadLetters);
    restoreRows(authorities, snapshot.authorities);
    restoreRows(edges, snapshot.edges);
    pending.clear();
    for (const [key, row] of clonePending(snapshot.pending)) pending.set(key, row);
    pendingNodes.clear();
    for (const [key, row] of cloneNodes(snapshot.pendingNodes)) pendingNodes.set(key, row);
  };

  return {
    cursor,
    halted,
    deadLetters,
    authorities,
    edges,
    pending,
    pendingNodes,
    /** Push a new event into the simulated ledger (for multi-run tests). */
    pushEvent(e: StoredNousEvent) { events.push(e); },
    async query(sql: string, params: unknown[] = []) {
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN') {
        assert.equal(transactionSnapshot, null, 'fake client supports one transaction at a time');
        transactionSnapshot = captureTransaction();
        return { rows: [] };
      }
      if (trimmed === 'COMMIT') {
        assert.ok(transactionSnapshot, 'commit must close an open transaction');
        transactionSnapshot = null;
        return { rows: [] };
      }
      if (trimmed === 'ROLLBACK') {
        if (transactionSnapshot) rollbackTransaction(transactionSnapshot);
        transactionSnapshot = null;
        return { rows: [] };
      }
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [] };
      // Cursor read. All events in this fake are already "committed", so the
      // watermark is always settled and sits at the highest id — the fake
      // cannot model in-flight ids at all. The uncommitted-visibility
      // behaviour is proven in the real-PostgreSQL acceptance suite.
      if (/FROM decision_invalidation_cursor/.test(trimmed) && /FOR UPDATE/.test(trimmed)) {
        const proj = String(params[0]);
        const visible = events.filter((e) => e.projectId === proj);
        const maxId = visible.reduce((max, e) => (BigInt(e.id) > BigInt(max) ? e.id : max), '0');
        return { rows: [{
          last_event_id: cursor.get(proj) ?? '0',
          watermark_event_id: maxId,
          watermark_snapshot_xmax: '100',
          settled: true,
          halted_event_id: halted.get(proj)?.eventId ?? null,
          // Age is measured only against a persisted halt: a first-seen
          // timestamp exists only once a prior run recorded the halt. When
          // expireHaltAge is set, that persisted timestamp is already elapsed.
          halted_first_seen_at: halted.has(proj) && opts.expireHaltAge ? '2000-01-01T00:00:00.000Z' : null,
          halt_age_expired: halted.has(proj) && opts.expireHaltAge === true,
          halted_attempts: halted.get(proj)?.attempts ?? 0,
        }] };
      }
      // Watermark probe
      if (/FROM nous_events e/.test(trimmed) && /pg_snapshot_xmax/.test(trimmed)) {
        const proj = String(params[0]);
        const visible = events.filter((e) => e.projectId === proj);
        const maxId = visible.reduce((max, e) => (BigInt(e.id) > BigInt(max) ? e.id : max), '0');
        return { rows: [{ max_id: maxId, xmax: '100' }] };
      }
      // Event select: WHERE id > $cursor AND id <= $watermark LIMIT N
      if (/FROM nous_events e/.test(trimmed) && /e\.id > \$4::bigint/.test(trimmed)) {
        const proj = String(params[0]);
        const afterId = String(params[3]);
        const upTo = String(params[4]);
        const limit = Number(params[5]);
        const sorted = [...events].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
        const filtered = sorted.filter((e) =>
          BigInt(e.id) > BigInt(afterId) && BigInt(e.id) <= BigInt(upTo) && e.projectId === proj);
        return { rows: filtered.slice(0, limit).map((e) => ({
          id: e.id,
          event_type: e.eventType,
          source: e.source,
          subject_type: e.subjectType,
          subject_id: e.subjectId,
          task_id: e.taskId,
          session_id: e.sessionId,
          payload: e.payload,
          created_at: e.createdAt,
          consumed_at: e.consumedAt,
          idempotency_key: e.idempotencyKey,
          host_event_id: e.hostEventId,
          project_id: e.projectId,
          run_id: e.runId,
          event_class: e.eventClass,
          causation_id: e.causationId,
          correlation_id: e.correlationId,
          generation: e.generation,
          trust_level: e.trustLevel,
          received_at: e.receivedAt,
        })) };
      }
      // --- §6 frontier. Ordered so the more specific patterns win: a DELETE or
      // an INSERT against these tables also contains `FROM ...` / the table
      // name, so a read-first order would silently swallow every write.
      //
      // Deleting the root CASCADEs to its nodes in the real schema; the fake
      // models that explicitly, or a closed radius would leave orphan frontier
      // rows the next event's traversal could pick up.
      if (/^DELETE FROM decision_invalidation_pending\b/.test(trimmed)) {
        const proj = String(params[0]);
        pending.delete(proj);
        for (const [key, node] of [...pendingNodes]) {
          if (node.projectId === proj) pendingNodes.delete(key);
        }
        return { rows: [] };
      }
      if (/^UPDATE decision_invalidation_pending_nodes/.test(trimmed)) {
        const [proj, eventId, decisionId] = [String(params[0]), String(params[1]), String(params[2])];
        const node = pendingNodes.get(nodeKey(proj, eventId, decisionId));
        if (node) {
          if (/state = 'visited'/.test(trimmed)) {
            node.state = 'visited';
            node.cursorDependentKind = null;
            node.cursorDependentId = null;
          } else {
            node.cursorDependentKind = String(params[3]);
            node.cursorDependentId = String(params[4]);
          }
        }
        return { rows: [] };
      }
      if (/^UPDATE decision_invalidation_pending\b/.test(trimmed)) return { rows: [] };
      // Frontier node claim / remaining-work probe.
      if (/FROM decision_invalidation_pending_nodes/.test(trimmed)) {
        const [proj, eventId] = [String(params[0]), String(params[1])];
        const matching = [...pendingNodes.values()]
          .filter((node) => node.projectId === proj && node.eventId === eventId && node.state === 'pending')
          .sort((a, b) => (a.decisionId < b.decisionId ? -1 : a.decisionId > b.decisionId ? 1 : 0));
        const first = matching[0];
        if (!first) return { rows: [] };
        // The remaining-work probe selects a literal 1, not the row columns.
        if (/SELECT 1\b/.test(trimmed)) return { rows: [{ '?column?': 1 }] };
        return { rows: [{
          project_id: first.projectId,
          event_id: first.eventId,
          decision_id: first.decisionId,
          state: first.state,
          cursor_dependent_kind: first.cursorDependentKind,
          cursor_dependent_id: first.cursorDependentId,
        }] };
      }
      // Durable invalidation_pending root read.
      if (/FROM decision_invalidation_pending\b/.test(trimmed)) {
        const proj = String(params[0]);
        const row = pending.get(proj);
        return { rows: row ? [{
          project_id: proj,
          event_id: row.eventId,
          decision_id: row.decisionId,
        }] : [] };
      }
      // Frontier node insert. ON CONFLICT DO NOTHING is the cycle/visited guard.
      if (/INSERT INTO decision_invalidation_pending_nodes/.test(trimmed)) {
        const [proj, eventId, decisionId] = [String(params[0]), String(params[1]), String(params[2])];
        // Model the column CHECK. PostgreSQL raises 23514 and aborts the
        // transaction; a fake that accepts what the server refuses hides
        // exactly the wedge this frontier can suffer, so it must be at least
        // as strict as the migration. This node column stores DISCOVERED
        // dependent ids, so its rule is the dependent rule (length only) —
        // not the minted-authority charset the root table keeps.
        const codePoints = Array.from(decisionId).length;
        if (codePoints < 1 || codePoints > 160) {
          throw Object.assign(
            new Error('new row violates check constraint'),
            { code: '23514' },
          );
        }
        const key = nodeKey(proj, eventId, decisionId);
        if (!pendingNodes.has(key)) {
          pendingNodes.set(key, {
            projectId: proj,
            eventId,
            decisionId,
            state: 'pending',
            cursorDependentKind: null,
            cursorDependentId: null,
          });
        }
        return { rows: [] };
      }
      // Radius root upsert.
      if (/INSERT INTO decision_invalidation_pending\b/.test(trimmed)) {
        pending.set(String(params[0]), {
          eventId: String(params[1]),
          decisionId: String(params[2]),
        });
        return { rows: [] };
      }
      // State reads
      if (/FROM decision_authority_store/.test(trimmed)) {
        const proj = String(params[0]);
        return { rows: (authorities.get(proj) ?? []).map((a) => ({
          project_id: a.projectId, decision_id: a.decisionId, event_id: a.eventId,
          idempotency_key: a.idempotencyKey, state: a.state,
          supersedes_decision_id: a.supersedesDecisionId,
          superseded_by_decision_id: a.supersededByDecisionId, rationale: a.rationale,
        })) };
      }
      if (/FROM decision_dependency_edges/.test(trimmed)) {
        const proj = String(params[0]);
        const all = edges.get(proj) ?? [];
        // The resumable pass reads ONE decision's adjacency as a bounded,
        // ordered keyset page. Modelling the ordering, the keyset predicate and
        // the LIMIT literally is what makes the per-pass bound testable here at
        // all: a fake that returned every row would let an unbounded pass pass.
        if (/decision_id = \$2::text/.test(trimmed)) {
          const decisionId = String(params[1]);
          assert.match(
            trimmed,
            /length\(dependent_id\) BETWEEN 1 AND 160/,
            'the resumable radius excludes only legacy ids its keyset cannot store',
          );
          assert.match(
            trimmed,
            /ORDER BY dependent_kind ASC, dependent_id ASC/,
            'the adjacency page must be ordered to make its keyset resumable',
          );
          const hasCursor = /\(dependent_kind, dependent_id\) > \(\$3::text, \$4::text\)/.test(trimmed);
          const limit = Number(params[hasCursor ? 4 : 2]);
          assert.ok(
            Number.isSafeInteger(limit) && limit > 0,
            'the adjacency page must be capped by the database, not in memory',
          );
          // Model the length predicate the way PostgreSQL evaluates it: by
          // Unicode code point, not by UTF-16 unit. Stale edges stay in the
          // page because a stale `decision` edge can be the only path left to
          // an active descendant; only ids the cursor cannot store drop out.
          const ordered = all
            .filter((e) => {
              if (e.decisionId !== decisionId) return false;
              const codePoints = Array.from(e.dependentId).length;
              return codePoints >= 1 && codePoints <= 160;
            })
            .sort((a, b) =>
              (a.dependentKind < b.dependentKind ? -1 : a.dependentKind > b.dependentKind ? 1
                : a.dependentId < b.dependentId ? -1 : a.dependentId > b.dependentId ? 1 : 0));
          const after = hasCursor
            ? ordered.filter((e) =>
                e.dependentKind > String(params[2])
                || (e.dependentKind === String(params[2]) && e.dependentId > String(params[3])))
            : ordered;
          return { rows: after.slice(0, limit).map((e) => ({
            project_id: e.projectId, dependent_kind: e.dependentKind,
            dependent_id: e.dependentId, decision_id: e.decisionId, state: e.state,
          })) };
        }
        return { rows: all.map((e) => ({
          project_id: e.projectId, dependent_kind: e.dependentKind,
          dependent_id: e.dependentId, decision_id: e.decisionId, state: e.state,
        })) };
      }
      // Dead-letter read. Honours ORDER BY event_id ASC + LIMIT and, when a
      // keyset cursor is supplied, the numeric `dl.event_id > $2::bigint`
      // predicate — so the bounded, resumable contract is exercised, not assumed.
      if (/FROM decision_invalidation_dead_letters/.test(trimmed)) {
        const proj = String(params[0]);
        // Must be table-qualified: a bare `ORDER BY event_id` resolves to the
        // ::text output alias and sorts lexicographically.
        assert.match(trimmed, /ORDER BY dl\.event_id ASC/, 'dead-letter recall must order by the numeric column');
        const hasCursor = /dl\.event_id > \$2::bigint/.test(trimmed);
        // The LIMIT bind index shifts by one when the keyset predicate takes $2.
        assert.match(
          trimmed,
          hasCursor ? /LIMIT \$3/ : /LIMIT \$2/,
          'dead-letter recall must be capped by the database, not in memory',
        );
        const afterId = hasCursor ? String(params[1]) : null;
        const limit = Number(params[hasCursor ? 2 : 1]);
        assert.ok(Number.isSafeInteger(limit) && limit > 0, 'recall limit must be a validated positive integer');
        const ordered = [...(deadLetters.get(proj) ?? [])]
          .sort((a, b) => (BigInt(a.eventId) < BigInt(b.eventId) ? -1 : BigInt(a.eventId) > BigInt(b.eventId) ? 1 : 0))
          .filter((d) => afterId === null || BigInt(d.eventId) > BigInt(afterId));
        return { rows: ordered.slice(0, limit).map((d) => ({
          project_id: proj, event_id: d.eventId, reason: d.reason,
        })) };
      }
      // Authority upsert
      if (/INSERT INTO decision_authority_store/.test(trimmed)) {
        const proj = String(params[0]);
        const list = authorities.get(proj) ?? [];
        const idx = list.findIndex((a) => a.decisionId === String(params[1]));
        const row: DecisionAuthorityRow = {
          projectId: proj, decisionId: String(params[1]), eventId: String(params[2]),
          idempotencyKey: String(params[3]), state: String(params[4]) as 'active' | 'superseded',
          supersedesDecisionId: params[5] ? String(params[5]) : null,
          supersededByDecisionId: params[6] ? String(params[6]) : null,
          rationale: String(params[7]),
        };
        if (idx >= 0) list[idx] = row; else list.push(row);
        authorities.set(proj, list);
        return { rows: [] };
      }
      // Predecessor mark
      if (/UPDATE decision_authority_store[\s\S]*SET state = 'superseded'/.test(trimmed)) {
        const proj = String(params[0]);
        const list = authorities.get(proj) ?? [];
        const idx = list.findIndex((a) => a.decisionId === String(params[1]));
        if (idx >= 0) {
          list[idx].state = 'superseded';
          list[idx].supersededByDecisionId = String(params[2]);
        }
        return { rows: [] };
      }
      // Edge upsert
      if (/INSERT INTO decision_dependency_edges/.test(trimmed)) {
        const proj = String(params[0]);
        const list = edges.get(proj) ?? [];
        const edge: DecisionDependencyEdgeRow = {
          projectId: proj, dependentKind: String(params[1]) as DecisionDependencyEdgeRow['dependentKind'],
          dependentId: String(params[2]), decisionId: String(params[3]), state: String(params[4]) as 'active',
        };
        const idx = list.findIndex((e) =>
          e.dependentKind === edge.dependentKind && e.dependentId === edge.dependentId && e.decisionId === edge.decisionId);
        if (idx >= 0) list[idx] = edge; else list.push(edge);
        edges.set(proj, list);
        return { rows: [] };
      }
      // Watermark observation — must NOT move last_event_id.
      if (/INSERT INTO decision_invalidation_cursor/.test(trimmed)
        && /watermark_event_id = EXCLUDED/.test(trimmed)) {
        const proj = String(params[0]);
        if (!cursor.has(proj)) cursor.set(proj, String(params[1]));
        return { rows: [] };
      }
      // Terminal halt escalation — advances the cursor and clears halt metadata.
      if (/INSERT INTO decision_invalidation_cursor/.test(trimmed)
        && /halted_event_id = NULL/.test(trimmed)) {
        const proj = String(params[0]);
        cursor.set(proj, String(params[1]));
        halted.delete(proj);
        return { rows: [] };
      }
      // Halt persistence — records the stuck event id and attempt count, must
      // NOT advance last_event_id past the halted event, and must never rewind
      // it below already-consumed events. Models the SQL literally: the cursor
      // only holds its existing value when the statement says GREATEST.
      if (/INSERT INTO decision_invalidation_cursor/.test(trimmed)
        && /halted_event_id = EXCLUDED/.test(trimmed)) {
        const proj = String(params[0]);
        const incoming = String(params[1]);
        const existing = cursor.get(proj) ?? '0';
        const nonRegressing = /GREATEST/.test(trimmed) && BigInt(existing) > BigInt(incoming);
        cursor.set(proj, nonRegressing ? existing : incoming);
        halted.set(proj, { eventId: String(params[2]), attempts: Number(params[3]) });
        return { rows: [] };
      }
      // Halt clear on advance.
      if (/UPDATE decision_invalidation_cursor[\s\S]*halted_event_id = NULL/.test(trimmed)) {
        const proj = String(params[0]);
        halted.delete(proj);
        return { rows: [] };
      }
      // Cursor advance
      if (/INSERT INTO decision_invalidation_cursor/.test(trimmed)) {
        const proj = String(params[0]);
        cursor.set(proj, String(params[1]));
        return { rows: [] };
      }
      // Dead-letter insert
      if (/INSERT INTO decision_invalidation_dead_letters/.test(trimmed)) {
        const proj = String(params[0]);
        const list = deadLetters.get(proj) ?? [];
        const eventId = String(params[1]);
        // ON CONFLICT DO NOTHING — exact replay is inert.
        if (!list.some((d) => d.eventId === eventId)) {
          list.push({ eventId, reason: String(params[2]) });
        }
        deadLetters.set(proj, list);
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}
/** A chain DEC-001 -> DEC-002 -> DEC-003 -> plan-1, i.e. a 3-hop radius. */
export function chainedEdges(): DecisionDependencyEdgeRow[] {
  return [
    { projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-002', decisionId: 'DEC-001', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-003', decisionId: 'DEC-002', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'DEC-003', state: 'active' },
  ];
}

export function seedChain(client: ReturnType<typeof ledgerClient>): void {
  client.authorities.set(PROJECT_ID, ['DEC-001', 'DEC-002', 'DEC-003'].map((decisionId, index) => ({
    projectId: PROJECT_ID,
    decisionId,
    eventId: String(index + 1),
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, decisionId),
    state: 'active' as const,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: `seed ${decisionId}`,
  })));
  client.edges.set(PROJECT_ID, chainedEdges());
}