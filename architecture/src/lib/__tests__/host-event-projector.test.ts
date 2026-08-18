import assert from 'node:assert/strict';
import test from 'node:test';
import { appendNousEvent } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';
import {
  emptyLifecycleProjection,
  LIFECYCLE_PROJECTION_SCHEMA_SQL,
  projectLifecycleEvents,
  projectPendingLifecycleEvents,
  rebuildLifecycleProjection,
  type LifecycleProjectionState,
} from '../events/subscribers/host-event-projector.js';
import { readFileSync } from 'node:fs';
import { mapClaudeCodeHook } from '../integrations/claude-code-adapter.js';
import { computeResumeDigest } from '../context/context-lock.js';
import { countTokens } from '../context/tokenizer.js';
import type { LifecycleEventEnvelope, LifecyclePlan } from '../lifecycle/contracts.js';

const now = '2026-08-14T10:00:00.000Z';

function event(overrides: Partial<StoredNousEvent> = {}): StoredNousEvent {
  return {
    id: '1',
    eventType: 'host:session:started',
    source: 'claude-code-hook',
    subjectType: 'host_session',
    subjectId: 'session-1',
    taskId: null,
    sessionId: 'session-1',
    payload: { source: 'startup' },
    createdAt: now,
    consumedAt: null,
    idempotencyKey: 'key-1',
    hostEventId: 'host-1',
    projectId: 'nous',
    runId: null,
    eventClass: 'RAW_EVENT',
    causationId: null,
    correlationId: 'session-1',
    generation: 0,
    trustLevel: 'high',
    receivedAt: now,
    ...overrides,
  };
}

function plan(state: LifecyclePlan['state'] = 'active'): LifecyclePlan {
  return {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    state,
    requirements: [{ requirementId: 'req-1', title: 'Durable host events' }],
    acceptanceCriteria: [{
      acceptanceId: 'acc-1',
      requirementId: 'req-1',
      required: true,
      closureClass: 'deterministic',
      status: state === 'verified' ? 'verified' : 'open',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: state === 'verified' ? [{
        uri: 'artifact://task-1/report',
        trust: 'evidence',
        freshness: 'current',
        durable: true,
        maySupportCurrentState: true,
      }] : [],
    }],
  };
}

function planEvent(id: string, generation: number, lifecyclePlan: LifecyclePlan): StoredNousEvent {
  return event({
    id,
    eventType: 'lifecycle:plan:upserted',
    subjectType: 'lifecycle_plan',
    subjectId: lifecyclePlan.planId,
    generation,
    payload: { plan: lifecyclePlan },
  });
}

function storedFromEnvelope(id: string, envelope: LifecycleEventEnvelope): StoredNousEvent {
  return {
    id,
    eventType: envelope.type,
    source: envelope.source,
    subjectType: envelope.subject.type,
    subjectId: envelope.subject.id,
    taskId: envelope.taskId ?? null,
    sessionId: envelope.sessionId,
    payload: envelope.payload,
    createdAt: envelope.receivedAt,
    consumedAt: null,
    idempotencyKey: envelope.idempotencyKey,
    hostEventId: envelope.hostEventId,
    projectId: envelope.projectId,
    runId: envelope.runId ?? null,
    eventClass: envelope.eventClass,
    causationId: envelope.causationId ?? null,
    correlationId: envelope.correlationId,
    generation: envelope.generation,
    trustLevel: envelope.trustLevel,
    receivedAt: envelope.receivedAt,
  };
}

test('synthetic Claude hook persists once and projects one host transition', async () => {
  const mapped = mapClaudeCodeHook(
    { hook_event_name: 'SessionStart', session_id: 'session-1', cwd: 'D:/repo', source: 'startup' },
    { projectId: 'nous', receivedAt: now },
  );
  assert.equal(mapped.status, 'mapped');
  if (mapped.status !== 'mapped') return;

  let inserts = 0;
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (/^INSERT INTO nous_events/.test(sql.trim())) {
        inserts++;
        return { rows: [{ id: '1' }] };
      }
      throw new Error(`unexpected query: ${sql} ${params.length}`);
    },
  };
  const persisted = await appendNousEvent(mapped.envelopes[0], { client });
  assert.equal(persisted.status, 'success');
  assert.equal(inserts, 1);

  const projected = projectLifecycleEvents([storedFromEnvelope('1', mapped.envelopes[0])]);
  assert.equal(projected.ok, true);
  if (!projected.ok) return;
  assert.equal(projected.state.hostSessions['session-1']?.status, 'active');
  assert.equal(projected.state.lastEventId, '1');
});

test('out-of-order SessionStart cannot reopen an ended host session', () => {
  const ended = event({ id: '1', eventType: 'host:session:ended' });
  const delayedStart = event({ id: '2', eventType: 'host:session:started' });
  const result = projectLifecycleEvents([ended, delayedStart]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.state.hostSessions['session-1']?.status, 'ended');
  assert.equal(result.state.lastEventId, '2');
});

test('worker-owned lifecycle events advance the projection cursor without mutating projected state', () => {
  const result = projectLifecycleEvents([
    event({ id: '1', eventType: 'lifecycle:decision:ratified', eventClass: 'DECISION_EVENT' }),
    event({ id: '2', eventType: 'lifecycle:evidence:verified', eventClass: 'ACTION_EVENT' }),
  ]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.applied, 0);
  assert.equal(result.state.lastEventId, '2');
  assert.deepEqual(result.state.plans, {});
  assert.deepEqual(result.state.tasks, {});
});

test('unknown lifecycle events fail closed without advancing the cursor', () => {
  const initial = emptyLifecycleProjection('nous');
  const result = projectLifecycleEvents([
    event({ id: '1', eventType: 'lifecycle:future:event' }),
  ], initial);
  assert.deepEqual(result, {
    ok: false,
    error: 'unsupported_lifecycle_event',
  });
  assert.equal(initial.lastEventId, '0');
});

test('out-of-order lower generation cannot replace newer plan state', () => {
  const newer = planEvent('1', 2, plan('active'));
  const older = planEvent('2', 1, { ...plan('approved'), state: 'approved' });
  const result = projectLifecycleEvents([newer, older]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const projected = Object.values(result.state.plans)[0];
  assert.equal(projected.plan.state, 'active');
  assert.equal(projected.lastGeneration, 2);
});

test('a delayed lower-generation run cannot replace newer task state', () => {
  const newer = event({
    id: '1',
    eventType: 'lifecycle:task:updated',
    subjectType: 'lifecycle_task',
    subjectId: 'task-1',
    taskId: 'task-1',
    runId: 'run-2',
    generation: 2,
    payload: {
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'completed',
    },
  });
  const delayed = event({
    id: '2',
    eventType: 'lifecycle:task:updated',
    subjectType: 'lifecycle_task',
    subjectId: 'task-1',
    taskId: 'task-1',
    runId: 'run-1',
    generation: 1,
    payload: {
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'failed',
    },
  });

  const result = projectLifecycleEvents([newer, delayed]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.state.tasks['task-1']?.status, 'completed');
  assert.equal(result.state.tasks['task-1']?.lastGeneration, 2);
});

test('task projection preserves cancellation as a distinct host outcome', () => {
  const result = projectLifecycleEvents([
    event({
      id: '1',
      eventType: 'lifecycle:task:updated',
      subjectType: 'lifecycle_task',
      subjectId: 'task-1',
      taskId: 'task-1',
      runId: 'run-1',
      generation: 1,
      payload: {
        planId: 'plan-1',
        planVersion: 'v1',
        status: 'cancelled',
      },
    }),
  ]);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.state.tasks['task-1']?.status, 'cancelled');
});

test('blocked or approval-required acceptance cannot project a verified plan', () => {
  const blocked = plan('verified');
  blocked.acceptanceCriteria[0].blockers = ['review-open'];
  const approval = plan('verified');
  approval.acceptanceCriteria[0].closureClass = 'pm_review';
  approval.acceptanceCriteria[0].approvalStatus = 'pending';

  for (const invalid of [blocked, approval]) {
    const result = projectLifecycleEvents([planEvent('1', 1, invalid)]);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /LCE_ACCEPTANCE_(BLOCKED|APPROVAL_OPEN)/);
  }
});

test('fresh rebuild equals incremental replay and duplicate replay is inert', () => {
  const events = [
    event({ id: '1' }),
    planEvent('2', 1, { ...plan('approved'), state: 'approved' }),
    event({
      id: '3',
      eventType: 'lifecycle:task:updated',
      subjectType: 'lifecycle_task',
      subjectId: 'task-1',
      taskId: 'task-1',
      generation: 1,
      payload: { planId: 'plan-1', planVersion: 'v1', status: 'started' },
    }),
    planEvent('4', 2, plan('active')),
  ];
  const fresh = projectLifecycleEvents(events);
  assert.equal(fresh.ok, true);
  if (!fresh.ok) return;

  const first = projectLifecycleEvents(events.slice(0, 2));
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const incremental = projectLifecycleEvents(events.slice(2), first.state);
  assert.equal(incremental.ok, true);
  if (!incremental.ok) return;
  assert.deepEqual(incremental.state, fresh.state);

  const duplicate = projectLifecycleEvents([events[3]], incremental.state);
  assert.deepEqual(duplicate, { ok: true, state: incremental.state, applied: 0 });
});

function transactionClient(
  rows: Array<Record<string, unknown>>,
  failUpsert = false,
  storedRows: Array<Record<string, unknown>> = [],
  rebuildRows: Array<Record<string, unknown>> = [],
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const normalized = sql.trim();
      if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') return { rows: [] };
      if (normalized === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(normalized)) return { rows: [] };
      if (/^SELECT e\.\* FROM nous_events/.test(normalized)) {
        return { rows: /WHERE e\.project_id = \$1/.test(normalized) ? rebuildRows : rows };
      }
      if (/^SELECT state, last_event_id::text AS last_event_id FROM lifecycle_projection_state/.test(normalized)) return { rows: storedRows };
      if (/^INSERT INTO lifecycle_projection_state/.test(normalized)) {
        if (failUpsert) throw new Error('projection write failed');
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${normalized}`);
    },
  };
}

const pendingRow = {
  id: '1',
  event_type: 'host:session:started',
  source: 'claude-code-hook',
  subject_type: 'host_session',
  subject_id: 'session-1',
  task_id: null,
  session_id: 'session-1',
  payload: { source: 'startup' },
  created_at: now,
  consumed_at: null,
  idempotency_key: 'key-1',
  host_event_id: 'host-1',
  project_id: 'nous',
  run_id: null,
  event_class: 'RAW_EVENT',
  causation_id: null,
  correlation_id: 'session-1',
  generation: 0,
  trust_level: 'high',
  received_at: now,
};

test('projector serializes workers before selecting the next ledger batch', async () => {
  const client = transactionClient([pendingRow]);
  const result = await projectPendingLifecycleEvents({ client });
  assert.equal(result.ok, true);
  const sql = client.calls.map((call) => call.sql.trim());
  const timeout = sql.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sql.findIndex((item) => /^SELECT pg_advisory_xact_lock/.test(item));
  const select = sql.findIndex((item) => /^SELECT e\.\* FROM nous_events/.test(item));
  assert.ok(timeout >= 0);
  assert.ok(lock > timeout);
  assert.ok(select > lock);
});

test('projector never skips ledger rows locked by independent consumers', async () => {
  const client = transactionClient([pendingRow]);
  await projectPendingLifecycleEvents({ client });
  const select = client.calls.find((call) =>
    /^SELECT e\.\* FROM nous_events/.test(call.sql.trim()),
  );
  assert.ok(select);
  assert.doesNotMatch(select.sql, /SKIP LOCKED/i);
});

test('stored projection rejects future child cursors and malformed nested plans with stable error', async () => {
  const futureChild = {
    ...emptyLifecycleProjection('nous'),
    lastEventId: '10',
    hostSessions: {
      'session-1': {
        status: 'ended',
        lastEventId: '1000',
        lastEventType: 'host:session:ended',
      },
    },
  };
  const malformedPlan = {
    ...emptyLifecycleProjection('nous'),
    lastEventId: '10',
    plans: {
      broken: { lastEventId: '10', lastGeneration: 1, plan: {} },
    },
  };

  for (const state of [futureChild, malformedPlan]) {
    const client = transactionClient(
      [{ ...pendingRow, id: '11' }],
      false,
      [{ state, last_event_id: '10' }],
    );
    const result = await projectPendingLifecycleEvents({ client });
    assert.deepEqual(result, {
      ok: false,
      error: 'corrupt_lifecycle_projection',
    });
  }
});

test('stored projection rejects malformed nested state', async () => {
  const malformed = {
    ...emptyLifecycleProjection('nous'),
    lastEventId: '10',
    plans: {
      broken: { lastEventId: '10', lastGeneration: 1, plan: null },
    },
  };
  const client = transactionClient(
    [{ ...pendingRow, id: '11' }],
    false,
    [{ state: malformed, last_event_id: '10' }],
  );
  const result = await projectPendingLifecycleEvents({ client });
  assert.deepEqual(result, {
    ok: false,
    error: 'corrupt_lifecycle_projection',
  });
});

test('stored JSON projection must match its relational cursor and project identity', async () => {
  const mismatched = {
    ...emptyLifecycleProjection('nous'),
    lastEventId: '1000',
  };
  const client = transactionClient(
    [{ ...pendingRow, id: '11' }],
    false,
    [{ state: mismatched, last_event_id: '10' }],
  );
  const result = await projectPendingLifecycleEvents({ client });
  assert.deepEqual(result, {
    ok: false,
    error: 'corrupt_lifecycle_projection',
  });
  const sql = client.calls.map((call) => call.sql.trim());
  assert.ok(sql.includes('ROLLBACK'));
  assert.equal(sql.some((item) => /^INSERT INTO lifecycle_projection_state/.test(item)), false);
});

test('projection cursor commits with state without consuming the shared event queue', async () => {
  const client = transactionClient([pendingRow]);
  const result = await projectPendingLifecycleEvents({ client });
  assert.deepEqual(result, { ok: true, eventsProcessed: 1, projectsUpdated: 1 });
  const sql = client.calls.map((call) => call.sql.trim());
  const upsert = sql.findIndex((item) => /^INSERT INTO lifecycle_projection_state/.test(item));
  assert.ok(upsert >= 0);
  assert.ok(upsert < sql.indexOf('COMMIT'));
  assert.equal(sql.some((item) => /UPDATE nous_events SET consumed_at/.test(item)), false);
});

test('explicit rebuild replaces one project projection from the full ledger under lock', async () => {
  const ended = {
    ...pendingRow,
    id: '2',
    event_type: 'host:session:ended',
  };
  const client = transactionClient([], false, [], [pendingRow, ended]);
  const result = await rebuildLifecycleProjection('nous', { client, limit: 10 });
  assert.deepEqual(result, {
    ok: true,
    eventsProcessed: 2,
    lastEventId: '2',
  });

  const sql = client.calls.map((call) => call.sql.trim());
  const lock = sql.findIndex((item) => /^SELECT pg_advisory_xact_lock/.test(item));
  const select = sql.findIndex((item) => /^SELECT e\.\* FROM nous_events/.test(item) && /WHERE e\.project_id = \$1/.test(item));
  const replace = sql.findIndex((item) => /^INSERT INTO lifecycle_projection_state/.test(item));
  assert.ok(lock >= 0 && select > lock && replace > select);
  assert.ok(sql.includes('COMMIT'));
  assert.equal(sql.some((item) => /UPDATE nous_events SET consumed_at/.test(item)), false);
});

test('explicit rebuild rejects empty or truncated ledger reads', async () => {
  const empty = await rebuildLifecycleProjection('nous', {
    client: transactionClient([], false, [], []),
    limit: 10,
  });
  assert.deepEqual(empty, { ok: false, error: 'missing_project_events' });

  const client = transactionClient([], false, [], [
    pendingRow,
    { ...pendingRow, id: '2', event_type: 'host:session:ended' },
  ]);
  const truncated = await rebuildLifecycleProjection('nous', {
    client,
    limit: 1,
  });
  assert.deepEqual(truncated, { ok: false, error: 'rebuild_limit_exceeded' });
  const sql = client.calls.map((call) => call.sql.trim());
  assert.ok(sql.includes('ROLLBACK'));
  assert.equal(sql.some((item) => /^INSERT INTO lifecycle_projection_state/.test(item)), false);
});

test('main resume projection recomputes digest before storing bounded continuity state', () => {
  const summary = '## Next Safe Action\n- run focused tests';
  const projected = projectLifecycleEvents([event({
    id: '1',
    eventType: 'lifecycle:main_resume:published',
    source: 'nous-worker',
    subjectType: 'lifecycle_main_resume',
    subjectId: computeResumeDigest('publication'),
    sessionId: 'nous-main-resume',
    eventClass: 'INSIGHT_EVENT',
    payload: {
      publicationVersion: '1',
      rendererVersion: '8',
      summary,
      digest: computeResumeDigest(summary),
      sourceDigest: computeResumeDigest('source'),
      summaryUnits: countTokens(summary),
    },
  })]);

  assert.equal(projected.ok, true);
  if (!projected.ok) return;
  assert.deepEqual(projected.state.mainResume, {
    publicationVersion: '1',
    rendererVersion: '8',
    summary,
    digest: computeResumeDigest(summary),
    sourceDigest: computeResumeDigest('source'),
    tokens: countTokens(summary),
    publishedEventId: '1',
    publishedAt: now,
  });
});

test('main resume projection rejects mismatched exact token metadata', () => {
  const summary = '## Next Safe Action\n- run focused tests';
  const result = projectLifecycleEvents([event({
    id: '1',
    eventType: 'lifecycle:main_resume:published',
    source: 'nous-worker',
    subjectType: 'lifecycle_main_resume',
    subjectId: computeResumeDigest('publication'),
    sessionId: 'nous-main-resume',
    eventClass: 'INSIGHT_EVENT',
    payload: {
      publicationVersion: '1',
      rendererVersion: '8',
      summary,
      digest: computeResumeDigest(summary),
      sourceDigest: computeResumeDigest('source'),
      summaryUnits: countTokens(summary) + 1,
    },
  })]);

  assert.deepEqual(result, { ok: false, error: 'main_resume_token_mismatch' });
});

test('main resume projection rejects a forged digest without advancing caller state', () => {
  const initial = emptyLifecycleProjection('nous');
  const result = projectLifecycleEvents([event({
    id: '1',
    eventType: 'lifecycle:main_resume:published',
    source: 'nous-worker',
    subjectType: 'lifecycle_main_resume',
    subjectId: computeResumeDigest('publication'),
    sessionId: 'nous-main-resume',
    eventClass: 'INSIGHT_EVENT',
    payload: {
      publicationVersion: '1',
      rendererVersion: '8',
      summary: 'trusted-looking summary',
      digest: 'a'.repeat(64),
      sourceDigest: 'b'.repeat(64),
      summaryUnits: 4,
    },
  })], initial);

  assert.deepEqual(result, { ok: false, error: 'main_resume_digest_mismatch' });
  assert.equal(initial.lastEventId, '0');
  assert.equal(initial.mainResume, undefined);
});

test('projection schema and migration remain aligned', () => {
  const migration = readFileSync(new URL('../../../db/migrations/2026-08-14_lifecycle_operational_projection.sql', import.meta.url), 'utf8');
  for (const fragment of ['lifecycle_projection_state', 'project_id TEXT PRIMARY KEY', 'last_event_id BIGINT NOT NULL DEFAULT 0', 'state JSONB NOT NULL']) {
    assert.ok(LIFECYCLE_PROJECTION_SCHEMA_SQL.includes(fragment));
    assert.ok(migration.includes(fragment));
  }
});

test('projection failure rolls back and leaves events unconsumed', async () => {
  const client = transactionClient([pendingRow], true);
  const result = await projectPendingLifecycleEvents({ client });
  assert.deepEqual(result, { ok: false, error: 'projection write failed' });
  const sql = client.calls.map((call) => call.sql.trim());
  assert.ok(sql.includes('ROLLBACK'));
  assert.equal(sql.some((item) => /UPDATE nous_events SET consumed_at/.test(item)), false);
  assert.equal(sql.includes('COMMIT'), false);
});

test('empty projection constructor is stable and project-scoped', () => {
  const state: LifecycleProjectionState = emptyLifecycleProjection('nous');
  assert.deepEqual(state, {
    schemaVersion: '1',
    projectId: 'nous',
    lastEventId: '0',
    plans: {},
    tasks: {},
    hostSessions: {},
  });
});
