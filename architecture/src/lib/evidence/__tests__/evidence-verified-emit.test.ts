/**
 * Task 558 — the producer for `lifecycle:evidence:verified`.
 *
 * The consumers were already written: `milestone-worker.ts` classifies this
 * type as `evidence_verified` and builds a milestone from `payload.evidenceId`,
 * and `host-event-projector.ts` treats it as worker-owned. Nothing produced it.
 * So these tests validate the envelope against the REAL consumer functions
 * rather than against a restatement of what they want — a private copy of the
 * consumer's expectations is exactly the fork that lets a producer drift into
 * emitting events its own consumers drop.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { validateEventEnvelope } from '../../lifecycle/contracts.js';
import {
  classifyMilestoneEvent,
  MILESTONE_MEANINGFUL_EVENT_TYPES,
  planMilestone,
} from '../../lifecycle/milestone-worker.js';
import {
  buildEvidenceVerifiedEvent,
  emitEvidenceVerifiedEvent,
  EVIDENCE_VERIFIED_EVENT_TYPE,
  type EvidenceVerifiedAdmission,
} from '../evidence-verified-emit.js';

const BINDING = 'evb_0123456789abcdef0123456789abcdef';

function admission(overrides: Partial<EvidenceVerifiedAdmission> = {}): EvidenceVerifiedAdmission {
  return {
    projectId: 'nous',
    evidenceBindingId: BINDING,
    claimId: 'CLAIM-1',
    criterionId: 'CRIT-1',
    proofRole: 'acceptance-run',
    tier: 'A',
    anchorOutcome: 'current',
    occurredAt: '2026-09-01T10:00:00.000Z',
    ...overrides,
  };
}

function okAppend() {
  const calls: any[] = [];
  return {
    calls,
    append: async (envelope: any) => {
      calls.push(envelope);
      return { ok: true as const, status: 'success' as const, eventId: '77', event: envelope };
    },
  };
}

test('the built envelope is one the shared contract validator accepts', () => {
  const built = buildEvidenceVerifiedEvent(admission());
  assert.equal(built.ok, true, (built as any).error);
  const verdict = validateEventEnvelope((built as any).envelope);
  assert.equal(verdict.ok, true, JSON.stringify((verdict as any).errors));
});

test('the event type is one the milestone worker already listens for', () => {
  // If this drifts, the producer emits into a lane with no consumer and every
  // test here still passes on its own terms.
  assert.ok(
    (MILESTONE_MEANINGFUL_EVENT_TYPES as readonly string[]).includes(EVIDENCE_VERIFIED_EVENT_TYPE),
    'the emitted type must be in the worker\'s meaningful set',
  );
  const built = buildEvidenceVerifiedEvent(admission());
  assert.equal((built as any).envelope.type, EVIDENCE_VERIFIED_EVENT_TYPE);
});

test('the real milestone classifier reads it as evidence_verified', () => {
  const envelope = (buildEvidenceVerifiedEvent(admission()) as any).envelope;
  assert.equal(
    classifyMilestoneEvent({ eventType: envelope.type, payload: envelope.payload }),
    'evidence_verified',
  );
});

test('the payload key is the one the milestone content builder reads', () => {
  // `buildMilestoneContent` uses `payload.evidenceId ?? subjectId`. Naming the
  // field anything else would still "work" via the fallback while silently
  // degrading every milestone, so this asserts the milestone TEXT names the
  // binding rather than asserting the key in isolation.
  const envelope = (buildEvidenceVerifiedEvent(admission()) as any).envelope;
  const plan = planMilestone(
    {
      id: '10',
      projectId: 'nous',
      eventType: envelope.type,
      payload: envelope.payload,
      taskId: null,
      sessionId: null,
      subjectId: 'something-else',
    } as any,
    { taskStatuses: new Map(), seenEventIds: new Set(), seenKeys: new Set() },
  );
  assert.equal(plan.ok, true);
  assert.equal((plan as any).write?.transitionKind, 'evidence_verified');
  assert.equal(
    (plan as any).write?.content,
    `Evidence ${BINDING} verified`,
    'the milestone must name the binding, not fall back to the subject id',
  );
});

test('identity is stable for the same binding and distinct for another', () => {
  const first = (buildEvidenceVerifiedEvent(admission()) as any).envelope;
  const repeat = (buildEvidenceVerifiedEvent(admission({
    // A later instant is the SAME verification: identity must not include it,
    // or an exact retry would write a second announcement.
    occurredAt: '2026-09-02T11:22:33.000Z',
  })) as any).envelope;
  assert.equal(first.idempotencyKey, repeat.idempotencyKey);

  const other = (buildEvidenceVerifiedEvent(admission({
    evidenceBindingId: 'evb_ffffffffffffffffffffffffffffffff',
  })) as any).envelope;
  assert.notEqual(first.idempotencyKey, other.idempotencyKey);
});

test('adjacent identity parts cannot be shifted into a collision', () => {
  // Without length-prefixed framing, ('CLAIM-A','B') and ('CLAIM-AB','') would
  // concatenate identically and the second verification would be swallowed.
  const left = (buildEvidenceVerifiedEvent(admission({
    claimId: 'CLAIM-A', criterionId: 'BCRIT',
  })) as any).envelope;
  const right = (buildEvidenceVerifiedEvent(admission({
    claimId: 'CLAIM-AB', criterionId: 'CRIT',
  })) as any).envelope;
  assert.notEqual(left.idempotencyKey, right.idempotencyKey);
});

test('the announcement never claims the criterion is closed', () => {
  // `admitEvidence` returns criterionClosed:false by construction; only the
  // evaluator closes a criterion. This is carried explicitly so no consumer
  // has to infer acceptance from absence.
  const envelope = (buildEvidenceVerifiedEvent(admission()) as any).envelope;
  assert.equal(envelope.payload.criterionClosed, false);
  assert.equal(envelope.trustLevel, 'canonical');
  assert.equal(envelope.source, 'nous-worker');
  assert.deepEqual(envelope.subject, { type: 'evidence', id: BINDING });
});

test('the payload carries only bounded identifiers', () => {
  const envelope = (buildEvidenceVerifiedEvent(admission()) as any).envelope;
  assert.deepEqual(Object.keys(envelope.payload).sort(), [
    'anchorOutcome', 'claimId', 'criterionClosed', 'criterionId', 'evidenceId', 'proofRole', 'tier',
  ]);
});

test('a malformed admission never becomes an envelope', () => {
  const cases: Array<[string, Partial<EvidenceVerifiedAdmission>]> = [
    ['empty project', { projectId: '' }],
    ['project with a space', { projectId: 'no us' }],
    ['binding id that is not a binding id', { evidenceBindingId: 'CLAIM-1' }],
    ['binding id with the wrong digest length', { evidenceBindingId: 'evb_abc' }],
    ['binding id with non-hex digits', { evidenceBindingId: `evb_${'z'.repeat(32)}` }],
    ['empty claim', { claimId: '' }],
    ['empty criterion', { criterionId: '' }],
    ['empty proof role', { proofRole: '' }],
    ['unknown tier', { tier: 'D' as any }],
    ['anchor outcome that admission could not have returned', { anchorOutcome: 'stale' as any }],
    ['unparseable instant', { occurredAt: 'yesterday' }],
  ];
  for (const [label, overrides] of cases) {
    const built = buildEvidenceVerifiedEvent(admission(overrides));
    assert.equal(built.ok, false, `${label} must not build`);
  }
});

test('a promotion with no binding is skipped, not failed', async () => {
  // Most promotions carry no evidence binding. Blocking them would make the
  // announcement more important than the promotion it describes.
  const { calls, append } = okAppend();
  const result = await emitEvidenceVerifiedEvent(
    admission({ evidenceBindingId: '' }),
    { append },
  );
  assert.deepEqual(result, { ok: true, status: 'skipped', eventId: null });
  assert.equal(calls.length, 0);
});

test('an inconsistent admission fails rather than silently skipping', async () => {
  // Unlike the K1 eligible hook, a malformed input here means the promoter
  // passed something inconsistent with the binding it just wrote. Skipping
  // would leave the ledger disagreeing with `evidence_bindings` undetectably.
  const { calls, append } = okAppend();
  const result = await emitEvidenceVerifiedEvent(admission({ claimId: '' }), { append });
  assert.equal(result.ok, false);
  assert.match((result as any).error, /^evidence_verified_invalid:invalid_claim_id$/);
  assert.equal(calls.length, 0, 'nothing may reach the ledger');
});

test('a valid admission appends exactly one event', async () => {
  const { calls, append } = okAppend();
  const result = await emitEvidenceVerifiedEvent(admission(), { append });
  assert.deepEqual(result, { ok: true, status: 'emitted', eventId: '77' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, EVIDENCE_VERIFIED_EVENT_TYPE);
});

test('a deduped append is reported as deduped, not as a fresh emission', async () => {
  const result = await emitEvidenceVerifiedEvent(admission(), {
    append: async () => ({ ok: true as const, status: 'deduped' as const, eventId: '5' }),
  });
  assert.deepEqual(result, { ok: true, status: 'deduped', eventId: '5' });
});

test('an append failure is propagated so the caller rolls back', async () => {
  // The whole atomicity argument rests on this: swallowing the failure would
  // commit an admission whose announcement never landed.
  const result = await emitEvidenceVerifiedEvent(admission(), {
    append: async () => ({ ok: false as const, status: 'degraded' as const, error: 'connection_refused' }),
  });
  assert.deepEqual(result, { ok: false, error: 'evidence_verified_emit_failed' });
});
