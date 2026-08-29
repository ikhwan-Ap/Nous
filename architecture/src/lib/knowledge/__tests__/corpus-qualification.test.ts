/**
 * K4 corpus qualification — logic suite.
 *
 * Proves the deterministic gate that decides whether a CANDIDATE second corpus
 * would be non-vacuous, i.e. whether measuring it could produce evidence at all.
 *
 * The gate exists because the first real pilot found ZERO overlap: every
 * eligible pointer degraded because the baseline namespace is runtime and
 * untracked. That was an honest result, but it also means "we measured a corpus
 * and got zeros" must never again be confused with "we measured a corpus that
 * could have produced non-zero". This module makes that distinction mechanical.
 *
 * No database, no clock, no model. The input is a DECLARED set of facts about a
 * candidate; the gate does not go and verify them — it states exactly which
 * facts must hold, so that an unverified claim is visible as unverified.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K4_CORPUS_QUALIFICATION_CONTRACT,
  CORPUS_VACUITY_REASONS,
  qualifyCorpusCandidate,
  type CorpusCandidate,
} from '../corpus-qualification.js';

/** A candidate meeting every requirement. Still only a DECLARATION. */
function qualifying(): CorpusCandidate {
  return {
    candidateLabel: 'hypothetical second project',
    knowledgeNamespace: 'canonical_knowledge_records',
    publicationState: 'reviewer_published',
    pointerNamespace: 'tracked_source',
    distinctFromFirstCorpus: true,
    declaredExpectedCount: 12,
  };
}

test('a candidate meeting every requirement qualifies as non-vacuous', () => {
  const result = qualifyCorpusCandidate(qualifying());
  assert.equal(result.contractVersion, K4_CORPUS_QUALIFICATION_CONTRACT);
  assert.equal(result.nonVacuous, true);
  assert.deepEqual(result.vacuityReasons, []);
  // Qualifying is NOT the same as existing, and never implies activation.
  assert.equal(result.existenceVerified, false);
  assert.equal(result.activationImplied, false);
});

test('the exact shape the real Hermes pointer pilot had is reported vacuous with named reasons', () => {
  // Real metadata, real repository, and still incapable of producing overlap:
  // the pointers live in the runtime namespace, which git does not track, and
  // nothing was reviewer-published into canonical knowledge records.
  const result = qualifyCorpusCandidate({
    candidateLabel: 'hermes pointer/digest metadata',
    knowledgeNamespace: 'runtime_pointer_metadata',
    publicationState: 'never_published',
    pointerNamespace: 'runtime_untracked',
    distinctFromFirstCorpus: false,
    declaredExpectedCount: 20,
  });
  assert.equal(result.nonVacuous, false);
  assert.deepEqual(result.vacuityReasons, [
    'knowledge_not_in_canonical_namespace',
    'not_reviewer_published',
    'pointers_are_runtime_untracked',
    'not_distinct_from_first_corpus',
  ]);
  // Every reason is a member of the closed vocabulary.
  for (const reason of result.vacuityReasons) {
    assert.equal(CORPUS_VACUITY_REASONS.includes(reason), true);
  }
});

test('an empty declared expected set is vacuous no matter how sound the namespace', () => {
  const result = qualifyCorpusCandidate({ ...qualifying(), declaredExpectedCount: 0 });
  assert.equal(result.nonVacuous, false);
  assert.deepEqual(result.vacuityReasons, ['no_declared_expected_records']);
});

test('each single missing requirement is reported on its own', () => {
  const namespaceOnly = qualifyCorpusCandidate({
    ...qualifying(), knowledgeNamespace: 'runtime_pointer_metadata',
  });
  assert.deepEqual(namespaceOnly.vacuityReasons, ['knowledge_not_in_canonical_namespace']);

  const publicationOnly = qualifyCorpusCandidate({
    ...qualifying(), publicationState: 'admitted_not_published',
  });
  assert.deepEqual(publicationOnly.vacuityReasons, ['not_reviewer_published']);

  const pointerOnly = qualifyCorpusCandidate({
    ...qualifying(), pointerNamespace: 'runtime_untracked',
  });
  assert.deepEqual(pointerOnly.vacuityReasons, ['pointers_are_runtime_untracked']);
});

test('a malformed or off-vocabulary candidate is refused as vacuous, never accepted by default', () => {
  const malformed = qualifyCorpusCandidate(null as never);
  assert.equal(malformed.nonVacuous, false);
  assert.deepEqual(malformed.vacuityReasons, ['candidate_declaration_invalid']);

  const offVocabulary = qualifyCorpusCandidate({
    ...qualifying(), knowledgeNamespace: 'whatever_i_want' as never,
  });
  assert.equal(offVocabulary.nonVacuous, false);
  assert.deepEqual(offVocabulary.vacuityReasons, ['candidate_declaration_invalid']);
});

test('qualification is bounded and deterministic', () => {
  const oversized = qualifyCorpusCandidate({ ...qualifying(), declaredExpectedCount: 100_000 });
  assert.equal(oversized.nonVacuous, false);
  assert.deepEqual(oversized.vacuityReasons, ['declared_expected_count_out_of_bounds']);

  const first = qualifyCorpusCandidate(qualifying());
  const second = qualifyCorpusCandidate(qualifying());
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(Object.isFrozen(first), true);
});
