import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K2_RESULT_VALIDATION_CONTRACT_VERSION,
  PROPOSAL_REVIEW_GROUPS,
  REVIEW_REQUEST_KINDS,
  REVIEW_REQUEST_REASONS,
  validateSemanticResult,
  type SemanticProposal,
} from '../result-validation.js';
import {
  buildSemanticCapsule,
  PROPOSAL_MAX_COUNT,
  PROPOSAL_SCHEMA_VERSION,
  STATEMENT_MAX_BYTES,
  DEPENDENCY_MAX_COUNT,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';
import { classifyK1Eligibility, type HostDispatchIntent } from '../eligibility.js';

function intent(projectId = 'project-1', evidenceId = 'evidence-1'): HostDispatchIntent {
  const decision = classifyK1Eligibility({
    metadata: { projectId, evidenceId, contentDigest: 'a'.repeat(64), sizeBytes: 512, sourceClass: 'architecture', schemaVersion: 1 },
    recheck: {
      outcome: 'verified', projectId, evidenceId, contentDigest: 'a'.repeat(64), sizeBytes: 512,
      sourceClass: 'architecture', containmentOk: true, available: true, digestOk: true, classOk: true,
    },
  });
  if (!decision.eligible) throw new Error('fixture intent must be eligible');
  return decision.hostDispatchIntent;
}

const binding: SemanticCapsuleBinding = {
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

function capsule(projectId = 'project-1', projectSlug = 'project-one', evidenceId = 'evidence-1'): SemanticCapsule {
  const built = buildSemanticCapsule({
    projectSlug,
    hostDispatchIntent: intent(projectId, evidenceId),
    binding,
    operationIdempotencyKey: 'op-key-1',
  });
  if (!built.ok) throw new Error('fixture capsule must build');
  return built.value;
}

const proposal = (overrides: Partial<SemanticProposal> = {}): SemanticProposal => ({
  proposalId: 'proposal-1',
  knowledgeKind: 'constraint',
  deltaClass: 'stated',
  statement: 'The lifecycle projection is scoped per session.',
  dependencies: ['dep-1'],
  governingDecisionIds: ['decision-1'],
  ...overrides,
});

function result(
  active: SemanticCapsule,
  proposals: SemanticProposal[] = [proposal()],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    capsuleId: active.capsuleId,
    capsuleDigest: active.capsuleDigest,
    jobId: active.source.jobId,
    projectId: active.projectId,
    evidenceId: active.source.evidenceId,
    sourceDigest: active.source.contentDigest,
    proposals,
    ...overrides,
  };
}

test('attention markers are a versioned, immutable result-contract vocabulary', () => {
  assert.equal(PROPOSAL_SCHEMA_VERSION, 2);
  assert.equal(K2_RESULT_VALIDATION_CONTRACT_VERSION, 'k2_result_validation/v2');
  assert.equal(Object.isFrozen(REVIEW_REQUEST_KINDS), true);
  assert.equal(Object.isFrozen(REVIEW_REQUEST_REASONS), true);
  assert.deepEqual(REVIEW_REQUEST_KINDS, [
    'discussion_required', 'review_required', 'approval_requested',
  ]);
});

test('accepts a typed result and returns candidate proposals with provenance back to capsule, evidence, and job', () => {
  const active = capsule();
  const validated = validateSemanticResult(result(active), active);

  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.equal(validated.value.contractVersion, K2_RESULT_VALIDATION_CONTRACT_VERSION);
  assert.equal(validated.value.proposals.length, 1);

  const [first] = validated.value.proposals;
  assert.equal(first.state, 'candidate');
  assert.equal(first.assertionClass, 'explicit_fact');
  assert.equal(first.statement, 'The lifecycle projection is scoped per session.');
  assert.deepEqual(first.provenance, {
    capsuleId: active.capsuleId,
    capsuleDigest: active.capsuleDigest,
    jobId: active.source.jobId,
    projectId: active.projectId,
    evidenceId: active.source.evidenceId,
    sourceDigest: active.source.contentDigest,
    claimId: binding.claimId,
    criterionId: binding.criterionId,
    proofRole: binding.proofRole,
  });
});

test('proposals are candidate only: no ratified, accepted, or published state can be declared', () => {
  const active = capsule();
  const validated = validateSemanticResult(result(active), active);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  for (const item of validated.value.proposals) assert.equal(item.state, 'candidate');

  // A result cannot smuggle its own state/disposition/authority claim.
  for (const smuggled of ['state', 'disposition', 'ratified', 'accepted', 'published', 'authority']) {
    const bad = validateSemanticResult(result(active, [{ ...proposal(), [smuggled]: 'ratified' } as SemanticProposal]), active);
    assert.equal(bad.ok, false, `${smuggled} must be refused`);
  }
});

test('a producer may request bounded discussion, review, or approval without granting authority', () => {
  const active = capsule();
  const cases = [
    ['discussion_required', 'ambiguous_meaning'],
    ['review_required', 'conflicting_evidence'],
    ['approval_requested', 'normative_choice'],
  ] as const;

  for (const [kind, reason] of cases) {
    const validated = validateSemanticResult(result(active, [{
      ...proposal(),
      reviewRequest: { kind, reason },
    } as SemanticProposal]), active);

    assert.equal(validated.ok, true, kind);
    if (!validated.ok) continue;
    const [item] = validated.value.proposals;
    assert.equal(item.state, 'candidate');
    assert.deepEqual(item.reviewRequest, { kind, reason });
    assert.equal('authorityGranted' in item, false);
    assert.equal('approved' in item, false);
  }

  for (const reviewRequest of [
    { kind: 'approved', reason: 'normative_choice' },
    { kind: 'approval_requested', reason: 'because_the_model_said_so' },
  ]) {
    const refused = validateSemanticResult(result(active, [{
      ...proposal(),
      reviewRequest,
    } as SemanticProposal]), active);
    assert.equal(refused.ok, false);
  }
});

test('groups review deterministically and identically across proposal input order', () => {
  const active = capsule();
  const proposals = [
    proposal({ proposalId: 'p-1', knowledgeKind: 'constraint', deltaClass: 'stated' }),
    proposal({ proposalId: 'p-2', knowledgeKind: 'risk', deltaClass: 'inferred' }),
    proposal({ proposalId: 'p-3', knowledgeKind: 'open_question', deltaClass: 'unknown' }),
    proposal({ proposalId: 'p-4', knowledgeKind: 'constraint', deltaClass: 'stated' }),
  ];
  const forward = validateSemanticResult(result(active, proposals), active);
  const reversed = validateSemanticResult(result(active, [...proposals].reverse()), active);

  assert.equal(forward.ok && reversed.ok, true);
  if (!forward.ok || !reversed.ok) return;
  assert.deepEqual(forward.value.reviewGroups, reversed.value.reviewGroups);

  // Groups are the frozen review vocabulary, ordered, with sorted members.
  const keys = forward.value.reviewGroups.map((group) => group.group);
  assert.deepEqual(keys, [...keys].sort());
  for (const group of forward.value.reviewGroups) {
    assert.ok((PROPOSAL_REVIEW_GROUPS as readonly string[]).includes(group.group));
    assert.deepEqual(group.proposalIds, [...group.proposalIds].sort());
  }

  // KNOWLEDGE_AND_DECISIONS_SPEC §3: the review surface groups the batch by
  // capability/workflow/entity/rule/unknown, never by disconnected fragment.
  const rule = forward.value.reviewGroups.find((group) => group.group === 'rule');
  assert.deepEqual(rule?.proposalIds, ['p-1', 'p-2', 'p-4']);
  const unknown = forward.value.reviewGroups.find((group) => group.group === 'unknown');
  assert.deepEqual(unknown?.proposalIds, ['p-3']);
  // No empty group is emitted, so the surface never invents review work.
  for (const group of forward.value.reviewGroups) assert.ok(group.proposalIds.length > 0);
});

test('groups by knowledge kind, and uncertainty always groups as unknown regardless of kind', () => {
  const active = capsule();
  const validated = validateSemanticResult(result(active, [
    proposal({ proposalId: 'p-cap', knowledgeKind: 'capability', deltaClass: 'stated' }),
    proposal({ proposalId: 'p-flow', knowledgeKind: 'workflow', deltaClass: 'stated' }),
    proposal({ proposalId: 'p-ent', knowledgeKind: 'entity', deltaClass: 'stated' }),
    proposal({ proposalId: 'p-rule', knowledgeKind: 'constraint', deltaClass: 'stated' }),
    // A capability is still uncertain when its delta class says so.
    proposal({ proposalId: 'p-uncertain', knowledgeKind: 'capability', deltaClass: 'unknown' }),
  ]), active);

  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const groups = Object.fromEntries(validated.value.reviewGroups.map((group) => [group.group, group.proposalIds]));
  assert.deepEqual(groups.capability, ['p-cap']);
  assert.deepEqual(groups.workflow, ['p-flow']);
  assert.deepEqual(groups.entity, ['p-ent']);
  assert.deepEqual(groups.rule, ['p-rule']);
  assert.deepEqual(groups.unknown, ['p-uncertain']);
});

test('rejects a result whose capsule identity or digest does not match the active capsule', () => {
  const active = capsule();

  const wrongId = validateSemanticResult(result(active, [proposal()], { capsuleId: 'kcap_' + 'f'.repeat(32) }), active);
  assert.equal(wrongId.ok, false);
  if (wrongId.ok) return;
  assert.ok(wrongId.errors.some((e) => e.code === 'K2_CAPSULE_BINDING_MISMATCH'));

  const wrongDigest = validateSemanticResult(result(active, [proposal()], { capsuleDigest: 'f'.repeat(64) }), active);
  assert.equal(wrongDigest.ok, false);
});

test('rejects a cross-project result even when every other field matches', () => {
  const active = capsule();
  const other = capsule('project-2', 'project-two');

  const crossProject = validateSemanticResult(result(active, [proposal()], { projectId: other.projectId }), active);
  assert.equal(crossProject.ok, false);
  if (crossProject.ok) return;
  assert.ok(crossProject.errors.some((e) => e.code === 'K2_PROJECT_BINDING_MISMATCH'));

  // A whole result built for another capsule never validates against this one.
  assert.equal(validateSemanticResult(result(other), active).ok, false);
});

test('rejects a result that redeclares a different job, evidence, or source digest', () => {
  const active = capsule();
  assert.equal(validateSemanticResult(result(active, [proposal()], { jobId: 'job_' + '0'.repeat(32) }), active).ok, false);
  assert.equal(validateSemanticResult(result(active, [proposal()], { evidenceId: 'evidence-9' }), active).ok, false);
  assert.equal(validateSemanticResult(result(active, [proposal()], { sourceDigest: '9'.repeat(64) }), active).ok, false);
});

test('rejects unknown keys in the result envelope and in any proposal', () => {
  const active = capsule();
  const envelope = validateSemanticResult(result(active, [proposal()], { extra: 'x' }), active);
  assert.equal(envelope.ok, false);
  if (envelope.ok) return;
  assert.ok(envelope.errors.some((e) => e.code === 'K2_FIELD_UNKNOWN'));

  const inner = validateSemanticResult(result(active, [{ ...proposal(), extra: 'x' } as SemanticProposal]), active);
  assert.equal(inner.ok, false);
});

test('rejects raw body, prompt, transcript, provider, model, or path content in a proposal', () => {
  const active = capsule();
  for (const sink of ['prompt', 'transcript', 'sourceBody', 'modelId', 'provider', 'apiKey', 'stdout', 'path']) {
    const bad = validateSemanticResult(result(active, [{ ...proposal(), [sink]: 'x' } as SemanticProposal]), active);
    assert.equal(bad.ok, false, `${sink} must be refused`);
  }

  const pathStatement = validateSemanticResult(
    result(active, [proposal({ statement: 'See C:\\Users\\me\\project\\notes.md for detail.' })]),
    active,
  );
  assert.equal(pathStatement.ok, false);
});

test('normalizes statements and rejects empty or oversize ones', () => {
  const active = capsule();
  const normalized = validateSemanticResult(
    result(active, [proposal({ statement: '  The   projection\n\nis  scoped.  ' })]),
    active,
  );
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.equal(normalized.value.proposals[0].statement, 'The projection is scoped.');

  assert.equal(validateSemanticResult(result(active, [proposal({ statement: '   ' })]), active).ok, false);
  const oversize = validateSemanticResult(
    result(active, [proposal({ statement: 'a'.repeat(STATEMENT_MAX_BYTES + 1) })]),
    active,
  );
  assert.equal(oversize.ok, false);
  if (oversize.ok) return;
  assert.ok(oversize.errors.some((e) => e.code === 'K2_STATEMENT_TOO_LARGE'));
});

test('rejects an unknown knowledge kind, delta class, or incoherent pairing', () => {
  const active = capsule();
  assert.equal(validateSemanticResult(result(active, [proposal({ knowledgeKind: 'not_a_kind' as never })]), active).ok, false);
  assert.equal(validateSemanticResult(result(active, [proposal({ deltaClass: 'not_a_class' as never })]), active).ok, false);

  // An uncertain kind cannot be asserted as a stated explicit fact.
  const incoherent = validateSemanticResult(
    result(active, [proposal({ knowledgeKind: 'assumption', deltaClass: 'stated' })]),
    active,
  );
  assert.equal(incoherent.ok, false);
  if (incoherent.ok) return;
  assert.ok(incoherent.errors.some((e) => e.code === 'K2_ASSERTION_INCOHERENT'));
});

test('a proposed_decision maps to unknown and never to a ratified decision', () => {
  const active = capsule();
  const validated = validateSemanticResult(
    result(active, [proposal({ knowledgeKind: 'open_question', deltaClass: 'proposed_decision' })]),
    active,
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.equal(validated.value.proposals[0].assertionClass, 'unknown');
  assert.equal(validated.value.proposals[0].state, 'candidate');
});

test('rejects malformed, duplicate, or oversize dependency and decision identities', () => {
  const active = capsule();
  assert.equal(validateSemanticResult(result(active, [proposal({ dependencies: ['bad id'] })]), active).ok, false);
  assert.equal(validateSemanticResult(result(active, [proposal({ dependencies: ['dep-1', 'dep-1'] })]), active).ok, false);
  assert.equal(validateSemanticResult(result(active, [proposal({ governingDecisionIds: ['bad id'] })]), active).ok, false);

  const tooMany = validateSemanticResult(
    result(active, [proposal({ dependencies: Array.from({ length: DEPENDENCY_MAX_COUNT + 1 }, (_, i) => `dep-${i}`) })]),
    active,
  );
  assert.equal(tooMany.ok, false);
  if (tooMany.ok) return;
  assert.ok(tooMany.errors.some((e) => e.code === 'K2_DEPENDENCY_COUNT_EXCEEDED'));
});

test('rejects duplicate proposal identities and an empty or oversize proposal set', () => {
  const active = capsule();
  const duplicate = validateSemanticResult(
    result(active, [proposal({ proposalId: 'p-1' }), proposal({ proposalId: 'p-1' })]),
    active,
  );
  assert.equal(duplicate.ok, false);

  assert.equal(validateSemanticResult(result(active, []), active).ok, false);

  const tooMany = validateSemanticResult(
    result(active, Array.from({ length: PROPOSAL_MAX_COUNT + 1 }, (_, i) => proposal({ proposalId: `p-${i}` }))),
    active,
  );
  assert.equal(tooMany.ok, false);
  if (tooMany.ok) return;
  assert.ok(tooMany.errors.some((e) => e.code === 'K2_PROPOSAL_COUNT_EXCEEDED'));
});

test('honours a capsule that narrowed the requested schema below the frozen ceiling', () => {
  const built = buildSemanticCapsule({
    projectSlug: 'project-one',
    hostDispatchIntent: intent(),
    binding,
    operationIdempotencyKey: 'op-key-1',
    requestedProposalSchema: { maxProposals: 2, allowedKnowledgeKinds: ['constraint'] },
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const active = built.value;

  const withinNarrowed = validateSemanticResult(result(active, [proposal()]), active);
  assert.equal(withinNarrowed.ok, true);

  const overNarrowed = validateSemanticResult(
    result(active, [proposal({ proposalId: 'p-1' }), proposal({ proposalId: 'p-2' }), proposal({ proposalId: 'p-3' })]),
    active,
  );
  assert.equal(overNarrowed.ok, false);

  const disallowedKind = validateSemanticResult(
    result(active, [proposal({ knowledgeKind: 'risk', deltaClass: 'inferred' })]),
    active,
  );
  assert.equal(disallowedKind.ok, false);
});

test('rejects a mismatched proposal schema version and a malformed or non-plain result', () => {
  const active = capsule();
  assert.equal(validateSemanticResult(result(active, [proposal()], { proposalSchemaVersion: 1 }), active).ok, false);
  assert.equal(validateSemanticResult(null, active).ok, false);
  assert.equal(validateSemanticResult([], active).ok, false);
  assert.equal(validateSemanticResult('{}', active).ok, false);

  const circular: Record<string, unknown> = result(active);
  circular.self = circular;
  assert.equal(validateSemanticResult(circular, active).ok, false);
});

test('rejects an oversize serialized result before it is admitted', () => {
  const active = capsule();
  const fat = Array.from({ length: PROPOSAL_MAX_COUNT }, (_, i) => proposal({
    proposalId: `p-${i}`,
    statement: 'a'.repeat(STATEMENT_MAX_BYTES),
    dependencies: Array.from({ length: DEPENDENCY_MAX_COUNT }, (_, d) => `dependency-identity-${d}`),
    governingDecisionIds: Array.from({ length: DEPENDENCY_MAX_COUNT }, (_, d) => `decision-identity-${d}`),
  }));
  const validated = validateSemanticResult(result(active, fat), active);
  assert.equal(validated.ok, false);
  if (validated.ok) return;
  assert.ok(validated.errors.some((e) => e.code === 'K2_RESULT_TOO_LARGE'));
});

test('refuses to validate against a tampered or malformed capsule', () => {
  const active = capsule();
  const tampered = { ...active, capsuleDigest: 'f'.repeat(64) };
  const validated = validateSemanticResult(result(active), tampered as SemanticCapsule);
  assert.equal(validated.ok, false);
  if (validated.ok) return;
  assert.ok(validated.errors.some((e) => e.code === 'K2_CAPSULE_REQUIRED'));

  assert.equal(validateSemanticResult(result(active), null as unknown as SemanticCapsule).ok, false);
});

test('validates bounded CalibratedProbability and keeps RAW_KEY_PART_RE free of forbidden keys', () => {
  const active = capsule();
  const validated = validateSemanticResult(
    result(active, [
      proposal({
        calibratedProbability: {
          pCalibrated: 0.88,
          uncertainty: 0.12,
          calibrationProfileId: 'cal-profile-v1',
          classDistribution: {
            stated: 0.88,
            inferred: 0.08,
            assumed: 0.02,
            unknown: 0.01,
            proposed_decision: 0.01,
          },
        },
      }),
    ]),
    active,
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.deepEqual(validated.value.proposals[0]?.calibratedProbability, {
    pCalibrated: 0.88,
    uncertainty: 0.12,
    calibrationProfileId: 'cal-profile-v1',
    classDistribution: {
      stated: 0.88,
      inferred: 0.08,
      assumed: 0.02,
      unknown: 0.01,
      proposed_decision: 0.01,
    },
  });

  const serializedKeys = JSON.stringify(validated.value);
  assert.doesNotMatch(
    serializedKeys,
    /"(?:model|provider|prompt|raw|path|credential|secret|token|payload)"/i,
  );
});

test('rejects invalid CalibratedProbability values, skewed distributions, unknown keys, and forbidden keys', () => {
  const active = capsule();
  const badCases = [
    { pCalibrated: Number.NaN, calibrationProfileId: 'cal-1' },
    { pCalibrated: 1.2, calibrationProfileId: 'cal-1' },
    { pCalibrated: -0.05, calibrationProfileId: 'cal-1' },
    { pCalibrated: 0.8, uncertainty: 1.5, calibrationProfileId: 'cal-1' },
    { pCalibrated: 0.8, calibrationProfileId: 'bad profile id' },
    {
      pCalibrated: 0.8,
      calibrationProfileId: 'cal-1',
      classDistribution: { stated: 0.6, inferred: 0.2 },
    },
    {
      pCalibrated: 0.8,
      calibrationProfileId: 'cal-1',
      classDistribution: { made_up_class: 1.0 },
    },
    {
      pCalibrated: 0.8,
      calibrationProfileId: 'cal-1',
      modelId: 'system-one',
    },
    {
      pCalibrated: 0.8,
      calibrationProfileId: 'cal-1',
      provider: 'jev',
    },
  ];

  for (const calibratedProbability of badCases) {
    const res = validateSemanticResult(
      result(active, [{ ...proposal(), calibratedProbability } as never]),
      active,
    );
    assert.equal(res.ok, false, JSON.stringify(calibratedProbability));
  }
});
