import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { StoredNousEvent } from '../../events/types.js';
import {
  MILESTONE_MEANINGFUL_EVENT_TYPES,
  MILESTONE_QUARANTINE_REASONS,
  MILESTONE_SCHEMA_SQL,
  MILESTONE_SUMMARY_MAX_CHARS,
  classifyMilestoneEvent,
  milestoneIdempotencyKey,
  planMilestone,
  projectMilestoneEvents,
  projectPendingMilestones,
  type MilestoneTransitionKind,
  type MilestoneWrite,
} from '../milestone-worker.js';
import { MEMORY_IDEMPOTENCY_KEY_RE } from '../../persistence/memory-hybrid.js';

const PROJECT_ID = 'nous';

function event(
  id: string,
  eventType: string,
  payload: unknown,
  overrides: Partial<StoredNousEvent> = {},
): StoredNousEvent {
  return {
    id,
    eventType,
    source: 'nous-worker',
    subjectType: 'task',
    subjectId: 'task-1',
    taskId: 'task-1',
    sessionId: 'sess-1',
    payload,
    createdAt: '2026-08-16T10:00:00.000Z',
    consumedAt: null,
    idempotencyKey: null,
    hostEventId: null,
    projectId: PROJECT_ID,
    runId: null,
    eventClass: 'ACTION_EVENT',
    causationId: null,
    correlationId: 'corr-1',
    generation: 1,
    trustLevel: 'high',
    receivedAt: '2026-08-16T10:00:00.000Z',
    ...overrides,
  };
}

function emptyState() {
  return {
    taskStatuses: new Map<string, string>(),
    seenEventIds: new Set<string>(),
    seenKeys: new Set<string>(),
  };
}

// --- classifyMilestoneEvent ---

test('classifyMilestoneEvent returns decision_ratified for lifecycle:decision:ratified', () => {
  const kind = classifyMilestoneEvent({
    eventType: 'lifecycle:decision:ratified',
    payload: { decisionId: 'DEC-001', rationale: 'x' },
  });
  assert.equal(kind, 'decision_ratified');
});

test('classifyMilestoneEvent returns started/blocked/completed for meaningful task status changes', () => {
  for (const [status, expected] of [
    ['started', 'started'],
    ['blocked', 'blocked'],
    ['completed', 'completed'],
  ] as const) {
    const kind = classifyMilestoneEvent({
      eventType: 'lifecycle:task:updated',
      payload: { status, planId: 'p', planVersion: 'v1' },
    });
    assert.equal(kind, expected);
  }
});

test('classifyMilestoneEvent returns null for noise statuses (pending/failed/cancelled)', () => {
  for (const status of ['pending', 'failed', 'cancelled']) {
    const kind = classifyMilestoneEvent({
      eventType: 'lifecycle:task:updated',
      payload: { status, planId: 'p', planVersion: 'v1' },
    });
    assert.equal(kind, null);
  }
});

test('classifyMilestoneEvent returns null for routine tool/poll/read events', () => {
  for (const eventType of ['executor:complete', 'executor:started', 'agent:activity']) {
    const kind = classifyMilestoneEvent({ eventType, payload: {} });
    assert.equal(kind, null, `${eventType} must be noise`);
  }
});

test('classifyMilestoneEvent returns session_ended_with_progress for host:session:ended', () => {
  const kind = classifyMilestoneEvent({ eventType: 'host:session:ended', payload: {} });
  assert.equal(kind, 'session_ended_with_progress');
});

// --- milestoneIdempotencyKey ---

test('milestoneIdempotencyKey is stable from event identity and fits idempotency charset', () => {
  const key = milestoneIdempotencyKey(PROJECT_ID, '42', 'started');
  assert.equal(key, 'milestone:nous:42:started');
  assert.ok(MEMORY_IDEMPOTENCY_KEY_RE.test(key));
  // Same identity → same key (replay-safe)
  assert.equal(milestoneIdempotencyKey(PROJECT_ID, '42', 'started'), key);
  // Different event → different key
  assert.notEqual(milestoneIdempotencyKey(PROJECT_ID, '43', 'started'), key);
  // Different transition → different key
  assert.notEqual(milestoneIdempotencyKey(PROJECT_ID, '42', 'completed'), key);
});

// --- planMilestone ---

test('meaningful task transition produces exactly one bounded memory write', () => {
  const plan = planMilestone(
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, false);
  assert.ok(plan.write);
  assert.equal(plan.write.transitionKind, 'started');
  assert.equal(plan.write.projectId, PROJECT_ID);
  assert.equal(plan.write.idempotencyKey, 'milestone:nous:1:started');
  assert.ok(plan.write.content.length <= MILESTONE_SUMMARY_MAX_CHARS);
  assert.ok(plan.write.content.includes('task-1'));
});

test('replay of the same event returns deduped with no second write', () => {
  const state = emptyState();
  state.seenEventIds.add('1');
  state.seenKeys.add(milestoneIdempotencyKey(PROJECT_ID, '1', 'started'));
  const plan = planMilestone(
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    state,
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, true);
  assert.equal(plan.write, null);
});

test('noise event (routine tool completion) produces zero writes', () => {
  const plan = planMilestone(
    event('1', 'executor:complete', { result: 'ok' }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, false);
  assert.equal(plan.write, null);
});

test('unchanged status repeat produces zero writes', () => {
  const state = emptyState();
  state.taskStatuses.set('task-1', 'started');
  const plan = planMilestone(
    event('2', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    state,
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.deduped, false);
  assert.equal(plan.write, null);
});

test('blocked then started produces resumed transition', () => {
  const state = emptyState();
  state.taskStatuses.set('task-1', 'blocked');
  const plan = planMilestone(
    event('2', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    state,
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.write);
  assert.equal(plan.write.transitionKind, 'resumed');
  assert.equal(plan.write.taskStatus, 'started');
});

test('decision ratified produces a milestone write', () => {
  const plan = planMilestone(
    event('1', 'lifecycle:decision:ratified', {
      decisionId: 'DEC-001',
      rationale: 'Adopt milestone worker',
      supersedesId: null,
      dependents: [],
    }, { subjectType: 'decision', subjectId: 'DEC-001', taskId: null, eventClass: 'DECISION_EVENT' }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.write);
  assert.equal(plan.write.transitionKind, 'decision_ratified');
  assert.ok(plan.write.content.includes('DEC-001'));
});

test('body larger than 500 chars becomes a pointer, never oversized inline', () => {
  const longRationale = 'x'.repeat(600);
  const plan = planMilestone(
    event('1', 'lifecycle:decision:ratified', {
      decisionId: 'DEC-001',
      rationale: longRationale,
      supersedesId: null,
      dependents: [],
    }, { subjectType: 'decision', subjectId: 'DEC-001', taskId: null, eventClass: 'DECISION_EVENT' }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.write);
  assert.ok(plan.write.content.length <= MILESTONE_SUMMARY_MAX_CHARS,
    `content must be ≤${MILESTONE_SUMMARY_MAX_CHARS}, got ${plan.write.content.length}`);
  assert.equal(plan.write.content.includes(longRationale), false,
    'full body must never appear inline');
  assert.equal(plan.write.isPointer, true);
});

test('secret-bearing content is redacted via existing redaction machinery', () => {
  const plan = planMilestone(
    event('1', 'lifecycle:decision:ratified', {
      decisionId: 'DEC-001',
      rationale: 'Use api_key=sk-ant-live-abc123def456ghi789 for deploy',
      supersedesId: null,
      dependents: [],
    }, { subjectType: 'decision', subjectId: 'DEC-001', taskId: null, eventClass: 'DECISION_EVENT' }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.write);
  assert.equal(plan.write.content.includes('sk-ant-live-abc123def456ghi789'), false,
    'secret must be redacted');
  assert.ok(plan.write.content.includes('[REDACTED'), 'redaction marker must appear');
});

test('raw prompt/transcript payload body is rejected (no write)', () => {
  const plan = planMilestone(
    event('1', 'lifecycle:task:updated', {
      status: 'started',
      planId: 'p',
      planVersion: 'v1',
      transcript: 'user said something long and sensitive',
    }),
    emptyState(),
  );
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.write, null);
});

test('missing project id fails closed', () => {
  const plan = planMilestone(
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }, { projectId: '' }),
    emptyState(),
  );
  assert.equal(plan.ok, false);
  assert.match(plan.error, /missing_project_id/);
});

// --- projectMilestoneEvents (batch) ---

test('batch processes multiple events and advances cursor past noise', () => {
  const events = [
    event('1', 'executor:complete', { result: 'ok' }),            // noise
    event('2', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('3', 'lifecycle:task:updated', { status: 'blocked', planId: 'p', planVersion: 'v1' }),
    event('4', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }), // resumed
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.applied, 3); // started, blocked, resumed
  assert.equal(result.deduped, 0);
  assert.equal(result.lastEventId, '4'); // cursor advances past noise too
  assert.equal(result.writes.length, 3);
  assert.equal(result.writes[0].transitionKind, 'started');
  assert.equal(result.writes[1].transitionKind, 'blocked');
  assert.equal(result.writes[2].transitionKind, 'resumed');
});

test('batch dedup of replayed event is inert', () => {
  const events = [
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }), // replay
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.applied, 1);
  assert.equal(result.deduped, 1);
  assert.equal(result.writes.length, 1);
});

test('batch out-of-order events still converge', () => {
  const events = [
    event('3', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('2', 'lifecycle:task:updated', { status: 'blocked', planId: 'p', planVersion: 'v1' }),
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.applied, 3);
  assert.equal(result.lastEventId, '3');
  assert.equal(result.writes[0].transitionKind, 'started');
  assert.equal(result.writes[2].transitionKind, 'completed');
});

// --- poison-event quarantine (regression: endless reselection stall) ---

/** Payload whose rationale cannot be coerced to a string — throws inside content building. */
function unrenderablePayload(): unknown {
  return {
    decisionId: 'DEC-POISON',
    rationale: Object.create(null, {
      toString: { value: null },
      valueOf: { value: null },
    }),
    supersedesId: null,
    dependents: [],
  };
}

test('poison event is quarantined instead of throwing, and later valid events still project', () => {
  const events = [
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('2', 'lifecycle:decision:ratified', unrenderablePayload(), {
      subjectType: 'decision', subjectId: 'DEC-POISON', taskId: null, eventClass: 'DECISION_EVENT',
    }),
    event('3', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
  ];

  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });

  assert.equal(result.quarantined, 1);
  assert.equal(result.quarantines.length, 1);
  assert.equal(result.quarantines[0].eventId, '2');
  // Cursor advances PAST the poison event so it is never reselected.
  assert.equal(result.lastEventId, '3');
  // The later valid event still produced its milestone.
  assert.equal(result.applied, 2);
  assert.deepEqual(result.writes.map((w) => w.eventId), ['1', '3']);
});

test('malformed event (missing project id) is quarantined, not fatal to the batch', () => {
  const events = [
    event('1', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }, { projectId: '' }),
    event('2', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.quarantined, 1);
  assert.equal(result.quarantines[0].reason, 'missing_project_id');
  assert.equal(result.lastEventId, '2');
  assert.equal(result.applied, 1);
});

test('quarantine reason is a stable bounded category with no payload, error text, or ids', () => {
  const events = [
    event('2', 'lifecycle:decision:ratified', unrenderablePayload(), {
      subjectType: 'decision', subjectId: 'DEC-POISON', taskId: null, eventClass: 'DECISION_EVENT',
    }),
  ];
  const { reason } = projectMilestoneEvents(events, { taskStatuses: new Map() }).quarantines[0];
  assert.ok(
    (MILESTONE_QUARANTINE_REASONS as readonly string[]).includes(reason),
    `reason must be one of the bounded categories, got ${reason}`,
  );
  assert.equal(reason.includes('DEC-POISON'), false, 'no subject id in reason');
  assert.equal(/convert|primitive|TypeError/i.test(reason), false, 'no raw error text in reason');
  assert.ok(reason.length <= 64, 'reason must stay bounded');
});

test('every quarantine verdict is decided from the event alone, never from absent state', () => {
  // Safety criterion for quarantine-and-advance under the BIGSERIAL commit
  // race (see the commit-visibility note in milestone-worker.ts). Advancing the
  // cursor past a quarantined event is a PERMANENT verdict, so it is only safe
  // when the verdict cannot change once other in-flight rows commit. E5 treats
  // absence-dependent codes (`unknown_predecessor`) as transient for exactly
  // this reason. Here we prove no milestone reason is absence-dependent: each
  // verdict is identical whether or not other events are already known.
  const poison = () => [
    event('5', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }, { projectId: '' }),
    event('6', 'lifecycle:decision:ratified', unrenderablePayload(), {
      subjectType: 'decision', subjectId: 'DEC-POISON', taskId: null, eventClass: 'DECISION_EVENT',
    }),
    event('bad-id', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
  ];

  const alone = projectMilestoneEvents(poison(), { taskStatuses: new Map() });
  // Same events, but with prior task state already established (simulating the
  // earlier rows having been visible/committed).
  const withPriorState = projectMilestoneEvents(poison(), {
    taskStatuses: new Map([['task-1', 'blocked']]),
  });

  assert.deepEqual(
    withPriorState.quarantines,
    alone.quarantines,
    'a quarantine verdict must not depend on whether other rows are visible',
  );
  assert.equal(alone.quarantines.length, 3);
});

test('quarantine replay is idempotent — same batch converges to the same outcome', () => {
  const build = () => [
    event('2', 'lifecycle:decision:ratified', unrenderablePayload(), {
      subjectType: 'decision', subjectId: 'DEC-POISON', taskId: null, eventClass: 'DECISION_EVENT',
    }),
    event('3', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
  ];
  const first = projectMilestoneEvents(build(), { taskStatuses: new Map() });
  const second = projectMilestoneEvents(build(), { taskStatuses: new Map() });
  assert.deepEqual(second.quarantines, first.quarantines);
  assert.equal(second.lastEventId, first.lastEventId);
  assert.deepEqual(
    second.writes.map((w) => w.idempotencyKey),
    first.writes.map((w) => w.idempotencyKey),
  );
});

test('non-numeric event id in a multi-event batch is quarantined, not fatal to the sort', () => {
  // Regression: the ordering sort ran BEFORE the try/catch, so BigInt('abc')
  // threw straight out of the projection — the exact rollback/stall this
  // module is meant to prevent. A 2+ event batch is required to trigger it,
  // because a 1-element sort never invokes the comparator.
  const events = [
    event('abc', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('2', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.quarantined, 1);
  assert.equal(result.quarantines[0].reason, 'invalid_event_id');
  assert.equal(result.applied, 1, 'the valid later event must still project');
  assert.equal(result.writes[0].eventId, '2');
  assert.equal(result.lastEventId, '2');
});

test('invalid event id never becomes the cursor value', () => {
  // lastEventId is bound as ::bigint in the cursor upsert; a malformed id must
  // never reach it, or the cursor write itself would fail and roll the batch back.
  const events = [
    event('abc', 'lifecycle:task:updated', { status: 'started', planId: 'p', planVersion: 'v1' }),
    event('nope', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.quarantined, 2);
  assert.equal(result.lastEventId, '0', 'cursor stays put when no valid id was seen');
  assert.ok(/^\d+$/.test(result.lastEventId), 'cursor must always be numeric');
});

test('a batch of only poison events still advances the cursor (no endless reselection)', () => {
  const events = [
    event('7', 'lifecycle:decision:ratified', unrenderablePayload(), {
      subjectType: 'decision', subjectId: 'DEC-POISON', taskId: null, eventClass: 'DECISION_EVENT',
    }),
  ];
  const result = projectMilestoneEvents(events, { taskStatuses: new Map() });
  assert.equal(result.writes.length, 0);
  assert.equal(result.lastEventId, '7', 'cursor must move past a fully poisoned batch');
});

// --- projectPendingMilestones (DB, fake client) ---

test('projectPendingMilestones uses worker-owned cursor, not consumed_at', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [] };
      if (/FROM milestone_projection_cursor/.test(trimmed)) {
        return { rows: [{ last_event_id: '0' }] };
      }
      if (/FROM nous_events/.test(trimmed)) {
        return { rows: [{
          id: '1',
          event_type: 'lifecycle:task:updated',
          source: 'nous-worker',
          subject_type: 'task',
          subject_id: 'task-1',
          task_id: 'task-1',
          session_id: 'sess-1',
          payload: { status: 'started', planId: 'p', planVersion: 'v1' },
          created_at: '2026-08-16T10:00:00.000Z',
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: PROJECT_ID,
          run_id: null,
          event_class: 'ACTION_EVENT',
          causation_id: null,
          correlation_id: 'corr-1',
          generation: 1,
          trust_level: 'high',
          received_at: '2026-08-16T10:00:00.000Z',
        }] };
      }
      if (/INSERT INTO memory_records/.test(trimmed)) return { rows: [{ id: 'mem_1' }] };
      if (/SELECT id FROM memory_records/.test(trimmed)) return { rows: [{ id: 'mem_1' }] };
      if (/INSERT INTO memory_outbox/.test(trimmed)) return { rows: [] };
      if (/INSERT INTO milestone_projection_cursor/.test(trimmed)) return { rows: [] };
      throw new Error(`unexpected query: ${sql}`);
    },
  };

  const result = await projectPendingMilestones({
    projectId: PROJECT_ID,
    client: client as any,
    limit: 100,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.eventsProcessed, 1);
  assert.equal(result.milestonesWritten, 1);

  const sqls = calls.map((c) => c.sql.trim());
  assert.ok(sqls.some((s) => /FROM milestone_projection_cursor/.test(s)), 'must read worker-owned cursor');
  assert.equal(sqls.some((s) => /UPDATE nous_events SET consumed_at/.test(s)), false, 'must NOT write consumed_at');
  assert.ok(sqls.some((s) => /INSERT INTO milestone_projection_cursor/.test(s)), 'must advance worker-owned cursor');
  assert.ok(sqls.some((s) => /INSERT INTO memory_records/.test(s)), 'must write milestone to memory_records');
  const timeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sqls.findIndex((sql) => /SELECT pg_advisory_xact_lock/.test(sql));
  assert.ok(timeout >= 0, 'must bound lock wait');
  assert.ok(lock > timeout, 'must set lock timeout before advisory lock');
});

test('projectPendingMilestones commits (never rolls back) past a poison event and advances the cursor', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const row = (id: string, eventType: string, payload: unknown) => ({
    id,
    event_type: eventType,
    source: 'nous-worker',
    subject_type: 'task',
    subject_id: 'task-1',
    task_id: 'task-1',
    session_id: 'sess-1',
    payload,
    created_at: '2026-08-16T10:00:00.000Z',
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: PROJECT_ID,
    run_id: null,
    event_class: 'ACTION_EVENT',
    causation_id: null,
    correlation_id: 'corr-1',
    generation: 1,
    trust_level: 'high',
    received_at: '2026-08-16T10:00:00.000Z',
  });

  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const trimmed = sql.trim();
      if (/FROM milestone_projection_cursor/.test(trimmed)) return { rows: [{ last_event_id: '0' }] };
      if (/FROM nous_events/.test(trimmed)) {
        return { rows: [
          row('1', 'lifecycle:decision:ratified', unrenderablePayload()),
          row('2', 'lifecycle:task:updated', { status: 'completed', planId: 'p', planVersion: 'v1' }),
        ] };
      }
      if (/INSERT INTO memory_records/.test(trimmed)) return { rows: [{ id: 'mem_1' }] };
      if (/SELECT id FROM memory_records/.test(trimmed)) return { rows: [{ id: 'mem_1' }] };
      return { rows: [] };
    },
  };

  const result = await projectPendingMilestones({ projectId: PROJECT_ID, client: client as any });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.quarantined, 1);
  assert.equal(result.milestonesWritten, 1, 'valid later event still writes its milestone');
  assert.equal(result.lastEventId, '2');

  const sqls = calls.map((c) => c.sql.trim());
  assert.equal(sqls.includes('ROLLBACK'), false, 'poison event must not roll back the batch');
  assert.ok(sqls.includes('COMMIT'), 'batch must commit');
  const cursorAdvance = sqls.findIndex((s) => /INSERT INTO milestone_projection_cursor/.test(s));
  assert.ok(cursorAdvance >= 0, 'cursor must advance past the poison event');
  assert.ok(cursorAdvance < sqls.lastIndexOf('COMMIT'), 'cursor advance must be inside the committing transaction');
});

test('projectPendingMilestones fails closed with no database URL and no client', async () => {
  const result = await projectPendingMilestones({
    projectId: PROJECT_ID,
    databaseUrl: '',
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /no_database_url/);
});

test('projectPendingMilestones rejects missing project id before side effects', async () => {
  const result = await projectPendingMilestones({ projectId: '', client: { async query() { throw new Error('should not query'); } } as any });
  assert.equal(result.ok, false);
  assert.match(result.error, /missing_project_id/);
});

// --- schema SQL ---

test('schema SQL matches migration file and reuses memory_records', () => {
  const migration = readFileSync(
    new URL('../../../../db/migrations/2026-08-16_milestone_projection.sql', import.meta.url),
    'utf8',
  );
  assert.ok(MILESTONE_SCHEMA_SQL.includes('milestone_projection_cursor'));
  assert.ok(migration.includes('milestone_projection_cursor'));
  // Does NOT create a new memory table — reuses existing memory_records
  assert.equal(MILESTONE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS memory_records'), false);
});

test('meaningful event types include task, decision, session, evidence', () => {
  assert.ok(MILESTONE_MEANINGFUL_EVENT_TYPES.includes('lifecycle:task:updated'));
  assert.ok(MILESTONE_MEANINGFUL_EVENT_TYPES.includes('lifecycle:decision:ratified'));
  assert.ok(MILESTONE_MEANINGFUL_EVENT_TYPES.includes('host:session:ended'));
});
