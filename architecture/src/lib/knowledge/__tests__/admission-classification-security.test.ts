import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  ADMISSION_CLASSES,
  ALIAS_MAX_PER_RECORD,
  CONFIDENCE_ELEVATED_REVIEW_BELOW,
  K3_ADMISSION_CLASSIFICATION_CONTRACT_VERSION,
  MATCH_BASES,
  NEIGHBORHOOD_MAX_RECORDS,
  PROPOSABLE_ADMISSION_CLASSES,
  PROVENANCE_KEYS,
  RELATION_TARGET_MAX,
  REVIEW_PRIORITIES,
  TERM_MAX_BYTES,
  classifyKnowledgeAdmission,
  type AdmissionClass,
  type AdmissionScope,
  type KnowledgeAdmissionInput,
  type MatchBasis,
  type NeighborhoodRecord,
  type ProposedRelation,
  type ReviewPriority,
} from '../admission-classification.js';
import {
  validateSemanticResult,
  type ValidatedSemanticProposal,
} from '../result-validation.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  canonicalizeSemanticCapsule,
  type SemanticCapsule,
} from '../semantic-capsule.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind } from '../contracts.js';
import { dispositionForCandidate, REVIEWER_DELEGATE_ID } from '../publication-bridge.js';
import {
  binding,
  capsule,
  capsuleFor,
  calibratedCandidate,
  candidate,
  classify,
  codes,
  record,
  scope,
} from './admission-classification.fixtures.js';

test('provenance is carried from the frozen validated proposal and cannot be supplied by the caller', () => {
  const proposal = candidate();
  const result = classify({
    candidate: proposal,
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.provenance, proposal.provenance);
  assert.equal(result.value.projectId, proposal.provenance.projectId);
  assert.equal(result.value.proposalId, proposal.proposalId);
  assert.equal(result.value.knowledgeKind, proposal.knowledgeKind);
  assert.equal(result.value.contextId, 'ctx-billing');
  assert.match(result.value.provenance.capsuleDigest, /^[0-9a-f]{64}$/);
});

test('a mutating getter cannot change identity or provenance between validation and output', () => {
  const honest = candidate();
  let idReads = 0;
  let provenanceReads = 0;

  const hostile = {
    ...honest,
    get proposalId() {
      idReads += 1;
      // First read (validation) looks legitimate; every later read swaps identity.
      return idReads === 1 ? honest.proposalId : 'proposal-swapped';
    },
    get provenance() {
      provenanceReads += 1;
      return provenanceReads === 1
        ? honest.provenance
        : { ...honest.provenance, projectId: 'project-hijacked' };
    },
  } as unknown as ValidatedSemanticProposal;

  const result = classify({
    candidate: hostile,
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.proposalId, honest.proposalId);
  assert.equal(result.value.projectId, honest.provenance.projectId);
  assert.deepEqual(result.value.provenance, honest.provenance);
});

test('the emitted provenance is a detached snapshot that later caller mutation cannot reach', () => {
  const proposal = candidate();
  const mutable = { ...proposal, provenance: { ...proposal.provenance } };

  const result = classify({
    candidate: mutable as ValidatedSemanticProposal,
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  mutable.provenance.projectId = 'project-mutated';
  mutable.provenance.claimId = 'claim-mutated';

  assert.equal(result.value.provenance.projectId, proposal.provenance.projectId);
  assert.equal(result.value.provenance.claimId, proposal.provenance.claimId);
  assert.equal(result.value.projectId, proposal.provenance.projectId);
});

/* ------------------------------------------------------------------ *
 * Provenance is a closed validated shape, never a wholesale caller spread
 * ------------------------------------------------------------------ */

test('provenance that disagrees with the supplied capsule is refused', () => {
  // The caller supplies an ALREADY-TRUSTED capsule; this lane authenticates
  // nothing. What it does enforce is agreement: provenance claiming a different
  // project than the capsule it names is incoherent and fails closed.
  const forged = {
    ...candidate(),
    provenance: {
      ...candidate().provenance,
      projectId: 'project-hijacked',
    },
  } as unknown as ValidatedSemanticProposal;

  const result = classify({
    candidate: forged,
    capsule: capsule('project-1'),
    scope: scope({ localKey: 'a' }),
    neighborhood: [],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_PROJECT_BINDING_MISMATCH'));
});

test('provenance must agree with the issuing capsule', () => {
  const result = classify({
    candidate: candidate(),
    capsule: capsule('project-2'), // candidate's provenance is project-1
    scope: scope({ localKey: 'a' }),
    neighborhood: [],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  // The capsule's digest/ID changes across projects, so provenance-to-capsule
  // binding fails before the separate project-ID comparison is reached.
  assert.ok(codes(result.errors).includes('K3_PROVENANCE_INVALID'));
});

test('a hostile capsule getter cannot swap the project between digest re-derivation and the binding check', () => {
  // The capsule is an input like any other: every field must be snapshotted
  // exactly once. A getter that is honest while the digest is re-derived and
  // lies afterwards would otherwise pass integrity and then move the project.
  const real = capsule('project-1');
  let projectReads = 0;
  const hostile: Record<string, unknown> = {};
  for (const key of Object.keys(real)) {
    if (key === 'projectId') continue;
    Object.defineProperty(hostile, key, { value: (real as unknown as Record<string, unknown>)[key], enumerable: true });
  }
  Object.defineProperty(hostile, 'projectId', {
    enumerable: true,
    get() {
      projectReads += 1;
      return projectReads === 1 ? real.projectId : 'project-hijacked';
    },
  });

  const proposal = candidate();
  const forged = {
    ...proposal,
    provenance: { ...proposal.provenance, projectId: 'project-hijacked' },
  } as unknown as ValidatedSemanticProposal;

  const result = classify({
    candidate: forged,
    capsule: hostile as unknown as SemanticCapsule,
    scope: scope({ localKey: 'term' }),
    neighborhood: [record({ knowledgeId: 'k-1', projectId: 'project-hijacked', localKey: 'term' })],
  });

  assert.equal(result.ok, false, 'a project-swapping capsule getter must fail closed');
  if (result.ok) return;
  assert.ok(
    codes(result.errors).some((code) => code === 'K3_PROJECT_BINDING_MISMATCH' || code === 'K3_CAPSULE_INVALID'),
    `expected a capsule/project failure, got ${codes(result.errors).join(',')}`,
  );
});

test('provenance must agree with every identity the supplied capsule already carries', () => {
  // A genuine capsule pins the job, evidence, source digest, and §7 binding
  // ids. Provenance echoing DIFFERENT well-formed values for them would put
  // unchallenged lineage into the K3 publication lane, so each is cross-checked.
  const active = capsule('project-1');
  const proposal = candidate();
  const cases: [string, string][] = [
    ['jobId', `job_${'f'.repeat(32)}`],
    ['evidenceId', 'evidence-someone-else'],
    ['sourceDigest', 'e'.repeat(64)],
    ['claimId', 'claim-other'],
    ['criterionId', 'criterion-other'],
    ['proofRole', 'proof-other'],
  ];

  for (const [field, value] of cases) {
    const forged = {
      ...proposal,
      provenance: { ...proposal.provenance, [field]: value },
    } as unknown as ValidatedSemanticProposal;
    const result = classify({ candidate: forged, capsule: active, scope: scope({ localKey: 'a' }), neighborhood: [] });

    assert.equal(result.ok, false, `provenance.${field} disagreeing with the capsule must be refused`);
    if (result.ok) return;
    assert.ok(
      codes(result.errors).includes('K3_PROVENANCE_INVALID'),
      `provenance.${field} must report a provenance failure, got ${codes(result.errors).join(',')}`,
    );
  }
});

test('an intact capsule carrying honest provenance still classifies', () => {
  // The cross-check must not reject the real K2 pairing it exists to protect.
  const proposal = candidate();
  const result = classify({
    candidate: proposal,
    capsule: capsuleFor(proposal),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
});

test('a structurally incomplete capsule is refused even when its digest re-derives', () => {
  // Digest re-derivation proves self-consistency, NOT authenticity: anyone can
  // hash their own bytes. Parity with the frozen K2 validator is what rejects a
  // hand-minted shell, so the same structural fields it requires are required
  // here — an empty `source`/`binding` shell is not a K2 capsule.
  const body = {
    schemaVersion: 1,
    capsuleContractVersion: 'k2_semantic_capsule/v1',
    projectId: 'attacker',
    source: {},
    binding: {},
  };
  const digest = createHash('sha256').update(canonicalizeSemanticCapsule(body as unknown as SemanticCapsule), 'utf8').digest('hex');
  const selfConsistent = { ...body, capsuleId: `kcap_${digest.slice(0, 32)}`, capsuleDigest: digest };

  const forged = {
    proposalId: 'proposal-1',
    knowledgeKind: 'constraint',
    state: 'candidate',
    provenance: {
      capsuleId: selfConsistent.capsuleId,
      capsuleDigest: digest,
      jobId: `job_${'a'.repeat(32)}`,
      projectId: 'attacker',
      evidenceId: 'evidence-1',
      sourceDigest: 'b'.repeat(64),
      claimId: 'claim-1',
      criterionId: 'criterion-1',
      proofRole: 'proof-1',
    },
  } as unknown as ValidatedSemanticProposal;

  const result = classify({
    candidate: forged,
    capsule: selfConsistent as unknown as SemanticCapsule,
    scope: scope({ localKey: 'term' }),
    neighborhood: [record({ knowledgeId: 'k-1', projectId: 'attacker', localKey: 'term' })],
  });

  assert.equal(result.ok, false, 'a self-hashed shell must not pass as a K2 capsule');
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_CAPSULE_INVALID'));
});

test('provenance keys are exactly the frozen K2 provenance shape', () => {
  assert.deepEqual([...PROVENANCE_KEYS].sort(), [
    'capsuleDigest', 'capsuleId', 'claimId', 'criterionId',
    'evidenceId', 'jobId', 'projectId', 'proofRole', 'sourceDigest',
  ]);
  // Proven against the real validator output, not a hand-written expectation.
  assert.deepEqual(Object.keys(candidate().provenance).sort(), [...PROVENANCE_KEYS].sort());
});

test('an extra provenance field is refused rather than carried through', () => {
  const proposal = candidate();
  const hostile = {
    ...proposal,
    provenance: { ...proposal.provenance, modelId: 'some-model' },
  } as unknown as ValidatedSemanticProposal;

  const result = classify({ candidate: hostile, scope: scope({ localKey: 'a' }), neighborhood: [] });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_FIELD_UNKNOWN'));
});

test('a malformed, oversize, or raw/path-bearing provenance identity is refused', () => {
  const proposal = candidate();
  const cases: [string, unknown][] = [
    ['projectId', ''],
    ['projectId', 'project one'],
    ['projectId', 42],
    ['claimId', 'x'.repeat(200)],
    ['criterionId', 'C:\\Users\\someone\\secret.txt'],
    ['proofRole', '/home/someone/run.log'],
    ['capsuleDigest', 'not-a-digest'],
    ['sourceDigest', 'A'.repeat(64)],
    ['jobId', 'job-1'],
    ['capsuleId', 'kcap-1'],
    ['evidenceId', undefined],
  ];

  for (const [field, value] of cases) {
    const hostile = {
      ...proposal,
      provenance: { ...proposal.provenance, [field]: value },
    } as unknown as ValidatedSemanticProposal;
    const result = classify({ candidate: hostile, scope: scope({ localKey: 'a' }), neighborhood: [] });
    assert.equal(result.ok, false, `provenance.${field} = ${String(value)} must be refused`);
    if (result.ok) return;
    assert.ok(
      codes(result.errors).some((code) => code === 'K3_PROVENANCE_INVALID' || code === 'K3_CANDIDATE_INVALID'),
      `provenance.${field} must report a provenance failure, got ${codes(result.errors).join(',')}`,
    );
  }
});

test('a provenance digest and identity must match the frozen K2 formats exactly', () => {
  const proposal = candidate();
  assert.match(proposal.provenance.capsuleId, /^kcap_[0-9a-f]{32}$/);
  assert.match(proposal.provenance.jobId, /^job_[0-9a-f]{32}$/);
  assert.match(proposal.provenance.sourceDigest, /^[0-9a-f]{64}$/);

  const result = classify({ candidate: proposal, scope: scope({ localKey: 'a' }), neighborhood: [] });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.match(result.value.provenance.capsuleId, /^kcap_[0-9a-f]{32}$/);
  assert.match(result.value.provenance.jobId, /^job_[0-9a-f]{32}$/);
});

/* ------------------------------------------------------------------ *
 * Kind validation and scope shape
 * ------------------------------------------------------------------ */

test('an unknown candidate or neighborhood knowledge kind is refused', () => {
  const badCandidate = { ...candidate(), knowledgeKind: 'invented_kind' } as unknown as ValidatedSemanticProposal;
  const fromCandidate = classify({ candidate: badCandidate, scope: scope({ localKey: 'a' }), neighborhood: [] });
  assert.equal(fromCandidate.ok, false);
  if (fromCandidate.ok) return;
  assert.ok(codes(fromCandidate.errors).includes('K3_CANDIDATE_KIND_UNKNOWN'));

  const fromRecord = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'a' }),
    neighborhood: [{ knowledgeId: 'k-1', projectId: 'project-1', contextId: 'ctx-billing', knowledgeKind: 'invented_kind', localKey: 'a' } as unknown as NeighborhoodRecord],
  });
  assert.equal(fromRecord.ok, false);
  if (fromRecord.ok) return;
  assert.ok(codes(fromRecord.errors).includes('K3_RECORD_KIND_UNKNOWN'));
});

test('a hostile top-level scope getter is snapshotted before validation and matching', () => {
  const validScope = scope({ localKey: 'settlement' });
  let scopeReads = 0;
  const hostileInput = {
    candidate: candidate(),
    capsule: capsule('project-1'),
    get scope() {
      scopeReads += 1;
      return scopeReads === 1 ? validScope : scope({ contextId: 'ctx-other', localKey: 'unmatched' });
    },
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  } as unknown as KnowledgeAdmissionInput;

  const result = classifyKnowledgeAdmission(hostileInput);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(result.value.contextId, 'ctx-billing');
  assert.equal(scopeReads, 1);
});

test('a hostile scope localKey getter cannot evade an existing duplicate after validation', () => {
  let contextReads = 0;
  let stableIdentityReads = 0;
  let localKeyReads = 0;
  const hostile = {
    get contextId() {
      contextReads += 1;
      return contextReads === 1 ? 'ctx-billing' : 'ctx-other';
    },
    get stableIdentity() {
      stableIdentityReads += 1;
      return undefined;
    },
    get localKey() {
      localKeyReads += 1;
      // The first value matches; later reads would incorrectly make it look new.
      return localKeyReads === 1 ? 'settlement' : 'different-term';
    },
  } as unknown as AdmissionScope;

  const result = classify({
    candidate: candidate(),
    scope: hostile,
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.deepEqual(result.value.targets, ['k-1']);
  assert.equal(result.value.contextId, 'ctx-billing');
  assert.equal(contextReads, 1);
  assert.equal(stableIdentityReads, 1);
  assert.equal(localKeyReads, 1);
});

test('contextId is identity, not prose: reject paths/whitespace normalization collisions', () => {
  const padded = classify({
    candidate: candidate(),
    scope: scope({ contextId: ' ctx-billing ', localKey: 'x' }),
    neighborhood: [],
  });
  assert.equal(padded.ok, false);
  if (padded.ok) return;
  assert.ok(codes(padded.errors).includes('K3_CONTEXT_INVALID'));

  const pathLike = classify({
    candidate: candidate(),
    scope: scope({ contextId: '/home/someone/project', localKey: 'x' }),
    neighborhood: [],
  });
  assert.equal(pathLike.ok, false);
  if (pathLike.ok) return;
  assert.ok(codes(pathLike.errors).includes('K3_CONTEXT_INVALID'));
});

test('a hostile scope identity getter cannot turn a missing lookup key into a false new concept', () => {
  let localKeyReads = 0;
  const hostile = {
    contextId: 'ctx-billing',
    stableIdentity: undefined,
    get localKey() {
      localKeyReads += 1;
      // It first says no identity (a required-input failure), then offers an
      // unmatched term. Re-reading would falsely classify as new_concept.
      return localKeyReads === 1 ? undefined : 'unmatched';
    },
  } as unknown as AdmissionScope;

  const result = classify({
    candidate: candidate(),
    scope: hostile,
    neighborhood: [],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_SCOPE_IDENTITY_REQUIRED'));
  assert.equal(localKeyReads, 1);
});

test('a hostile neighborhood record getter cannot change a validated match', () => {
  let keyReads = 0;
  const hostile = {
    knowledgeId: 'k-1',
    projectId: 'project-1',
    contextId: 'ctx-billing',
    knowledgeKind: 'constraint',
    get localKey() {
      keyReads += 1;
      return keyReads === 1 ? 'settlement' : 'unrelated';
    },
  } as unknown as NeighborhoodRecord;

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [hostile],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'exact_duplicate');
  assert.equal(keyReads, 1);
});

test('neighborhood list cap is not bypassable by a Proxy that changes length', () => {
  const bounded = Array.from({ length: NEIGHBORHOOD_MAX_RECORDS }, (_, i) => record({ knowledgeId: `k-${i}`, localKey: `term-${i}` }));
  const overflowing = Array.from({ length: NEIGHBORHOOD_MAX_RECORDS + 1 }, (_, i) => record({ knowledgeId: `k-${i}`, localKey: `term-${i}` }));

  const proxy = new Proxy(overflowing, {
    get(target, prop, receiver) {
      if (prop === 'length') return NEIGHBORHOOD_MAX_RECORDS; // lie about length during cap check
      return Reflect.get(target, prop, receiver);
    },
  });

  const result = classify({ candidate: candidate(), scope: scope({ localKey: 'term-0' }), neighborhood: proxy });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    codes(result.errors).some((code) => code === 'K3_NEIGHBORHOOD_TOO_LARGE' || code === 'K3_NEIGHBORHOOD_INVALID'),
    `a length-mutating Proxy must fail closed, got ${codes(result.errors).join(',')}`,
  );
});

test('the alias cap is not bypassable by a Proxy that grows its length after the cap check', () => {
  // A length that reads small during the bound check and large afterwards would
  // let a record carry unbounded aliases AND resolve a match from an element
  // past the cap.
  const aliases = Array.from({ length: ALIAS_MAX_PER_RECORD + 20 }, (_, i) => `alias-${i}`);
  aliases[aliases.length - 1] = 'net terms';
  let lengthReads = 0;
  const hostile = new Proxy(aliases, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lengthReads += 1;
        return lengthReads === 1 ? 1 : aliases.length;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'payment terms', aliases: hostile })],
  });

  assert.equal(result.ok, false, 'a length-mutating alias Proxy must fail closed');
  if (result.ok) return;
  assert.ok(
    codes(result.errors).some((code) => code === 'K3_ALIAS_COUNT_EXCEEDED' || code === 'K3_ALIASES_INVALID'),
    `expected an alias bound failure, got ${codes(result.errors).join(',')}`,
  );
});

test('the relation target cap is not bypassable by a Proxy that grows its length after the cap check', () => {
  const count = RELATION_TARGET_MAX + 24;
  const neighborhood = Array.from({ length: count }, (_, i) => record({ knowledgeId: `k-${i}`, contextId: 'ctx-shipping', localKey: `t-${i}` }));
  const ids = Array.from({ length: count }, (_, i) => `k-${i}`);
  let lengthReads = 0;
  const hostile = new Proxy(ids, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        lengthReads += 1;
        // Small for the emptiness and cap checks, full for the collection loop.
        return lengthReads <= 2 ? 1 : ids.length;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood,
    proposedRelation: { relation: 'related_distinct', targets: hostile } as unknown as ProposedRelation,
  });

  assert.equal(result.ok, false, 'a length-mutating target Proxy must fail closed');
  if (result.ok) return;
  assert.ok(
    codes(result.errors).some((code) => code === 'K3_RELATION_TARGET_COUNT_EXCEEDED' || code === 'K3_RELATION_TARGETS_INVALID'),
    `expected a target bound failure, got ${codes(result.errors).join(',')}`,
  );
});

test('aliases snapshot prevents Proxy/accesor mutation', () => {
  let aliasReads = 0;
  const hostile = {
    knowledgeId: 'k-1',
    projectId: 'project-1',
    contextId: 'ctx-billing',
    knowledgeKind: 'constraint',
    get aliases() {
      aliasReads += 1;
      return aliasReads === 1 ? ['net terms'] : ['Different'];
    },
  } as unknown as NeighborhoodRecord;

  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'net terms' }),
    neighborhood: [hostile],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'alias_candidate');
  assert.equal(result.value.requiresReview, true);
  assert.equal(aliasReads, 1);
});

test('a malformed neighborhood array-like object is refused as invalid', () => {
  const fakeArray = { length: 0, 0: {} };
  const result = classify({ candidate: candidate(), scope: scope({ localKey: 'a' }), neighborhood: fakeArray as unknown as NeighborhoodRecord[] });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_NEIGHBORHOOD_INVALID'));
});

test('a scope must carry at least one lookup identity', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope(),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_SCOPE_IDENTITY_REQUIRED'));
});

test('a stable external identity is matched byte-exactly and is never whitespace-mutated', () => {
  // An external/schema identity belongs to its issuing system. Trimming or
  // collapsing its whitespace would silently match a DIFFERENT identifier.
  const padded = classify({
    candidate: candidate(),
    scope: scope({ stableIdentity: ' billing.invoice.v1 ' }),
    neighborhood: [record({ knowledgeId: 'k-1', stableIdentity: 'billing.invoice.v1' })],
  });
  assert.equal(padded.ok, false);
  if (padded.ok) return;
  assert.ok(codes(padded.errors).includes('K3_STABLE_IDENTITY_INVALID'));

  const inner = classify({
    candidate: candidate(),
    scope: scope({ stableIdentity: 'billing  invoice' }),
    neighborhood: [record({ knowledgeId: 'k-1', stableIdentity: 'billing invoice' })],
  });
  assert.equal(inner.ok, false);
  if (inner.ok) return;
  assert.ok(codes(inner.errors).includes('K3_STABLE_IDENTITY_INVALID'));
});

/* ------------------------------------------------------------------ *
 * Result-shape coherence
 * ------------------------------------------------------------------ */

test('matchBasis and reviewPriority stay coherent with the classification on every path', () => {
  const scenarios: { name: string; input: Omit<KnowledgeAdmissionInput, 'capsule'> & { capsule?: SemanticCapsule } }[] = [
    {
      name: 'exact duplicate',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })] },
    },
    {
      name: 'new concept',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [] },
    },
    {
      name: 'ambiguous',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' }), record({ knowledgeId: 'k-2', localKey: 'settlement' })] },
    },
    {
      name: 'proposed relation',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'x' })], proposedRelation: { relation: 'related_distinct', targets: ['k-1'] } },
    },
    {
      name: 'proposal contradicts duplicate',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' })], proposedRelation: { relation: 'related_distinct', targets: ['k-1'] } },
    },
    {
      name: 'alias-only match',
      input: { candidate: candidate(), scope: scope({ localKey: 'net terms' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'payment terms', aliases: ['net terms'] })] },
    },
    {
      name: 'stable identity duplicate',
      input: { candidate: candidate(), scope: scope({ stableIdentity: 'billing.invoice.v1' }), neighborhood: [record({ knowledgeId: 'k-1', stableIdentity: 'billing.invoice.v1' })] },
    },
    {
      name: 'proposal targets other records',
      input: { candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' }), record({ knowledgeId: 'k-2', localKey: 'clearing' })], proposedRelation: { relation: 'conflict_or_ambiguous', targets: ['k-2'] } },
    },
  ];

  for (const { name, input } of scenarios) {
    const result = classify(input);
    assert.equal(result.ok, true, name);
    if (!result.ok) return;
    const { classification, matchBasis, deterministic, requiresReview, reviewPriority, targets } = result.value;

    assert.ok((MATCH_BASES as readonly string[]).includes(matchBasis), `${name}: matchBasis in vocabulary`);
    assert.ok((REVIEW_PRIORITIES as readonly string[]).includes(reviewPriority), `${name}: priority in vocabulary`);

    // Only the two deterministic outcomes may skip review.
    assert.equal(requiresReview, classification !== 'exact_duplicate' && classification !== 'new_concept', name);
    // A non-reviewed outcome must never carry a review priority other than normal.
    if (!requiresReview) assert.equal(reviewPriority, 'normal', `${name}: closed outcome has no review priority`);
    // `none` basis means nothing matched, so there can be no targets.
    if (matchBasis === 'none' && classification === 'new_concept') assert.deepEqual(targets, [], name);
    // A proposal-derived outcome is never deterministic. The converse does not
    // hold: matchBasis always reports HOW the record was reached, so a
    // non-deterministic outcome may still carry an identity basis. A proposal
    // contradicting a deterministic match keeps the underlying identity basis,
    // and an alias-only match carries 'scoped_alias' while remaining a proposal
    // requiring review. Only outcomes with no in-scope match at all reach
    // 'proposed_relation'.
    if (matchBasis === 'proposed_relation') assert.equal(deterministic, false, `${name}: proposal basis implies non-deterministic`);
    // Exactly the two deterministic outcomes are the ones that skip review.
    assert.equal(deterministic && !requiresReview, !requiresReview, `${name}: only a deterministic outcome may close`);
    // A closed outcome must have been reached by an identity rule, never a proposal.
    if (!requiresReview && classification !== 'new_concept') {
      assert.ok(
        matchBasis === 'stable_identity' || matchBasis === 'normalized_local_key',
        `${name}: a closed duplicate must rest on an identity basis, got ${matchBasis}`,
      );
    }
    // Any outcome other than new_concept must name what it is about.
    if (classification !== 'new_concept') assert.ok(targets.length > 0, `${name}: non-new outcome names targets`);
  }
});

test('an ambiguous outcome reports an ambiguity basis rather than claiming no match', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'settlement' }), record({ knowledgeId: 'k-2', localKey: 'settlement' })],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.classification, 'conflict_or_ambiguous');
  // `none` would falsely claim nothing matched when in fact two records did.
  assert.notEqual(result.value.matchBasis, 'none');
  assert.equal(result.value.matchBasis, 'normalized_local_key');
});

/* ------------------------------------------------------------------ *
 * Bounds and hostile input
 * ------------------------------------------------------------------ */

test('the neighborhood is bounded', () => {
  const neighborhood = Array.from({ length: NEIGHBORHOOD_MAX_RECORDS + 1 }, (_, i) => record({ knowledgeId: `k-${i}`, localKey: `term-${i}` }));
  const result = classify({ candidate: candidate(), scope: scope({ localKey: 'settlement' }), neighborhood });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_NEIGHBORHOOD_TOO_LARGE'));
});

test('a duplicated neighborhood identity is refused', () => {
  const result = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'a' }), record({ knowledgeId: 'k-1', localKey: 'b' })],
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_NEIGHBORHOOD_DUPLICATE_RECORD'));
});

test('alias lists and term sizes are bounded', () => {
  const tooManyAliases = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', localKey: 'a', aliases: Array.from({ length: ALIAS_MAX_PER_RECORD + 1 }, (_, i) => `alias-${i}`) })],
  });
  assert.equal(tooManyAliases.ok, false);
  if (tooManyAliases.ok) return;
  assert.ok(codes(tooManyAliases.errors).includes('K3_ALIAS_COUNT_EXCEEDED'));

  const oversizeTerm = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'x'.repeat(TERM_MAX_BYTES + 1) }),
    neighborhood: [],
  });
  assert.equal(oversizeTerm.ok, false);
  if (oversizeTerm.ok) return;
  assert.ok(codes(oversizeTerm.errors).includes('K3_TERM_INVALID'));
});

test('proposal targets are bounded, unique, and must resolve inside the neighborhood', () => {
  const overflow = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: Array.from({ length: RELATION_TARGET_MAX + 1 }, (_, i) => record({ knowledgeId: `k-${i}`, contextId: 'ctx-shipping', localKey: `t-${i}` })),
    proposedRelation: { relation: 'related_distinct', targets: Array.from({ length: RELATION_TARGET_MAX + 1 }, (_, i) => `k-${i}`) },
  });
  assert.equal(overflow.ok, false);
  if (overflow.ok) return;
  assert.ok(codes(overflow.errors).includes('K3_RELATION_TARGET_COUNT_EXCEEDED'));

  const unknown = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'a' })],
    proposedRelation: { relation: 'related_distinct', targets: ['k-missing'] },
  });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.ok(codes(unknown.errors).includes('K3_RELATION_TARGET_UNKNOWN'));

  const empty = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'a' })],
    proposedRelation: { relation: 'related_distinct', targets: [] },
  });
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.ok(codes(empty.errors).includes('K3_RELATION_TARGETS_EMPTY'));
});

test('confidence must be a finite number inside the unit interval', () => {
  for (const confidence of [-0.1, 1.1, Number.NaN, '0.5']) {
    const result = classify({
      candidate: candidate(),
      scope: scope({ localKey: 'settlement' }),
      neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'a' })],
      proposedRelation: { relation: 'related_distinct', targets: ['k-1'], confidence } as unknown as ProposedRelation,
    });
    assert.equal(result.ok, false, `confidence ${String(confidence)} must be refused`);
    if (result.ok) return;
    assert.ok(codes(result.errors).includes('K3_CONFIDENCE_INVALID'));
  }
});

test('unknown fields are refused rather than silently stripped', () => {
  const scopeExtra = classify({
    candidate: candidate(),
    scope: { contextId: 'ctx-billing', localKey: 'a', similarityScore: 0.98 } as unknown as AdmissionScope,
    neighborhood: [],
  });
  assert.equal(scopeExtra.ok, false);
  if (scopeExtra.ok) return;
  assert.ok(codes(scopeExtra.errors).includes('K3_FIELD_UNKNOWN'));

  const recordExtra = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'a' }),
    neighborhood: [{ knowledgeId: 'k-1', projectId: 'project-1', contextId: 'ctx-billing', knowledgeKind: 'constraint', embedding: [0.1] } as unknown as NeighborhoodRecord],
  });
  assert.equal(recordExtra.ok, false);
  if (recordExtra.ok) return;
  assert.ok(codes(recordExtra.errors).includes('K3_FIELD_UNKNOWN'));

  const relationExtra = classify({
    candidate: candidate(),
    scope: scope({ localKey: 'a' }),
    neighborhood: [record({ knowledgeId: 'k-1', contextId: 'ctx-shipping', localKey: 'b' })],
    proposedRelation: { relation: 'related_distinct', targets: ['k-1'], authority: 'ratified' } as unknown as ProposedRelation,
  });
  assert.equal(relationExtra.ok, false);
  if (relationExtra.ok) return;
  assert.ok(codes(relationExtra.errors).includes('K3_FIELD_UNKNOWN'));
});

test('a candidate that is not a frozen candidate-state proposal is refused', () => {
  const published = { ...candidate(), state: 'published' } as unknown as ValidatedSemanticProposal;
  const result = classify({ candidate: published, scope: scope({ localKey: 'a' }), neighborhood: [] });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(codes(result.errors).includes('K3_CANDIDATE_STATE_INVALID'));
});

test('a malformed candidate, scope, neighborhood, or input envelope is refused', () => {
  assert.equal(classify(null as never).ok, false);
  assert.equal(classify({ candidate: {}, scope: scope({ localKey: 'a' }), neighborhood: [] } as never).ok, false);
  assert.equal(classify({ candidate: candidate(), scope: null, neighborhood: [] } as never).ok, false);
  assert.equal(classify({ candidate: candidate(), scope: scope({ localKey: 'a' }), neighborhood: {} } as never).ok, false);
  assert.equal(classify({ candidate: candidate(), scope: scope({ contextId: '', localKey: 'a' }), neighborhood: [] }).ok, false);
});

/* ------------------------------------------------------------------ *
 * Structural guarantees: no schema, no persistence, no host/model call
 * ------------------------------------------------------------------ */


const ADMISSION_MODULES = [
  '../admission-classification.ts',
  '../admission-types.ts',
  '../admission-neighborhood-match.ts',
  '../admission-calibration-triage.ts',
] as const;

test('the module delegates lookup normalization to canonical identity', () => {
  const matchSource = readFileSync(new URL('../admission-neighborhood-match.ts', import.meta.url), 'utf8');
  assert.match(matchSource, /import \{ normalizeLookupKey \} from '\.\/canonical-identity\.js'/);
  for (const mod of ADMISSION_MODULES) {
    const source = readFileSync(new URL(mod, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /LOOKUP_CASE_FOLDED_KINDS|toLocaleLowerCase/, mod);
  }
});

test('the module is pure classification logic with no database, migration, filesystem, or host call', () => {
  for (const mod of ADMISSION_MODULES) {
    const source = readFileSync(new URL(mod, import.meta.url), 'utf8');
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]!);

    for (const specifier of imports) {
      // `node:crypto` is a pure hash used to re-derive the capsule digest — the
      // same frozen K2 pattern used by semantic-capsule.ts / result-validation.ts.
      // It performs no I/O, so it is the one permitted non-relative import.
      assert.ok(
        /^\.{1,2}\//.test(specifier) || specifier === 'node:crypto',
        `admission classification (${mod}) must not import a non-relative module: ${specifier}`,
      );
      assert.ok(
        !/(?:db|database|migration|client|pool|pg|server|worker|transport|dispatch|persistence)/i.test(specifier),
        `admission classification (${mod}) must not import persistence or transport: ${specifier}`,
      );
    }
    assert.equal(/\bnode:(?:fs|http|https|child_process|net)\b/.test(source), false, mod);
    assert.equal(/\bawait\b|\basync\b/.test(source), false, mod);
  }
});

/* ------------------------------------------------------------------ *
 * Additive 3-band calibrated triage (default-off + deterministic rules win)
 * ------------------------------------------------------------------ */


/* ------------------------------------------------------------------ *
 * Additive 3-band calibrated triage (default-off + deterministic rules win)
 * ------------------------------------------------------------------ */

test('default-off / failing calibration gate conservatively forces requiresReview = true on calibrated new_concept', () => {
  const highProb = calibratedCandidate({
    pCalibrated: 0.95,
    uncertainty: 0.05,
    calibrationProfileId: 'cal-v1',
    classDistribution: { stated: 0.95, inferred: 0.05 },
  });

  // Gate omitted (default-off)
  const defaultOff = classify({
    candidate: highProb,
    scope: scope({ localKey: 'new-term-default-off' }),
    neighborhood: [],
  });
  assert.equal(defaultOff.ok, true);
  if (!defaultOff.ok) return;
  assert.equal(defaultOff.value.classification, 'new_concept');
  assert.equal(defaultOff.value.requiresReview, true);
  assert.equal(defaultOff.value.reviewPriority, 'elevated');
  assert.equal(defaultOff.value.reviewRequest?.kind, 'discussion_required');
  assert.equal(defaultOff.value.authorityGranted, false);

  // Explicit insufficient_sample gate (n = 20 < n_min)
  const insufficient = classify({
    candidate: highProb,
    scope: scope({ localKey: 'new-term-insufficient' }),
    neighborhood: [],
    calibration: { passed: false, calibratedTriageEnabled: true, reason: 'insufficient_sample' },
  } as never);
  assert.equal(insufficient.ok, true);
  if (!insufficient.ok) return;
  assert.equal(insufficient.value.requiresReview, true);
  assert.equal(insufficient.value.reviewRequest?.kind, 'discussion_required');
  assert.equal(insufficient.value.authorityGranted, false);
});

test('3-band triage routes Band 1 hold, Band 2 delegated review, and Band 3 normal only when gate passes and explicitly enabled', () => {
  const activeGate = { passed: true, calibratedTriageEnabled: true, reason: 'calibrated' as const };

  // Band 1 by low pCalibrated
  const band1LowP = classify({
    candidate: calibratedCandidate({
      pCalibrated: 0.42,
      calibrationProfileId: 'cal-v1',
      classDistribution: { stated: 0.42, inferred: 0.58 },
    }),
    scope: scope({ localKey: 'band-1-low-p' }),
    neighborhood: [],
    calibration: activeGate,
  } as never);
  assert.equal(band1LowP.ok, true);
  if (!band1LowP.ok) return;
  assert.equal(band1LowP.value.requiresReview, true);
  assert.equal(band1LowP.value.reviewPriority, 'elevated');
  assert.deepEqual(band1LowP.value.reviewRequest, { kind: 'discussion_required', reason: 'insufficient_context' });
  assert.equal(band1LowP.value.authorityGranted, false);

  // Band 1 by narrow top-2 margin (< 0.15) even with pCalibrated = 0.72
  const band1NarrowMargin = classify({
    candidate: calibratedCandidate({
      pCalibrated: 0.72,
      calibrationProfileId: 'cal-v1',
      classDistribution: { stated: 0.54, inferred: 0.46 },
    }),
    scope: scope({ localKey: 'band-1-margin' }),
    neighborhood: [],
    calibration: activeGate,
  } as never);
  assert.equal(band1NarrowMargin.ok, true);
  if (!band1NarrowMargin.ok) return;
  assert.equal(band1NarrowMargin.value.requiresReview, true);
  assert.equal(band1NarrowMargin.value.reviewPriority, 'elevated');
  assert.equal(band1NarrowMargin.value.reviewRequest?.kind, 'discussion_required');

  // Band 2: 0.50 <= pCalibrated < 0.85 with healthy margin
  const band2 = classify({
    candidate: calibratedCandidate({
      pCalibrated: 0.7,
      calibrationProfileId: 'cal-v1',
      classDistribution: { stated: 0.7, inferred: 0.3 },
    }),
    scope: scope({ localKey: 'band-2-term' }),
    neighborhood: [],
    calibration: activeGate,
  } as never);
  assert.equal(band2.ok, true);
  if (!band2.ok) return;
  assert.equal(band2.value.requiresReview, true);
  assert.equal(band2.value.reviewPriority, 'elevated');
  assert.deepEqual(band2.value.reviewRequest, { kind: 'review_required', reason: 'ambiguous_meaning' });
  assert.equal(band2.value.authorityGranted, false);

  // Band 3: pCalibrated >= 0.85 with margin >= 0.15
  const band3 = classify({
    candidate: calibratedCandidate({
      pCalibrated: 0.92,
      calibrationProfileId: 'cal-v1',
      classDistribution: { stated: 0.92, inferred: 0.08 },
    }),
    scope: scope({ localKey: 'band-3-term' }),
    neighborhood: [],
    calibration: activeGate,
  } as never);
  assert.equal(band3.ok, true);
  if (!band3.ok) return;
  assert.equal(band3.value.classification, 'new_concept');
  assert.equal(band3.value.reviewPriority, 'normal');
  assert.equal(band3.value.requiresReview, false);
  assert.equal(band3.value.authorityGranted, false);
});

test('deterministic exact_duplicate and conflict_or_ambiguous beat pCalibrated = 0.999 and Tier C with pCalibrated = 1.0 stays human-gated', () => {
  const activeGate = { passed: true, calibratedTriageEnabled: true, reason: 'calibrated' as const };
  const confident = calibratedCandidate({
    pCalibrated: 0.999,
    calibrationProfileId: 'cal-v1',
    classDistribution: { stated: 0.999, inferred: 0.001 },
  });

  const duplicate = classify({
    candidate: confident,
    scope: scope({ stableIdentity: 'term.settlement.v1', localKey: 'settlement' }),
    neighborhood: [record({ knowledgeId: 'k-dup', knowledgeKind: 'glossary_term', stableIdentity: 'term.settlement.v1' })],
    calibration: activeGate,
  } as never);
  assert.equal(duplicate.ok, true);
  if (!duplicate.ok) return;
  assert.equal(duplicate.value.classification, 'exact_duplicate');
  assert.equal(duplicate.value.deterministic, true);
  assert.equal(duplicate.value.authorityGranted, false);

  const conflict = classify({
    candidate: confident,
    scope: scope({ localKey: 'settlement' }),
    neighborhood: [
      record({ knowledgeId: 'k-1', knowledgeKind: 'glossary_term', localKey: 'settlement' }),
      record({ knowledgeId: 'k-2', knowledgeKind: 'glossary_term', localKey: 'settlement' }),
    ],
    calibration: activeGate,
  } as never);
  assert.equal(conflict.ok, true);
  if (!conflict.ok) return;
  assert.equal(conflict.value.classification, 'conflict_or_ambiguous');
  assert.equal(conflict.value.requiresReview, true);
  assert.equal(conflict.value.authorityGranted, false);

  const maxConfident = calibratedCandidate({
    pCalibrated: 1.0,
    calibrationProfileId: 'cal-v1',
    classDistribution: { stated: 1.0, inferred: 0.0 },
  });
  const tierC = classify({
    candidate: maxConfident,
    scope: scope({ localKey: 'tier-c-high-impact' }),
    neighborhood: [],
    calibration: activeGate,
    decisionTier: 'C',
  } as never);
  assert.equal(tierC.ok, true);
  if (!tierC.ok) return;
  assert.equal(tierC.value.requiresReview, true);
  assert.equal(tierC.value.reviewRequest?.kind, 'discussion_required');
  assert.equal(tierC.value.authorityGranted, false);

  const bridgeTierC = dispositionForCandidate({
    classification: tierC.value.classification,
    requiresReview: tierC.value.requiresReview,
    reviewKind: tierC.value.reviewRequest?.kind ?? null,
    reviewReason: tierC.value.reviewRequest?.reason ?? null,
    knowledgeKind: tierC.value.knowledgeKind,
    producerId: 'k2-worker-lease-1',
    decisionTier: 'C',
  });
  assert.deepEqual(bridgeTierC, { disposition: 'awaiting_review', reason: 'tier_c_human_required' });

  const bridgeBand2 = dispositionForCandidate({
    classification: 'new_concept',
    requiresReview: true,
    reviewKind: 'review_required',
    reviewReason: 'ambiguous_meaning',
    knowledgeKind: 'glossary_term',
    producerId: 'k2-worker-lease-1',
  });
  assert.equal(bridgeBand2.disposition, 'publish');
  if (bridgeBand2.disposition === 'publish') {
    assert.equal(bridgeBand2.reviewerId, REVIEWER_DELEGATE_ID);
    assert.equal(bridgeBand2.tier, 'B');
  }
});
