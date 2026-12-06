import {
  classifyKnowledgeAdmission,
  type AdmissionCalibrationContext,
  type KnowledgeAdmissionClassification,
  type NeighborhoodRecord,
} from './admission-classification.js';
import {
  type KnowledgeAdmissionOutcome,
  type KnowledgeVersionCandidate,
} from './canonical-identity.js';
import type { EligibleSourceClass } from './contracts.js';
import { classifyK1Eligibility } from './eligibility.js';
import type { ActiveCredentialSource } from './k2-jev-adapter.js';
import type { ChoiceReasonCode } from './k2-model-selection.js';
import {
  prefilterSemanticCapsule,
  type K2PrefilterNoopReceipt,
  type K2PrefilterOptions,
} from './k2-prefilter.js';
import type {
  BoundedHostDispatchRequest,
  K2DispatchRequest,
  K2HandoffOutcome,
  K2TransportOutcome,
  LeasedKnowledgeJob,
} from './k2-transport.js';
import { deriveAdmissionScope } from './proposal-identity.js';
import type {
  ProposalReviewRequest,
  ValidatedSemanticProposal,
} from './result-validation.js';
import {
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from './semantic-capsule.js';

export type ClaimedKnowledgeDispatch = {
  projectId: string;
  projectSlug: string;
  artifactId: string;
  job: {
    jobId: string;
    evidenceId: string;
    contentDigest: string;
    sizeBytes: number;
    sourceClass: EligibleSourceClass;
    schemaVersion: 1;
  };
  lease: LeasedKnowledgeJob & {
    leaseEpoch: number;
    generation: number;
  };
  binding: SemanticCapsuleBinding;
};

export type KnowledgeCandidateReceipt = {
  projectId: string;
  knowledgeId: string;
  versionNo: number;
  proposalId: string;
  jobId: string;
  operationId: string;
  capsuleId: string;
  dependencies: string[];
  governingDecisionIds: string[];
  requiresReview: boolean;
  reviewRequest?: ProposalReviewRequest;
  classification: KnowledgeAdmissionClassification['classification'];
  authorityGranted: false;
  pCalibrated?: number;
  uncertainty?: number;
  calibrationProfileId?: string;
  choiceReasonCode?: ChoiceReasonCode;
  activeSource?: ActiveCredentialSource;
};

export type CandidateReceiptResult =
  | { ok: true; status: 'recorded' | 'duplicate' }
  | { ok: false; error: string };

export type KnowledgeDispatchRuntimeDependencies = {
  claimNext: (projectSlug: string) => Promise<ClaimedKnowledgeDispatch | null>;
  handOff: (
    request: K2DispatchRequest,
    claim: ClaimedKnowledgeDispatch,
  ) => Promise<K2HandoffOutcome>;
  restore: (
    projectSlug: string,
    capsuleId: string,
    capsuleDigest: string,
  ) => Promise<ClaimedKnowledgeDispatch | null>;
  validate: (
    input: K2DispatchRequest & { result: unknown },
    result: unknown,
    claim: ClaimedKnowledgeDispatch,
  ) => Promise<K2TransportOutcome>;
  readNeighborhood: (input: {
    projectId: string;
    contextId: string;
    knowledgeKind: ValidatedSemanticProposal['knowledgeKind'];
    localKey: string;
  }) => Promise<NeighborhoodRecord[]>;
  admit: (candidate: KnowledgeVersionCandidate) => Promise<KnowledgeAdmissionOutcome>;
  recordCandidate: (
    receipt: KnowledgeCandidateReceipt,
  ) => Promise<CandidateReceiptResult>;
  complete: (
    claim: ClaimedKnowledgeDispatch,
  ) => Promise<{ ok: true; state: 'completed' } | { ok: false; error: string }>;
  /**
   * Present only when a K2 adapter is configured. Claim then grades the
   * capsule through that adapter after the durable handoff. Absent means the
   * historical handoff-only claim, unchanged.
   */
  dispatchSemantic?: (request: K2DispatchRequest) => Promise<K2TransportOutcome>;
  prefilterOptions?: K2PrefilterOptions;
  calibration?: AdmissionCalibrationContext;
  readDispatchReceiptMeta?: () => {
    choiceReasonCode?: ChoiceReasonCode;
    activeSource?: ActiveCredentialSource;
  } | undefined;
};

const CANDIDATE_DISPLAY_LABEL_MAX_BYTES = 200;

/**
 * K2 has no display-label field. Use a deterministic bounded projection of the
 * statement instead of the producer-local proposal id: proposal ids scope a
 * result entry, not terminology, and letting them enter the statement digest
 * would append a new K3 version for semantically identical retries.
 */
export function deriveCandidateDisplayLabel(
  proposal: ValidatedSemanticProposal,
): string {
  let label = '';
  for (const character of proposal.statement) {
    if (Buffer.byteLength(label + character, 'utf8') > CANDIDATE_DISPLAY_LABEL_MAX_BYTES) {
      break;
    }
    label += character;
  }
  return label;
}

export type KnowledgeDispatchService = {
  claim: (projectSlug: string) => Promise<
    | { status: 'empty' }
    | {
        status: 'claimed';
        dispatch: BoundedHostDispatchRequest;
        source: {
          artifactId: string;
          evidenceId: string;
          contentDigest: string;
          sizeBytes: number;
        };
        prefilterNoop?: K2PrefilterNoopReceipt;
      }
    | { status: 'rejected'; reason: string }
  >;
  submit: (
    projectSlug: string,
    input: { capsuleId: string; capsuleDigest: string; result: unknown },
  ) => Promise<
    | {
        status: 'accepted';
        admitted: Array<{
          proposalId: string;
          knowledgeId: string;
          versionNo: number;
          requiresReview: boolean;
          authorityGranted: false;
        }>;
      }
    | { status: 'rejected'; reason: string }
  >;
};

function dispatchRequest(claim: ClaimedKnowledgeDispatch): {
  request: K2DispatchRequest;
  capsule: SemanticCapsule;
} | null {
  const metadata = {
    projectId: claim.projectId,
    evidenceId: claim.job.evidenceId,
    contentDigest: claim.job.contentDigest,
    sizeBytes: claim.job.sizeBytes,
    sourceClass: claim.job.sourceClass,
    schemaVersion: claim.job.schemaVersion,
  } as const;
  const decision = classifyK1Eligibility({
    metadata,
    recheck: {
      outcome: 'verified',
      projectId: metadata.projectId,
      evidenceId: metadata.evidenceId,
      contentDigest: metadata.contentDigest,
      sizeBytes: metadata.sizeBytes,
      sourceClass: metadata.sourceClass,
      containmentOk: true,
      available: true,
      digestOk: true,
      classOk: true,
    },
  });
  if (!decision.eligible || decision.hostDispatchIntent.jobId !== claim.job.jobId) {
    return null;
  }
  const request: K2DispatchRequest = {
    projectSlug: claim.projectSlug,
    lease: {
      jobId: claim.lease.jobId,
      projectId: claim.lease.projectId,
      leaseId: claim.lease.leaseId,
      attempt: claim.lease.attempt,
      leaseExpiresAt: claim.lease.leaseExpiresAt,
      state: 'leased',
    },
    hostDispatchIntent: decision.hostDispatchIntent,
    binding: { ...claim.binding },
    operationIdempotencyKey: decision.hostDispatchIntent.intentId,
  };
  const built = buildSemanticCapsule({
    projectSlug: request.projectSlug,
    hostDispatchIntent: request.hostDispatchIntent,
    binding: request.binding,
    operationIdempotencyKey: request.operationIdempotencyKey,
  });
  return built.ok ? { request, capsule: built.value } : null;
}

async function acceptProposals(
  deps: KnowledgeDispatchRuntimeDependencies,
  claim: ClaimedKnowledgeDispatch,
  request: K2DispatchRequest,
  capsule: SemanticCapsule,
  proposals: readonly ValidatedSemanticProposal[],
  capsuleId: string,
): Promise<
  | {
      status: 'accepted';
      admitted: Array<{
        proposalId: string;
        knowledgeId: string;
        versionNo: number;
        requiresReview: boolean;
        authorityGranted: false;
      }>;
    }
  | { status: 'rejected'; reason: string }
> {
  const admitted: Array<{
    proposalId: string;
    knowledgeId: string;
    versionNo: number;
    requiresReview: boolean;
    authorityGranted: false;
  }> = [];
  for (const proposal of proposals) {
    const scope = deriveAdmissionScope(proposal, claim.job.sourceClass);
    if (!scope.ok) return { status: 'rejected', reason: scope.error };
    const neighborhood = await deps.readNeighborhood({
      projectId: claim.projectId,
      contextId: scope.scope.contextId,
      knowledgeKind: proposal.knowledgeKind,
      localKey: scope.scope.localKey!,
    });
    const classification = classifyKnowledgeAdmission({
      candidate: proposal,
      capsule,
      scope: scope.scope,
      neighborhood,
      ...(deps.calibration !== undefined ? { calibration: deps.calibration } : {}),
    });
    if (!classification.ok) {
      return { status: 'rejected', reason: 'classification_failed' };
    }

    const version = await deps.admit({
      projectId: claim.projectId,
      contextId: scope.scope.contextId,
      knowledgeKind: proposal.knowledgeKind,
      localKey: scope.scope.localKey!,
      displayLabel: deriveCandidateDisplayLabel(proposal),
      statement: proposal.statement,
      assertionClass: proposal.assertionClass,
      jobId: claim.job.jobId,
      operationId: request.operationIdempotencyKey,
      capsuleId,
      leaseId: claim.lease.leaseId,
      attempt: claim.lease.attempt,
      leaseEpoch: claim.lease.leaseEpoch,
      generation: claim.lease.generation,
    });
    if (!version.ok) {
      return { status: 'rejected', reason: `admission_${version.error}` };
    }

    const effectiveReviewRequest = classification.value.reviewRequest ?? proposal.reviewRequest;
    const dispatchMeta = deps.readDispatchReceiptMeta?.();
    const receipt: KnowledgeCandidateReceipt = {
      projectId: claim.projectId,
      knowledgeId: version.identity.knowledgeId,
      versionNo: version.stored.versionNo,
      proposalId: proposal.proposalId,
      jobId: claim.job.jobId,
      operationId: request.operationIdempotencyKey,
      capsuleId,
      dependencies: [...proposal.dependencies],
      governingDecisionIds: [...proposal.governingDecisionIds],
      requiresReview: classification.value.requiresReview,
      ...(effectiveReviewRequest
        ? { reviewRequest: { ...effectiveReviewRequest } }
        : {}),
      classification: classification.value.classification,
      authorityGranted: false,
      ...(proposal.calibratedProbability?.pCalibrated !== undefined
        ? { pCalibrated: proposal.calibratedProbability.pCalibrated }
        : {}),
      ...(proposal.calibratedProbability?.uncertainty !== undefined
        ? { uncertainty: proposal.calibratedProbability.uncertainty }
        : {}),
      ...(proposal.calibratedProbability?.calibrationProfileId !== undefined
        ? { calibrationProfileId: proposal.calibratedProbability.calibrationProfileId }
        : {}),
      ...(dispatchMeta?.choiceReasonCode !== undefined
        ? { choiceReasonCode: dispatchMeta.choiceReasonCode }
        : {}),
      ...(dispatchMeta?.activeSource !== undefined
        ? { activeSource: dispatchMeta.activeSource }
        : {}),
    };
    const recorded = await deps.recordCandidate(receipt);
    if (!recorded.ok) {
      return { status: 'rejected', reason: 'candidate_persistence_failed' };
    }
    admitted.push({
      proposalId: proposal.proposalId,
      knowledgeId: version.identity.knowledgeId,
      versionNo: version.stored.versionNo,
      requiresReview: classification.value.requiresReview,
      authorityGranted: false,
    });
  }

  const completed = await deps.complete(claim);
  if (!completed.ok) return { status: 'rejected', reason: 'completion_failed' };
  return { status: 'accepted', admitted };
}

export function createKnowledgeDispatchService(
  deps: KnowledgeDispatchRuntimeDependencies,
): KnowledgeDispatchService {
  return {
    async claim(projectSlug) {
      const claim = await deps.claimNext(projectSlug);
      if (!claim) return { status: 'empty' };
      const prepared = dispatchRequest(claim);
      if (!prepared) return { status: 'rejected', reason: 'claim_invalid' };
      const handed = await deps.handOff(prepared.request, claim);
      if (handed.status !== 'handed_off') {
        return { status: 'rejected', reason: handed.reason };
      }
      if (deps.dispatchSemantic) {
        const prefilter = prefilterSemanticCapsule(prepared.capsule, deps.prefilterOptions);
        if (!prefilter.eligible) {
          const completed = await deps.complete(claim);
          if (!completed.ok) return { status: 'rejected', reason: 'completion_failed' };
          return {
            status: 'claimed',
            dispatch: handed.request,
            source: {
              artifactId: claim.artifactId,
              evidenceId: claim.job.evidenceId,
              contentDigest: claim.job.contentDigest,
              sizeBytes: claim.job.sizeBytes,
            },
            prefilterNoop: prefilter.noopReceipt,
          };
        }
        const graded = await deps.dispatchSemantic(prepared.request);
        if (graded.status !== 'validated') {
          return { status: 'rejected', reason: graded.reason };
        }
        if (graded.result.proposals.length > 0) {
          const accepted = await acceptProposals(
            deps,
            claim,
            prepared.request,
            prepared.capsule,
            graded.result.proposals,
            graded.capsuleId,
          );
          if (accepted.status !== 'accepted') return accepted;
        }
      }
      return {
        status: 'claimed',
        dispatch: handed.request,
        source: {
          artifactId: claim.artifactId,
          evidenceId: claim.job.evidenceId,
          contentDigest: claim.job.contentDigest,
          sizeBytes: claim.job.sizeBytes,
        },
      };
    },

    async submit(projectSlug, input) {
      const claim = await deps.restore(
        projectSlug,
        input.capsuleId,
        input.capsuleDigest,
      );
      if (!claim) return { status: 'rejected', reason: 'dispatch_not_found' };
      const prepared = dispatchRequest(claim);
      if (!prepared) return { status: 'rejected', reason: 'claim_invalid' };
      if (
        prepared.capsule.capsuleId !== input.capsuleId
        || prepared.capsule.capsuleDigest !== input.capsuleDigest
      ) {
        return { status: 'rejected', reason: 'dispatch_not_found' };
      }
      const request = prepared.request;
      const validated = await deps.validate(
        { ...request, result: input.result },
        input.result,
        claim,
      );
      if (validated.status !== 'validated') {
        return {
          status: 'rejected',
          reason: validated.status === 'unavailable'
            ? validated.reason
            : validated.reason,
        };
      }
      if (
        validated.capsuleId !== input.capsuleId
        || validated.capsuleDigest !== input.capsuleDigest
      ) {
        return { status: 'rejected', reason: 'result_capsule_mismatch' };
      }

      return acceptProposals(
        deps,
        claim,
        request,
        prepared.capsule,
        validated.result.proposals,
        input.capsuleId,
      );
    },
  };
}
