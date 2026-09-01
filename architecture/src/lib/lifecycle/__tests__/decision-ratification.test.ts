/**
 * Task 558 — the PM ratification envelope builder.
 *
 * WHY THIS EXISTS. `lifecycle:decision:ratified` had three production consumers
 * and zero producers: `decision-invalidation-worker.ts` builds
 * `decision_authority_store` from it, `milestone-worker.ts` projects a
 * continuity milestone from it, and `host-event-projector.ts` lists it as
 * worker-owned. The 13 rows in the live ledger were all `*-test` sources
 * against fixture projects; the real `nous` project had none.
 *
 * The corpus cannot supply them. Measured: only 5 markdown files across the
 * whole `projects/` corpus carry a decision id, all free-form prose, none with
 * a parseable ratification marker — and `invalidation.ts` states the governing
 * rule in its own header:
 *
 *   "LLM extraction stays candidate-only; only a ratified decision event
 *    (`lifecycle:decision:ratified`, event_class DECISION_EVENT) activates
 *    authority."
 *
 * So an LLM reader is barred by contract and a deterministic reader has no
 * marker to key on. What was missing is the human ratification act itself.
 * This builder is that act's envelope, and the CLI is its surface.
 *
 * The builder is pure and fails closed: every rejection happens BEFORE an
 * envelope exists, so a malformed ratification cannot become an event at all.
 * That matters more here than in most lanes — this event is the ONLY thing
 * that activates decision authority, so a bad one is not a bad record, it is a
 * false authority that later work will treat as governing.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDecisionRatificationEvent } from '../decision-ratification.js';
import { parseRatifiedDecisionPayload } from '../invalidation.js';
import { validateEventEnvelope } from '../contracts.js';

const BASE = {
  projectId: 'nous',
  decisionId: 'D-DEC-001',
  rationale: 'Tenant-owned PaymentMethod and gateway entitlement.',
  ratifiedAt: '2026-09-01T10:00:00.000Z',
};

test('a valid ratification produces an envelope the worker can actually consume', () => {
  const built = buildDecisionRatificationEvent(BASE);
  assert.equal(built.ok, true);
  if (!built.ok) return;

  // The two properties the consuming worker selects on. Getting either wrong
  // produces an event that is stored and then never read by anything.
  assert.equal(built.envelope.type, 'lifecycle:decision:ratified');
  assert.equal(built.envelope.eventClass, 'DECISION_EVENT');
  assert.equal(built.envelope.projectId, 'nous');

  // The envelope must satisfy the same contract `appendNousEvent` enforces,
  // or the append fails at runtime rather than here.
  assert.equal(validateEventEnvelope(built.envelope).ok, true);

  // And the payload must round-trip through the worker's own parser. This is
  // the assertion that keeps producer and consumer from drifting: it calls the
  // real `parseRatifiedDecisionPayload`, not a copy of its rules.
  const parsed = parseRatifiedDecisionPayload(built.envelope.payload);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.decision.decisionId, 'D-DEC-001');
  assert.equal(parsed.decision.rationale, BASE.rationale);
  assert.equal(parsed.decision.supersedesId, null);
  assert.deepEqual(parsed.decision.dependents, []);
});

test('supersession and dependents survive the round trip', () => {
  const built = buildDecisionRatificationEvent({
    ...BASE,
    decisionId: 'D-DEC-002',
    supersedesId: 'D-DEC-001',
    dependents: [
      { kind: 'plan', id: 'PLAN-7' },
      { kind: 'knowledge', id: 'K-42' },
    ],
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;

  const parsed = parseRatifiedDecisionPayload(built.envelope.payload);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.decision.supersedesId, 'D-DEC-001');
  assert.deepEqual(parsed.decision.dependents, [
    { dependentKind: 'plan', dependentId: 'PLAN-7', decisionId: 'D-DEC-002' },
    { dependentKind: 'knowledge', dependentId: 'K-42', decisionId: 'D-DEC-002' },
  ]);
});

test('identity is deterministic in the ratified fact, and only in that', () => {
  const a = buildDecisionRatificationEvent(BASE);
  const b = buildDecisionRatificationEvent(BASE);
  assert.equal(a.ok && b.ok, true);
  if (!a.ok || !b.ok) return;
  // Re-running the same ratification must dedupe rather than double-write:
  // `appendNousEvent` keys on idempotencyKey, so a repeated CLI invocation is
  // safe by construction.
  assert.equal(a.envelope.idempotencyKey, b.envelope.idempotencyKey);

  // But a DIFFERENT rationale is a different ratification and must not collide
  // with the first. Deriving identity from the decision id alone would let a
  // corrected rationale be silently swallowed as a duplicate.
  const different = buildDecisionRatificationEvent({ ...BASE, rationale: 'other' });
  assert.equal(different.ok, true);
  if (!different.ok) return;
  assert.notEqual(different.envelope.idempotencyKey, a.envelope.idempotencyKey);
});

test('identity cannot be forged by shifting a boundary between fields', () => {
  // Without length-prefixing, ('ab','c') and ('a','bc') concatenate to the same
  // string and collapse into one event. The decision id and rationale are
  // adjacent in the pre-image, so this is reachable with ordinary input.
  const first = buildDecisionRatificationEvent({ ...BASE, decisionId: 'D-A', rationale: 'BC' });
  const second = buildDecisionRatificationEvent({ ...BASE, decisionId: 'D-AB', rationale: 'C' });
  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.notEqual(first.envelope.idempotencyKey, second.envelope.idempotencyKey);
});

test('malformed ratifications fail closed before an envelope exists', () => {
  const cases: Array<[string, Parameters<typeof buildDecisionRatificationEvent>[0]]> = [
    ['empty decision id', { ...BASE, decisionId: '' }],
    ['decision id with a space', { ...BASE, decisionId: 'D DEC 001' }],
    ['decision id over 160 chars', { ...BASE, decisionId: 'D'.repeat(161) }],
    ['newline injection in decision id', { ...BASE, decisionId: 'D-1\nD-2' }],
    ['empty project id', { ...BASE, projectId: '' }],
    ['project id with a space', { ...BASE, projectId: 'has space' }],
    ['unparseable instant', { ...BASE, ratifiedAt: 'not-a-time' }],
    ['supersedes itself', { ...BASE, supersedesId: BASE.decisionId }],
    ['malformed supersedes id', { ...BASE, supersedesId: 'has space' }],
    ['unknown dependent kind', { ...BASE, dependents: [{ kind: 'wharrgarbl' as never, id: 'X' }] }],
    ['empty dependent id', { ...BASE, dependents: [{ kind: 'plan' as const, id: '' }] }],
    ['dependent id over 160 chars', { ...BASE, dependents: [{ kind: 'plan' as const, id: 'x'.repeat(161) }] }],
    ['more than 200 dependents', {
      ...BASE,
      dependents: Array.from({ length: 201 }, (_, index) => ({ kind: 'plan' as const, id: `P-${index}` })),
    }],
  ];

  for (const [label, input] of cases) {
    const built = buildDecisionRatificationEvent(input);
    assert.equal(built.ok, false, `${label} must be refused`);
  }
});

test('a decision may not supersede itself', () => {
  // Self-supersession is not merely odd input: `planDecisionInvalidation`
  // resolves a supersession chain, and an authority that is its own
  // predecessor is a one-node cycle. Refusing it here keeps the cycle out of
  // the ledger rather than relying on the worker to quarantine it after the
  // fact, since a quarantined event still consumed a cursor position.
  const built = buildDecisionRatificationEvent({ ...BASE, supersedesId: BASE.decisionId });
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.equal(built.error, 'supersedes_self');
});

test('rationale is bounded rather than refused', () => {
  // The worker truncates at 4000 chars. Refusing a long rationale outright
  // would lose the ratification over formatting; matching the worker's own
  // bound keeps producer and consumer agreeing on what was stored.
  const built = buildDecisionRatificationEvent({ ...BASE, rationale: 'x'.repeat(5000) });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const parsed = parseRatifiedDecisionPayload(built.envelope.payload);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.decision.rationale.length, 4000);
});

test('the envelope names a human ratifier, not a worker', () => {
  const built = buildDecisionRatificationEvent(BASE);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  // `pm-controller` is an existing EVENT_SOURCE and is the honest one here:
  // this event is a human act. Recording it as `nous-worker` would make the
  // ledger claim the system ratified its own decision.
  assert.equal(built.envelope.source, 'pm-controller');
  // Canonical trust is reserved for exactly this: a ratification IS the
  // authority, not a report about one.
  assert.equal(built.envelope.trustLevel, 'canonical');
});
