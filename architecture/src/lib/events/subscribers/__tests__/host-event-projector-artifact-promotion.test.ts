/**
 * `lifecycle:artifact:promoted` is a WORKER-OWNED lifecycle event, not an
 * unknown future one.
 *
 * `artifact-lifecycle.ts` (`promotionEnvelope`) emits this type on every
 * verified promotion, and the promotion's authority — `artifact_registry`
 * (`lifecycle_state='promoted'`), the run receipt, and the evidence binding —
 * is written atomically in that same transaction. The projector therefore has
 * nothing left to own: the envelope carries `taskId: null` and a payload of
 * pointer/digest/byteSize/artifactClass/freshness, with no `planId`,
 * `planVersion`, or task status. There is no plan/task/session transition to
 * derive, and projecting an artifact slot here would be a SECOND authority for
 * a fact `artifact_registry` already holds.
 *
 * So the correct behaviour is the one `WORKER_OWNED_LIFECYCLE_EVENTS` already
 * encodes for `lifecycle:decision:ratified` and `lifecycle:evidence:verified`:
 * advance the cursor, project nothing, do not error.
 *
 * The fail-closed guard itself stays: a genuinely unknown `lifecycle:` type
 * must still stall the batch, because that is the invariant
 * `knowledge/eligible-event.ts` and `lifecycle/graphify-rebuild-request.ts`
 * both name in their headers as the reason they avoid the `lifecycle:` prefix.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyLifecycleProjection,
  projectLifecycleEvents,
} from '../host-event-projector.js';
import type { StoredNousEvent } from '../../types.js';

const now = '2026-08-28T10:00:00.000Z';

/**
 * Mirrors the envelope `promotionEnvelope` builds in
 * `../../../persistence/artifact-lifecycle.ts` (ACTION_EVENT, canonical trust,
 * `nous-worker` source, null taskId, synthetic `artifact-promotion:<digest>`
 * session), as it would be read back by `normalizeStoredNousEvent`.
 */
function promotedEvent(overrides: Partial<StoredNousEvent> = {}): StoredNousEvent {
  return {
    id: '1',
    eventType: 'lifecycle:artifact:promoted',
    source: 'nous-worker',
    subjectType: 'artifact',
    subjectId: 'artifact-1',
    taskId: null,
    sessionId: 'artifact-promotion:0123456789abcdef0123456789abcdef',
    payload: {
      artifactId: 'artifact-1',
      projectSlug: 'nous',
      pointer: 'nous://project/nous/runtime/report.md',
      digest: 'a'.repeat(64),
      byteSize: 128,
      artifactClass: 'report',
      freshness: 'current',
    },
    createdAt: now,
    consumedAt: null,
    idempotencyKey: 'promotion-1',
    hostEventId: 'promotion-1',
    projectId: 'nous',
    runId: null,
    eventClass: 'ACTION_EVENT',
    causationId: null,
    correlationId: 'promotion-1',
    generation: 0,
    trustLevel: 'canonical',
    receivedAt: now,
    ...overrides,
  };
}

test('artifact promotion advances the cursor without projecting state', () => {
  const result = projectLifecycleEvents([promotedEvent()]);
  assert.equal(result.ok, true, `expected ok, got error: ${result.ok ? '' : result.error}`);
  if (!result.ok) return;
  assert.equal(result.applied, 0);
  assert.equal(result.state.lastEventId, '1');
  assert.deepEqual(result.state.plans, {});
  assert.deepEqual(result.state.tasks, {});
  assert.deepEqual(result.state.hostSessions, {});
  assert.equal(result.state.mainResume, undefined);
});

test('a batch of promotions does not stall the lane and leaves the cursor at the max id', () => {
  const result = projectLifecycleEvents([
    promotedEvent({ id: '1', idempotencyKey: 'p-1', subjectId: 'artifact-1' }),
    promotedEvent({ id: '2', idempotencyKey: 'p-2', subjectId: 'artifact-2' }),
    promotedEvent({ id: '3', idempotencyKey: 'p-3', subjectId: 'artifact-3' }),
  ]);
  assert.equal(result.ok, true, `expected ok, got error: ${result.ok ? '' : result.error}`);
  if (!result.ok) return;
  assert.equal(result.applied, 0);
  assert.equal(result.state.lastEventId, '3');
});

test('a promotion between two host-session events does not block the events after it', () => {
  const started: StoredNousEvent = {
    ...promotedEvent(),
    id: '1',
    eventType: 'host:session:started',
    source: 'claude-code-hook',
    subjectType: 'host_session',
    subjectId: 'session-1',
    sessionId: 'session-1',
    payload: { source: 'startup' },
    idempotencyKey: 'session-start-1',
    hostEventId: 'session-start-1',
    correlationId: 'session-1',
    eventClass: 'RAW_EVENT',
    trustLevel: 'high',
  };
  const ended: StoredNousEvent = { ...started, id: '3', eventType: 'host:session:ended', idempotencyKey: 'session-end-1', hostEventId: 'session-end-1' };

  const result = projectLifecycleEvents([started, promotedEvent({ id: '2' }), ended]);
  assert.equal(result.ok, true, `expected ok, got error: ${result.ok ? '' : result.error}`);
  if (!result.ok) return;
  assert.equal(result.state.hostSessions['session-1']?.status, 'ended');
  assert.equal(result.state.lastEventId, '3');
});

test('replaying a promotion at or below the cursor is inert and cannot regress it', () => {
  const first = projectLifecycleEvents([promotedEvent({ id: '5' })]);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.state.lastEventId, '5');

  const replayed = projectLifecycleEvents([promotedEvent({ id: '5' }), promotedEvent({ id: '4' })], first.state);
  assert.equal(replayed.ok, true, `expected ok, got error: ${replayed.ok ? '' : replayed.error}`);
  if (!replayed.ok) return;
  assert.equal(replayed.applied, 0);
  assert.equal(replayed.state.lastEventId, '5');
});

test('the fail-closed guard is NOT widened: an unknown lifecycle type still stalls the batch', () => {
  const initial = emptyLifecycleProjection('nous');
  const result = projectLifecycleEvents([
    promotedEvent({ id: '1' }),
    promotedEvent({ id: '2', eventType: 'lifecycle:artifact:demoted' }),
  ], initial);
  assert.deepEqual(result, { ok: false, error: 'unsupported_lifecycle_event' });
  assert.equal(initial.lastEventId, '0');
});
