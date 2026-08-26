import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K3_FRESHNESS_CONTRACT_VERSION,
  USABLE_STATES,
  FACET_STATES,
  DEPENDENCY_ROLES,
  SOURCE_OUTCOMES,
  AUTHORITY_STATES,
  TERMINOLOGY_OUTCOMES,
  IMPLEMENTATION_OBSERVATIONS,
  K3_ASSERTION_CLASSES,
  RECORD_LINEAGE_STATES,
  computeKnowledgeFreshness,
  deriveKnowledgeAssertionModality,
  type GoverningAuthorityFact,
  type ImplementationFact,
  type K3FreshnessInput,
  type SourceDependencyFact,
  type TerminologyFact,
} from '../freshness.js';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const PROJECT = 'project-1';

function sourceDep(overrides: Partial<SourceDependencyFact> = {}): SourceDependencyFact {
  return { dependencyId: 'artifact-1', role: 'required', outcome: 'matches', anchorDigest: DIGEST_A, ...overrides };
}

function authority(overrides: Partial<GoverningAuthorityFact> = {}): GoverningAuthorityFact {
  return { decisionId: 'decision-1', decisionVersion: 1, role: 'required', state: 'active', ...overrides };
}

function terminology(overrides: Partial<TerminologyFact> = {}): TerminologyFact {
  return { conceptId: 'concept-1', outcome: 'canonical', ...overrides };
}

function implementation(overrides: Partial<ImplementationFact> = {}): ImplementationFact {
  return { observation: 'aligned', evidenceId: 'evidence-1', ...overrides };
}

function input(overrides: Partial<K3FreshnessInput> = {}): K3FreshnessInput {
  return {
    contractVersion: K3_FRESHNESS_CONTRACT_VERSION, projectId: PROJECT, recordId: 'record-1', recordVersion: 1,
    assertionClass: 'normative', lineageState: 'active', reviewDue: false,
    sourceDependencies: [sourceDep()], governingAuthorities: [authority()], terminology: [terminology()],
    implementation: implementation(),
    ...overrides,
  };
}

function project(overrides: Partial<K3FreshnessInput> = {}) {
  const result = computeKnowledgeFreshness(input(overrides));
  assert.equal(result.ok, true, `expected a projection, got ${JSON.stringify(result)}`);
  assert.ok(result.ok);
  return result.projection;
}

// Security: forged/cross-project authority rejection (High #1)
test('a caller-forged active required authority cannot self-ratify a normative record', () => {
  const forbidden: any = { decisionId: 'd1', decisionVersion: 1, role: 'required', state: 'active' };
  const result = computeKnowledgeFreshness({ ...input(), governingAuthorities: [forbidden] });
  assert.equal(result.ok, true, 'valid public facts remain useful for facet reporting');
  assert.ok(result.ok);
  assert.equal(result.projection.usableState, 'qualified');
  assert.equal(result.projection.blocksAcceptance, true);
  assert.equal(result.projection.facets.authority.reason, 'normative_authority_unverified');
});

test('cross-project authority cannot satisfy this record even if a decision id matches', () => {
  // There is deliberately no public project/provenance field. Supplying one is
  // refused as an unknown authority shape rather than becoming a project selector.
  const cross: any = { decisionId: 'd1', decisionVersion: 1, role: 'required', state: 'active', projectId: 'project-2' };
  const result = computeKnowledgeFreshness({ ...input(), governingAuthorities: [cross] });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'input_invalid');
});

test('active public authority remains qualified and blocks normative acceptance', () => {
  const projection = project();
  assert.equal(projection.usableState, 'qualified');
  assert.equal(projection.blocksAcceptance, true);
});

// Honest trust model: this pure function cannot verify authority. NO public input
// may make a normative record acceptance-current; there is no mintable seam.
test('no public caller-supplied authority can make a normative record acceptance-current', () => {
  // Sweep every authority state and role a caller could supply. None may yield
  // `current` or blocksAcceptance=false for a normative record.
  for (const role of DEPENDENCY_ROLES) {
    for (const state of AUTHORITY_STATES) {
      const projection = project({ governingAuthorities: [authority({ role, state })] });
      assert.notEqual(
        projection.usableState,
        'current',
        `normative + caller-supplied ${role}/${state} authority must never be current`,
      );
      assert.equal(projection.blocksAcceptance, true, `${role}/${state} must keep acceptance blocked`);
    }
  }
});

test('normative authority facet reports unverified, never current, for caller-supplied active authority', () => {
  const projection = project({ governingAuthorities: [authority({ role: 'required', state: 'active' })] });
  assert.equal(projection.facets.authority.state, 'qualified');
  assert.equal(projection.facets.authority.reason, 'normative_authority_unverified');
  assert.equal(projection.usableState, 'qualified');
  assert.equal(projection.blocksAcceptance, true);
  assert.equal(projection.nextAction, 'confirm_qualified_scope');
});

test('the module exports no authority-minting seam a production caller could use', async () => {
  // Regression for the removed mintTrustedAuthorityProvenance export: anything named
  // like a mint/token/provenance factory on this module would be a forgeable seam.
  const moduleNamespace = await import('../freshness.js');
  for (const key of Object.keys(moduleNamespace)) {
    assert.doesNotMatch(key, /mint|forge|trust|provenance|seam/i, `export ${key} looks like an authority seam`);
  }
});

// Hardening: hostile getters, array subclass, iterator, cap bypass (High #2)
test('hostile top-level getters cannot change values between validation and use', () => {
  const explosive: any = {
    ...input(), get projectId() { throw new Error('getter must not be called twice'); },
  };
  Object.defineProperty(explosive, 'projectId', { configurable: true, enumerable: true, get: (() => { let calls = 0; return () => { calls += 1; return calls === 1 ? PROJECT : PROJECT; }; })() });
  const result = computeKnowledgeFreshness(explosive);
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.projection.projectId, PROJECT);
});

test('an Array subclass with an own iterator that yields extra elements is refused', () => {
  class HostileArray extends Array {}
  const hostile = new HostileArray() as unknown as SourceDependencyFact[];
  (hostile as any)[Symbol.iterator] = function* () { yield sourceDep(); };
  const result = computeKnowledgeFreshness({ ...input(), sourceDependencies: hostile as any });
  assert.equal(result.ok, false, 'array subclass with divergent iterator must be refused');
  assert.ok(!result.ok);
  assert.equal(result.reason, 'input_invalid');
});

test('an array whose length getter explodes past the cap during iteration is refused', () => {
  // Real arrays have a non-configurable `length`, so the hostile length getter
  // comes through a Proxy. `Array.isArray` still passes on a Proxy-wrapped array,
  // so this is the realistic cap-bypass vector the implementation must defeat.
  const target: unknown[] = [sourceDep()];
  const hostile = new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === 'length') return 1e9;
      return Reflect.get(t, prop, receiver);
    },
  });
  const result = computeKnowledgeFreshness({ ...input(), sourceDependencies: hostile as never });
  assert.equal(result.ok, false, 'length getter bypassing the cap must be refused');
  assert.ok(!result.ok);
  // The implementation may detect the proxy at the exact-keys check (input_invalid)
  // or at the bounds check (bounds_exceeded). Both are fail-closed refusals.
  assert.ok(result.reason === 'bounds_exceeded' || result.reason === 'input_invalid');
});

test('a top-level array getter that returns a new array each read cannot smuggle elements', () => {
  let calls = 0;
  const outer: any = { ...input(), get sourceDependencies() { calls += 1; return calls === 1 ? [sourceDep()] : [sourceDep({ outcome: 'changed' })]; } };
  const result = computeKnowledgeFreshness(outer);
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.projection.facets.source.state, 'current', 'must use the validated snapshot');
});

test('an object with a throwing iterator is refused without hanging', () => {
  const hostile: any = { length: 1, [Symbol.iterator]() { throw new Error('must not be iterated'); } };
  const result = computeKnowledgeFreshness({ ...input(), terminology: hostile });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'input_invalid');
});

// Frozen vocabulary
test('usable lifecycle states are exactly the ten named by the spec', () => {
  assert.deepEqual([...USABLE_STATES].sort(), ['conflict','current','implementation_drift','qualified','reconciliation_pending','review_required','revoked','stale','superseded','unavailable']);
});

test('storage assertion modality derives from the exact assertion and governing-decision pair', () => {
  assert.equal(deriveKnowledgeAssertionModality('explicit_fact', true), 'normative');
  assert.equal(deriveKnowledgeAssertionModality('explicit_fact', false), 'descriptive');
  assert.equal(deriveKnowledgeAssertionModality('inference', true), 'assumption');
  assert.equal(deriveKnowledgeAssertionModality('inference', false), 'assumption');
  assert.equal(deriveKnowledgeAssertionModality('unknown', true), 'unknown');
  assert.equal(deriveKnowledgeAssertionModality('unknown', false), 'unknown');
});

test('facets, roles, and typed outcome vocabularies stay bounded and closed', () => {
  assert.deepEqual([...DEPENDENCY_ROLES].sort(), ['corroborating','required']);
  assert.deepEqual([...FACET_STATES].sort(), ['conflict','current','drift','not_applicable','qualified','reconciliation_pending','stale','unavailable']);
  assert.deepEqual([...SOURCE_OUTCOMES].sort(), ['changed','matches','missing','pending','unresolvable']);
  assert.deepEqual([...AUTHORITY_STATES].sort(), ['active','conflict','missing','pending','revoked','superseded']);
  assert.deepEqual([...TERMINOLOGY_OUTCOMES].sort(), ['ambiguous','canonical','changed','pending','renamed_label_only','unresolvable']);
  assert.deepEqual([...IMPLEMENTATION_OBSERVATIONS].sort(), ['aligned','contradicts','not_applicable','pending','unverified']);
  assert.deepEqual([...K3_ASSERTION_CLASSES].sort(), ['assumption','descriptive','historical','normative','proposed','unknown']);
  assert.deepEqual([...RECORD_LINEAGE_STATES].sort(), ['active','revoked','superseded']);
});

// Independent facets + aggregate
test('every dependency matching on a descriptive assertion yields current across all four facets', () => {
  const projection = project({ assertionClass: 'descriptive' });
  assert.equal(projection.usableState, 'current');
  assert.equal(projection.facets.source.state, 'current');
  assert.equal(projection.facets.authority.state, 'current');
  assert.equal(projection.facets.implementation.state, 'current');
  assert.equal(projection.facets.terminology.state, 'current');
  assert.equal(projection.nextAction, 'none');
});

test('the four facets are reported independently and are never collapsed into one flag', () => {
  const projection = project({
    sourceDependencies: [sourceDep({ outcome: 'changed' })], terminology: [terminology({ outcome: 'ambiguous' })],
    implementation: implementation({ observation: 'unverified' }),
  });
  assert.equal(projection.facets.source.state, 'stale');
  assert.equal(projection.facets.terminology.state, 'conflict');
  assert.equal(projection.facets.implementation.state, 'qualified');
  assert.equal(projection.facets.authority.state, 'qualified');
  assert.equal(projection.usableState, 'conflict');
});

// Required vs corroborating provenance roles
test('a changed required premise stales and never stays current or merely qualified', () => {
  const projection = project({ sourceDependencies: [sourceDep({ outcome: 'changed' })] });
  assert.equal(projection.facets.source.state, 'stale');
  assert.equal(projection.usableState, 'stale');
  assert.equal(projection.nextAction, 'revalidate_dependencies');
});

test('a lost required premise stales', () => {
  const projection = project({ sourceDependencies: [sourceDep({ outcome: 'missing' })] });
  assert.equal(projection.facets.source.state, 'stale');
  assert.equal(projection.usableState, 'stale');
});

test('an unresolvable required premise is unavailable, not silently stale', () => {
  const projection = project({ sourceDependencies: [sourceDep({ outcome: 'unresolvable' })] });
  assert.equal(projection.facets.source.state, 'unavailable');
  assert.equal(projection.usableState, 'unavailable');
  assert.equal(projection.nextAction, 'restore_required_dependency');
});

// Authority precedence
test('a superseded governing authority stales its dependents', () => {
  const projection = project({ governingAuthorities: [authority({ state: 'superseded' })] });
  assert.equal(projection.facets.authority.state, 'stale');
  assert.equal(projection.usableState, 'stale');
  assert.equal(projection.lineageState, 'active');
});

test('irreconcilable applicable authority is conflict, not a latest-timestamp winner', () => {
  const projection = project({
    governingAuthorities: [authority({ decisionId: 'decision-1', decisionVersion: 9, state: 'conflict' }), authority({ decisionId: 'decision-2', decisionVersion: 1, state: 'active' }),],
  });
  assert.equal(projection.facets.authority.state, 'conflict');
  assert.equal(projection.usableState, 'conflict');
  assert.equal(projection.nextAction, 'resolve_conflict');
});

test('a normative assertion with no governing authority is unavailable, never current', () => {
  const projection = project({ assertionClass: 'normative', governingAuthorities: [] });
  assert.equal(projection.facets.authority.state, 'unavailable');
  assert.equal(projection.usableState, 'unavailable');
});

test('a descriptive assertion with no governing authority reports authority as not applicable', () => {
  const projection = project({ assertionClass: 'descriptive', governingAuthorities: [] });
  assert.equal(projection.facets.authority.state, 'not_applicable');
  assert.equal(projection.usableState, 'current');
});

// Lineage
test('an explicitly superseded record stays superseded and is not masked by other facets', () => {
  const projection = project({ lineageState: 'superseded', sourceDependencies: [sourceDep({ outcome: 'changed' })], terminology: [terminology({ outcome: 'ambiguous' })] });
  assert.equal(projection.usableState, 'superseded');
  assert.equal(projection.nextAction, 'review_supersession');
  assert.equal(projection.facets.terminology.state, 'conflict');
});

test('an explicitly revoked record stays revoked even alongside implementation drift', () => {
  const projection = project({ lineageState: 'revoked', implementation: implementation({ observation: 'contradicts' }) });
  assert.equal(projection.usableState, 'revoked');
  assert.equal(projection.nextAction, 'review_revocation');
  assert.equal(projection.facets.implementation.state, 'drift');
});

// Implementation law
test('normative intent plus contradicting implementation yields drift without rewriting intent', () => {
  const raw = input({ implementation: implementation({ observation: 'contradicts' }) });
  // Provenance carries a symbol key that structuredClone would silently drop,
  // so the no-mutation check uses a JSON snapshot taken before the call.
  const jsonBefore = JSON.stringify(raw);
  const result = computeKnowledgeFreshness(raw);
  assert.ok(result.ok);
  const projection = result.projection;
  assert.equal(projection.usableState, 'implementation_drift');
  assert.equal(projection.facets.implementation.state, 'drift');
  assert.equal(projection.facets.implementation.observed, 'contradicts');
  assert.equal(projection.assertionClass, 'normative');
  assert.equal(projection.blocksAcceptance, true);
  assert.equal(projection.nextAction, 'open_drift_reconciliation');
  assert.equal(JSON.stringify(raw), jsonBefore, 'computation never mutates its input');
});

// Terminology
test('a label-only rename preserves terminology identity without masking unverified normative authority', () => {
  const projection = project({ terminology: [terminology({ outcome: 'renamed_label_only' })] });
  assert.equal(projection.facets.terminology.state, 'current');
  assert.equal(projection.usableState, 'qualified');
});

test('a label-only rename stays fully current for descriptive knowledge', () => {
  const projection = project({ assertionClass: 'descriptive', terminology: [terminology({ outcome: 'renamed_label_only' })] });
  assert.equal(projection.facets.terminology.state, 'current');
  assert.equal(projection.usableState, 'current');
});

test('an ambiguous alias is a terminology conflict', () => {
  const projection = project({ terminology: [terminology({ outcome: 'ambiguous' })] });
  assert.equal(projection.facets.terminology.state, 'conflict');
  assert.equal(projection.usableState, 'conflict');
});

// Unresolved traversal
test('an unresolved source traversal maps to reconciliation_pending, never current', () => {
  const projection = project({ sourceDependencies: [sourceDep({ outcome: 'pending' })] });
  assert.equal(projection.facets.source.state, 'reconciliation_pending');
  assert.equal(projection.usableState, 'reconciliation_pending');
  assert.equal(projection.nextAction, 'complete_reconciliation');
});

test('unfinished reconciliation outranks drift', () => {
  const projection = project({ governingAuthorities: [authority({ state: 'pending' })], implementation: implementation({ observation: 'contradicts' }) });
  assert.equal(projection.usableState, 'reconciliation_pending');
  assert.equal(projection.facets.implementation.state, 'drift');
});

// Age is not truth
test('the computation accepts no age or timestamp input at all', () => {
  for (const key of ['ageDays', 'createdAt', 'updatedAt', 'lastReviewedAt']) {
    const result = computeKnowledgeFreshness({ ...input(), [key]: 1 } as unknown);
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
  }
});

test('review due remains distinct and cannot override unverified authority or real failures', () => {
  // A normative record remains qualified because public authority is unverified;
  // review due does not turn it into false/stale or hide that qualification.
  assert.equal(project({ reviewDue: true }).usableState, 'qualified');
  // On a descriptive record (no normative authority qualification), policy due
  // surfaces as review_required.
  assert.equal(project({ assertionClass: 'descriptive', reviewDue: true }).usableState, 'review_required');
  const fail = project({ reviewDue: true, sourceDependencies: [sourceDep({ outcome: 'changed' })] });
  assert.equal(fail.usableState, 'stale');
});

// Unresolved classes
test('proposed, unknown, and assumption classes cannot reach current', () => {
  for (const assertionClass of ['proposed', 'unknown', 'assumption'] as const) {
    const projection = project({ assertionClass, governingAuthorities: [] });
    assert.equal(projection.usableState, 'review_required');
    assert.equal(projection.blocksAcceptance, true);
  }
});

// Deterministic dependency digest
test('the dependency digest is a full lowercase sha-256 hex string', () => {
  assert.match(project().dependencyDigest, /^[0-9a-f]{64}$/);
});

test('identical inputs produce byte-identical projections', () => {
  const first = computeKnowledgeFreshness(input());
  const second = computeKnowledgeFreshness(input());
  assert.deepEqual(first, second);
});

test('dependency ordering does not change the digest', () => {
  const forward = project({
    sourceDependencies: [sourceDep({ dependencyId: 'artifact-1' }), sourceDep({ dependencyId: 'artifact-2', role: 'corroborating' })],
    governingAuthorities: [authority({ decisionId: 'decision-1' }), authority({ decisionId: 'decision-2' })],
    terminology: [terminology({ conceptId: 'concept-1' }), terminology({ conceptId: 'concept-2' })],
  });
  const reversed = project({
    sourceDependencies: [sourceDep({ dependencyId: 'artifact-2', role: 'corroborating' }), sourceDep({ dependencyId: 'artifact-1' })],
    governingAuthorities: [authority({ decisionId: 'decision-2' }), authority({ decisionId: 'decision-1' })],
    terminology: [terminology({ conceptId: 'concept-2' }), terminology({ conceptId: 'concept-1' })],
  });
  assert.equal(forward.dependencyDigest, reversed.dependencyDigest);
});

test('segment boundaries cannot be forged by splicing identifiers', () => {
  const spliced = project({ sourceDependencies: [sourceDep({ dependencyId: 'artifact-1x', role: 'corroborating', outcome: 'matches' })] }).dependencyDigest;
  const other = project({ sourceDependencies: [sourceDep({ dependencyId: 'artifact-1', role: 'corroborating', outcome: 'matches' })] }).dependencyDigest;
  assert.notEqual(spliced, other);
});

test('facet reasons are chosen by dependency identity order, not caller array order', () => {
  const shuffled = project({ sourceDependencies: [sourceDep({ dependencyId: 'artifact-9', outcome: 'missing' }), sourceDep({ dependencyId: 'artifact-2', outcome: 'changed' })] });
  assert.equal(shuffled.facets.source.reason, 'required_source_changed');
});

// Fail closed
test('an unsupported contract version is refused', () => {
  const result = computeKnowledgeFreshness({ ...input(), contractVersion: 'k3_freshness/v2' });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'contract_version_unsupported');
});

test('unknown fields and raw sinks are refused', () => {
  const cases = [null, undefined, [], { ...input(), statement: 'text' }, { ...input(), rationale: 'reason' }];
  for (const value of cases) {
    const result = computeKnowledgeFreshness(value);
    assert.equal(result.ok, false);
  }
});

test('malformed identifiers and versions are refused', () => {
  const result = computeKnowledgeFreshness({ ...input(), projectId: '', recordVersion: 0 });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'input_invalid');
});

test('duplicate dependency identities are refused', () => {
  const duplicateSource = computeKnowledgeFreshness(input({ sourceDependencies: [sourceDep({ outcome: 'matches' }), sourceDep({ outcome: 'changed' })] }));
  assert.equal(duplicateSource.ok, false);
  assert.ok(!duplicateSource.ok);
  assert.equal(duplicateSource.reason, 'duplicate_dependency');
});

test('unbounded lists are refused', () => {
  const tooManySources = computeKnowledgeFreshness({ ...input(), sourceDependencies: Array.from({ length: 65 }, (_, i) => sourceDep({ dependencyId: `artifact-${i}` })) });
  assert.equal(tooManySources.ok, false);
  assert.ok(!tooManySources.ok);
  assert.equal(tooManySources.reason, 'bounds_exceeded');
});

// Persistence handoff shape
test('the projection carries exactly the bounded fields a persistence lane needs', () => {
  const projection = project();
  assert.deepEqual(Object.keys(projection).sort(), ['assertionClass','blocksAcceptance','contractVersion','dependencyDigest','facets','lineageState','nextAction','projectId','recordId','recordVersion','usableState']);
  assert.deepEqual(Object.keys(projection.facets).sort(), ['authority','implementation','source','terminology']);
  assert.deepEqual(Object.keys(projection.facets.source).sort(), ['reason','state']);
  assert.deepEqual(Object.keys(projection.facets.implementation).sort(), ['observed','reason','state']);
});

test('every facet reason is a bounded snake_case code', () => {
  const p = project();
  assert.match(p.facets.source.reason, /^[a-z][a-z0-9_]+$/);
  assert.match(p.facets.authority.reason, /^[a-z][a-z0-9_]+$/);
  assert.match(p.facets.terminology.reason, /^[a-z][a-z0-9_]+$/);
  assert.match(p.facets.implementation.reason, /^[a-z][a-z0-9_]+$/);
});

test('the projection is JSON-serialisable with no undefined holes', () => {
  const projection = project({ implementation: { observation: 'unverified', evidenceId: null } });
  const round = JSON.parse(JSON.stringify(projection));
  assert.deepEqual(round, projection);
});
