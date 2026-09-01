/**
 * Pins the `started` producer against the REAL consumers, not a restatement of
 * its own rules. The whole defect this module closes is that five consumers
 * read a status nothing wrote, so a suite that only checked the builder's
 * return value could pass while the consumers still ignored the event.
 *
 * Every case therefore runs the actual functions: `validateEventEnvelope` (the
 * ledger's own gate), `projectLifecycleEvents` (the projector that fills
 * `state.tasks`), `classifyMilestoneEvent` / `planMilestone` (the milestone
 * worker), and `MILESTONE_MEANINGFUL_EVENT_TYPES` (the worker's own selection
 * list).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateEventEnvelope } from '../../lifecycle/contracts.js';
import {
  emptyLifecycleProjection,
  projectLifecycleEvents,
} from '../../events/subscribers/host-event-projector.js';
import {
  MILESTONE_MEANINGFUL_EVENT_TYPES,
  classifyMilestoneEvent,
  planMilestone,
} from '../../lifecycle/milestone-worker.js';
import {
  TASK_STARTED_STATUS,
  TASK_UPDATED_EVENT_TYPE,
  buildTaskStartedEvent,
  emitTaskStartedEvents,
  type TaskStartedDispatch,
} from '../task-started-emit.js';

const CAPSULE_DIGEST = 'a'.repeat(64);
const DEPENDENCY_DIGEST = 'b'.repeat(64);

function dispatch(overrides: Partial<TaskStartedDispatch> = {}): TaskStartedDispatch {
  return {
    projectId: 'tse-project',
    planId: 'tse-plan',
    planVersion: 'v1',
    runId: 'tse-run',
    generation: 1,
    taskId: 'tse-task',
    capsuleId: 'tse-capsule',
    capsuleDigest: CAPSULE_DIGEST,
    capsuleGeneration: 1,
    dependencyDigest: DEPENDENCY_DIGEST,
    occurredAt: '2026-09-01T05:00:00.000Z',
    ...overrides,
  };
}

/** The projector's own stored-event shape, built from a real envelope. */
function stored(envelope: ReturnType<typeof buildTaskStartedEvent>, id = '1') {
  assert.ok(envelope.ok);
  const event = envelope.envelope;
  return {
    id,
    projectId: event.projectId,
    sessionId: event.sessionId,
    eventType: event.type,
    subjectType: event.subject.type,
    subjectId: event.subject.id,
    taskId: event.taskId,
    generation: event.generation,
    payload: event.payload,
  };
}

// --- the envelope the ledger itself accepts --------------------------------

test('the built envelope passes the ledger validator', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok, `build failed: ${built.ok ? '' : built.error}`);
  assert.equal(validateEventEnvelope(built.envelope).ok, true);
  assert.equal(built.envelope.type, TASK_UPDATED_EVENT_TYPE);
  assert.equal(built.envelope.payload.status, TASK_STARTED_STATUS);
  assert.equal(built.envelope.subject.type, 'lifecycle_task');
  assert.equal(built.envelope.subject.id, 'tse-task');
  assert.equal(built.envelope.generation, 1);
});

test('the payload carries identifiers and digests only', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok);
  assert.deepEqual(Object.keys(built.envelope.payload).sort(), [
    'capsuleDigest', 'capsuleGeneration', 'capsuleId',
    'dependencyDigest', 'planId', 'planVersion', 'status',
  ]);
  // The prompt, the capsule body, and host process detail are never parameters,
  // so no accepted input could carry them into the ledger.
  const serialized = JSON.stringify(built.envelope);
  assert.equal(/prompt|transcript|stdout|stderr|secret|cwd|env|model|provider/i.test(serialized), false);
});

// --- the projector actually fills state.tasks -------------------------------

test('the projector records a dispatched task as started', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok);
  const result = projectLifecycleEvents(
    [stored(built) as never],
    emptyLifecycleProjection('tse-project'),
  );
  assert.ok(result.ok, `projection failed: ${result.ok ? '' : result.error}`);
  assert.equal(result.applied, 1);
  assert.equal(result.state.tasks['tse-task']?.status, 'started');
  assert.equal(result.state.tasks['tse-task']?.planId, 'tse-plan');
  assert.equal(result.state.tasks['tse-task']?.lastGeneration, 1);
});

test('a later terminal result supersedes the start, and a stale replay does not undo it', () => {
  const started = buildTaskStartedEvent(dispatch());
  assert.ok(started.ok);

  // The result the submit path produces for the same task, same generation.
  const completed = {
    ...stored(started, '2'),
    payload: { planId: 'tse-plan', planVersion: 'v1', status: 'completed' },
  };
  // A start redelivered from an OLDER generation must not resurrect the task:
  // the projector's generation guard is what keeps a late start from erasing a
  // result that already landed. Fed in one pass, since the projector sorts by
  // event id itself rather than trusting the caller's order.
  const stale = { ...stored(started, '3'), generation: 0 };

  const result = projectLifecycleEvents(
    [stored(started) as never, completed as never, stale as never],
    emptyLifecycleProjection('tse-project'),
  );
  assert.ok(result.ok, `projection failed: ${result.ok ? '' : result.error}`);
  assert.equal(result.state.tasks['tse-task']?.status, 'completed');
});

// --- the milestone worker treats it as a real transition --------------------

test('the milestone worker selects and classifies the event', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok);
  assert.equal(
    (MILESTONE_MEANINGFUL_EVENT_TYPES as readonly string[]).includes(built.envelope.type),
    true,
    'the worker must select this event type at all',
  );
  assert.equal(
    classifyMilestoneEvent({ eventType: built.envelope.type, payload: built.envelope.payload }),
    'started',
  );
});

test('a start after a block is a resume, through the worker own planner', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok);
  // planMilestone owns the started -> resumed upgrade; driving it with the real
  // prior-status map rather than restating the rule is what makes this a
  // consumer test.
  const planned = planMilestone(stored(built) as never, {
    taskStatuses: new Map([['tse-task', 'blocked']]),
    seenEventIds: new Set(),
    seenKeys: new Set(),
  });
  assert.ok(planned.ok, `plan failed: ${planned.ok ? '' : planned.error}`);
  assert.ok(planned.write, 'a resume after a block must produce a milestone');
  assert.equal(planned.write.transitionKind, 'resumed');
  assert.equal(planned.write.taskStatus, 'started');
});

test('a start with no prior status is a plain started milestone', () => {
  const built = buildTaskStartedEvent(dispatch());
  assert.ok(built.ok);
  const planned = planMilestone(stored(built) as never, {
    taskStatuses: new Map(),
    seenEventIds: new Set(),
    seenKeys: new Set(),
  });
  assert.ok(planned.ok);
  assert.ok(planned.write, 'a first dispatch must produce a milestone');
  assert.equal(planned.write.transitionKind, 'started');
});

// --- identity is over the dispatch fact ------------------------------------

test('the same dispatch is one identity and a different capsule is another', () => {
  const a = buildTaskStartedEvent(dispatch());
  const b = buildTaskStartedEvent(dispatch());
  assert.ok(a.ok && b.ok);
  assert.equal(a.envelope.idempotencyKey, b.envelope.idempotencyKey);

  const redispatched = buildTaskStartedEvent(dispatch({ capsuleDigest: 'c'.repeat(64) }));
  assert.ok(redispatched.ok);
  assert.notEqual(a.envelope.idempotencyKey, redispatched.envelope.idempotencyKey);

  const nextGeneration = buildTaskStartedEvent(dispatch({ generation: 2 }));
  assert.ok(nextGeneration.ok);
  assert.notEqual(a.envelope.idempotencyKey, nextGeneration.envelope.idempotencyKey);
});

test('adjacent identity fields are framed so they cannot collide', () => {
  // Without length prefixing, ('tse-run','a') and ('tse-runa','') would share a
  // pre-image and one task start would vanish as a duplicate of the other.
  const left = buildTaskStartedEvent(dispatch({ runId: 'tse-run', taskId: 'atask' }));
  const right = buildTaskStartedEvent(dispatch({ runId: 'tse-runa', taskId: 'task' }));
  assert.ok(left.ok && right.ok);
  assert.notEqual(left.envelope.idempotencyKey, right.envelope.idempotencyKey);
});

// --- refusals -------------------------------------------------------------

test('a malformed dispatch is refused rather than silently skipped', async () => {
  for (const [field, value] of [
    ['taskId', ''],
    ['capsuleDigest', 'not-a-digest'],
    ['dependencyDigest', 'z'.repeat(64)],
    ['generation', 0],
    ['capsuleGeneration', -1],
    ['occurredAt', 'not-a-date'],
  ] as Array<[keyof TaskStartedDispatch, unknown]>) {
    const built = buildTaskStartedEvent(dispatch({ [field]: value } as never));
    assert.equal(built.ok, false, `${String(field)}=${String(value)} must be refused`);
  }

  // The registrar has already validated the receipt and is about to write these
  // exact rows, so a build failure means the announcement disagrees with what is
  // being persisted. Failing is what forces the caller to roll back.
  const emitted = await emitTaskStartedEvents(
    [dispatch({ capsuleDigest: 'short' })],
    { append: async () => { throw new Error('must not be reached'); } },
  );
  assert.equal(emitted.ok, false);
  assert.match((emitted as { error: string }).error, /^task_started_invalid:/);
});

test('an append failure propagates so the caller can roll back', async () => {
  const result = await emitTaskStartedEvents([dispatch()], {
    append: async () => ({ ok: false as const, status: 'failed' as const, error: 'boom' }),
  });
  assert.equal(result.ok, false);
  assert.equal((result as { error: string }).error, 'task_started_emit_failed');
});

test('an empty dispatch list announces nothing without failing', async () => {
  let called = 0;
  const result = await emitTaskStartedEvents([], { append: async () => { called += 1; throw new Error('x'); } });
  assert.equal(result.ok, true);
  assert.deepEqual((result as { eventIds: string[] }).eventIds, []);
  assert.equal(called, 0);
});

test('one event is appended per dispatched task, and a dedupe is reported', async () => {
  const appended: string[] = [];
  const result = await emitTaskStartedEvents(
    [dispatch(), dispatch({ taskId: 'tse-task-2', capsuleId: 'tse-capsule-2' })],
    {
      append: async (envelope) => {
        appended.push(String(envelope.taskId));
        return appended.length === 2
          ? { ok: true as const, status: 'deduped' as const, eventId: '20' }
          : { ok: true as const, status: 'success' as const, eventId: '10', event: envelope as never };
      },
    },
  );
  assert.ok(result.ok);
  assert.deepEqual(appended, ['tse-task', 'tse-task-2']);
  assert.deepEqual(result.eventIds, ['10', '20']);
  assert.equal(result.status, 'deduped');
});
