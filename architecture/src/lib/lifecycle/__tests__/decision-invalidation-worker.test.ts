import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StoredNousEvent } from '../../events/types.js';
import {
  DEAD_LETTER_RECALL_DEFAULT_LIMIT,
  DEAD_LETTER_RECALL_MAX_LIMIT,
  DECISION_EVENT_CLASS,
  DECISION_INVALIDATION_SCHEMA_SQL,
  DECISION_RATIFIED_EVENT_TYPE,
  decisionIdempotencyKey,
  isTransientInvalidationFailure,
  planDecisionInvalidation,
  projectDecisionInvalidationEvents,
  projectPendingDecisionInvalidations,
  quarantineReason,
  recallActiveDecisionAuthorities,
  recallDecisionAuthority,
  recallDecisionInvalidationDeadLetters,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type RatifiedDecisionEventInput,
} from '../decision-invalidation-worker.js';
import {
  resolveAuthorityChain,
  type DecisionDependencyEdge,
  type StoredDecisionAuthority,
} from '../invalidation.js';

const PROJECT_ID = 'nous';

function event(id: string, payload: unknown, overrides: Partial<StoredNousEvent> = {}): StoredNousEvent {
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

function ratifiedPayload(decisionId: string, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    decisionId,
    rationale: `Rationale for ${decisionId}`,
    supersedesId: null,
    dependents: [],
    ...overrides,
  };
}

function emptyState() {
  return { authorities: [] as DecisionAuthorityRow[], edges: [] as DecisionDependencyEdgeRow[] };
}

function planInput(eventId: string, payload: unknown): RatifiedDecisionEventInput {
  return { eventId, projectId: PROJECT_ID, payload };
}

test('fresh ratification with no predecessor writes one authority and edges', () => {
  const plan = planDecisionInvalidation(
    planInput('1', ratifiedPayload('DEC-001', {
      dependents: [
        { kind: 'plan', id: 'plan-1' },
        { kind: 'evidence', id: 'ev-1' },
      ],
    })),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, false);
  assert.ok(plan.writes);
  assert.equal(plan.writes.authority.decisionId, 'DEC-001');
  assert.equal(plan.writes.authority.state, 'active');
  assert.equal(plan.writes.authority.supersedesDecisionId, null);
  assert.equal(plan.writes.edges.length, 2);
  assert.equal(plan.writes.invalidated.length, 0);
  assert.equal(plan.writes.predecessorsSuperseded.length, 0);
});

test('replay of the same event returns deduped', () => {
  const state = {
    authorities: [{
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'active' as const,
      supersedesDecisionId: null,
      supersededByDecisionId: null,
      rationale: 'test',
    }],
    edges: [],
  };
  const plan = planDecisionInvalidation(planInput('1', ratifiedPayload('DEC-001')), state);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, true);
  assert.equal(plan.writes, null);
});

test('same decision id from different event id fails closed', () => {
  const state = {
    authorities: [{
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'active' as const,
      supersedesDecisionId: null,
      supersededByDecisionId: null,
      rationale: 'test',
    }],
    edges: [],
  };
  const plan = planDecisionInvalidation(planInput('2', ratifiedPayload('DEC-001')), state);
  assert.equal(plan.ok, false);
  assert.match(plan.error, /decision_id_conflict/);
});

test('supersession applies correctly', () => {
  const predecessor: DecisionAuthorityRow = {
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'Original decision',
  };
  const edge: DecisionDependencyEdgeRow = {
    projectId: PROJECT_ID,
    dependentKind: 'plan',
    dependentId: 'plan-alpha',
    decisionId: 'DEC-001',
    state: 'active',
  };
  const state = { authorities: [predecessor], edges: [edge] };
  const plan = planDecisionInvalidation(
    planInput('2', ratifiedPayload('DEC-002', {
      supersedesId: 'DEC-001',
      dependents: [{ kind: 'evidence', id: 'ev-2' }],
    })),
    state,
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, false);
  assert.ok(plan.writes);
  assert.equal(plan.writes.authority.decisionId, 'DEC-002');
  assert.equal(plan.writes.authority.supersedesDecisionId, 'DEC-001');
  assert.equal(plan.writes.predecessorsSuperseded.length, 1);
  assert.equal(plan.writes.predecessorsSuperseded[0].decisionId, 'DEC-001');
  assert.equal(plan.writes.predecessorsSuperseded[0].supersededByDecisionId, 'DEC-002');
  assert.equal(plan.writes.invalidated.length, 1); // plan-alpha reachable from DEC-001
  assert.equal(plan.writes.invalidated[0].dependentId, 'plan-alpha');
  assert.equal(plan.writes.invalidated[0].state, 'stale_requires_revalidation');
});

test('already-superseded predecessor rejects branching without replacing its successor', () => {
  const authorities: DecisionAuthorityRow[] = [
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'superseded',
      supersedesDecisionId: null,
      supersededByDecisionId: 'DEC-002',
      rationale: 'Original decision',
    },
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-002',
      eventId: '2',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
      state: 'active',
      supersedesDecisionId: 'DEC-001',
      supersededByDecisionId: null,
      rationale: 'Committed successor',
    },
  ];

  const plan = planDecisionInvalidation(
    planInput('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-001' })),
    { authorities, edges: [] },
  );

  assert.deepEqual(plan, { ok: false, error: 'predecessor_already_superseded:DEC-001:DEC-002' });
  assert.equal(authorities[0].supersededByDecisionId, 'DEC-002');
  assert.equal(authorities[1].state, 'active');
});

test('unknown predecessor fails closed', () => {
  const plan = planDecisionInvalidation(
    planInput('1', ratifiedPayload('DEC-002', { supersedesId: 'DEC-NONEXISTENT' })),
    emptyState(),
  );
  assert.equal(plan.ok, false);
  assert.match(plan.error, /unknown_predecessor/);
});

test('self-supersession fails closed', () => {
  const plan = planDecisionInvalidation(
    planInput('1', ratifiedPayload('DEC-001', { supersedesId: 'DEC-001' })),
    emptyState(),
  );
  assert.equal(plan.ok, false);
  assert.match(plan.error, /self_supersession/);
});

test('cycle in supersession chain fails closed', () => {
  // Linear chain: DEC-003 -> DEC-002 -> DEC-001 is valid.
  const linear: DecisionAuthorityRow[] = [
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'superseded',
      supersedesDecisionId: null,
      supersededByDecisionId: 'DEC-002',
      rationale: 'A',
    },
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-002',
      eventId: '2',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
      state: 'active',
      supersedesDecisionId: 'DEC-001',
      supersededByDecisionId: null,
      rationale: 'B',
    },
  ];
  const plan = planDecisionInvalidation(
    planInput('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-002' })),
    { authorities: linear, edges: [] },
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.writes?.authority.decisionId, 'DEC-003');

  // Corrupt/legacy cyclic store must fail closed before any write:
  // DEC-001 -> DEC-002 -> DEC-001.
  const cyclic: DecisionAuthorityRow[] = [
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'active',
      supersedesDecisionId: 'DEC-002',
      supersededByDecisionId: 'DEC-002',
      rationale: 'A',
    },
    {
      projectId: PROJECT_ID,
      decisionId: 'DEC-002',
      eventId: '2',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
      state: 'active',
      supersedesDecisionId: 'DEC-001',
      supersededByDecisionId: 'DEC-001',
      rationale: 'B',
    },
  ];
  const cyclePlan = planDecisionInvalidation(
    planInput('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' })),
    { authorities: cyclic, edges: [] },
  );
  assert.equal(cyclePlan.ok, false);
  assert.match(cyclePlan.error, /decision_cycle/);
});

test('batch projectDecisionInvalidationEvents converges predecessor + replacement in one pass', () => {
  const events = [
    event('1', ratifiedPayload('DEC-001', {
      dependents: [{ kind: 'plan', id: 'plan-a' }],
    })),
    event('2', ratifiedPayload('DEC-002', {
      supersedesId: 'DEC-001',
      dependents: [{ kind: 'evidence', id: 'ev-2' }],
    })),
  ];
  const result = projectDecisionInvalidationEvents(events, emptyState());
  assert.equal(result.applied, 2);
  assert.equal(result.deduped, 0);
  assert.equal(result.lastEventId, '2');
  assert.equal(result.authorityWrites.length, 2);
  assert.equal(result.predecessorMarks.length, 1);
  assert.equal(result.edgeActivations.length, 2); // plan-a + ev-2
  assert.equal(result.edgeInvalidations.length, 1); // plan-a becomes stale
  // plan-a is both in edgeActivations (as DEC-001 active) and edgeInvalidations (stale via DEC-001 reachable)
  const stale = result.edgeInvalidations[0];
  assert.equal(stale.dependentId, 'plan-a');
  assert.equal(stale.state, 'stale_requires_revalidation');
  // State reflects the final supersession
  assert.equal(result.state.authorities.length, 2);
  assert.equal(result.state.authorities.find((a) => a.decisionId === 'DEC-001')?.state, 'superseded');
  assert.equal(result.state.authorities.find((a) => a.decisionId === 'DEC-002')?.state, 'active');
});

test('batch dedup of already-applied events is inert', () => {
  const state = {
    authorities: [{
      projectId: PROJECT_ID,
      decisionId: 'DEC-001',
      eventId: '1',
      idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
      state: 'active' as const,
      supersedesDecisionId: null,
      supersededByDecisionId: null,
      rationale: 'test',
    }],
    edges: [],
  };
  const result = projectDecisionInvalidationEvents([event('1', ratifiedPayload('DEC-001'))], state);
  assert.equal(result.applied, 0);
  assert.equal(result.deduped, 1);
  assert.equal(result.lastEventId, '1');
  assert.equal(result.authorityWrites.length, 0);
});

test('projectDecisionInvalidationEvents with events sorted out of order still converges', () => {
  const events = [
    event('2', ratifiedPayload('DEC-002', {
      supersedesId: 'DEC-001',
      dependents: [{ kind: 'checkpoint', id: 'cp-2' }],
    })),
    event('1', ratifiedPayload('DEC-001', {
      dependents: [{ kind: 'checkpoint', id: 'cp-1' }],
    })),
  ];
  const result = projectDecisionInvalidationEvents(events, emptyState());
  assert.equal(result.applied, 2);
  assert.equal(result.lastEventId, '2');
  assert.equal(result.state.authorities.find((a) => a.decisionId === 'DEC-001')?.state, 'superseded');
});

test('invalid payload is quarantined with a bounded stable code, not thrown', () => {
  const events = [event('1', { notDecision: true })];
  const result = projectDecisionInvalidationEvents(events, emptyState());
  // Poison events are quarantined, not thrown — the cursor must advance past them
  // so later valid events are not permanently stalled.
  assert.equal(result.applied, 0);
  assert.equal(result.quarantined.length, 1);
  assert.equal(result.quarantined[0].eventId, '1');
  assert.match(result.quarantined[0].reason, /^invalid_decision_id$/);
  assert.equal(result.lastEventId, '1', 'cursor advances past the poison event');
  // Raw payload must not leak into the dead-letter reason.
  assert.equal(result.quarantined[0].reason.includes('notDecision'), false);
});

test('projectPendingDecisionInvalidations uses worker-owned cursor, not consumed_at', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [] };
      // No open blast radius: this lane starts clean.
      if (/FROM decision_invalidation_pending/.test(trimmed)) return { rows: [] };
      if (/DELETE FROM decision_invalidation_pending/.test(trimmed)) return { rows: [] };
      // Cursor query — settled watermark at id 1, so event 1 is consumable.
      if (/FROM decision_invalidation_cursor/.test(trimmed)) {
        return { rows: [{
          last_event_id: '0',
          watermark_event_id: '1',
          watermark_snapshot_xmax: '100',
          settled: true,
        }] };
      }
      // Event select
      if (/FROM nous_events/.test(trimmed)) {
        // Watermark probe — must be checked before the generic select branch.
        if (/pg_snapshot_xmax/.test(trimmed)) {
          return { rows: [{ max_id: '1', xmax: '100' }] };
        }
        if (/e\.id > \$4::bigint/.test(trimmed)) {
          return { rows: [{
            id: '1',
            event_type: DECISION_RATIFIED_EVENT_TYPE,
            source: 'nous-worker',
            subject_type: 'decision',
            subject_id: 'DEC-001',
            task_id: null,
            session_id: null,
            payload: ratifiedPayload('DEC-001'), // pg returns JSONB as parsed object
            created_at: '2026-08-14T10:00:00.000Z',
            consumed_at: null,
            idempotency_key: null,
            host_event_id: null,
            project_id: PROJECT_ID,
            run_id: null,
            event_class: DECISION_EVENT_CLASS,
            causation_id: null,
            correlation_id: null,
            generation: 1,
            trust_level: 'high',
            received_at: '2026-08-14T10:00:00.000Z',
          }] };
        }
        return { rows: [] };
      }
      // State read
      if (/FROM decision_authority_store/.test(trimmed)) return { rows: [] };
      if (/FROM decision_dependency_edges/.test(trimmed)) return { rows: [] };
      // Write statements
      if (/INSERT INTO decision_authority_store/.test(trimmed)) return { rows: [] };
      if (/UPDATE decision_authority_store/.test(trimmed)) return { rows: [] };
      if (/INSERT INTO decision_dependency_edges/.test(trimmed)) return { rows: [] };
      if (/INSERT INTO decision_invalidation_cursor/.test(trimmed)) return { rows: [] };
      if (/INSERT INTO decision_invalidation_dead_letters/.test(trimmed)) return { rows: [] };
      throw new Error(`unexpected query: ${sql}`);
    },
  };

  const result = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID,
    client: client as any,
    limit: 100,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.eventsProcessed, 1);
  assert.equal(result.decisionsApplied, 1);

  // Verify worker uses its own cursor, never consumed_at
  const sqls = calls.map((c) => c.sql.trim());
  assert.ok(sqls.some((s) => /SELECT [\s\S]*FROM decision_invalidation_cursor/.test(s)), 'must read worker-owned cursor');
  assert.equal(sqls.some((s) => /UPDATE nous_events SET consumed_at/.test(s)), false, 'must NOT write consumed_at');
  assert.ok(sqls.some((s) => /INSERT INTO decision_invalidation_cursor/.test(s)), 'must advance worker-owned cursor');
  const timeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sqls.findIndex((sql) => /SELECT pg_advisory_xact_lock/.test(sql));
  assert.ok(timeout >= 0, 'must bound lock wait');
  assert.ok(lock > timeout, 'must set lock timeout before advisory lock');
});

test('authority chain fails closed when a superseded successor is missing', () => {
  const stale: StoredDecisionAuthority = {
    decisionId: 'DEC-001',
    eventId: '1',
    state: 'superseded',
    supersedesDecisionId: null,
    supersededByDecisionId: 'DEC-MISSING',
    rationale: 'Stale authority',
  };

  assert.deepEqual(
    resolveAuthorityChain([stale], stale.decisionId),
    { ok: false, error: 'broken_authority_chain:DEC-001:DEC-MISSING' },
  );
});

test('authority chain fails closed on a successor cycle', () => {
  const first: StoredDecisionAuthority = {
    decisionId: 'DEC-001',
    eventId: '1',
    state: 'superseded',
    supersedesDecisionId: null,
    supersededByDecisionId: 'DEC-002',
    rationale: 'First',
  };
  const second: StoredDecisionAuthority = {
    decisionId: 'DEC-002',
    eventId: '2',
    state: 'superseded',
    supersedesDecisionId: 'DEC-001',
    supersededByDecisionId: 'DEC-001',
    rationale: 'Second',
  };

  assert.deepEqual(
    resolveAuthorityChain([first, second], first.decisionId),
    { ok: false, error: 'authority_chain_cycle:DEC-001' },
  );
});

test('authority chain does not report a row with a successor as current', () => {
  const inconsistent: StoredDecisionAuthority = {
    decisionId: 'DEC-001',
    eventId: '1',
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: 'DEC-002',
    rationale: 'Incorrect active flag',
  };
  const current: StoredDecisionAuthority = {
    decisionId: 'DEC-002',
    eventId: '2',
    state: 'active',
    supersedesDecisionId: 'DEC-001',
    supersededByDecisionId: null,
    rationale: 'Current',
  };

  const result = resolveAuthorityChain([inconsistent, current], inconsistent.decisionId);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.isActive, false);
  assert.equal(result.activeAuthority.decisionId, 'DEC-002');
  assert.equal(result.supersedingDecision?.decisionId, 'DEC-002');
});

test('authority recall returns active successor and auditable predecessor chain within project', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      return {
        rows: [
          {
            project_id: PROJECT_ID,
            decision_id: 'DEC-001',
            event_id: '1',
            idempotency_key: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
            state: 'superseded',
            supersedes_decision_id: null,
            superseded_by_decision_id: 'DEC-002',
            rationale: 'Original rationale',
          },
          {
            project_id: PROJECT_ID,
            decision_id: 'DEC-002',
            event_id: '2',
            idempotency_key: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
            state: 'superseded',
            supersedes_decision_id: 'DEC-001',
            superseded_by_decision_id: 'DEC-003',
            rationale: 'Intermediate rationale',
          },
          {
            project_id: PROJECT_ID,
            decision_id: 'DEC-003',
            event_id: '3',
            idempotency_key: decisionIdempotencyKey(PROJECT_ID, 'DEC-003'),
            state: 'active',
            supersedes_decision_id: 'DEC-002',
            superseded_by_decision_id: null,
            rationale: 'Current rationale',
          },
        ],
      };
    },
  };

  const result = await recallDecisionAuthority({
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    client,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.requested.decisionId, 'DEC-001');
  assert.equal(result.isActive, false);
  assert.equal(result.activeAuthority.decisionId, 'DEC-003');
  assert.equal(result.supersedingDecision?.decisionId, 'DEC-003');
  assert.deepEqual(
    result.predecessorChain.map((decision) => [decision.decisionId, decision.rationale]),
    [
      ['DEC-002', 'Intermediate rationale'],
      ['DEC-001', 'Original rationale'],
    ],
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /WHERE project_id = \$1/);
  assert.deepEqual(calls[0].params, [PROJECT_ID]);
});

test('active authority recall is project-scoped and excludes superseded rows in SQL', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      return {
        rows: [{
          project_id: PROJECT_ID,
          decision_id: 'DEC-003',
          event_id: '3',
          idempotency_key: decisionIdempotencyKey(PROJECT_ID, 'DEC-003'),
          state: 'active',
          supersedes_decision_id: 'DEC-002',
          superseded_by_decision_id: null,
          rationale: 'Current rationale',
        }],
      };
    },
  };

  const result = await recallActiveDecisionAuthorities({ projectId: PROJECT_ID, client });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.authorities.map((item) => item.decisionId), ['DEC-003']);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /project_id = \$1/);
  assert.match(calls[0].sql, /state = 'active'/);
  assert.match(calls[0].sql, /superseded_by_decision_id IS NULL/);
  assert.deepEqual(calls[0].params, [PROJECT_ID]);
});

test('schema SQL matches migration file', () => {
  const migration = readFileSync(
    new URL('../../../../db/migrations/2026-08-14_decision_invalidation.sql', import.meta.url),
    'utf8',
  );
  for (const table of ['decision_authority_store', 'decision_dependency_edges', 'decision_invalidation_cursor']) {
    assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes(table), `schema SQL must define ${table}`);
    assert.ok(migration.includes(table), `migration must define ${table}`);
  }
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, decision_id)'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, dependent_kind, dependent_id, decision_id)'));
  // cursor table uses inline PRIMARY KEY constraint on project_id
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('project_id TEXT PRIMARY KEY'));
  // Cursor uses last_event_id BIGINT NOT NULL DEFAULT 0
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('last_event_id BIGINT NOT NULL DEFAULT 0'));
});

test('invalidated dependent edges are marked stale_requires_revalidation through transitive decision dependents', () => {
  const dec1: DecisionAuthorityRow = {
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'A',
  };
  const dec2: DecisionAuthorityRow = {
    projectId: PROJECT_ID,
    decisionId: 'DEC-002',
    eventId: '2',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'B',
  };
  const edges: DecisionDependencyEdgeRow[] = [
    { projectId: PROJECT_ID, dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'DEC-001', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-002', decisionId: 'DEC-001', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'evidence', dependentId: 'ev-1', decisionId: 'DEC-002', state: 'active' },
  ];
  // DEC-003 supersedes DEC-001 -> should invalidate plan-1, DEC-002 (transitive), and ev-1 (through DEC-002)
  const plan = planDecisionInvalidation(
    planInput('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-001' })),
    { authorities: [dec1, dec2], edges },
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.writes);
  // plan-1 (direct), DEC-002 (decision dep of DEC-001), ev-1 (through DEC-002)
  const invalidated = plan.writes.invalidated.map((i) => i.dependentId).sort();
  assert.deepEqual(invalidated, ['DEC-002', 'ev-1', 'plan-1']);
  assert.ok(plan.writes.invalidated.every((i) => i.state === 'stale_requires_revalidation'));
});

test('idempotency key is stable per project-decision pair', () => {
  const key1 = decisionIdempotencyKey('proj-a', 'DEC-001');
  const key2 = decisionIdempotencyKey('proj-b', 'DEC-001');
  const key3 = decisionIdempotencyKey('proj-a', 'DEC-002');
  const key4 = decisionIdempotencyKey('proj-a', 'DEC-001');
  assert.equal(key1, 'decision-ratified:proj-a:DEC-001');
  assert.equal(key4, key1);
  assert.notEqual(key1, key2);
  assert.notEqual(key1, key3);
});

// ---------------------------------------------------------------------------
// E5: poison-event quarantine — a single malformed event must not permanently
// stall unrelated later events. The worker must advance its cursor past a
// quarantined poison event, record a bounded stable dead-letter code (never
// raw payload/driver text or IDs), and allow later valid events to process.
// ---------------------------------------------------------------------------

test('quarantineReason maps raw errors with IDs/paths to bounded stable categories', () => {
  // Cycle errors contain decision IDs and cycle paths — must be collapsed to category.
  assert.equal(quarantineReason('dependency_cycle:DEC-001->DEC-002->DEC-001'), 'dependency_cycle');
  assert.equal(quarantineReason('decision_cycle:DEC-001->DEC-002->DEC-001'), 'decision_cycle');
  assert.equal(quarantineReason('predecessor_already_superseded:DEC-001:DEC-002'), 'predecessor_already_superseded');
  assert.equal(quarantineReason('decision_id_conflict:DEC-001'), 'decision_id_conflict');
  // Depth/node exceeded carry a count — collapsed to category.
  assert.equal(quarantineReason('dependency_depth_exceeded:2'), 'dependency_depth_exceeded');
  assert.equal(quarantineReason('dependency_nodes_exceeded:2'), 'dependency_nodes_exceeded');
  // Bounded codes with no suffix pass through directly.
  assert.equal(quarantineReason('invalid_decision_id'), 'invalid_decision_id');
  assert.equal(quarantineReason('invalid_decision_payload'), 'invalid_decision_payload');
  assert.equal(quarantineReason('unknown_predecessor'), 'unknown_predecessor');
  assert.equal(quarantineReason('self_supersession'), 'self_supersession');
  // Unknown prefix fails closed to a generic bounded category, never raw text.
  assert.equal(quarantineReason('some_unknown_error:with:colons'), 'unknown_invalidation_failure');
});

/**
 * Fake client that serves events from a ledger keyed by id, persists cursor
 * and dead-letter rows into in-memory maps, and simulates SELECT ... FOR UPDATE.
 * Exposes internal maps for test seeding (edges, authorities).
 */
function ledgerClient(opts: {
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

test('a fresh worker run completes a cascade interrupted before its cursor commit', async () => {
  // The replacement authority, predecessor mark, and stale-dependent edge form
  // one cascade. Interrupt after the predecessor mark, then construct a fresh
  // worker run over the same durable state: the interrupted transaction must
  // leave no partial cascade for replay to mistake as complete.
  const client = ledgerClient({
    events: [event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'Original decision',
  }]);
  client.edges.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    dependentKind: 'plan',
    dependentId: 'plan-1',
    decisionId: 'DEC-001',
    state: 'active',
  }]);

  const originalQuery = client.query;
  let interrupted = false;
  client.query = async (sql: string, params: unknown[] = []) => {
    const result = await originalQuery(sql, params);
    if (!interrupted && /UPDATE decision_authority_store[\s\S]*SET state = 'superseded'/.test(sql.trim())) {
      interrupted = true;
      throw new Error('simulated mid-cascade interruption');
    }
    return result;
  };

  const interruptedRun = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(interruptedRun.ok, false, 'the injected interruption must abort the first run');
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'an interrupted cascade must not advance its cursor');

  const resumed = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(resumed.ok, true, `fresh worker run failed: ${resumed.ok ? '' : resumed.error}`);
  if (!resumed.ok) return;
  assert.equal(resumed.decisionsApplied, 1, 'the replacement event must replay after rollback');
  assert.equal(client.cursor.get(PROJECT_ID), '2', 'the completed cascade advances the cursor once');
  assert.equal(
    client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === 'plan-1')?.state,
    'stale_requires_revalidation',
    'replay must complete the downstream invalidation rather than dedupe a partial cascade',
  );
});

// ---------------------------------------------------------------------------
// E5 resumable `invalidation_pending` (NOUS_EVIDENCE_SPEC §6): "Reaching a bound
// records `invalidation_pending` and resumes in a later invocation; affected
// dependents cannot remain current merely because traversal is incomplete."
//
// The bound here caps the BLAST RADIUS of one supersession, which is a different
// axis from the batch `limit` that caps how many EVENTS a run consumes. A radius
// larger than one pass must not fail the event, and must not advance the cursor
// past it until the radius is closed.
// ---------------------------------------------------------------------------

/** A chain DEC-001 -> DEC-002 -> DEC-003 -> plan-1, i.e. a 3-hop radius. */
function chainedEdges(): DecisionDependencyEdgeRow[] {
  return [
    { projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-002', decisionId: 'DEC-001', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-003', decisionId: 'DEC-002', state: 'active' },
    { projectId: PROJECT_ID, dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'DEC-003', state: 'active' },
  ];
}

function seedChain(client: ReturnType<typeof ledgerClient>): void {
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

test('a radius larger than the pass bound persists durable invalidation_pending instead of failing the event', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true, `first pass failed: ${first.ok ? '' : first.error}`);
  if (!first.ok) return;

  // The pass did real work and DISCLOSED that the radius is incomplete.
  assert.equal(first.invalidationPending, true, 'an incomplete radius must be disclosed, not reported as complete');
  assert.ok(first.invalidated >= 1, 'a bounded pass must still mark what it reached');

  // Durable, not in-memory: the frontier survives for a later invocation.
  const pending = client.pending.get(PROJECT_ID);
  assert.ok(pending, 'the frontier must be persisted, or a restart would lose it');
  assert.equal(pending.eventId, '4', 'the pending row must name the event whose radius is open');
  const frontier = [...client.pendingNodes.values()].filter((node) => node.state === 'pending');
  assert.ok(frontier.length > 0, 'an incomplete radius must persist a non-empty frontier');

  // The cursor must NOT pass an event whose radius is still open — doing so
  // would leave the unreached dependents readable as current forever.
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'an open radius must not advance the cursor past its event');

  // What WAS reached is already non-current. Incomplete traversal never means
  // "still current".
  const staled = (client.edges.get(PROJECT_ID) ?? []).filter((e) => e.state === 'stale_requires_revalidation');
  assert.ok(staled.length >= 1, 'dependents reached by a bounded pass are stale immediately');
});

test('a second pass continues from the durable frontier without rescanning, then a third is idempotent', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.invalidationPending, true);
  const visitedOf = (): string[] => [...client.pendingNodes.values()]
    .filter((node) => node.state === 'visited').map((node) => node.decisionId);
  assert.ok(visitedOf().length > 0, 'the first pass must record what it already expanded');

  // Drive passes until the radius closes. Each one must make progress.
  let passes = 1;
  let last = first;
  while (last.invalidationPending && passes < 10) {
    const before = visitedOf();
    const next = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
    });
    assert.equal(next.ok, true, `pass ${passes + 1} failed: ${next.ok ? '' : next.error}`);
    if (!next.ok) return;
    // NO RESCAN: the visited set only grows while the radius is open, so no
    // expanded decision is ever walked twice. (It vanishes with the root row
    // once the radius closes, which is the point at which it is no longer
    // needed — the marks are already durable.)
    if (next.invalidationPending) {
      const after = visitedOf();
      for (const id of before) {
        assert.ok(after.includes(id), `pass ${passes + 1} must not forget expanded decision ${id}`);
      }
    }
    last = next;
    passes += 1;
  }

  assert.equal(last.invalidationPending, false, 'continuation must eventually close the radius');
  assert.ok(passes >= 2, 'a bounded radius must genuinely require more than one pass');

  // COMPLETE RADIUS. Every dependent the exhaustive walk would reach is stale.
  const edges = client.edges.get(PROJECT_ID) ?? [];
  for (const dependentId of ['DEC-002', 'DEC-003', 'plan-1']) {
    assert.equal(
      edges.find((e) => e.dependentId === dependentId)?.state,
      'stale_requires_revalidation',
      `${dependentId} must be non-current once the radius closes`,
    );
  }

  // Only once the radius is closed may the cursor advance past the event.
  assert.equal(client.cursor.get(PROJECT_ID), '4', 'a closed radius releases the cursor');
  // And the durable pending row is cleared rather than left to be replayed.
  assert.equal(client.pending.get(PROJECT_ID), undefined, 'a closed radius must clear its frontier');
  assert.equal(client.pendingNodes.size, 0, 'closing a radius must cascade its frontier nodes away');

  // A third pass over settled state is inert: no new work, no regression.
  const third = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(third.ok, true);
  if (!third.ok) return;
  assert.equal(third.invalidationPending, false);
  assert.equal(third.invalidated, 0, 'an idempotent third pass must mark nothing new');
  assert.equal(client.cursor.get(PROJECT_ID), '4', 'an idempotent pass must not move the cursor');
  for (const dependentId of ['DEC-002', 'DEC-003', 'plan-1']) {
    assert.equal(
      edges.find((e) => e.dependentId === dependentId)?.state,
      'stale_requires_revalidation',
      `${dependentId} must stay non-current across an idempotent pass`,
    );
  }
});

test('a corrupt durable frontier fails closed rather than reading as a completed radius', async () => {
  const client = ledgerClient({
    events: [event('4', ratifiedPayload('DEC-004', { supersedesId: 'DEC-001' }))],
  });
  seedChain(client);

  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.invalidationPending, true);

  // Corrupt the persisted frontier the way malformed durable state would look.
  // A HALF-SET keyset is the interesting corruption: resuming from a forged
  // boundary would skip every edge between the real position and the forged
  // one, and those dependents would stay readable as current with no trace.
  const node = [...client.pendingNodes.values()].find((item) => item.state === 'pending');
  assert.ok(node, 'the first pass must leave a frontier to corrupt');
  node.cursorDependentKind = 'evidence';
  node.cursorDependentId = null;

  const resumed = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: 1,
  });
  // Fail closed: never silently drop the remaining radius, and never advance.
  assert.equal(resumed.ok, false, 'a corrupt frontier must not resolve as a completed radius');
  assert.equal(client.cursor.get(PROJECT_ID), '0', 'a corrupt frontier must not release the cursor');
});

test('a decision wider than the pass budget resumes mid-adjacency instead of overrunning it', async () => {
  // The reviewer-measured overrun: `decision_dependency_edges` accumulates from
  // multiple payloads and other producers, so ONE decision's adjacency is
  // bounded by nothing a single payload declared. A pass that started a node and
  // then wrote its whole adjacency would blow through any declared budget.
  const WIDTH = 40;
  const BUDGET = 6;
  const client = ledgerClient({
    events: [event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'active',
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'wide',
  }]);
  client.edges.set(PROJECT_ID, Array.from({ length: WIDTH }, (_, index) => ({
    projectId: PROJECT_ID,
    dependentKind: 'evidence' as const,
    dependentId: `ev-${String(index).padStart(3, '0')}`,
    decisionId: 'DEC-001',
    state: 'active' as const,
  })));

  let passes = 0;
  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  while (passes < 50) {
    assert.equal(last.ok, true, `pass ${passes} failed: ${last.ok ? '' : last.error}`);
    if (!last.ok) return;
    assert.ok(
      last.invalidated <= BUDGET,
      `pass ${passes} wrote ${last.invalidated} edges under a declared budget of ${BUDGET}`,
    );
    if (!last.invalidationPending) break;
    // While the node is mid-adjacency it stays PENDING with a keyset position,
    // which is what lets the next pass resume rather than restart.
    const open = [...client.pendingNodes.values()].find((n) => n.decisionId === 'DEC-001');
    if (open?.state === 'pending' && open.cursorDependentId !== null) {
      assert.equal(open.cursorDependentKind, 'evidence');
    }
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
    passes += 1;
  }

  // Bounded per pass, complete overall — mid-adjacency resumption loses nothing
  // and repeats nothing.
  const staled = (client.edges.get(PROJECT_ID) ?? []).filter((e) => e.state === 'stale_requires_revalidation');
  assert.equal(staled.length, WIDTH, 'every dependent of the wide node must end non-current');
  assert.ok(passes >= WIDTH / BUDGET - 1, 'a wide node must genuinely take several bounded passes');
  assert.equal(client.pending.get(PROJECT_ID), undefined, 'a converged radius clears its frontier');
});

test('resumable traversal follows an already-stale decision edge to its active descendants', async () => {
  // A prior invalidation can legitimately stale the decision edge while its
  // descendants remain current. Hiding all stale rows from the resumable page
  // would then drop the only path to that subtree and release the cursor early.
  const BUDGET = 4;
  const client = ledgerClient({
    events: [event('3', ratifiedPayload('DEC-NEXT', { supersedesId: 'DEC-ROOT' }))],
  });
  client.authorities.set(PROJECT_ID, ['DEC-ROOT', 'DEC-MID'].map((decisionId, index) => ({
    projectId: PROJECT_ID,
    decisionId,
    eventId: String(index + 1),
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, decisionId),
    state: 'active' as const,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: `seed ${decisionId}`,
  })));
  client.edges.set(PROJECT_ID, [
    {
      projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-MID',
      decisionId: 'DEC-ROOT', state: 'stale_requires_revalidation',
    },
    ...Array.from({ length: 10 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `root-${String(index).padStart(2, '0')}`,
      decisionId: 'DEC-ROOT',
      state: 'active' as const,
    })),
    ...Array.from({ length: 3 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `below-${index}`,
      decisionId: 'DEC-MID',
      state: 'active' as const,
    })),
  ]);

  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  for (let pass = 0; last.ok && last.invalidationPending && pass < 20; pass += 1) {
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
  }
  assert.equal(last.ok, true, `the finite radius must converge: ${last.ok ? '' : last.error}`);
  if (!last.ok) return;
  assert.equal(last.invalidationPending, false);
  for (const id of ['below-0', 'below-1', 'below-2']) {
    assert.equal(
      client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === id)?.state,
      'stale_requires_revalidation',
      `${id} must be reached through the already-stale decision edge`,
    );
  }
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the cursor releases only after the subtree is stale');
});

test('a decision-kind dependent whose id is charset-permissive expands instead of wedging the lane', async () => {
  // RED: ingest admits `{kind:'decision', id:'docs/a b.md'}` because a DEPENDENT
  // id is bounded by length alone, and the adjacency page now returns it. The
  // frontier node table then refused the same value on its stricter
  // decision-id charset, so the INSERT raised 23514, the transaction rolled
  // back, and the radius could never close — a permanent wedge with no dead
  // letter and no halt escalation, because neither path is ever reached.
  const LOOSE = 'docs/a b.md';
  const BUDGET = 4;
  const client = ledgerClient({
    events: [event('3', ratifiedPayload('DEC-NEXT', { supersedesId: 'DEC-ROOT' }))],
  });
  client.authorities.set(PROJECT_ID, [{
    projectId: PROJECT_ID,
    decisionId: 'DEC-ROOT',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-ROOT'),
    state: 'active' as const,
    supersedesDecisionId: null,
    supersededByDecisionId: null,
    rationale: 'seed DEC-ROOT',
  }]);
  client.edges.set(PROJECT_ID, [
    {
      projectId: PROJECT_ID, dependentKind: 'decision', dependentId: LOOSE,
      decisionId: 'DEC-ROOT', state: 'active',
    },
    // Wide enough that the radius crosses the pass budget, so the frontier is
    // genuinely persisted rather than resolved inside a single pass.
    ...Array.from({ length: 9 }, (_, index) => ({
      projectId: PROJECT_ID,
      dependentKind: 'evidence' as const,
      dependentId: `root-${index}`,
      decisionId: 'DEC-ROOT',
      state: 'active' as const,
    })),
  ]);

  let last = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
  });
  for (let pass = 0; last.ok && last.invalidationPending && pass < 20; pass += 1) {
    last = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 100, maxInvalidationsPerPass: BUDGET,
    });
  }

  assert.equal(last.ok, true, `a storable edge must not wedge the lane: ${last.ok ? '' : last.error}`);
  if (!last.ok) return;
  assert.equal(last.invalidationPending, false, 'the radius must close, not stay open forever');
  assert.equal(
    client.edges.get(PROJECT_ID)?.find((edge) => edge.dependentId === LOOSE)?.state,
    'stale_requires_revalidation',
    'the permissive decision edge itself must still be marked, not skipped',
  );
  // Nothing is under-invalidated by declining to expand it. Expansion asks the
  // edge table for rows whose `decision_id` is this value, and every writer of
  // that column supplies an id minted under the strict charset, so no such row
  // can exist. The node is a leaf by construction, not by assumption.
  assert.equal(
    (client.edges.get(PROJECT_ID) ?? []).filter((edge) => edge.decisionId === LOOSE).length,
    0,
    'a permissive id can never be an authority, so it has no adjacency to lose',
  );
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the cursor must release once the radius is closed');
});

test('poison event mid-batch does not permanently stall later valid events (cursor advances past poison)', async () => {
  // Event 1 is valid; event 2 is a poison (invalid decision id); event 3 is valid.
  const events = [
    event('1', ratifiedPayload('DEC-001', { dependents: [{ kind: 'plan', id: 'plan-1' }] })),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003', { dependents: [{ kind: 'evidence', id: 'ev-3' }] })),
  ];
  const client = ledgerClient({ events });

  // First run: batch limit 3. The poison event must not abort the whole batch.
  // DEC-001 applies; event 2 is quarantined with a bounded code; DEC-003 applies.
  const first = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(first.ok, true, `first run failed: ${first.ok ? '' : first.error}`);
  if (!first.ok) return;
  assert.equal(first.eventsProcessed, 3, 'all 3 events must be counted as processed');
  assert.equal(first.decisionsApplied, 2, 'DEC-001 + DEC-003 applied, poison skipped');
  assert.equal(first.quarantined, 1, 'one poison event quarantined');

  // Cursor must have advanced PAST the poison event — to event 3, not stuck at 1.
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'cursor must advance past poison to last event id');

  // The poison event must be recorded in the dead-letter table with a bounded code.
  const dl = client.deadLetters.get(PROJECT_ID) ?? [];
  assert.equal(dl.length, 1);
  assert.equal(dl[0].eventId, '2');
  assert.match(dl[0].reason, /^invalid_decision_id$/, 'reason must be a bounded stable code, not raw payload text');
  // The raw payload must NOT leak into the dead-letter reason.
  assert.equal(dl[0].reason.includes('notDecision'), false, 'raw payload must not leak');

  // Second run: no new events — replay below cursor is inert.
  const second = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.eventsProcessed, 0);
  assert.equal(second.quarantined, 0);
});

test('replay after poison quarantine does not re-quarantine the same event (idempotent dead-letter)', async () => {
  // Cursor already advanced past event 2 in the previous test's scenario.
  // A replay must not reselect or re-quarantine an already-quarantined event.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  // Run once to quarantine event 2 and advance cursor to 3.
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  const dlAfterFirst = (client.deadLetters.get(PROJECT_ID) ?? []).length;

  // Run again — cursor is at 3, so nothing is reselected.
  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.quarantined, 0, 'replay must not re-quarantine');
  assert.equal((client.deadLetters.get(PROJECT_ID) ?? []).length, dlAfterFirst, 'dead-letter count must not grow');
});

test('concurrent workers serialize via advisory lock and do not double-process (cursor guard)', async () => {
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002')),
  ];
  const client = ledgerClient({ events });

  // Run twice in sequence (the advisory lock serializes real concurrent runs;
  // the cursor guard ensures the second run finds nothing new).
  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.decisionsApplied, 2);

  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.eventsProcessed, 0, 'second run must find no new events — cursor advanced');
  assert.equal(second.decisionsApplied, 0);
});

test('a poison event with a dependency cycle reason is quarantined with a bounded code, not raw edge text', async () => {
  // DEC-001 has a self-cycle edge. Superseding it triggers collectReachableDependents
  // which fails with dependency_cycle:DEC-001->DEC-001. The dead-letter reason must be
  // a bounded stable category code, not the raw cycle path with IDs.
  const cycleEdge: DecisionDependencyEdgeRow = {
    projectId: PROJECT_ID, dependentKind: 'decision', dependentId: 'DEC-001',
    decisionId: 'DEC-001', state: 'active',
  };

  // Only event 1 in the first batch — event 2 will be added after the cycle is injected.
  const client = ledgerClient({ events: [event('1', ratifiedPayload('DEC-001'))] });

  // Run event 1 first to establish DEC-001 authority.
  const firstRun = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(firstRun.ok, true);

  // Now inject the self-cycle edge into the fake client's edge store.
  const existing = client.edges.get(PROJECT_ID) ?? [];
  existing.push(cycleEdge);
  client.edges.set(PROJECT_ID, existing);

  // Add event 2 (supersedes DEC-001) to the ledger and run again.
  client.pushEvent(event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-001' })));

  const secondRun = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(secondRun.ok, true, `cycle must not crash the worker: ${secondRun.ok ? '' : secondRun.error}`);
  if (!secondRun.ok) return;
  assert.equal(secondRun.quarantined, 1, 'the cycle-triggering event must be quarantined');
  const dl = client.deadLetters.get(PROJECT_ID) ?? [];
  const cycleDl = dl.find((d) => d.eventId === '2');
  assert.ok(cycleDl, 'event 2 must have a dead-letter entry');
  assert.equal(cycleDl!.reason, 'dependency_cycle', 'reason must be a bounded category code');
  // No IDs or cycle path details must leak into the dead-letter reason.
  assert.equal(cycleDl!.reason.includes('DEC-001'), false, 'no decision IDs in reason');
  assert.equal(cycleDl!.reason.includes('->'), false, 'no cycle path in reason');
  assert.equal(cycleDl!.reason.includes('Error:'), false, 'no driver text in reason');
});

test('fail-closed: a poison event does not silently truncate blast radius of a later valid supersession', async () => {
  // Event 1: DEC-001 with a plan dependent.
  // Event 2: poison (invalid).
  // Event 3: DEC-003 supersedes DEC-001 — its blast radius (plan-1) must be invalidated
  //          correctly. The poison event must not cause the worker to skip event 3 or
  //          silently skip the invalidation of plan-1.
  const events = [
    event('1', ratifiedPayload('DEC-001', { dependents: [{ kind: 'plan', id: 'plan-1' }] })),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-001', dependents: [] })),
  ];
  const client = ledgerClient({ events });

  const result = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.decisionsApplied, 2, 'DEC-001 and DEC-003 applied');
  assert.equal(result.quarantined, 1, 'poison event 2 quarantined');

  // Verify plan-1 was invalidated (blast radius not truncated).
  const projEdges = client.edges.get(PROJECT_ID) ?? [];
  const plan1 = projEdges.find((e) => e.dependentId === 'plan-1');
  assert.ok(plan1, 'plan-1 edge must exist');
  assert.equal(plan1!.state, 'stale_requires_revalidation', 'plan-1 must be invalidated by DEC-003 supersession');
});

test('an unknown predecessor halts the batch instead of being quarantined', async () => {
  // nous_events.id is BIGSERIAL: nextval() runs at INSERT time, before commit,
  // so a predecessor can hold a LOWER id and still be invisible. Quarantining
  // this event would be a permanent verdict on a transient condition, and the
  // cursor advance that accompanies it would step past the in-flight lower id,
  // excluding it from the graph forever.
  // Event 2 (DEC-002) is allocated but still uncommitted, so only 1 and 3 are
  // visible. Event 3 supersedes the invisible DEC-002.
  const client = ledgerClient({
    events: [
      event('1', ratifiedPayload('DEC-001')),
      event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-002' })),
    ],
  });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(run.ok, true, `worker failed: ${run.ok ? '' : run.error}`);
  if (!run.ok) return;
  assert.equal(run.quarantined, 0, 'a transient failure must never be dead-lettered');
  assert.equal(run.halted, true, 'the batch must stop at the transient failure');
  assert.equal(run.decisionsApplied, 1, 'work completed before the halt still commits');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID) ?? [], [], 'no dead-letter row may be written');

  // The cursor must stay BELOW the halted event so a later run reselects it —
  // and, critically, below the in-flight id 2 that has not appeared yet.
  assert.equal(client.cursor.get(PROJECT_ID), '1', 'cursor must not advance past the halted event');

  // The in-flight writer commits: id 2 becomes visible, still above the cursor.
  client.pushEvent(event('2', ratifiedPayload('DEC-002')));

  const converge = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.equal(converge.ok, true);
  if (!converge.ok) return;
  assert.equal(converge.halted, false, 'with the predecessor visible the batch completes');
  assert.equal(converge.quarantined, 0);
  assert.equal(converge.decisionsApplied, 2, 'the late predecessor and its successor both apply');
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the lane drains to the end after convergence');

  // Ledger order is honoured: the late-committing predecessor is superseded,
  // not lost.
  const authorities = client.authorities.get(PROJECT_ID) ?? [];
  const predecessor = authorities.find((a) => a.decisionId === 'DEC-002');
  assert.ok(predecessor, 'the late predecessor must reach authority');
  assert.equal(predecessor!.state, 'superseded');
  assert.equal(predecessor!.supersededByDecisionId, 'DEC-003');
});

test('a halted batch does not count unconsumed events as processed', async () => {
  // eventsProcessed drives the CLI workUnits number. Counting events the
  // cursor never passed would report progress that did not happen.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.ok(run.ok);
  assert.equal(run.eventsProcessed, 1, 'only the event below the halt was consumed');
});

test('an unknown predecessor escalates once at the bounded retry threshold and unblocks later events', async () => {
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(first.ok);
  assert.equal(first.halted, true);
  assert.equal(client.cursor.get(PROJECT_ID), '1');
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 1 });
  assert.deepEqual(client.deadLetters.get(PROJECT_ID) ?? [], []);

  const second = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(second.ok);
  assert.equal(second.halted, true);
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 2 });

  const expired = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(expired.ok);
  assert.equal(expired.halted, false, 'terminal quarantine unblocks the lane');
  assert.equal(expired.quarantined, 1);
  assert.equal(expired.lastEventId, '2');
  assert.equal(client.cursor.get(PROJECT_ID), '2');
  assert.equal(client.halted.has(PROJECT_ID), false, 'terminal cursor advance clears halt metadata');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '2', reason: 'unknown_predecessor_halt_expired' }]);

  const resumed = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(resumed.ok);
  assert.equal(resumed.halted, false);
  assert.equal(resumed.decisionsApplied, 1, 'later events proceed after terminal quarantine');
  assert.equal(client.cursor.get(PROJECT_ID), '3');
});

test('a halt in a later batch never rewinds the cursor and still escalates at the threshold', async () => {
  // Backlog larger than the batch limit. With limit 1 the stuck event is the
  // FIRST event of its own batch, so the pure planner consumes nothing and
  // reports lastEventId '0'. Persisting that verbatim would rewind the cursor
  // to 0, re-select already-applied events on the next run, clear the halt
  // metadata because that run does not halt, and loop forever without ever
  // reaching the escalation threshold.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', ratifiedPayload('DEC-002')),
    event('3', ratifiedPayload('DEC-003', { supersedesId: 'DEC-MISSING' })),
    event('4', ratifiedPayload('DEC-004')),
  ];
  const client = ledgerClient({ events });

  // Drain the two applicable events one batch at a time.
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  assert.equal(client.cursor.get(PROJECT_ID), '2', 'both applicable events consumed');

  // Now every run selects only the stuck event and halts on it.
  let escalatedRun = -1;
  for (let run = 0; run < 6; run += 1) {
    const outcome = await projectPendingDecisionInvalidations({
      projectId: PROJECT_ID, client: client as any, limit: 1,
    });
    assert.ok(outcome.ok);
    if (!outcome.ok) return;
    assert.equal(
      client.cursor.get(PROJECT_ID) === '0', false,
      `run ${run} rewound the cursor to 0 — already-applied events would be reprocessed and the halt clock reset`,
    );
    if (outcome.quarantined > 0) { escalatedRun = run; break; }
    assert.equal(outcome.halted, true, `run ${run} must stay halted on the stuck event`);
    assert.equal(client.cursor.get(PROJECT_ID), '2', 'the cursor holds below the stuck event, never regressing');
    assert.equal(client.halted.get(PROJECT_ID)?.eventId, '3');
    assert.equal(client.halted.get(PROJECT_ID)?.attempts, run + 1, 'attempts accumulate across batches');
  }

  assert.ok(escalatedRun >= 0, 'escalation must eventually fire for a backlog larger than the batch limit');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '3', reason: 'unknown_predecessor_halt_expired' }]);
  assert.equal(client.cursor.get(PROJECT_ID), '3', 'the terminal advance moves past the stuck event');

  // The lane is unblocked and the trailing event applies.
  const resumed = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 1 });
  assert.ok(resumed.ok);
  if (!resumed.ok) return;
  assert.equal(resumed.decisionsApplied, 1);
  assert.equal(client.cursor.get(PROJECT_ID), '4');
});

test('an elapsed DB-clock halt age expires before the retry threshold', async () => {
  // MAX_ATTEMPTS is 3, so attempts alone cannot fire on run 2. Age must.
  const client = ledgerClient({
    events: [
      event('1', ratifiedPayload('DEC-001')),
      event('2', ratifiedPayload('DEC-002', { supersedesId: 'DEC-MISSING' })),
    ],
    expireHaltAge: true,
  });

  // Run 1 persists the halt (attempts = 1); age is not yet elapsed because no
  // first-seen timestamp exists until this run records it.
  const first = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(first.ok);
  assert.equal(first.halted, true);
  assert.deepEqual(client.halted.get(PROJECT_ID), { eventId: '2', attempts: 1 });

  // Run 2: attempts would be 2 (< 3), but the persisted first-seen is elapsed.
  const expired = await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });
  assert.ok(expired.ok);
  assert.equal(expired.halted, false, 'DB-authoritative age expires the persisted halt before the attempt bound');
  assert.equal(expired.quarantined, 1);
  assert.equal(client.cursor.get(PROJECT_ID), '2');
  assert.deepEqual(client.deadLetters.get(PROJECT_ID), [{ eventId: '2', reason: 'unknown_predecessor_halt_expired' }]);
});

test('deterministic failures still quarantine even though transient ones halt', async () => {
  // The split must not weaken poison handling: a malformed payload has no
  // retry that could change the verdict, so it is dead-lettered and skipped.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', ratifiedPayload('DEC-003')),
  ];
  const client = ledgerClient({ events });

  const run = await projectPendingDecisionInvalidations({
    projectId: PROJECT_ID, client: client as any, limit: 100,
  });
  assert.ok(run.ok);
  assert.equal(run.halted, false, 'a deterministic failure must not halt the lane');
  assert.equal(run.quarantined, 1);
  assert.equal(run.decisionsApplied, 2, 'later valid events still apply');
  assert.equal(client.cursor.get(PROJECT_ID), '3');
});

test('isTransientInvalidationFailure classifies only unstable absence as transient', () => {
  assert.equal(isTransientInvalidationFailure('unknown_predecessor'), true);
  // Everything else is a property of the payload or of committed state, so a
  // retry cannot change the answer — these must stay poison.
  for (const deterministic of [
    'invalid_decision_payload', 'invalid_decision_id', 'invalid_supersedes_id',
    'invalid_dependent_kind', 'invalid_dependent_id', 'too_many_dependents',
    'self_supersession', 'supersedes_id_required', 'invalid_traversal_bounds',
    'dependency_cycle', 'dependency_depth_exceeded', 'dependency_nodes_exceeded',
    'decision_cycle', 'predecessor_already_superseded', 'decision_id_conflict',
    'unknown_invalidation_failure',
  ]) {
    assert.equal(
      isTransientInvalidationFailure(deterministic), false,
      `${deterministic} must not be retried forever`,
    );
  }
});

test('the dead-letter table is created by a forward-only migration, not only code-owned SQL', () => {
  // The dead-letter INSERT in writeBatch targets a real table. Schema authority
  // is the migrations directory: the code-owned constant is a bootstrap
  // convenience with no production caller, so a table defined ONLY there would
  // fail at runtime with `relation does not exist`. The forward-only migration
  // is the deployable definition; 2026-08-14 stays immutable.
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

  const creating = migrations.filter((name) =>
    /CREATE TABLE IF NOT EXISTS decision_invalidation_dead_letters/
      .test(readFileSync(join(migrationsDir, name), 'utf8')));
  assert.equal(creating.length, 1, 'exactly one forward-only migration must create the dead-letter table');

  const [migration] = creating;
  assert.ok(migration > '2026-08-25', `migration ${migration} must sort after the last applied migration`);

  const sql = readFileSync(join(migrationsDir, migration), 'utf8');
  assert.match(sql, /PRIMARY KEY \(project_id, event_id\)/, 'PK must match the ON CONFLICT target used by writeBatch');
  assert.match(sql, /event_id BIGINT NOT NULL/, 'event_id must be BIGINT to match nous_events.id');

  // The immutable already-applied migration must not have been edited to add it.
  const original = readFileSync(join(migrationsDir, '2026-08-14_decision_invalidation.sql'), 'utf8');
  assert.equal(
    original.includes('decision_invalidation_dead_letters'),
    false,
    'the applied 2026-08-14 migration is immutable and must not define the dead-letter table',
  );

  // The bootstrap constant stays in sync so schema-bootstrap paths agree.
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_dead_letters'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, event_id)'));
});

test('the invalidation_pending frontier is created by one forward-only migration, not only code-owned SQL', () => {
  // Same law as the dead-letter guard: the frontier INSERT targets a real
  // table, and the code-owned constant is a bootstrap convenience with no
  // production caller. A table defined only there fails at runtime with
  // `relation does not exist` on the first bounded radius.
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

  const creating = migrations.filter((name) =>
    /CREATE TABLE IF NOT EXISTS decision_invalidation_pending/
      .test(readFileSync(join(migrationsDir, name), 'utf8')));
  assert.equal(creating.length, 1, 'exactly one forward-only migration must create the pending table');

  const [migration] = creating;
  assert.ok(migration > '2026-09-11', `migration ${migration} must sort after the last applied migration`);

  const sql = readFileSync(join(migrationsDir, migration), 'utf8');
  assert.match(sql, /project_id TEXT PRIMARY KEY/, 'one open radius per project must be a database invariant');
  assert.match(sql, /event_id BIGINT NOT NULL/, 'event_id must be BIGINT to match nous_events.id');

  // The frontier is NORMALIZED child rows, not bounded id arrays. Arrays would
  // cap the cumulative visited set at a per-pass quantity, which silently caps
  // the total reachable RADIUS — and a project whose graph is legitimately
  // wider than that cap could then never finish invalidating, pinning its
  // cursor forever with no dead letter. Assert the array shape is ABSENT from
  // the EXECUTED sql so the regression cannot return quietly; the prose above
  // it is free to explain why the arrays were rejected.
  const executable = sql.replace(/^--.*$/gm, '');
  assert.doesNotMatch(executable, /pending_decision_ids/, 'the frontier must not be a bounded id array');
  assert.doesNotMatch(executable, /visited_decision_ids/, 'the visited set must not be a bounded id array');

  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS decision_invalidation_pending_nodes/,
    '§6 requires a durable visited identity set, one row per decision',
  );
  assert.match(
    sql,
    /PRIMARY KEY \(project_id, event_id, decision_id\)/,
    'the node key must be the (project, event, decision) identity §6 names',
  );
  assert.match(
    sql,
    /state TEXT NOT NULL DEFAULT 'pending' CHECK \(state IN \('pending', 'visited'\)\)/,
    'pending vs visited must be a database invariant, not a caller convention',
  );
  // The per-node edge keyset that makes the pass budget real.
  assert.match(sql, /cursor_dependent_kind TEXT/);
  assert.match(sql, /cursor_dependent_id TEXT/);
  assert.match(
    sql,
    /CHECK \(\(cursor_dependent_kind IS NULL\) = \(cursor_dependent_id IS NULL\)\)/,
    'a half-set keyset is not a resumable position and must be refused',
  );
  assert.match(
    sql,
    /CHECK \(state <> 'active' OR length\(dependent_id\) BETWEEN 1 AND 160\)/,
    'every active edge must fit the same keyset bound as its persisted cursor',
  );
  assert.match(
    sql,
    /SET state = 'stale_requires_revalidation'[\s\S]*state = 'active'[\s\S]*length\(dependent_id\) NOT BETWEEN 1 AND 160/,
    'legacy out-of-bound edges must become non-current before the active-edge CHECK is added',
  );
  // Closing a radius must not leave orphan frontier rows a later event picks up.
  assert.match(sql, /ON DELETE CASCADE/, 'frontier nodes must not outlive their radius');

  // NO RAW SINK. The frontier is bounded metadata; a body column here would be
  // a durable escape hatch for exactly the data governance forbids.
  assert.doesNotMatch(
    sql.replace(/^--.*$/gm, ''),
    /\b(payload|prompt|transcript|rationale|stdout|stderr|body|content|secret|token)\b/i,
    'the frontier must carry no raw sink column',
  );

  // Already-applied migrations are immutable and must not have grown this table.
  for (const applied of [
    '2026-08-14_decision_invalidation.sql',
    '2026-08-26_decision_invalidation_dead_letters.sql',
    '2026-08-31_decision_invalidation_halt_escalation.sql',
  ]) {
    assert.equal(
      readFileSync(join(migrationsDir, applied), 'utf8').includes('decision_invalidation_pending'),
      false,
      `the applied migration ${applied} is immutable and must not define the pending table`,
    );
  }

  // The bootstrap constant stays in sync so schema-bootstrap paths agree.
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_pending'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('decision_invalidation_pending_nodes'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('PRIMARY KEY (project_id, event_id, decision_id)'));
});

test('halt escalation cursor metadata is created by one forward-only migration after 2026-08-30', () => {
  const migrationsDir = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
  const migrations = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();
  const matching = migrations.filter((name) => {
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    return /ADD COLUMN IF NOT EXISTS halted_event_id BIGINT/.test(sql)
      && /ADD COLUMN IF NOT EXISTS halted_first_seen_at TIMESTAMPTZ/.test(sql)
      && /ADD COLUMN IF NOT EXISTS halted_attempts INTEGER NOT NULL DEFAULT 0/.test(sql);
  });

  assert.deepEqual(matching, ['2026-08-31_decision_invalidation_halt_escalation.sql']);
  const sql = readFileSync(join(migrationsDir, matching[0]), 'utf8');
  assert.match(sql, /ALTER TABLE decision_invalidation_cursor/);
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_event_id BIGINT'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_first_seen_at TIMESTAMPTZ'));
  assert.ok(DECISION_INVALIDATION_SCHEMA_SQL.includes('halted_attempts INTEGER NOT NULL DEFAULT 0'));
});

test('recallDecisionInvalidationDeadLetters returns quarantined events with bounded stable codes', async () => {
  // Seed the dead-letter table via the worker, then recall.
  const events = [
    event('1', ratifiedPayload('DEC-001')),
    event('2', { notDecision: true }),
    event('3', { alsoBad: true }),
  ];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const result = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.deadLetters.length, 2);
  assert.deepEqual(result.deadLetters.map((d) => d.eventId), ['2', '3']);
  assert.ok(result.deadLetters.every((d) => /^invalid_decision_id$/.test(d.reason)));
  assert.equal(result.truncated, false, 'a small result set is not truncated');
  // Raw payload must not leak.
  assert.equal(JSON.stringify(result.deadLetters).includes('notDecision'), false);
  assert.equal(JSON.stringify(result.deadLetters).includes('alsoBad'), false);
});

test('recallDecisionInvalidationDeadLetters fails closed on missing project id', async () => {
  const result = await recallDecisionInvalidationDeadLetters({ projectId: '' });
  assert.deepEqual(result, { ok: false, error: 'missing_project_id' });
});

test('recallDecisionInvalidationDeadLetters caps an unbounded quarantine storm by default', async () => {
  // A poison storm can quarantine an unbounded number of events. The exported
  // read must never stream a whole project's dead-letter history into memory.
  const events = Array.from({ length: DEAD_LETTER_RECALL_MAX_LIMIT + 25 }, (_, index) =>
    event(String(index + 1), { notDecision: true }));
  const client = ledgerClient({ events });
  // Batch limit is capped at 500 per run, so drain in successive runs.
  for (let run = 0; run < 5; run += 1) {
    await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 500 });
  }
  assert.equal(
    (client.deadLetters.get(PROJECT_ID) ?? []).length,
    events.length,
    'every poison event must be quarantined (retention is a parent-E5 ceiling, not this read)',
  );

  const capped = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.equal(capped.ok, true);
  if (!capped.ok) return;
  assert.equal(
    capped.deadLetters.length,
    DEAD_LETTER_RECALL_DEFAULT_LIMIT,
    'the default read must be hard-capped, not unbounded',
  );
  assert.equal(capped.truncated, true, 'truncation must be reported, never silent');
  // Deterministic ordering: the cap always returns the same lowest event ids.
  assert.deepEqual(
    capped.deadLetters.map((d) => d.eventId),
    Array.from({ length: DEAD_LETTER_RECALL_DEFAULT_LIMIT }, (_, index) => String(index + 1)),
    'ordering must be deterministic (event_id ascending) so the cap is stable across calls',
  );

  const again = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.ok(again.ok);
  assert.deepEqual(
    again.deadLetters.map((d) => d.eventId),
    capped.deadLetters.map((d) => d.eventId),
    'repeated capped reads must return identical rows',
  );
});

test('recallDecisionInvalidationDeadLetters validates the requested limit and fails closed', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const explicit = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 1,
  });
  assert.ok(explicit.ok);
  assert.deepEqual(explicit.deadLetters.map((d) => d.eventId), ['1']);
  assert.equal(explicit.truncated, true, 'an explicit cap that hides rows must report truncation');

  for (const limit of [0, -1, 1.5, Number.NaN, DEAD_LETTER_RECALL_MAX_LIMIT + 1]) {
    const rejected = await recallDecisionInvalidationDeadLetters({
      projectId: PROJECT_ID, client: client as any, limit,
    });
    assert.deepEqual(
      rejected,
      { ok: false, error: 'invalid_limit' },
      `limit ${String(limit)} must be rejected, not silently clamped`,
    );
  }
});

test('recallDecisionInvalidationDeadLetters resumes from a keyset cursor without gaps or duplicates', async () => {
  // Quarantine 5 poison events. Paging with limit 2 must walk the whole set in
  // ascending event_id order, using the previous page's nextCursor as afterId.
  const events = Array.from({ length: 5 }, (_, index) => event(String(index + 1), { notDecision: true }));
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const page1 = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any, limit: 2 });
  assert.ok(page1.ok);
  if (!page1.ok) return;
  assert.deepEqual(page1.deadLetters.map((d) => d.eventId), ['1', '2']);
  assert.equal(page1.truncated, true, 'more rows remain, so the page is truncated');
  assert.equal(page1.nextCursor, '2', 'nextCursor is the last returned event id when truncated');

  const page2 = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 2, afterId: page1.nextCursor,
  });
  assert.ok(page2.ok);
  if (!page2.ok) return;
  assert.deepEqual(page2.deadLetters.map((d) => d.eventId), ['3', '4'], 'the cursor excludes the last row of page 1');
  assert.equal(page2.truncated, true);
  assert.equal(page2.nextCursor, '4');

  const page3 = await recallDecisionInvalidationDeadLetters({
    projectId: PROJECT_ID, client: client as any, limit: 2, afterId: page2.nextCursor,
  });
  assert.ok(page3.ok);
  if (!page3.ok) return;
  assert.deepEqual(page3.deadLetters.map((d) => d.eventId), ['5'], 'the final short page holds the remainder');
  assert.equal(page3.truncated, false, 'the last page is not truncated');
  assert.equal(page3.nextCursor, null, 'no nextCursor once the set is exhausted');
});

test('recallDecisionInvalidationDeadLetters omits nextCursor unless the page is truncated', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  const full = await recallDecisionInvalidationDeadLetters({ projectId: PROJECT_ID, client: client as any });
  assert.ok(full.ok);
  if (!full.ok) return;
  assert.equal(full.truncated, false);
  assert.equal(full.nextCursor, null, 'a complete page must not hand back a cursor that would re-read nothing');
});

test('recallDecisionInvalidationDeadLetters rejects a malformed keyset cursor and never leaks payload', async () => {
  const events = [event('1', { notDecision: true }), event('2', { alsoBad: true })];
  const client = ledgerClient({ events });
  await projectPendingDecisionInvalidations({ projectId: PROJECT_ID, client: client as any, limit: 100 });

  for (const afterId of ['', 'abc', '1.5', '-1', '0x1', ' 1', '1 ']) {
    const rejected = await recallDecisionInvalidationDeadLetters({
      projectId: PROJECT_ID, client: client as any, afterId,
    });
    assert.deepEqual(
      rejected,
      { ok: false, error: 'invalid_cursor' },
      `afterId ${JSON.stringify(afterId)} must be rejected as an unstable cursor`,
    );
  }
});
