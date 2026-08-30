/**
 * K3 derives `knowledgeId` from `contextId` + `knowledgeKind` + a normalized
 * `localKey`, but `ValidatedSemanticProposal` carries none of the three and
 * `PROPOSAL_KEYS` refuses unknown fields, so a host cannot supply them either.
 * That gap — not a forgotten caller — is why `knowledge_records` is empty.
 *
 * `AdmissionScope` already settled WHO supplies the scope: the lane that reads
 * the capsule, as a caller argument, never the model. What was missing is the
 * derivation itself, and its one hard requirement is determinism — the same
 * proposal must derive the same identity on every machine and every rerun, or
 * a revised source document produces a second record instead of a second
 * version of the first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveAdmissionScope } from '../proposal-identity.js';
import { normalizeLookupKey, LOCAL_KEY_MAX_BYTES } from '../canonical-identity.js';

/** A minimal proposal carrying only the fields PROPOSAL_KEYS admits. */
function proposal(overrides: Record<string, unknown> = {}) {
  return {
    proposalId: 'p-1',
    knowledgeKind: 'workflow_rule',
    deltaClass: 'new_concept',
    assertionClass: 'explicit_fact',
    statement: 'Duplicate reports are rejected within 24 hours.',
    dependencies: [],
    governingDecisionIds: [],
    state: 'candidate',
    reviewGroup: 'mechanical',
    provenance: {
      projectId: 'proj-1',
      evidenceId: 'ev-1',
      sourceDigest: 'a'.repeat(64),
      claimId: 'c-1',
      criterionId: 'crit-1',
      proofRole: 'primary',
    },
    ...overrides,
  } as never;
}

test('the same proposal and source class derive the same scope every time', () => {
  // Determinism is the whole point: a reserialized rerun of the same admitted
  // proposal must land on the existing record as a new version, not beside it.
  const a = deriveAdmissionScope(proposal(), 'prd_requirement');
  const b = deriveAdmissionScope(proposal(), 'prd_requirement');

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(a, b);
});

test('the local key is the statement under K3 normalization, not a fresh id', () => {
  // Deriving from the source binding would give a REVISED document a new key,
  // splitting one fact into two records. Deriving from what is asserted keeps
  // the identity with the claim, and leaves near-duplicates to the admission
  // classifier and its reviewer rather than inventing a merge here.
  const result = deriveAdmissionScope(proposal(), 'prd_requirement');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(
    result.scope.localKey,
    normalizeLookupKey('workflow_rule', 'Duplicate reports are rejected within 24 hours.'),
  );
});

test('the context comes from the accepted source class, not from the model', () => {
  // Source class is trusted lane input graded by K1 eligibility. Letting the
  // proposal choose its own context would let a model file a claim into any
  // context it named.
  const a = deriveAdmissionScope(proposal(), 'prd_requirement');
  const b = deriveAdmissionScope(proposal(), 'architecture');

  assert.equal(a.ok && b.ok, true);
  if (!a.ok || !b.ok) return;
  assert.notEqual(a.scope.contextId, b.scope.contextId);
  assert.match(a.scope.contextId, /^[A-Za-z0-9_.:-]{1,160}$/);
});

test('whitespace and unicode variants of one statement derive one identity', () => {
  // NFC + trim + whitespace collapse is K3's existing normalization law. If
  // this derivation did not reuse it, two spellings of the same sentence would
  // become two records that no later step could reconcile.
  const spaced = deriveAdmissionScope(
    proposal({ statement: '  Duplicate reports   are rejected within 24 hours.  ' }),
    'prd_requirement',
  );
  const plain = deriveAdmissionScope(proposal(), 'prd_requirement');

  assert.equal(spaced.ok && plain.ok, true);
  if (!spaced.ok || !plain.ok) return;
  assert.equal(spaced.scope.localKey, plain.scope.localKey);
});

test('a statement carrying a machine path or secret is refused, not sanitized', () => {
  // `hasForbiddenLookupText` already governs what may enter a lookup key.
  // Quietly stripping the forbidden part would put a mangled key in the
  // identity and lose the refusal that core rule 7 depends on.
  const result = deriveAdmissionScope(
    proposal({ statement: 'Config lives at C:\\Users\\ikhwan\\secrets.env' }),
    'architecture',
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'forbidden_lookup_text');
});

test('a statement that normalizes to nothing is refused', () => {
  const result = deriveAdmissionScope(proposal({ statement: '   ' }), 'architecture');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'local_key_invalid');
});

test('an oversized statement is refused rather than truncated into a new identity', () => {
  // Truncation would silently collapse two distinct long claims onto one key.
  const result = deriveAdmissionScope(
    proposal({ statement: 'x'.repeat(LOCAL_KEY_MAX_BYTES + 1) }),
    'architecture',
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'local_key_invalid');
});

test('an unknown source class is refused', () => {
  // The class set is the K1 eligibility vocabulary. An unrecognized value must
  // not fall through to a default context.
  const result = deriveAdmissionScope(proposal(), 'not_a_real_class' as never);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, 'source_class_invalid');
});
