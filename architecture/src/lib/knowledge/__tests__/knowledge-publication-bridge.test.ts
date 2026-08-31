/**
 * K3 candidate → publication bridge.
 *
 * K3-A admits a version. K3-B publishes it. Between them sat nothing: no
 * production caller ever read `knowledge_candidate_receipts` and handed it to
 * `publishKnowledgeVersion`, so admitted versions never became project
 * authority, K4 refused every unpublished record, and K5 composed an empty
 * orientation. This module is that missing caller.
 *
 * What it must NOT do is collapse the review gate. The candidate table is
 * locked `authority_granted CHECK (= false)` and immutable against update, and
 * `knowledge_publications` refuses `reviewer_id = producer_id`. Those two
 * constraints exist so a producer cannot ratify itself, and the bridge honours
 * them by publishing FORWARD as a separate reviewed act rather than promoting
 * the candidate row in place.
 *
 * The disposition rules encode a judgement about WHICH candidates a machine may
 * reasonably let through:
 *
 *   - deterministic identity outcomes (duplicate, alias, related) assert no new
 *     meaning, so they publish under `host`;
 *   - `new_concept` with no raised review is a plain new statement, same;
 *   - `approval_requested` / `review_required` publish under `delegate` at
 *     Tier B: recorded, attributable, and revocable, because a normative
 *     statement like "Claude Code owns the execution loop" needs to be
 *     ATTRIBUTED, not gate-kept;
 *   - `conflict_or_ambiguous` and `discussion_required` publish NOTHING. Two
 *     sources disagree or a human explicitly asked to talk; a machine guessing
 *     there is exactly the failure the review flag exists to prevent.
 */
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { evaluateAuthority } from '../../lifecycle/decision-authority.js';
import {
  dispositionForCandidate,
  reviewerActorFor,
  REVIEWER_DELEGATE_ID,
  REVIEWER_HOST_ID,
} from '../publication-bridge.js';

function candidate(over = {}) {
  return {
    classification: 'new_concept',
    requiresReview: false,
    reviewKind: null,
    reviewReason: null,
    knowledgeKind: 'glossary_term',
    producerId: 'k2-worker-lease-1',
    ...over,
  };
}

test('deterministic identity outcomes on a mechanical kind publish under host', () => {
  // Tier A is what admits the host lane at all; the default candidate kind
  // (glossary_term) grades there.
  for (const classification of ['exact_duplicate', 'alias_candidate', 'related_distinct']) {
    const decision = dispositionForCandidate(candidate({ classification }));
    assert.equal(decision.disposition, 'publish', classification);
    assert.equal(decision.reviewerClearance, 'host', classification);
    assert.equal(decision.reviewerId, REVIEWER_HOST_ID);
  }
});

test('a deterministic outcome on a meaning-bearing kind escalates to delegate', () => {
  // An alias of an architecture driver is still an architecture driver: it
  // grades Tier B, and Tier B does not admit the host lane.
  const decision = dispositionForCandidate(candidate({
    classification: 'alias_candidate',
    knowledgeKind: 'constraint',
  }));
  assert.equal(decision.disposition, 'publish');
  assert.equal(decision.reviewerClearance, 'delegate');
  assert.equal(decision.reviewerId, REVIEWER_DELEGATE_ID);
});

test('a plain new concept with no raised review publishes under host', () => {
  const decision = dispositionForCandidate(candidate());
  assert.equal(decision.disposition, 'publish');
  assert.equal(decision.reviewerClearance, 'host');
});

test('an approval request publishes under delegate at Tier B, not Tier A', () => {
  const decision = dispositionForCandidate(candidate({
    requiresReview: true,
    reviewKind: 'approval_requested',
    reviewReason: 'normative_choice',
    knowledgeKind: 'architecture_driver',
  }));

  assert.equal(decision.disposition, 'publish');
  assert.equal(decision.reviewerClearance, 'delegate');
  assert.equal(decision.reviewerId, REVIEWER_DELEGATE_ID);
  // Tier B is what makes the publication durable authority rather than a
  // mechanical note, so a reviewer can find it later and revoke it.
  assert.equal(decision.tier, 'B');
});

test('a review request publishes under delegate too', () => {
  const decision = dispositionForCandidate(candidate({
    requiresReview: true,
    reviewKind: 'review_required',
    reviewReason: 'high_impact',
  }));
  assert.equal(decision.disposition, 'publish');
  assert.equal(decision.reviewerClearance, 'delegate');
});

test('a conflict publishes nothing and says why', () => {
  const decision = dispositionForCandidate(candidate({
    classification: 'conflict_or_ambiguous',
    requiresReview: true,
    reviewReason: 'conflicting_evidence',
  }));

  assert.equal(decision.disposition, 'awaiting_review');
  assert.equal(decision.reason, 'conflict_or_ambiguous');
});

test('an explicit discussion request publishes nothing', () => {
  const decision = dispositionForCandidate(candidate({
    requiresReview: true,
    reviewKind: 'discussion_required',
    reviewReason: 'ambiguous_meaning',
  }));

  assert.equal(decision.disposition, 'awaiting_review');
  assert.equal(decision.reason, 'discussion_required');
});

test('a conflict stays held even when its review kind looks approvable', () => {
  // Classification outranks review kind: the disagreement is a property of the
  // evidence, not of what the producer asked for.
  const decision = dispositionForCandidate(candidate({
    classification: 'conflict_or_ambiguous',
    requiresReview: true,
    reviewKind: 'approval_requested',
  }));

  assert.equal(decision.disposition, 'awaiting_review');
  assert.equal(decision.reason, 'conflict_or_ambiguous');
});

test('the reviewer is never the producer, whatever the producer is called', () => {
  // The publications table CHECKs reviewer_id <> producer_id. A bridge that
  // could ever emit the same value on both sides would fail at the database
  // rather than at the boundary, so the identities are fixed constants and
  // asserted apart here.
  for (const producerId of [REVIEWER_HOST_ID, REVIEWER_DELEGATE_ID, 'k2-worker-lease-1']) {
    for (const classification of ['new_concept', 'alias_candidate']) {
      const decision = dispositionForCandidate(candidate({ classification, producerId }));
      if (decision.disposition !== 'publish') continue;
      assert.notEqual(decision.reviewerId, producerId, `${classification}/${producerId}`);
    }
  }
});

test('an unknown classification is held rather than published', () => {
  // Fail closed: a class this bridge does not recognise must never fall through
  // to a publish branch just because it did not match a hold branch.
  const decision = dispositionForCandidate(candidate({ classification: 'not_a_real_class' }));
  assert.equal(decision.disposition, 'awaiting_review');
  assert.equal(decision.reason, 'unknown_classification');
});

test('a malformed candidate is held, never published', () => {
  for (const bad of [null, undefined, 42, 'text', {}, { classification: 5 }]) {
    const decision = dispositionForCandidate(bad);
    assert.equal(decision.disposition, 'awaiting_review');
  }
});

test('every publish decision survives the real authority gate', () => {
  // The decision rules are not the authority law -- `evaluateAuthority` is, and
  // it is stricter than it looks: an automatic HOST actor is refused at Tier B
  // (insufficient_clearance) and any automatic actor is refused at Tier C. A
  // rule table that emitted host+B would pass every unit test here and then be
  // refused by the authority gate in production, so the two are checked
  // together across the whole candidate space rather than in isolation.
  const kinds = [
    'architecture_driver', 'constraint', 'requirement', 'acceptance_obligation',
    'workflow_rule', 'risk', 'capability', 'glossary_term', 'entity', 'assumption',
  ];
  const classes = [
    'exact_duplicate', 'alias_candidate', 'related_distinct',
    'new_concept', 'conflict_or_ambiguous',
  ];
  const reviewKinds = [null, 'approval_requested', 'review_required', 'discussion_required'];

  let publishCount = 0;
  for (const knowledgeKind of kinds) {
    for (const classification of classes) {
      for (const reviewKind of reviewKinds) {
        const decision = dispositionForCandidate(candidate({
          classification,
          knowledgeKind,
          reviewKind,
          requiresReview: reviewKind !== null,
        }));
        if (decision.disposition !== 'publish') continue;
        publishCount += 1;

        const verdict = evaluateAuthority({
          act: 'ratify',
          tier: decision.tier,
          actor: reviewerActorFor(decision),
          producerId: 'k2-worker-lease-1',
        });
        assert.equal(
          verdict.ok,
          true,
          `${classification}/${knowledgeKind}/${reviewKind} -> ${decision.reviewerClearance}@${decision.tier}: ${JSON.stringify(verdict)}`,
        );
      }
    }
  }
  assert.ok(publishCount > 0, 'the sweep must actually exercise publish decisions');
});

test('a meaning-bearing kind reaches durable authority, a mechanical one does not', () => {
  // durableAuthorityFor() in publication.ts turns Tier A into
  // durable_authority=false. A driver published at Tier A would be recorded and
  // then not count, so the gate's own durability verdict is what is asserted.
  const driver = dispositionForCandidate(candidate({
    knowledgeKind: 'architecture_driver',
    requiresReview: true,
    reviewKind: 'approval_requested',
  }));
  assert.equal(driver.disposition, 'publish');
  const driverVerdict = evaluateAuthority({
    act: 'ratify',
    tier: driver.disposition === 'publish' ? driver.tier : 'A',
    actor: reviewerActorFor(driver),
    producerId: 'k2-worker-lease-1',
  });
  assert.equal(driverVerdict.ok && driverVerdict.durableAuthority, true);

  const term = dispositionForCandidate(candidate({ knowledgeKind: 'glossary_term' }));
  assert.equal(term.disposition, 'publish');
  const termVerdict = evaluateAuthority({
    act: 'ratify',
    tier: term.disposition === 'publish' ? term.tier : 'A',
    actor: reviewerActorFor(term),
    producerId: 'k2-worker-lease-1',
  });
  assert.equal(termVerdict.ok && termVerdict.durableAuthority, false);
});

test('tier follows the knowledge kind, and the reviewer follows the tier', () => {
  // An architecture driver is project meaning even when nobody asked for
  // review, so it must not be graded Tier A and lose durable authority. Tier B
  // then forces the delegate: the host lane is not admitted above Tier A.
  const driver = dispositionForCandidate(candidate({ knowledgeKind: 'architecture_driver' }));
  assert.equal(driver.disposition, 'publish');
  assert.equal(driver.disposition === 'publish' ? driver.tier : null, 'B');
  assert.equal(driver.disposition === 'publish' ? driver.reviewerClearance : null, 'delegate');

  const term = dispositionForCandidate(candidate({ knowledgeKind: 'glossary_term' }));
  assert.equal(term.disposition, 'publish');
  assert.equal(term.disposition === 'publish' ? term.tier : null, 'A');
  assert.equal(term.disposition === 'publish' ? term.reviewerClearance : null, 'host');
});

test('the bridge never claims Tier C delegation it could not exercise', () => {
  // evaluateAuthority refuses every automatic actor at Tier C before it reads
  // the delegation list, so listing C would not grant it -- but it would state
  // an authority claim this bridge has no business making.
  const decision = dispositionForCandidate(candidate({
    requiresReview: true,
    reviewKind: 'approval_requested',
  }));
  assert.equal(decision.disposition, 'publish');
  const actor = reviewerActorFor(decision);
  assert.deepEqual([...(actor.delegatedTiers ?? [])], ['A', 'B']);
  assert.equal(actor.automatic, true);
  assert.equal(actor.llmBacked, false);

  const atTierC = evaluateAuthority({
    act: 'ratify', tier: 'C', actor, producerId: 'k2-worker-lease-1',
  });
  assert.equal(atTierC.ok, false);
});
