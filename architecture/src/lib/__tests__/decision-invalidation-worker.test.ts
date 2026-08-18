import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createToolHandlers } from '../../mcp/tool-handlers.js';
import type { StoredNousEvent } from '../events/types.js';
import {
  DECISION_EVENT_CLASS,
  DECISION_INVALIDATION_SCHEMA_SQL,
  DECISION_RATIFIED_EVENT_TYPE,
  decisionIdempotencyKey,
  planDecisionInvalidation,
  projectDecisionInvalidationEvents,
  projectPendingDecisionInvalidations,
  recallActiveDecisionAuthorities,
  recallDecisionAuthority,
  type DecisionAuthorityRow,
  type DecisionDependencyEdgeRow,
  type RatifiedDecisionEventInput,
} from '../lifecycle/decision-invalidation-worker.js';
import {
  resolveAuthorityChain,
  type DecisionDependencyEdge,
  type StoredDecisionAuthority,
} from '../lifecycle/invalidation.js';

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

test('invalid payload fails batch with error', () => {
  const events = [event('1', { notDecision: true })];
  assert.throws(() => projectDecisionInvalidationEvents(events, emptyState()), /invalid_decision_id/);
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
      // Cursor query
      if (/FROM decision_invalidation_cursor/.test(trimmed)) {
        return { rows: [{ last_event_id: '0' }] };
      }
      // Event select
      if (/FROM nous_events/.test(trimmed)) {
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
  assert.ok(sqls.some((s) => /SELECT .*FROM decision_invalidation_cursor/.test(s)), 'must read worker-owned cursor');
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

test('quiet decision lookup serves current authority and exposes requested superseded chain', async () => {
  const requested: DecisionAuthorityRow = {
    projectId: PROJECT_ID,
    decisionId: 'DEC-001',
    eventId: '1',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-001'),
    state: 'superseded',
    supersedesDecisionId: null,
    supersededByDecisionId: 'DEC-002',
    rationale: 'Original rationale',
  };
  const active: DecisionAuthorityRow = {
    projectId: PROJECT_ID,
    decisionId: 'DEC-002',
    eventId: '2',
    idempotencyKey: decisionIdempotencyKey(PROJECT_ID, 'DEC-002'),
    state: 'active',
    supersedesDecisionId: 'DEC-001',
    supersededByDecisionId: null,
    rationale: 'Current rationale',
  };
  const authorityCalls: Array<{ projectId: string; decisionId: string }> = [];
  const handlers = createToolHandlers({
    nousRoot: process.cwd(),
    monorepoRoot: process.cwd(),
    projectSlug: PROJECT_ID,
    llm: { hasConfig: () => false, modelFor: () => 'test', chat: async () => '' },
    llmRoles: [],
    artifactRegistry: {},
    recallDecisionAuthority: async (input: { projectId: string; decisionId: string }) => {
      authorityCalls.push(input);
      return {
        ok: true,
        requested,
        isActive: false,
        activeAuthority: active,
        predecessorChain: [requested],
        supersedingDecision: active,
      };
    },
  } as any);

  const result = await handlers.quiet_decision_lookup({ question: 'apa keputusan DEC-001?' }) as any;

  assert.deepEqual(authorityCalls, [{ projectId: PROJECT_ID, decisionId: 'DEC-001' }]);
  assert.equal(result.match.id, 'DEC-002');
  assert.equal(result.match.requestedId, 'DEC-001');
  assert.equal(result.match.isActive, false);
  assert.equal(result.match.status, 'active');
  assert.equal(result.match.rationale, 'Current rationale');
  assert.deepEqual(
    result.match.predecessorChain.map((decision: any) => [decision.decisionId, decision.rationale]),
    [['DEC-001', 'Original rationale']],
  );
});

test('quiet decision lookup fails closed when ratified authority recall fails', async () => {
  const handlers = createToolHandlers({
    nousRoot: process.cwd(),
    monorepoRoot: process.cwd(),
    projectSlug: PROJECT_ID,
    llm: { hasConfig: () => false, modelFor: () => 'test', chat: async () => '' },
    llmRoles: [],
    artifactRegistry: {},
    recallDecisionAuthority: async () => ({
      ok: false,
      error: 'authority_chain_cycle:DEC-001',
    }),
  } as any);

  const result = await handlers.quiet_decision_lookup({
    question: 'apa keputusan DEC-001?',
  }) as any;

  assert.equal(result.match, null);
  assert.equal(result.error, 'authority_chain_cycle:DEC-001');
  assert.equal(result.currentAuthorityVerified, false);
});

test('quiet decision lookup extracts numeric DEC id without sentence suffixes', async () => {
  const authorityCalls: string[] = [];
  const handlers = createToolHandlers({
    nousRoot: process.cwd(),
    monorepoRoot: process.cwd(),
    projectSlug: PROJECT_ID,
    llm: { hasConfig: () => false, modelFor: () => 'test', chat: async () => '' },
    llmRoles: [],
    artifactRegistry: {},
    recallDecisionAuthority: async (input: { decisionId: string }) => {
      authorityCalls.push(input.decisionId);
      return { ok: false, error: 'unknown_decision' };
    },
  } as any);

  for (const question of [
    'apa keputusan DEC-001.',
    'DEC-001: apa isinya?',
    'jelaskan DEC-001-nya',
  ]) {
    await handlers.quiet_decision_lookup({ question });
  }

  assert.deepEqual(authorityCalls, ['DEC-001', 'DEC-001', 'DEC-001']);
});

test('schema SQL matches migration file', () => {
  const migration = readFileSync(
    new URL('../../../db/migrations/2026-08-14_decision_invalidation.sql', import.meta.url),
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