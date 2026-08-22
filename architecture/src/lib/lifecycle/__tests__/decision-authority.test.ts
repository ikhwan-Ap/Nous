import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORITY_ACTS,
  DECISION_TIERS,
  MAX_TRANSITION_DEPENDENTS,
  evaluateAuthority,
  planAuthorityTransition,
  planPremiseChangeInvalidation,
  type AuthorityActor,
  type PremiseLink,
} from '../decision-authority.js';
import { parseRatifiedDecisionPayload, type DecisionDependencyEdge } from '../invalidation.js';

test('the default transition cap tracks the ingest dependency cap it mirrors', () => {
  // invalidation.ts keeps MAX_DEPENDENTS private, so assert the shared value
  // through its public parser rather than letting the two literals drift.
  const dependents = (count: number) =>
    Array.from({ length: count }, (_u, index) => ({ kind: 'plan', id: `plan-${index}` }));
  const payload = (count: number) => ({ decisionId: 'dec-1', dependents: dependents(count) });
  assert.equal(parseRatifiedDecisionPayload(payload(MAX_TRANSITION_DEPENDENTS)).ok, true);
  assert.deepEqual(parseRatifiedDecisionPayload(payload(MAX_TRANSITION_DEPENDENTS + 1)), {
    ok: false,
    error: 'too_many_dependents',
  });
});

/** The trusted host/implementer: the Tier A mechanical lane. */
function host(overrides: Partial<AuthorityActor> = {}): AuthorityActor {
  return { actorId: 'host-1', clearance: 'host', automatic: false, llmBacked: false, ...overrides };
}

function user(overrides: Partial<AuthorityActor> = {}): AuthorityActor {
  return { actorId: 'user-1', clearance: 'user', automatic: false, llmBacked: false, ...overrides };
}

function delegate(tiers: readonly ('A' | 'B' | 'C')[], overrides: Partial<AuthorityActor> = {}): AuthorityActor {
  return {
    actorId: 'reviewer-1',
    clearance: 'delegate',
    automatic: false,
    llmBacked: false,
    delegatedTiers: tiers,
    ...overrides,
  };
}

// --- Tier grades the decision, not the actor --------------------------------

test('a Tier A mechanical choice may be ratified by the host but is not durable authority', () => {
  // Spec: Tier A "normally remains implementation/Git history rather than
  // durable decision authority". Permitted, but it must not mint authority.
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'A', actor: host(), producerId: 'w-1' }), {
    ok: true,
    durableAuthority: false,
  });
  // Even an automatic host may make a mechanical choice inside frozen bounds.
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'A', actor: host({ automatic: true }), producerId: 'w-1' }),
    { ok: true, durableAuthority: false },
  );
});

test('the Tier A lane cannot ratify a higher-graded decision', () => {
  // The inversion this test exists to prevent: holding the mechanical lane must
  // not confer authority over decisions graded above it.
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'C', actor: host(), producerId: 'w-1' }), {
    ok: false,
    error: 'insufficient_clearance:C:host',
  });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: host(), producerId: 'w-1' }), {
    ok: false,
    error: 'insufficient_clearance:B:host',
  });
});

test('a Tier B decision is ratified by the user or an explicitly scoped delegate', () => {
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: user(), producerId: 'w-1' }), {
    ok: true,
    durableAuthority: true,
  });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: delegate(['B']), producerId: 'w-1' }), {
    ok: true,
    durableAuthority: true,
  });
});

test('a Tier C decision rejects auto mode, ordinary reviewers, and inferred delegation', () => {
  const base = { act: 'ratify', tier: 'C', producerId: 'w-1' } as const;
  // Auto mode / subagent: no human in the loop cannot supply explicit approval.
  assert.deepEqual(evaluateAuthority({ ...base, actor: user({ automatic: true }) }), {
    ok: false,
    error: 'automatic_actor_forbidden:C',
  });
  assert.deepEqual(evaluateAuthority({ ...base, actor: delegate(['C'], { automatic: true }) }), {
    ok: false,
    error: 'automatic_actor_forbidden:C',
  });
  // Ordinary reviewer: delegated, but not for this class.
  assert.deepEqual(evaluateAuthority({ ...base, actor: delegate(['A', 'B']) }), {
    ok: false,
    error: 'delegation_not_scoped:C',
  });
  // Inferred delegation: a delegate carrying no explicit tier list holds nothing.
  assert.deepEqual(evaluateAuthority({ ...base, actor: delegate([]) }), {
    ok: false,
    error: 'delegation_not_scoped:C',
  });
  assert.deepEqual(
    evaluateAuthority({ ...base, actor: { ...delegate([]), delegatedTiers: undefined } }),
    { ok: false, error: 'delegation_not_scoped:C' },
  );
  // Explicit authorized approval is the only way through.
  assert.deepEqual(evaluateAuthority({ ...base, actor: user() }), { ok: true, durableAuthority: true });
  assert.deepEqual(evaluateAuthority({ ...base, actor: delegate(['C']) }), { ok: true, durableAuthority: true });
});

test('an explicitly authorized delegate can perform only the action its delegation covers', () => {
  const scopedToB = delegate(['B']);
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: scopedToB, producerId: 'w-1' }), {
    ok: true,
    durableAuthority: true,
  });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'C', actor: scopedToB, producerId: 'w-1' }), {
    ok: false,
    error: 'delegation_not_scoped:C',
  });
  // Proposing remains open to it at every tier: proposal is not ratification.
  for (const tier of DECISION_TIERS) {
    assert.deepEqual(evaluateAuthority({ act: 'promote', tier, actor: scopedToB, producerId: 'w-1' }), {
      ok: true,
      durableAuthority: false,
    });
  }
});

test('an LLM-backed actor is denied every act at every tier', () => {
  for (const tier of DECISION_TIERS) {
    for (const act of AUTHORITY_ACTS) {
      assert.deepEqual(evaluateAuthority({ act, tier, actor: user({ llmBacked: true }), producerId: 'w-1' }), {
        ok: false,
        error: 'llm_authority_forbidden',
      });
    }
  }
});

test('a producer cannot self-PASS its own output at any tier or clearance', () => {
  for (const tier of DECISION_TIERS) {
    for (const act of AUTHORITY_ACTS) {
      assert.deepEqual(
        evaluateAuthority({ act, tier, actor: user({ actorId: 'worker-1' }), producerId: 'worker-1' }),
        { ok: false, error: 'producer_self_authority' },
      );
    }
  }
});

test('self-PASS cannot be bypassed by changing identifier case', () => {
  // No repository-wide canonical-case contract exists for ids, so the identity
  // comparison normalizes rather than trusting the caller's spelling.
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ actorId: 'Worker-1' }), producerId: 'worker-1' }),
    { ok: false, error: 'producer_self_authority' },
  );
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ actorId: 'worker-1' }), producerId: 'WORKER-1' }),
    { ok: false, error: 'producer_self_authority' },
  );
  // A genuinely different actor is still permitted.
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ actorId: 'worker-2' }), producerId: 'worker-1' }),
    { ok: true, durableAuthority: true },
  );
});

test('denial precedence is deterministic: LLM, then self-PASS, then clearance', () => {
  const conflicted = { actorId: 'w-1', clearance: 'host', automatic: true, llmBacked: true } as const;
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'C', actor: conflicted, producerId: 'w-1' }), {
    ok: false,
    error: 'llm_authority_forbidden',
  });
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'C', actor: { ...conflicted, llmBacked: false }, producerId: 'w-1' }),
    { ok: false, error: 'producer_self_authority' },
  );
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'C', actor: { ...conflicted, llmBacked: false }, producerId: 'w-9' }),
    { ok: false, error: 'automatic_actor_forbidden:C' },
  );
});

test('malformed authority input fails closed', () => {
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ actorId: 'bad id' }), producerId: 'w' }), {
    ok: false,
    error: 'invalid_actor_id',
  });
  assert.deepEqual(evaluateAuthority({ act: 'ratify', tier: 'B', actor: user(), producerId: '' }), {
    ok: false,
    error: 'invalid_producer_id',
  });
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'D' as never, actor: user(), producerId: 'w' }),
    { ok: false, error: 'unknown_tier' },
  );
  assert.deepEqual(evaluateAuthority({ act: 'archive' as never, tier: 'B', actor: user(), producerId: 'w' }), {
    ok: false,
    error: 'unknown_act',
  });
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ clearance: 'admin' as never }), producerId: 'w' }),
    { ok: false, error: 'unknown_clearance' },
  );
  // A caller-supplied role cannot be a bare truthy claim.
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: delegate(['X' as never]), producerId: 'w' }),
    { ok: false, error: 'invalid_delegated_tiers' },
  );
  assert.deepEqual(
    evaluateAuthority({ act: 'ratify', tier: 'B', actor: user({ automatic: 'yes' as never }), producerId: 'w' }),
    { ok: false, error: 'invalid_actor_automatic_flag' },
  );
});

// --- Revocation vs supersession --------------------------------------------

const edges: DecisionDependencyEdge[] = [
  { dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'dec-1' },
  { dependentKind: 'decision', dependentId: 'dec-2', decisionId: 'dec-1' },
  { dependentKind: 'evidence', dependentId: 'ev-9', decisionId: 'dec-2' },
  // plan-1 hangs off two authorities: two distinct edge-PK rows, not one.
  { dependentKind: 'plan', dependentId: 'plan-1', decisionId: 'dec-2' },
];

function transitionBase() {
  return { decisionId: 'dec-1', tier: 'B' as const, edges, actor: user(), producerId: 'worker-1' };
}

test('supersession names the replacement dependents revalidate against', () => {
  const result = planAuthorityTransition({ ...transitionBase(), transition: 'supersede', replacementId: 'dec-3' });
  assert.ok(result.ok);
  assert.equal(result.effect.nextState, 'superseded');
  assert.equal(result.effect.supersededByDecisionId, 'dec-3');
  // Pin the count: an empty array would satisfy the loop below vacuously.
  assert.equal(result.effect.intents.length, 4);
  for (const intent of result.effect.intents) {
    assert.equal(intent.reason, 'superseded');
    assert.equal(intent.state, 'stale_requires_revalidation');
    // Root cause is preserved on every intent, however deep the edge.
    assert.deepEqual(intent.cause, { kind: 'decision', id: 'dec-1' });
  }
});

test('revocation withdraws the basis with no successor', () => {
  const result = planAuthorityTransition({ ...transitionBase(), transition: 'revoke' });
  assert.ok(result.ok);
  assert.equal(result.effect.nextState, 'revoked');
  // The distinguishing effect: dependents lost their basis rather than being
  // re-pointed at a replacement.
  assert.equal(result.effect.supersededByDecisionId, null);
  assert.equal(result.effect.intents.length, 4);
  for (const intent of result.effect.intents) assert.equal(intent.reason, 'revoked');
});

test('a transition of a Tier C decision rejects an automatic actor', () => {
  const result = planAuthorityTransition({
    ...transitionBase(),
    tier: 'C',
    transition: 'revoke',
    actor: user({ automatic: true }),
  });
  assert.deepEqual(result, { ok: false, error: 'automatic_actor_forbidden:C' });
  // ... and the host lane cannot revoke high-impact authority either.
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), tier: 'C', transition: 'revoke', actor: host() }),
    { ok: false, error: 'insufficient_clearance:C:host' },
  );
  // An explicitly authorized actor may.
  const authorized = planAuthorityTransition({
    ...transitionBase(),
    tier: 'C',
    transition: 'revoke',
    actor: delegate(['C']),
  });
  assert.ok(authorized.ok);
});

test('a transition is a ratify act, so LLM and producer self-PASS are refused', () => {
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), transition: 'revoke', actor: user({ llmBacked: true }) }),
    { ok: false, error: 'llm_authority_forbidden' },
  );
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), transition: 'revoke', actor: user({ actorId: 'worker-1' }) }),
    { ok: false, error: 'producer_self_authority' },
  );
});

test('supersession requires a replacement and revocation forbids one', () => {
  assert.deepEqual(planAuthorityTransition({ ...transitionBase(), transition: 'supersede' }), {
    ok: false,
    error: 'replacement_required',
  });
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), transition: 'revoke', replacementId: 'dec-3' }),
    { ok: false, error: 'replacement_forbidden' },
  );
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), transition: 'supersede', replacementId: 'dec-1' }),
    { ok: false, error: 'self_supersession' },
  );
  assert.deepEqual(planAuthorityTransition({ ...transitionBase(), transition: 'archive' as never }), {
    ok: false,
    error: 'unknown_transition',
  });
});

// --- Intents are edge-PK addressable ---------------------------------------

test('every intent carries the authority edge it invalidates, not just the root cause', () => {
  const result = planAuthorityTransition({ ...transitionBase(), transition: 'revoke' });
  assert.ok(result.ok);
  // The worker's edge PK is (project, dependentKind, dependentId, decisionId),
  // so an intent without decisionId cannot address a row.
  assert.deepEqual(
    result.effect.intents.map((intent) => `${intent.dependentKind}:${intent.dependentId}@${intent.decisionId}`),
    ['decision:dec-2@dec-1', 'plan:plan-1@dec-1', 'evidence:ev-9@dec-2', 'plan:plan-1@dec-2'],
  );
  // Transitive: ev-9's edge authority is dec-2, while the root cause stays dec-1.
  const transitive = result.effect.intents.find((intent) => intent.dependentId === 'ev-9');
  assert.equal(transitive?.decisionId, 'dec-2');
  assert.deepEqual(transitive?.cause, { kind: 'decision', id: 'dec-1' });
});

test('one dependent under two authorities stays two distinct intents', () => {
  const result = planAuthorityTransition({ ...transitionBase(), transition: 'revoke' });
  assert.ok(result.ok);
  const planIntents = result.effect.intents.filter((intent) => intent.dependentId === 'plan-1');
  assert.equal(planIntents.length, 2);
  assert.deepEqual(planIntents.map((intent) => intent.decisionId).sort(), ['dec-1', 'dec-2']);
});

test('a replacement reachable as a dependent is rejected rather than installed and staled', () => {
  // dec-3 would be simultaneously the new authority and marked stale under it.
  const reachable: DecisionDependencyEdge[] = [
    ...edges,
    { dependentKind: 'decision', dependentId: 'dec-3', decisionId: 'dec-1' },
  ];
  assert.deepEqual(
    planAuthorityTransition({
      ...transitionBase(),
      edges: reachable,
      transition: 'supersede',
      replacementId: 'dec-3',
    }),
    { ok: false, error: 'replacement_reachable_as_dependent:dec-3' },
  );
  // Transitively reachable is equally rejected.
  const deep: DecisionDependencyEdge[] = [
    ...edges,
    { dependentKind: 'decision', dependentId: 'dec-3', decisionId: 'dec-2' },
  ];
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), edges: deep, transition: 'supersede', replacementId: 'dec-3' }),
    { ok: false, error: 'replacement_reachable_as_dependent:dec-3' },
  );
});

test('reachability and self-supersession compare identity case-folded', () => {
  // Case alone must not smuggle a replacement into its own blast radius.
  const folded: DecisionDependencyEdge[] = [
    ...edges,
    { dependentKind: 'decision', dependentId: 'DEC-3', decisionId: 'dec-1' },
  ];
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), edges: folded, transition: 'supersede', replacementId: 'dec-3' }),
    { ok: false, error: 'replacement_reachable_as_dependent:dec-3' },
  );
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), transition: 'supersede', replacementId: 'DEC-1' }),
    { ok: false, error: 'self_supersession' },
  );
});

test('a non-decision dependent sharing the replacement id does not block supersession', () => {
  // Reachability is keyed on (kind, id): a plan named dec-3 is not the decision
  // dec-3, so it must be staled rather than mistaken for the incoming authority.
  const namesake: DecisionDependencyEdge[] = [
    ...edges,
    { dependentKind: 'plan', dependentId: 'dec-3', decisionId: 'dec-1' },
  ];
  const result = planAuthorityTransition({
    ...transitionBase(),
    edges: namesake,
    transition: 'supersede',
    replacementId: 'dec-3',
  });
  assert.ok(result.ok);
  assert.equal(result.effect.intents.length, 5);
  assert.ok(
    result.effect.intents.some((intent) => intent.dependentKind === 'plan' && intent.dependentId === 'dec-3'),
  );
});

// --- Bounds -----------------------------------------------------------------

test('transition traversal is bounded by default at the dependency contract cap', () => {
  const many: DecisionDependencyEdge[] = Array.from({ length: MAX_TRANSITION_DEPENDENTS + 1 }, (_u, index) => ({
    dependentKind: 'plan' as const,
    dependentId: `plan-${index}`,
    decisionId: 'dec-1',
  }));
  // Rejected, not truncated: a partial blast radius leaves stale authority readable.
  assert.deepEqual(planAuthorityTransition({ ...transitionBase(), edges: many, transition: 'revoke' }), {
    ok: false,
    error: `dependency_nodes_exceeded:${MAX_TRANSITION_DEPENDENTS}`,
  });
  const atCap = many.slice(0, MAX_TRANSITION_DEPENDENTS);
  const ok = planAuthorityTransition({ ...transitionBase(), edges: atCap, transition: 'revoke' });
  assert.ok(ok.ok);
  assert.equal(ok.effect.intents.length, MAX_TRANSITION_DEPENDENTS);
});

test('caller bounds may tighten the cap but never raise it', () => {
  const tightened = planAuthorityTransition({
    ...transitionBase(),
    transition: 'revoke',
    bounds: { maxNodes: 1 },
  });
  assert.deepEqual(tightened, { ok: false, error: 'dependency_nodes_exceeded:1' });
  assert.deepEqual(
    planAuthorityTransition({
      ...transitionBase(),
      transition: 'revoke',
      bounds: { maxNodes: MAX_TRANSITION_DEPENDENTS + 1 },
    }),
    { ok: false, error: `traversal_bounds_exceed_cap:${MAX_TRANSITION_DEPENDENTS}` },
  );
});

test('a transition propagates traversal failures instead of under-invalidating', () => {
  const cyclic: DecisionDependencyEdge[] = [
    { dependentKind: 'decision', dependentId: 'dec-2', decisionId: 'dec-1' },
    { dependentKind: 'decision', dependentId: 'dec-1', decisionId: 'dec-2' },
  ];
  const result = planAuthorityTransition({ ...transitionBase(), edges: cyclic, transition: 'revoke' });
  assert.equal(result.ok, false);
  assert.match(result.ok === false ? result.error : '', /^dependency_cycle:/);
});

test('a transition validates edges rather than emitting unpersistable intents', () => {
  assert.deepEqual(
    planAuthorityTransition({ ...transitionBase(), edges: undefined as never, transition: 'revoke' }),
    { ok: false, error: 'invalid_edges' },
  );
  assert.deepEqual(
    planAuthorityTransition({
      ...transitionBase(),
      edges: [{ dependentKind: 'task' as never, dependentId: 'x', decisionId: 'dec-1' }],
      transition: 'revoke',
    }),
    { ok: false, error: 'invalid_dependent_kind' },
  );
  // A NUL collides with the traversal's dedup key and silently drops a dependent.
  assert.deepEqual(
    planAuthorityTransition({
      ...transitionBase(),
      edges: [{ dependentKind: 'plan', dependentId: 'x\0y', decisionId: 'dec-1' }],
      transition: 'revoke',
    }),
    { ok: false, error: 'invalid_dependent_id' },
  );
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
  assert.deepEqual(
    result.intents.map((intent) => `${intent.dependentKind}:${intent.dependentId}`),
    ['decision:dec-1', 'decision:dec-4', 'plan:plan-7'],
  );
  for (const intent of result.intents) {
    assert.equal(intent.reason, 'premise_changed');
    assert.equal(intent.state, 'stale_requires_revalidation');
    assert.deepEqual(intent.cause, { kind: 'evidence', id: 'ev-1' });
    // An evidence premise is not an authority edge, so no edge PK is implied.
    assert.equal(intent.decisionId, null);
  }
});

test('a changed premise that is itself a decision addresses that authority edge', () => {
  const result = planPremiseChangeInvalidation({ links, changed: { kind: 'decision', id: 'dec-1' } });
  assert.ok(result.ok);
  assert.deepEqual(
    result.intents.map((intent) => `${intent.dependentKind}:${intent.dependentId}@${intent.decisionId}`),
    ['plan:plan-8@dec-1'],
  );
});

test('an unreferenced premise change invalidates nothing', () => {
  const result = planPremiseChangeInvalidation({ links, changed: { kind: 'evidence', id: 'ev-404' } });
  assert.ok(result.ok);
  assert.deepEqual(result.intents, []);
});

test('a premise kind is part of the reference identity', () => {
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
      links: Array.from({ length: MAX_TRANSITION_DEPENDENTS + 1 }, (_u, index) => ({
        dependentKind: 'decision' as const,
        dependentId: `dec-${index}`,
        premise: { kind: 'evidence' as const, id: 'ev-1' },
      })),
      changed: { kind: 'evidence', id: 'ev-1' },
    }),
    { ok: false, error: `too_many_premise_links:${MAX_TRANSITION_DEPENDENTS}` },
  );
});
