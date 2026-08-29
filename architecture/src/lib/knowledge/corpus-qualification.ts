/**
 * K4 corpus qualification — the deterministic gate that decides whether a
 * candidate corpus could produce activation evidence AT ALL.
 *
 * WHY THIS EXISTS. The first real K4 pilot measured Hermes pointer/digest
 * metadata against the resolver and found ZERO overlap: every eligible pointer
 * degraded, because the baseline namespace is runtime and untracked and nothing
 * in it was ever reviewer-published into canonical knowledge records. That was
 * an honest and useful result — it proved the mechanics and proved the absence.
 *
 * But it also exposed a trap. "We measured a corpus and got zeros" and "we
 * measured a corpus that was structurally incapable of producing anything but
 * zeros" look identical in a metrics table, and only the first is evidence
 * about K4. This module makes the difference mechanical and states it BEFORE
 * measurement, so a vacuous corpus is disqualified rather than silently
 * measured into a misleading row of zeros.
 *
 * WHAT IT DOES NOT DO. It does not go and verify the facts it is given. The
 * input is a DECLARATION about a candidate, and `existenceVerified` is frozen
 * `false` on the result for exactly that reason: this module can tell you what
 * would have to be true, and it can tell you that a declaration fails those
 * requirements, but it cannot tell you that a passing declaration is accurate.
 * Verifying that a corpus really exists means resolving it against durable
 * publications, which requires the database and a reviewer identity — neither
 * of which a pure gate may claim.
 *
 * THE FOUR REQUIREMENTS, and why each one is load-bearing:
 *
 *   1. CANONICAL NAMESPACE. The records must live in `knowledge_records`, the
 *      table `resolveCurrentKnowledge` actually reads. Pointer/digest metadata
 *      is a different namespace; the resolver cannot reach it, so measuring it
 *      measures the gap between two namespaces, not K4's quality.
 *
 *   2. REVIEWER-PUBLISHED. `answered` is reachable only from a current
 *      publication. An admitted-but-unpublished record resolves degraded BY
 *      DESIGN — that is the K3 law working correctly. A corpus of them can only
 *      ever score zero recall, and that zero says nothing about K4.
 *
 *   3. NON-RUNTIME POINTERS. A pointer into an untracked runtime path has no
 *      git authority behind it, so it degrades on the same law that produced
 *      the first pilot's zeros. This is the specific failure that was actually
 *      observed, named so it cannot recur unnoticed.
 *
 *   4. DISTINCT FROM THE FIRST CORPUS. A "second" corpus that is the first one
 *      relabelled is a single sample counted twice, and the single-project
 *      sample is already a standing activation blocker.
 */

export const K4_CORPUS_QUALIFICATION_CONTRACT = 'knowledge_corpus_qualification/v1' as const;

/** The largest declared expected set a candidate corpus may claim. */
export const CORPUS_EXPECTED_MAX = 512;

/**
 * Where the candidate's knowledge actually lives.
 *
 * Only `canonical_knowledge_records` is reachable by `resolveCurrentKnowledge`.
 * The other two members exist to NAME the shapes that were already tried, so a
 * future candidate of the same shape is rejected by vocabulary rather than by
 * someone remembering the pilot.
 */
export const CORPUS_KNOWLEDGE_NAMESPACES = [
  'canonical_knowledge_records',
  'runtime_pointer_metadata',
  'graphify_structure_output',
] as const;
export type CorpusKnowledgeNamespace = (typeof CORPUS_KNOWLEDGE_NAMESPACES)[number];

/** How far the candidate's records got through the K3 lifecycle. */
export const CORPUS_PUBLICATION_STATES = [
  'reviewer_published',
  'admitted_not_published',
  'never_published',
] as const;
export type CorpusPublicationState = (typeof CORPUS_PUBLICATION_STATES)[number];

/** Whether the candidate's pointers carry git authority. */
export const CORPUS_POINTER_NAMESPACES = [
  'tracked_source',
  'runtime_untracked',
] as const;
export type CorpusPointerNamespace = (typeof CORPUS_POINTER_NAMESPACES)[number];

/**
 * Why a candidate cannot produce evidence. Closed vocabulary, and the emitted
 * order is the declaration order below, so the result is deterministic.
 */
export const CORPUS_VACUITY_REASONS = [
  'candidate_declaration_invalid',
  'declared_expected_count_out_of_bounds',
  'no_declared_expected_records',
  'knowledge_not_in_canonical_namespace',
  'not_reviewer_published',
  'pointers_are_runtime_untracked',
  'not_distinct_from_first_corpus',
] as const;
export type CorpusVacuityReason = (typeof CORPUS_VACUITY_REASONS)[number];

export type CorpusCandidate = {
  candidateLabel: string;
  knowledgeNamespace: CorpusKnowledgeNamespace;
  publicationState: CorpusPublicationState;
  pointerNamespace: CorpusPointerNamespace;
  distinctFromFirstCorpus: boolean;
  declaredExpectedCount: number;
};

export type CorpusQualification = {
  contractVersion: typeof K4_CORPUS_QUALIFICATION_CONTRACT;
  candidateLabel: string;
  /** True only when every requirement is satisfied by the DECLARATION. */
  nonVacuous: boolean;
  vacuityReasons: readonly CorpusVacuityReason[];
  /** Frozen false: a pure gate cannot verify that a declared corpus exists. */
  existenceVerified: false;
  /** Frozen false: qualifying to be measured is not a reason to activate. */
  activationImplied: false;
};

const LABEL_MAX_BYTES = 200;
const NAMESPACES = new Set<string>(CORPUS_KNOWLEDGE_NAMESPACES);
const PUBLICATION_STATES = new Set<string>(CORPUS_PUBLICATION_STATES);
const POINTER_NAMESPACES = new Set<string>(CORPUS_POINTER_NAMESPACES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function refuse(label: string, reasons: CorpusVacuityReason[]): CorpusQualification {
  return Object.freeze({
    contractVersion: K4_CORPUS_QUALIFICATION_CONTRACT,
    candidateLabel: label,
    nonVacuous: false,
    vacuityReasons: Object.freeze(reasons),
    existenceVerified: false as const,
    activationImplied: false as const,
  });
}

/**
 * Qualify one candidate corpus.
 *
 * Total and pure: it never throws and never performs I/O. An invalid or
 * off-vocabulary declaration is VACUOUS, never accepted by default — the safe
 * direction for an uninterpretable candidate is "this cannot produce evidence".
 */
export function qualifyCorpusCandidate(candidate: CorpusCandidate): CorpusQualification {
  if (!isPlainRecord(candidate)) return refuse('', ['candidate_declaration_invalid']);

  const {
    candidateLabel, knowledgeNamespace, publicationState,
    pointerNamespace, distinctFromFirstCorpus, declaredExpectedCount,
  } = candidate as Record<string, unknown>;

  const labelValid = typeof candidateLabel === 'string'
    && candidateLabel.length > 0
    && Buffer.byteLength(candidateLabel, 'utf8') <= LABEL_MAX_BYTES;
  const label = labelValid ? (candidateLabel as string) : '';

  // Shape and vocabulary first. An off-vocabulary member is not a "missing
  // requirement" — it is an uninterpretable declaration, and reporting it as a
  // specific shortfall would imply the rest of the declaration was understood.
  if (!labelValid
    || typeof knowledgeNamespace !== 'string' || !NAMESPACES.has(knowledgeNamespace)
    || typeof publicationState !== 'string' || !PUBLICATION_STATES.has(publicationState)
    || typeof pointerNamespace !== 'string' || !POINTER_NAMESPACES.has(pointerNamespace)
    || typeof distinctFromFirstCorpus !== 'boolean'
    || !Number.isSafeInteger(declaredExpectedCount) || (declaredExpectedCount as number) < 0) {
    return refuse(label, ['candidate_declaration_invalid']);
  }

  const expectedCount = declaredExpectedCount as number;
  if (expectedCount > CORPUS_EXPECTED_MAX) {
    return refuse(label, ['declared_expected_count_out_of_bounds']);
  }
  // An empty expected set makes recall undefined rather than zero: there is
  // nothing the corpus claims the system should have found.
  if (expectedCount === 0) return refuse(label, ['no_declared_expected_records']);

  const reasons: CorpusVacuityReason[] = [];
  if (knowledgeNamespace !== 'canonical_knowledge_records') {
    reasons.push('knowledge_not_in_canonical_namespace');
  }
  if (publicationState !== 'reviewer_published') reasons.push('not_reviewer_published');
  if (pointerNamespace !== 'tracked_source') reasons.push('pointers_are_runtime_untracked');
  if (!distinctFromFirstCorpus) reasons.push('not_distinct_from_first_corpus');

  return Object.freeze({
    contractVersion: K4_CORPUS_QUALIFICATION_CONTRACT,
    candidateLabel: label,
    nonVacuous: reasons.length === 0,
    vacuityReasons: Object.freeze(reasons),
    existenceVerified: false as const,
    activationImplied: false as const,
  });
}
