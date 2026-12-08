import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMISSION_CLASSES,
  CONFIDENCE_ELEVATED_REVIEW_BELOW,
  K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
  PROPOSABLE_ADMISSION_CLASSES,
  classifyKnowledgeAdmission,
  type KnowledgeAdmissionInput,
  type ProposedRelation,
} from '../admission-classification.js';
import {
  validateSemanticResult,
} from '../result-validation.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  type SemanticCapsule,
} from '../semantic-capsule.js';
import {
  capsule,
  candidate,
  classify,
  codes,
  record,
  scope,
} from './admission-classification.fixtures.js';

/* ------------------------------------------------------------------ *
 * Frozen vocabulary
 * ------------------------------------------------------------------ */

test('freezes the exact admission classification vocabulary', () => {
  assert.equal(K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION, 'k3_admission_classification/v2');
  assert.deepEqual([...ADMISSION_CLASSES], [
    'exact_duplicate',
    'alias_candidate',
    'related_distinct',
    'conflict_or_ambiguous',
    'new_concept',
  ]);
});

test('a proposer may only propose the three review-gated relations', () => {
  assert.deepEqual([...PROPOSABLE_ADMISSION_CLASSES], [
    'alias_candidate',
    'related_distinct',
    'conflict_or_ambiguous',
  ]);
  assert.equal(PROPOSABLE_ADMISSION_CLASSES.includes('exact_duplicate' as never), false);
  assert.equal(PROPOSABLE_ADMISSION_CLASSES.includes('new_concept' as never), false);
});

/* ------------------------------------------------------------------ *
 * Deterministic exact duplicate
 * ------------------------------------------------------------------ */

test('a stable external identity match inside the same project/context/kind is a deterministic exact duplicate', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ stableIdentity: 'billing.invoice.v1' }),
    neighborhood: [record({ knowledgeId: 'k-1', stableIdentity: 'billing.invoice.v1' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.contractVersion, K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION);
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.matchBasis, 'stable_identity');
  assert.equal(result.value.deterministic, true);
  assert.equal(result.value.requiresReview, false);
  assert.deepEqual(result.value.targets, ['k-1']);
  assert.ok(result.value.reasonCodes.includes('scoped_stable_identity_match'));
});

test('entity matching follows the durable case-folded canonical identity', () => {
  // Entity names are prose identities in the durable canonical contract, so
  // case and Unicode composition differences must resolve to one record.
  const result = classify({
    candidate: candidate('entity'),
    scope: scope({ localKey: '  CAFÉ   ORDERITEM  ' }),
    neighborhood: [record({
      knowledgeId: 'k-entity',
      knowledgeKind: 'entity',
      localKey: 'café orderitem',
    })],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.matchBasis, 'normalized_local_key');
});

test('structural identifier kinds preserve canonical case sensitivity', () => {
  // Requirement and constraint keys may be external/schema identifiers. Case is
  // therefore identity and a classifier must not close REQ-001 over req-001.
  for (const kind of ['requirement', 'constraint'] as const) {
    const result = classify({
      candidate: candidate(kind),
      scope: scope({ localKey: 'req-001' }),
      neighborhood: [record({ knowledgeId: `k-${kind}`, knowledgeKind: kind, localKey: 'REQ-001' })],
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.classification, 'new_concept', kind);
  }
});

test('normalization still collapses whitespace and Unicode form without folding structural identifiers', () => {
  const result = classify({
    candidate: candidate('constraint'),
    scope: scope({ localKey: '  SESSION   SCOPÉ  ' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'SESSION SCOPÉ'.normalize('NFC') })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.matchBasis, 'normalized_local_key');
  assert.equal(result.value.deterministic, true);
  assert.equal(result.value.requiresReview, false);
});

/* ------------------------------------------------------------------ *
 * Scope containment: identity never leaks across context, kind, project
 * ------------------------------------------------------------------ */

test('the same normalized term in a different bounded context stays a distinct new concept', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ contextId: 'ctx-billing', localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'new_concept');
  assert.deepEqual(result.value.targets, []);
  assert.ok(result.value.reasonCodes.includes('no_scoped_identity_match'));
});

test('the same normalized term under a different knowledge kind stays a distinct new concept', () => {
  const result = classify({
    candidate: candidate('constraint'),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', knowledgeKind: 'workflow', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'new_concept');
});

test('a neighborhood record from another project is refused as a containment failure', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', projectId: 'project-2', localKey: 'settlement' })],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_PROJECT_BINDING_MISMATCH'));
});

test('an empty neighborhood yields a new concept rather than an implicit merge', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'new_concept');
  assert.equal(result.value.deterministic, true);
  assert.equal(result.value.matchBasis, 'none');
});

/* ------------------------------------------------------------------ *
 * Scoped aliases
 * ------------------------------------------------------------------ */

test('a term matching an in-scope alias is an alias candidate that still requires review', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'payment terms', aliases: ['net terms'] })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'alias_candidate');
  assert.equal(result.value.matchBasis, 'scoped_alias');
  assert.equal(result.value.requiresReview, true);
  assert.deepEqual(result.value.targets, ['k-1']);
  assert.ok(result.value.reasonCodes.includes('scoped_alias_term_match'));
});

test('an alias-only match reports only the alias reason, never a normalized-key match that did not happen', () => {
  // Reason codes and matchBasis are the review lane's only machine-readable
  // account of HOW a record was reached. The candidate term matched an alias;
  // the local keys ('net terms' vs 'payment terms') did not match at all, so
  // claiming a normalized-key match would be a factual misstatement.
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'payment terms', aliases: ['net terms'] })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'alias_candidate');
  assert.equal(result.value.matchBasis, 'scoped_alias');
  assert.deepEqual(result.value.reasonCodes, ['scoped_alias_term_match']);
});

test('an alias-only match contradicted by a proposal reports the alias basis, not a key match', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'payment terms', aliases: ['net terms'] })],
    proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  // The record was reached by its alias; the local keys never matched.
  assert.equal(result.value.matchBasis, 'scoped_alias');
  assert.equal(result.value.reasonCodes.includes('scoped_normalized_key_match'), false);
});

test('an alias declared in another scope does not resolve the candidate', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ contextId: 'ctx-billing', localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'payment terms', aliases: ['net terms'] })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'new_concept');
  assert.deepEqual(result.value.targets, []);
});

/* ------------------------------------------------------------------ *
 * Ambiguity fails closed
 * ------------------------------------------------------------------ */

test('two in-scope records matching the same normalized term are ambiguous, never nearest-wins', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [
      record({ knowledgeId: 'k-1', localKey: 'settlement' }),
      record({ knowledgeId: 'k-2', localKey: 'settlement' }),
    ],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.equal(result.value.deterministic, true);
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.matchBasis, 'normalized_local_key');
  assert.deepEqual(result.value.targets, ['k-1', 'k-2']);
  assert.ok(result.value.reasonCodes.includes('ambiguous_multiple_scoped_matches'));
});

test('a stable identity and a normalized term pointing at different records is ambiguous', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement', stableIdentity: 'billing.settlement.v1' }),
    neighborhood: [
      record({ knowledgeId: 'k-1', stableIdentity: 'billing.settlement.v1', localKey: 'clearing' }),
      record({ knowledgeId: 'k-2', localKey: 'settlement' }),
    ],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.deepEqual(result.value.targets, ['k-1', 'k-2']);
  assert.ok(result.value.reasonCodes.includes('ambiguous_identity_disagreement'));
});

test('a stable identity and a normalized term agreeing on one record stays an exact duplicate', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement', stableIdentity: 'billing.settlement.v1' }),
    neighborhood: [record({ knowledgeId: 'k-1', stableIdentity: 'billing.settlement.v1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.matchBasis, 'stable_identity');
});

/* ------------------------------------------------------------------ *
 * Proposals remain proposals
 * ------------------------------------------------------------------ */

test('a producer-raised review request survives K3 and prevents silent deterministic closure', () => {
  const active = capsule('project-1');
  const validated = validateSemanticResult({
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    capsuleId: active.capsuleId,
    capsuleDigest: active.capsuleDigest,
    jobId: active.source.jobId,
    projectId: active.projectId,
    evidenceId: active.source.evidenceId,
    sourceDigest: active.source.contentDigest,
    proposals: [{
      proposalId: 'proposal-review-1',
      knowledgeKind: 'constraint',
      deltaClass: 'stated',
      statement: 'The lifecycle projection is scoped per session.',
      dependencies: ['dep-1'],
      governingDecisionIds: ['decision-1'],
      reviewRequest: {
        kind: 'approval_requested' as const,
        reason: 'normative_choice' as const,
      },
    }],
  }, active);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const result = classify({
    candidate: validated.value.proposals[0]!,
    capsule: active,
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.requiresReview, true);
  assert.deepEqual(result.value.reviewRequest, {
    kind: 'approval_requested',
    reason: 'normative_choice',
  });
  assert.ok(result.value.reasonCodes.includes('producer_requested_approval'));
  assert.equal(result.value.authorityGranted, false);
});

test('a validated alias proposal classifies as alias_candidate and requires review', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'clearing' })],
    proposedRelation: { relation: 'alias_candidate', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'alias_candidate');
  assert.equal(result.value.matchBasis, 'proposed_relation');
  assert.equal(result.value.deterministic, false);
  assert.equal(result.value.requiresReview, true);
  assert.ok(result.value.reasonCodes.includes('proposed_relation_validated'));
});

test('a related_distinct proposal may cross bounded contexts inside the same project', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'handover' })],
    proposedRelation: { relation: 'related_distinct', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'related_distinct');
  assert.equal(result.value.requiresReview, true);
});

test('an alias proposal may not target a record outside the candidate scope', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'handover' })],
    proposedRelation: { relation: 'alias_candidate', targets: ['k-1'] },
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_ALIAS_SCOPE_VIOLATION'));
});

test('a proposer cannot declare a deterministic duplicate or a new concept', () => {
  for (const relation of ['exact_duplicate', 'new_concept']) {
    const result = classify({
      candidate: candidate(),
      scope: scope({ localKey: 'settlement' }),
      neighborhood: [record({ knowledgeId: 'k-1', localKey: 'clearing' })],
      proposedRelation: { relation, targets: ['k-1'] } as unknown as ProposedRelation,
    });
    assert.equal(result.ok, false, `${relation} must not be proposable`);
    if (result.ok) return;
    assert.ok(codes(result.errors).includes('K3_RELATION_NOT_PROPOSABLE'));
  }
});

test('a proposal contradicting a deterministic exact duplicate fails closed to ambiguity', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    proposedRelation: { relation: 'related_distinct', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.equal(result.value.deterministic, false);
  assert.equal(result.value.requiresReview, true);
  assert.ok(result.value.reasonCodes.includes('proposal_contradicts_deterministic_duplicate'));
});

test('a hostile top-level proposedRelation getter is snapshotted before classification', () => {
  let relationReads = 0;
  const hostileInput = {
    candidate: candidate(),
    capsule: capsule('project-1'),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    get proposedRelation() {
      relationReads += 1;
      return relationReads === 1
        ? { relation: 'conflict_or_ambiguous', targets: ['k-1'] }
        : { relation: 'alias_candidate', targets: ['k-1'] };
    },
  } as unknown as KnowledgeAdmissionInput;

  const result = classifyKnowledgeAdmission(hostileInput);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.equal(result.value.deterministic, false);
  assert.equal(relationReads, 1);
});

test('a hostile relation getter cannot downgrade a validated conflict to alias or exact duplicate', () => {
  const honest: ProposedRelation = { relation: 'conflict_or_ambiguous', targets: ['k-1'], confidence: 0.2 };
  let relationReads = 0;
  let targetReads = 0;
  let confidenceReads = 0;
  const hostile = {
    get relation() {
      relationReads += 1;
      return relationReads === 1 ? honest.relation : 'alias_candidate';
    },
    get targets() {
      targetReads += 1;
      return targetReads === 1 ? honest.targets : [];
    },
    get confidence() {
      confidenceReads += 1;
      return confidenceReads === 1 ? honest.confidence : 1;
    },
  } as unknown as ProposedRelation;

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    proposedRelation: hostile,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.reviewPriority, 'elevated');
  assert.equal(relationReads, 1);
  assert.equal(targetReads, 1);
  assert.equal(confidenceReads, 1);
});

test('an exact_duplicate proposal must be refused by validation, never self-ratified', () => {
  // A proposer declaring itself an exact duplicate is attempting authority.
  // It must be rejected before any matching occurs.
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'clearing' })],
    proposedRelation: { relation: 'exact_duplicate', targets: [] } as unknown as ProposedRelation,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_RELATION_NOT_PROPOSABLE'));
});

test('a hostile relation target getter cannot replace a validated conflict target', () => {
  let targetReads = 0;
  const hostile = {
    relation: 'conflict_or_ambiguous',
    get targets() {
      targetReads += 1;
      return targetReads === 1 ? ['k-1'] : ['k-other'];
    },
  } as unknown as ProposedRelation;

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    proposedRelation: hostile,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.deepEqual(result.value.targets, ['k-1']);
  assert.equal(targetReads, 1);
});

test('an alias-only match must not early-return over an explicit conflict proposal; deterministic=false', () => {
  // A conflict proposal targeting the alias-matched record must be honored.
  // The alias match alone cannot close as exact_duplicate or alias_candidate.
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-billing', localKey: 'payment terms', aliases: ['net terms'] })],
    proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.notEqual(result.value.matchBasis, 'none');
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.deterministic, false);
});

test('a conflicting proposal in-scope with an alias-only hit still requires review and is non-deterministic', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-billing', localKey: 'payment terms', aliases: ['net terms'] })],
    proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.deterministic, false);
});

test('conflict_or_ambiguous proposed against a deterministic matched record forces review, never a silent duplicate closure', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.notEqual(result.value.matchBasis, 'none');
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.deterministic, false); // from proposal
  assert.ok(result.value.reasonCodes.includes('proposal_contradicts_deterministic_duplicate'));
});

test('an alias proposal naming exactly the deterministically matched record still closes deterministically', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
    proposedRelation: { relation: 'alias_candidate', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.requiresReview, false);
  assert.equal(result.value.deterministic, true);
});

test('a proposal naming another in-neighborhood record is never silently dropped into an auto-closed duplicate', () => {
  // The candidate deterministically matches k-1, but the proposer asserted an
  // unreconciled conflict about k-2 — a record that IS in the bounded
  // neighborhood. Closing the candidate with `requiresReview: false` would
  // discard a validated signal the proposer believes it shipped, exactly what
  // refusing-rather-than-ignoring exists to prevent.
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [
      record({ knowledgeId: 'k-1', localKey: 'settlement' }),
      record({ knowledgeId: 'k-2', localKey: 'clearing' }),
    ],
    proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-2'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.requiresReview, true);
  assert.notEqual(result.value.classification, 'exact_duplicate');
  assert.ok(
    result.value.reasonCodes.includes('proposal_targets_other_records'),
    `the dropped proposal must be reported, got ${result.value.reasonCodes.join(',')}`,
  );
  // Both the deterministic match and the proposed target are what review is about.
  assert.deepEqual(result.value.targets, ['k-1', 'k-2']);
});

test('deterministic ambiguity outranks any proposal', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [
      record({ knowledgeId: 'k-1', localKey: 'settlement' }),
      record({ knowledgeId: 'k-2', localKey: 'settlement' }),
    ],
    proposedRelation: { relation: 'alias_candidate', targets: ['k-1'] },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  assert.ok(result.value.reasonCodes.includes('ambiguous_multiple_scoped_matches'));
});

/* ------------------------------------------------------------------ *
 * Confidence prioritizes review only
 * ------------------------------------------------------------------ */

test('confidence changes review priority only, never the classification or its targets', () => {
  const base = {
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'clearing' })],
  };
  const low = classify({ ...base, proposedRelation: { relation: 'alias_candidate', targets: ['k-1'], confidence: 0.01 } });
  const high = classify({ ...base, proposedRelation: { relation: 'alias_candidate', targets: ['k-1'], confidence: 0.99 } });

  assert.equal(low.ok && high.ok, true);
  if (!low.ok || !high.ok) return;
  assert.equal(low.value.classification, high.value.classification);
  assert.deepEqual(low.value.targets, high.value.targets);
  assert.equal(low.value.requiresReview, high.value.requiresReview);
  assert.equal(low.value.reviewPriority, 'elevated');
  assert.equal(high.value.reviewPriority, 'normal');
  assert.ok(CONFIDENCE_ELEVATED_REVIEW_BELOW > 0 && CONFIDENCE_ELEVATED_REVIEW_BELOW < 1);
});

test('maximum confidence never merges, never grants authority, and never becomes an exact duplicate', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'clearing' })],
    proposedRelation: { relation: 'alias_candidate', targets: ['k-1'], confidence: 1 },
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.notEqual(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.requiresReview, true);
  assert.equal(result.value.merged, false);
  assert.equal(result.value.authorityGranted, false);
});

test('every classification leaves authority ungranted and nothing merged', () => {
  const inputs = [
    { scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })] },
    { scope: scope({ localKey: 'a' }), neighborhood: [] },
    { scope: scope({ localKey: 'x' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'x' }), record({ knowledgeId: 'k-2', localKey: 'X' })] },
  ];
  for (const partial of inputs) {
    const result = classify({ candidate: candidate(), ...partial });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.authorityGranted, false);
    assert.equal(result.value.merged, false);
  }
});

/* ------------------------------------------------------------------ *
 * Determinism
 * ------------------------------------------------------------------ */

test('classification is independent of neighborhood and target input order', () => {
  const a = record({ knowledgeId: 'k-a', contextId: 'ctx-shipping', localKey: 'handover' });
  const b = record({ knowledgeId: 'k-b', contextId: 'ctx-shipping', localKey: 'dispatch' });
  const c = record({ knowledgeId: 'k-c', localKey: 'unrelated' });

  const forward = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [a, b, c],
    proposedRelation: { relation: 'related_distinct', targets: ['k-b', 'k-a'] },
  });
  const reverse = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [c, b, a],
    proposedRelation: { relation: 'related_distinct', targets: ['k-a', 'k-b'] },
  });

  assert.equal(forward.ok && reverse.ok, true);
  if (!forward.ok || !reverse.ok) return;
  assert.deepEqual(forward.value, reverse.value);
  assert.deepEqual(forward.value.targets, ['k-a', 'k-b']);
  assert.deepEqual(forward.value.reasonCodes, [...forward.value.reasonCodes].sort());
});
