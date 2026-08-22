import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORITY_ACTS,
  AUTHORITY_TIERS,
  evaluateAuthority,
  planAuthorityTransition,
  planPremiseChangeInvalidation,
  type AuthorityActor,
  type PremiseLink,
} from '../decision-authority.js';
import type { DecisionDependencyEdge } from '../invalidation.js';

function actor(overrides: Partial<AuthorityActor> = {}): AuthorityActor {
  return { actorId: 'pm-1', tier: 'A', llmBacked: false, ...overrides };
}

// --- Tier eligibility -------------------------------------------------------

test('tier A holds both promote and ratify authority', () => {
  for (const act of AUTHORITY_ACTS) {
    assert.deepEqual(evaluateAuthority({ act, actor: actor({ tier: 'A' }), producerId: 'worker-1' }), { ok: true });
  }
});

test('tier B may promote but never ratify', () => {
  assert.deepEqual(evaluateAuthority({ act: 'promote', actor: actor({ tier: 'B' }), producerId: 'worker-1' }), { ok: true });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', actor: actor({ tier: 'B' }), producerId: 'worker-1' }), {
    ok: false,
    error: 'tier_not_eligible:B:ratify',
  });
});

test('tier C holds no authority for any act', () => {
  for (const act of AUTHORITY_ACTS) {
    assert.deepEqual(evaluateAuthority({ act, actor: actor({ tier: 'C' }), producerId: 'worker-1' }), {
      ok: false,
      error: `tier_not_eligible:C:${act}`,
    });
  }
});

test('an LLM-backed actor is denied authority at every tier', () => {
  for (const tier of AUTHORITY_TIERS) {
    for (const act of AUTHORITY_ACTS) {
      assert.deepEqual(evaluateAuthority({ act, actor: actor({ tier, llmBacked: true }), producerId: 'worker-1' }), {
        ok: false,
        error: 'llm_authority_forbidden',
      });
    }
  }
});

test('a producer cannot self-PASS its own output even at tier A', () => {
  for (const act of AUTHORITY_ACTS) {
    assert.deepEqual(evaluateAuthority({ act, actor: actor({ actorId: 'worker-1', tier: 'A' }), producerId: 'worker-1' }), {
      ok: false,
      error: 'producer_self_authority',
    });
  }
});

test('the LLM boundary is checked before the self-PASS and tier boundaries', () => {
  // A single deterministic first-failure code keeps denial reasons stable.
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', actor: actor({ actorId: 'w1', tier: 'C', llmBacked: true }), producerId: 'w1' }),
    { ok: false, error: 'llm_authority_forbidden' },
  );
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', actor: actor({ actorId: 'w1', tier: 'C' }), producerId: 'w1' }),
    { ok: false, error: 'producer_self_authority' },
  );
});

test('malformed actor input fails closed', () => {
  assert.deepEqual(evaluateAuthority({ act: 'ratify', actor: actor({ actorId: 'bad id' }), producerId: 'w1' }), {
    ok: false,
    error: 'invalid_actor_id',
  });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', actor: actor(), producerId: '' }), {
    ok: false,
    error: 'invalid_producer_id',
  });
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', actor: actor({ tier: 'D' as never }), producerId: 'w1' }),
    { ok: false, error: 'unknown_tier' },
  );
  assert.deepEqual(evaluateAuthority({ act: 'archive' as never, actor: actor(), producerId: 'w1' }), {
    ok: false,
    error: 'unknown_act',
  });
});

// --- Revocation vs supersession --------------------------------------------

const edges: DecisionDependencyEdge[] = [
  { dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'dec-1' },
  { dependentKind: 'decision', dependentId: 'dec-2', decisionId: 'dec-1' },
  { dependentKind: 'evidence', dependentId: 'ev-9', decisionId: 'dec-2' },
];

test('supersession points dependents at the replacement authority', () => {
  const result = planAuthorityTransition({
    transition: 'supersede',
    decisionId: 'dec-1',
    replacementId: 'dec-3',
    edges,
    actor: actor(),
    producerId: 'worker-1',
  });
  assert.ok(result.ok);
  assert.equal(result.effect.nextState, 'superseded');
  // Dependents revalidate against the named replacement.
  assert.equal(result.effect.supersededByDecisionId, 'dec-3');
  // Transitive blast radius is delegated to the existing dependency traversal.
  assert.deepEqual(
    result.effect.intents.map((intent) => `${intent.dependentKind}:${intent.dependentId}`),
    ['decision:dec-2', 'plan:plan-1', 'evidence:ev-9'],
  );
  for (const intent of result.effect.intents) {
    assert.equal(intent.reason, 'superseded');
    assert.equal(intent.state, 'stale_requires_revalidation');
    assert.deepEqual(intent.cause, { kind: 'decision', id: 'dec-1' });
  }
});

test('revocation withdraws authority with no successor to revalidate against', () => {
  const result = planAuthorityTransition({
    transition: 'revoke',
    decisionId: 'dec-1',
    edges,
    actor: actor(),
    producerId: 'worker-1',
  });
  assert.ok(result.ok);
  assert.equal(result.effect.nextState, 'revoked');
  // The distinguishing effect: no successor, so dependents have lost their basis
  // entirely rather than being re-pointed at a replacement.
  assert.equal(result.effect.supersededByDecisionId, null);
  assert.equal(result.effect.intents.length, 3);
  for (const intent of result.effect.intents) assert.equal(intent.reason, 'revoked');
});

test('supersession requires a replacement and revocation forbids one', () => {
  const base = { edges, actor: actor(), producerId: 'worker-1' } as const;
  assert.deepEqual(planAuthorityTransition({ transition: 'supersede', decisionId: 'dec-1', ...base }), {
    ok: false,
    error: 'replacement_required',
  });
  assert.deepEqual(
    planAuthorityTransition({ transition: 'revoke', decisionId: 'dec-1', replacementId: 'dec-3', ...base }),
    { ok: false, error: 'replacement_forbidden' },
  );
  assert.deepEqual(
    planAuthorityTransition({ transition: 'supersede', decisionId: 'dec-1', replacementId: 'dec-1', ...base }),
    { ok: false, error: 'self_supersession' },
  );
  assert.deepEqual(
    planAuthorityTransition({ transition: 'archive' as never, decisionId: 'dec-1', ...base }),
    { ok: false, error: 'unknown_transition' },
  );
});

test('a transition is a ratify act, so tier C and LLM actors cannot perform one', () => {
  const base = { transition: 'revoke', decisionId: 'dec-1', edges, producerId: 'worker-1' } as const;
  assert.deepEqual(planAuthorityTransition({ ...base, actor: actor({ tier: 'C' }) }), {
    ok: false,
    error: 'tier_not_eligible:C:ratify',
  });
  assert.deepEqual(planAuthorityTransition({ ...base, actor: actor({ tier: 'B' }) }), {
    ok: false,
    error: 'tier_not_eligible:B:ratify',
  });
  assert.deepEqual(planAuthorityTransition({ ...base, actor: actor({ llmBacked: true }) }), {
    ok: false,
    error: 'llm_authority_forbidden',
  });
  assert.deepEqual(planAuthorityTransition({ ...base, actor: actor({ actorId: 'worker-1' }) }), {
    ok: false,
    error: 'producer_self_authority',
  });
});

test('a transition validates edges rather than emitting unpersistable intents', () => {
  const base = { transition: 'revoke', decisionId: 'dec-1', actor: actor(), producerId: 'worker-1' } as const;
  // A malformed row must not reach the traversal: it would either throw instead of
  // returning a Result, or produce an intent the worker's CHECK constraint rejects.
  assert.deepEqual(planAuthorityTransition({ ...base, edges: undefined as never }), {
    ok: false,
    error: 'invalid_edges',
  });
  assert.deepEqual(
    planAuthorityTransition({
      ...base,
      edges: [{ dependentKind: 'task' as never, dependentId: 'x', decisionId: 'dec-1' }],
    }),
    { ok: false, error: 'invalid_dependent_kind' },
  );
  // A NUL in an id collides with the traversal's dedup key and silently drops a dependent.
  assert.deepEqual(
    planAuthorityTransition({
      ...base,
      edges: [{ dependentKind: 'plan', dependentId: 'x\0y', decisionId: 'dec-1' }],
    }),
    { ok: false, error: 'invalid_dependent_id' },
  );
});

test('a transition honours explicit traversal bounds', () => {
  const result = planAuthorityTransition({
    transition: 'revoke',
    decisionId: 'dec-1',
    edges,
    actor: actor(),
    producerId: 'worker-1',
    bounds: { maxNodes: 1 },
  });
  assert.equal(result.ok, false);
  assert.match(result.ok === false ? result.error : '', /^dependency_nodes_exceeded:1$/);
});

test('a transition propagates dependency traversal failures instead of under-invalidating', () => {
  const cyclic: DecisionDependencyEdge[] = [
    { dependentKind: 'decision', dependentId: 'dec-2', decisionId: 'dec-1' },
    { dependentKind: 'decision', dependentId: 'dec-1', decisionId: 'dec-2' },
  ];
  const result = planAuthorityTransition({
    transition: 'revoke',
    decisionId: 'dec-1',
    edges: cyclic,
    actor: actor(),
    producerId: 'worker-1',
  });
  assert.equal(result.ok, false);
  assert.match(result.ok === false ? result.error : '', /^dependency_cycle:/);
});

// --- Premise change ---------------------------------------------------------

const links: PremiseLink[] = [
  { dependentKind: 'decision', dependentId: 'dec-1', premise: { kind: 'evidence', id: 'ev-1' } },
  { dependentKind: 'decision', dependentId: 'dec-4', premise: { kind: 'evidence', id: 'ev-1' } },
  { dependentKind: 'plan', dependentId: 'plan-7', premise: { kind: 'evidence', id: 'ev-1' } },
  { dependentKind: 'decision', dependentId: 'dec-9', premise: { kind: 'evidence', id: 'ev-2' } },
  // Second hop: plan-8 rests on dec-1, which itself rests on ev-1. A transitive
  // implementation would pull plan-8 in when ev-1 changes; an explicit one must not.
  { dependentKind: 'plan', dependentId: 'plan-8', premise: { kind: 'decision', id: 'dec-1' } },
];

test('a premise change invalidates only the explicitly dependent edges', () => {
  const result = planPremiseChangeInvalidation({ links, changed: { kind: 'evidence', id: 'ev-1' } });
  assert.ok(result.ok);
  // plan-8 rests on dec-1, which rests on ev-1, but plan-8 declares no premise on
  // ev-1 itself, so it must not be dragged in: premise change is explicit, not transitive.
  assert.deepEqual(
    result.intents.map((intent) => `${intent.dependentKind}:${intent.dependentId}`),
    ['decision:dec-1', 'decision:dec-4', 'plan:plan-7'],
  );
  for (const intent of result.intents) {
    assert.equal(intent.reason, 'premise_changed');
    assert.equal(intent.state, 'stale_requires_revalidation');
    assert.deepEqual(intent.cause, { kind: 'evidence', id: 'ev-1' });
  }
});

test('an unreferenced premise change invalidates nothing', () => {
  const result = planPremiseChangeInvalidation({ links, changed: { kind: 'evidence', id: 'ev-404' } });
  assert.ok(result.ok);
  assert.deepEqual(result.intents, []);
});

test('a premise kind is part of the reference identity', () => {
  // Same id, different kind: not the same premise.
  const result = planPremiseChangeInvalidation({ links, changed: { kind: 'capsule', id: 'ev-1' } });
  assert.ok(result.ok);
  assert.deepEqual(result.intents, []);
});

test('premise intents are deduplicated and deterministically ordered', () => {
  const shuffled: PremiseLink[] = [
    { dependentKind: 'plan', dependentId: 'plan-7', premise: { kind: 'evidence', id: 'ev-1' } },
    { dependentKind: 'decision', dependentId: 'dec-4', premise: { kind: 'evidence', id: 'ev-1' } },
    { dependentKind: 'decision', dependentId: 'dec-1', premise: { kind: 'evidence', id: 'ev-1' } },
    { dependentKind: 'decision', dependentId: 'dec-1', premise: { kind: 'evidence', id: 'ev-1' } },
  ];
  const result = planPremiseChangeInvalidation({ links: shuffled, changed: { kind: 'evidence', id: 'ev-1' } });
  const baseline = planPremiseChangeInvalidation({ links, changed: { kind: 'evidence', id: 'ev-1' } });
  assert.ok(result.ok);
  assert.ok(baseline.ok);
  assert.deepEqual(result.intents, baseline.intents);
});

test('malformed or oversized premise input fails closed', () => {
  assert.deepEqual(planPremiseChangeInvalidation({ links, changed: { kind: 'evidence', id: 'bad id' } }), {
    ok: false,
    error: 'invalid_premise_id',
  });
  assert.deepEqual(
    planPremiseChangeInvalidation({ links, changed: { kind: 'task' as never, id: 'ev-1' } }),
    { ok: false, error: 'invalid_premise_kind' },
  );
  assert.deepEqual(
    planPremiseChangeInvalidation({
      links: [{ dependentKind: 'decision', dependentId: '', premise: { kind: 'evidence', id: 'ev-1' } }],
      changed: { kind: 'evidence', id: 'ev-1' },
    }),
    { ok: false, error: 'invalid_dependent_id' },
  );
  assert.deepEqual(
    planPremiseChangeInvalidation({
      links: Array.from({ length: 501 }, (_unused, index) => ({
        dependentKind: 'decision' as const,
        dependentId: `dec-${index}`,
        premise: { kind: 'evidence' as const, id: 'ev-1' },
      })),
      changed: { kind: 'evidence', id: 'ev-1' },
    }),
    { ok: false, error: 'too_many_premise_links' },
  );
});
