import {
  classifyKnowledgeAdmission,
  type AdmissionScope,
  type KnowledgeAdmissionInput,
  type NeighborhoodRecord,
} from '../admission-classification.js';
import {
  validateSemanticResult,
  type ValidatedSemanticProposal,
} from '../result-validation.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../semantic-capsule.js';
import { classifyK1Eligibility, type HostDispatchIntent } from '../eligibility.js';
import { type KnowledgeKind } from '../contracts.js';

/* ------------------------------------------------------------------ *
 * Fixtures. The candidate is produced through the REAL frozen K1 -> K2
 * path so the classifier is proven to consume the frozen shapes rather
 * than a hand-written look-alike.
 * ------------------------------------------------------------------ */

export function intent(projectId = 'project-1', evidenceId = 'evidence-1'): HostDispatchIntent {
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

export const binding: SemanticCapsuleBinding = {
  claimId: 'claim-1',
  criterionId: 'criterion-1',
  proofRole: 'architecture-review',
  anchorSelectedDigest: 'b'.repeat(64),
  dependencyFingerprint: 'c'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

export function capsule(projectId = 'project-1', projectSlug = 'project-one'): SemanticCapsule {
  const built = buildSemanticCapsule({
    projectSlug,
    hostDispatchIntent: intent(projectId),
    binding,
    operationIdempotencyKey: 'op-key-1',
  });
  if (!built.ok) throw new Error('fixture capsule must build');
  return built.value;
}

/** Build the real frozen capsule that issued the given validated candidate. */
export function capsuleFor(proposal: ValidatedSemanticProposal): SemanticCapsule {
  return capsule(proposal.provenance.projectId);
}

/**
 * Every test drives the classifier through this helper. The real trusted
 * capsule that issued the candidate is supplied automatically unless a test
 * sets one explicitly (the forged/mismatched-capsule cases do), so fixtures
 * stay focused on behavior rather than plumbing.
 */
export function classify(
  input: (Omit<KnowledgeAdmissionInput, 'capsule'> & { capsule?: SemanticCapsule }) | unknown,
): ReturnType<typeof classifyKnowledgeAdmission> {
  // Supply the real trusted capsule for standard fixtures unless a test sets one
  // explicitly. Invalid envelopes go directly to the production validator.
  if (!input || typeof input !== 'object') return classifyKnowledgeAdmission(input as KnowledgeAdmissionInput);
  const candidateInput = input as Omit<KnowledgeAdmissionInput, 'capsule'> & { capsule?: SemanticCapsule };
  if (!candidateInput.capsule) {
    return classifyKnowledgeAdmission({ ...candidateInput, capsule: capsule('project-1') });
  }
  return classifyKnowledgeAdmission(candidateInput as KnowledgeAdmissionInput);
}

/** One admitted `ValidatedSemanticProposal`, straight out of the frozen K2 validator. */
export function candidate(
  knowledgeKind: KnowledgeKind = 'constraint',
  projectId = 'project-1',
): ValidatedSemanticProposal {
  const active = capsule(projectId);
  const validated = validateSemanticResult({
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    capsuleId: active.capsuleId,
    capsuleDigest: active.capsuleDigest,
    jobId: active.source.jobId,
    projectId: active.projectId,
    evidenceId: active.source.evidenceId,
    sourceDigest: active.source.contentDigest,
    proposals: [{
      proposalId: 'proposal-1',
      knowledgeKind,
      deltaClass: 'stated',
      statement: 'The lifecycle projection is scoped per session.',
      dependencies: ['dep-1'],
      governingDecisionIds: ['decision-1'],
    }],
  }, active);
  if (!validated.ok) throw new Error('fixture proposal must validate');
  return validated.value.proposals[0]!;
}

export const record = (
  overrides: Partial<NeighborhoodRecord> & { knowledgeId: string },
): NeighborhoodRecord => ({
  projectId: 'project-1',
  contextId: 'ctx-billing',
  knowledgeKind: 'constraint',
  ...overrides,
});

export const scope = (overrides: Partial<AdmissionScope> = {}): AdmissionScope => ({
  contextId: 'ctx-billing',
  ...overrides,
});

export function codes(errors: { code: string }[]): string[] {
  return errors.map((e) => e.code);
}

export function calibratedCandidate(
  calibratedProbability: NonNullable<ValidatedSemanticProposal['calibratedProbability']>,
  knowledgeKind: KnowledgeKind = 'glossary_term',
): ValidatedSemanticProposal {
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
      proposalId: 'proposal-cal-1',
      knowledgeKind,
      deltaClass: 'stated',
      statement: 'The lifecycle projection is scoped per session.',
      dependencies: ['dep-1'],
      governingDecisionIds: ['decision-1'],
      calibratedProbability,
    }],
  }, active);
  if (!validated.ok) throw new Error('expected valid calibrated proposal');
  return validated.value.proposals[0]!;
}
