import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EVIDENCE_ROLES,
  EVIDENCE_TIERS,
  MAX_CRITERION_PROOFS,
  admitEvidence,
  closeCriterion,
  type AdmittedProof,
  type EvidenceCandidate,
  type FrozenCriterion,
  type InspectionReceipt,
} from '../evidence-authority.js';
import { MAX_TRANSITION_DEPENDENTS, type AuthorityActor } from '../../lifecycle/decision-authority.js';

/** A deterministic, non-LLM actor. The default shape for mechanical roles. */
function actor(actorId: string, overrides: Partial<AuthorityActor> = {}): AuthorityActor {
  return { actorId, clearance: 'host', automatic: false, llmBacked: false, ...overrides };
}

const user = (id = 'user-1') => actor(id, { clearance: 'user' });
const delegate = (id: string, tiers: readonly ('A' | 'B' | 'C')[]) =>
  actor(id, { clearance: 'delegate', delegatedTiers: tiers });

/** Every deterministic inspection gate passing, with a resolvable anchor. */
function cleanInspection(overrides: Partial<InspectionReceipt> = {}): InspectionReceipt {
  return {
    inspector: actor('inspector-1'),
    projectId: 'proj-1',
    anchorOutcome: 'current',
    containmentOk: true,
    digestOk: true,
    forbiddenDataFound: false,
    ...overrides,
  };
}

/** A Tier A candidate: mechanical, no reviewer, no approver, no user. */
function tierA(overrides: Partial<EvidenceCandidate> = {}): EvidenceCandidate {
  return {
    projectId: 'proj-1',
    claimId: 'claim-1',
    tier: 'A',
    producer: { producerId: 'runner-1' },
    proposer: actor('proposer-1'),
    inspection: cleanInspection(),
    promoter: actor('promoter-1'),
    ...overrides,
  };
}

const tierB = (overrides: Partial<EvidenceCandidate> = {}): EvidenceCandidate =>
  tierA({ tier: 'B', review: { reviewer: user(), verdict: 'accept' }, ...overrides });

const tierC = (overrides: Partial<EvidenceCandidate> = {}): EvidenceCandidate =>
  tierA({
    tier: 'C',
    review: { reviewer: delegate('specialist-1', ['C']), verdict: 'accept' },
    approval: { approver: user('approver-1') },
    ...overrides,
  });

// --- vocabulary ----------------------------------------------------------------

test('the six evidence authority roles are separated in the vocabulary', () => {
  assert.deepEqual([...EVIDENCE_ROLES], [
    'producer', 'proposer', 'inspector', 'reviewer', 'promoter', 'evaluator',
  ]);
  assert.deepEqual([...EVIDENCE_TIERS], ['A', 'B', 'C']);
});

// --- tier admission ------------------------------------------------------------

test('Tier A promotes with an inspector and promoter and no user present', () => {
  const admitted = admitEvidence(tierA());
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.promotionAdmissible, true);
  // Verified evidence is not criterion PASS.
  assert.equal(admitted.ok && admitted.criterionClosed, false);
});

test('Tier A admits a fully automatic mechanical chain', () => {
  const automatic = tierA({
    inspection: cleanInspection({ inspector: actor('inspector-1', { automatic: true }) }),
    promoter: actor('promoter-1', { automatic: true }),
  });
  assert.equal(admitEvidence(automatic).ok, true);
});

test('Tier B without a review receipt stays open', () => {
  const denied = admitEvidence(tierB({ review: undefined }));
  assert.deepEqual(denied, { ok: false, error: 'reviewer:review_required:B' });
});

test('Tier B rejects a review that did not accept', () => {
  assert.deepEqual(admitEvidence(tierB({ review: { reviewer: user(), verdict: 'defer' } })), {
    ok: false,
    error: 'reviewer:review_not_accepted:defer',
  });
});

test('Tier B rejects an unauthorized host self-review', () => {
  const denied = admitEvidence(tierB({ review: { reviewer: actor('host-9'), verdict: 'accept' } }));
  assert.equal(denied.ok, false);
  assert.equal(denied.ok === false && denied.error, 'reviewer:insufficient_clearance:B:host');
});

test('Tier B accepts an authorized scoped delegate', () => {
  assert.equal(admitEvidence(tierB({ review: { reviewer: delegate('rev-1', ['B']), verdict: 'accept' } })).ok, true);
});

test('Tier B rejects a delegate scoped to another tier', () => {
  const denied = admitEvidence(tierB({ review: { reviewer: delegate('rev-1', ['A']), verdict: 'accept' } }));
  assert.deepEqual(denied, { ok: false, error: 'reviewer:delegation_not_scoped:B' });
});

test('Tier C requires an explicit approval beyond the specialist review', () => {
  assert.deepEqual(admitEvidence(tierC({ approval: undefined })), {
    ok: false,
    error: 'approver:approval_required:C',
  });
});

test('Tier C rejects auto mode at the approval gate', () => {
  const auto = tierC({ approval: { approver: user('approver-1') } });
  auto.approval = { approver: actor('approver-1', { clearance: 'user', automatic: true }) };
  assert.deepEqual(admitEvidence(auto), { ok: false, error: 'approver:automatic_actor_forbidden:C' });
});

test('Tier C rejects an approver whose delegation omits Tier C', () => {
  const denied = admitEvidence(tierC({ approval: { approver: delegate('appr-1', ['B']) } }));
  assert.deepEqual(denied, { ok: false, error: 'approver:delegation_not_scoped:C' });
});

test('Tier C admits an independent specialist review plus authorized approval', () => {
  assert.equal(admitEvidence(tierC()).ok, true);
});

test('the host implementer lane cannot approve Tier C evidence', () => {
  const denied = admitEvidence(tierC({ approval: { approver: actor('host-9') } }));
  assert.deepEqual(denied, { ok: false, error: 'approver:insufficient_clearance:C:host' });
});

test('the Tier C approver must be independent of the reviewer', () => {
  const shared = delegate('specialist-1', ['C']);
  const denied = admitEvidence(tierC({
    review: { reviewer: shared, verdict: 'accept' },
    approval: { approver: shared },
  }));
  assert.deepEqual(denied, { ok: false, error: 'approver:reviewer_self_approval' });
});

test('the host may still inspect and promote Tier C evidence it did not produce', () => {
  // Deterministic mechanics do not escalate with claim risk; only review and
  // approval do. This is what keeps the mechanical grade distinct from the tier.
  const admitted = admitEvidence(tierC({
    inspection: cleanInspection({ inspector: actor('inspector-1', { clearance: 'host' }) }),
    promoter: actor('promoter-1', { clearance: 'host' }),
  }));
  assert.equal(admitted.ok, true);
});

// --- a present non-accept verdict is never ignored ------------------------------

test('a Tier A candidate carrying a rejected review fails closed', () => {
  // Tier A requires no review, but one that was performed and did not accept is
  // a fact about the evidence. Ignoring it would silently promote rejected proof.
  for (const verdict of ['reject', 'defer', 'correct'] as const) {
    assert.deepEqual(
      admitEvidence(tierA({ review: { reviewer: user(), verdict } })),
      { ok: false, error: `reviewer:review_not_accepted:${verdict}` },
    );
  }
  // An accepting review at Tier A is harmless and still admits.
  assert.equal(admitEvidence(tierA({ review: { reviewer: user(), verdict: 'accept' } })).ok, true);
});

test('a Tier A or B candidate carrying an unauthorized approval fails closed', () => {
  // An approval record is only meaningful if the approver could hold it.
  assert.deepEqual(
    admitEvidence(tierA({ approval: { approver: actor('claude-1', { llmBacked: true }) } })),
    { ok: false, error: 'approver:llm_authority_forbidden' },
  );
  assert.deepEqual(
    admitEvidence(tierB({ approval: { approver: user('runner-1') } })),
    { ok: false, error: 'approver:producer_self_authority' },
  );
});

test('an unknown review verdict fails closed rather than being treated as accept', () => {
  assert.deepEqual(
    admitEvidence(tierB({ review: { reviewer: user(), verdict: 'approved' as 'accept' } })),
    { ok: false, error: 'reviewer:unknown_verdict' },
  );
});

// --- producer self-PASS --------------------------------------------------------

test('the producer claimed outcome has no effect on admission', () => {
  const passClaim = admitEvidence(tierA({ producer: { producerId: 'runner-1', claimedOutcome: 'pass' } }));
  const failClaim = admitEvidence(tierA({ producer: { producerId: 'runner-1', claimedOutcome: 'fail' } }));
  assert.deepEqual(passClaim, failClaim);
  assert.equal(passClaim.ok, true);
});

test('a producer-claimed pass cannot rescue a failed inspection', () => {
  const denied = admitEvidence(tierA({
    producer: { producerId: 'runner-1', claimedOutcome: 'pass' },
    inspection: cleanInspection({ digestOk: false }),
  }));
  assert.deepEqual(denied, { ok: false, error: 'inspector:digest_unverified' });
});

test('the producer cannot inspect, review, approve, promote, or evaluate its own artifact', () => {
  const self = 'runner-1';
  assert.deepEqual(
    admitEvidence(tierA({ inspection: cleanInspection({ inspector: actor(self) }) })),
    { ok: false, error: 'inspector:producer_self_authority' },
  );
  assert.deepEqual(
    admitEvidence(tierA({ promoter: actor(self) })),
    { ok: false, error: 'promoter:producer_self_authority' },
  );
  assert.deepEqual(
    admitEvidence(tierB({ review: { reviewer: user(self), verdict: 'accept' } })),
    { ok: false, error: 'reviewer:producer_self_authority' },
  );
  assert.deepEqual(
    admitEvidence(tierC({ approval: { approver: user(self) } })),
    { ok: false, error: 'approver:producer_self_authority' },
  );
});

test('self-authority is refused regardless of identifier casing', () => {
  const denied = admitEvidence(tierA({ inspection: cleanInspection({ inspector: actor('RUNNER-1') }) }));
  assert.deepEqual(denied, { ok: false, error: 'inspector:producer_self_authority' });
});

// --- proposer is the one role an LLM may hold ----------------------------------

test('an LLM may propose a binding but may not inspect, review, approve, or promote', () => {
  assert.equal(admitEvidence(tierA({ proposer: actor('claude-1', { llmBacked: true }) })).ok, true);
  // The producer may also be its own proposer: proposing is not verifying.
  assert.equal(admitEvidence(tierA({ proposer: actor('runner-1') })).ok, true);

  assert.deepEqual(
    admitEvidence(tierA({ inspection: cleanInspection({ inspector: actor('claude-1', { llmBacked: true }) }) })),
    { ok: false, error: 'inspector:llm_authority_forbidden' },
  );
  assert.deepEqual(
    admitEvidence(tierA({ promoter: actor('claude-1', { llmBacked: true }) })),
    { ok: false, error: 'promoter:llm_authority_forbidden' },
  );
  const llmReviewer = actor('claude-1', { clearance: 'user', llmBacked: true });
  assert.deepEqual(
    admitEvidence(tierB({ review: { reviewer: llmReviewer, verdict: 'accept' } })),
    { ok: false, error: 'reviewer:llm_authority_forbidden' },
  );
  assert.deepEqual(
    admitEvidence(tierC({ approval: { approver: actor('appr-1', { clearance: 'user', llmBacked: true }) } })),
    { ok: false, error: 'approver:llm_authority_forbidden' },
  );
});

// --- deterministic inspection gates --------------------------------------------

test('each deterministic inspection gate fails closed on its own', () => {
  const cases: Array<[Partial<InspectionReceipt>, string]> = [
    [{ containmentOk: false }, 'inspector:containment_unverified'],
    [{ digestOk: false }, 'inspector:digest_unverified'],
    [{ forbiddenDataFound: true }, 'inspector:forbidden_data_present'],
    [{ anchorOutcome: 'stale' }, 'inspector:anchor_not_current:stale'],
    [{ anchorOutcome: 'unavailable' }, 'inspector:anchor_not_current:unavailable'],
    [{ anchorOutcome: 'conflict' }, 'inspector:anchor_not_current:conflict'],
  ];
  for (const [patch, error] of cases) {
    assert.deepEqual(admitEvidence(tierA({ inspection: cleanInspection(patch) })), { ok: false, error });
  }
});

test('a qualified anchor is admissible and reported as qualified', () => {
  const admitted = admitEvidence(tierA({ inspection: cleanInspection({ anchorOutcome: 'qualified' }) }));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.ok && admitted.anchorOutcome, 'qualified');
});

// --- project isolation ---------------------------------------------------------

test('an inspection bound to another project cannot admit evidence here', () => {
  assert.deepEqual(admitEvidence(tierA({ inspection: cleanInspection({ projectId: 'proj-2' }) })), {
    ok: false,
    error: 'inspector:project_mismatch',
  });
});

// --- bounded metadata ----------------------------------------------------------

test('unbounded or malformed identities fail closed rather than persisting', () => {
  assert.equal(admitEvidence(tierA({ claimId: 'x'.repeat(200) })).ok, false);
  assert.equal(admitEvidence(tierA({ projectId: '' })).ok, false);
  assert.equal(admitEvidence(tierA({ producer: { producerId: 'has space' } })).ok, false);
  assert.equal(admitEvidence(tierA({ tier: 'D' as 'A' })).ok, false);
});

// --- acceptance evaluator ------------------------------------------------------

const proof = (proofRole: string, overrides: Partial<AdmittedProof> = {}): AdmittedProof =>
  ({ proofRole, producerId: 'runner-1', projectId: 'proj-1', state: 'current', ...overrides });

/** Every closure in these fixtures evaluates the one project the proofs carry. */
const close = (input: {
  criterion: FrozenCriterion;
  evaluator: AuthorityActor;
  admitted: readonly AdmittedProof[];
  projectId?: string;
}) => closeCriterion({ projectId: 'proj-1', ...input });

test('a criterion closes only when the complete frozen proof-role set is current', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck', 'test'] as const };
  const partial = close({ criterion, evaluator: actor('eval-1'), admitted: [proof('typecheck')] });
  assert.equal(partial.ok, true);
  assert.equal(partial.ok && partial.closed, false);
  assert.deepEqual(partial.ok && partial.missingRoles, ['test']);

  const complete = close({
    criterion,
    evaluator: actor('eval-1'),
    admitted: [proof('typecheck'), proof('test')],
  });
  assert.equal(complete.ok && complete.closed, true);
});

test('complementary proof roles coexist and each closes its own obligation', () => {
  // Distinct producers for complementary roles: the criterion requires both,
  // and neither supersedes the other.
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck', 'test', 'build'] as const };
  const admitted = [
    proof('typecheck', { producerId: 'tsc-1' }),
    proof('test', { producerId: 'runner-1' }),
    proof('build', { producerId: 'builder-1' }),
  ];
  const closure = close({ criterion, evaluator: actor('eval-1'), admitted });
  assert.deepEqual(closure, { ok: true, closed: true, missingRoles: [] });

  // Dropping one complementary role reopens only that obligation.
  const missingBuild = close({ criterion, evaluator: actor('eval-1'), admitted: admitted.slice(0, 2) });
  assert.deepEqual(missingBuild.ok && missingBuild.missingRoles, ['build']);
});

test('revocation reopens a criterion while supersession with a successor does not', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const evaluator = actor('eval-1');

  // Supersession: the predecessor is history, the successor carries the role.
  const superseded = close({
    criterion,
    evaluator,
    admitted: [proof('typecheck', { state: 'superseded' }), proof('typecheck')],
  });
  assert.equal(superseded.ok && superseded.closed, true);

  // Revocation without replacement removes the basis outright.
  const revoked = close({
    criterion,
    evaluator,
    admitted: [proof('typecheck', { state: 'revoked' })],
  });
  assert.equal(revoked.ok && revoked.closed, false);
  assert.deepEqual(revoked.ok && revoked.missingRoles, ['typecheck']);
});

test('the evaluator may not be a producer of the evidence it closes over', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  assert.deepEqual(
    close({ criterion, evaluator: actor('runner-1'), admitted: [proof('typecheck')] }),
    { ok: false, error: 'evaluator:producer_self_authority' },
  );
});

test('an LLM evaluator cannot close a criterion', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  assert.deepEqual(
    close({ criterion, evaluator: actor('judge-1', { llmBacked: true }), admitted: [proof('typecheck')] }),
    { ok: false, error: 'evaluator:llm_authority_forbidden' },
  );
});

test('a criterion with no frozen proof roles cannot close vacuously', () => {
  assert.deepEqual(
    close({
      criterion: { criterionId: 'crit-1', requiredProofRoles: [] },
      evaluator: actor('eval-1'),
      admitted: [],
    }),
    { ok: false, error: 'evaluator:empty_criterion' },
  );
});

// --- evaluator authority is validated once, before any proof is read ------------

test('a malformed or LLM evaluator is refused even with no proofs to iterate', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };

  // Empty admitted set: the old per-proof loop never ran, so an unauthorized
  // evaluator reached ok:true by iterating nothing.
  assert.deepEqual(
    close({ criterion, evaluator: actor('judge-1', { llmBacked: true }), admitted: [] }),
    { ok: false, error: 'evaluator:llm_authority_forbidden' },
  );
  assert.deepEqual(
    close({ criterion, evaluator: { actorId: '', clearance: 'host', automatic: false, llmBacked: false }, admitted: [] }),
    { ok: false, error: 'evaluator:invalid_actor_id' },
  );
  assert.equal(close({ criterion, evaluator: undefined as unknown as AuthorityActor, admitted: [] }).ok, false);

  // Proofs present but none matching the required role: still must not pass.
  assert.deepEqual(
    close({ criterion, evaluator: actor('judge-1', { llmBacked: true }), admitted: [proof('unrelated')] }),
    { ok: false, error: 'evaluator:llm_authority_forbidden' },
  );
});

test('a delegate evaluator must hold a delegation scoped to the closure', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const admitted = [proof('typecheck')];
  const delegateEvaluator = (tiers?: readonly ('A' | 'B' | 'C')[]): AuthorityActor => ({
    actorId: 'eval-1',
    clearance: 'delegate',
    automatic: false,
    llmBacked: false,
    ...(tiers === undefined ? {} : { delegatedTiers: tiers }),
  });

  // Absent, empty, and non-matching delegations all grant nothing. Previously
  // the self-referential producerId short-circuited on producer_self_authority
  // before delegation was ever consulted, so all three closed the criterion.
  for (const tiers of [undefined, [] as const, ['B'] as const, ['C'] as const]) {
    assert.deepEqual(
      close({ criterion, evaluator: delegateEvaluator(tiers), admitted }),
      { ok: false, error: 'evaluator:delegation_not_scoped:A' },
      `delegatedTiers=${JSON.stringify(tiers)} must not close a criterion`,
    );
  }

  // An explicit matching delegation is the only thing that admits.
  const scoped = close({ criterion, evaluator: delegateEvaluator(['A']), admitted });
  assert.deepEqual(scoped, { ok: true, closed: true, missingRoles: [] });
});

test('evaluator clearance and automatic-mode semantics survive the authority check', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const admitted = [proof('typecheck')];

  // host and user both hold the mechanical grade the evaluator is checked at.
  assert.equal(close({ criterion, evaluator: actor('eval-1'), admitted }).ok, true);
  assert.equal(close({ criterion, evaluator: user('eval-1'), admitted }).ok, true);
  // An unknown clearance is refused rather than defaulting to permitted.
  assert.deepEqual(
    close({ criterion, evaluator: actor('eval-1', { clearance: 'auditor' as 'host' }), admitted }),
    { ok: false, error: 'evaluator:unknown_clearance' },
  );
  // A malformed delegation list is refused before it can be read as empty.
  assert.deepEqual(
    close({
      criterion,
      evaluator: actor('eval-1', { clearance: 'delegate', delegatedTiers: ['D' as 'A'] }),
      admitted,
    }),
    { ok: false, error: 'evaluator:invalid_delegated_tiers' },
  );
});

test('a self-produced proof is still refused for an otherwise authorized evaluator', () => {
  // The per-proof identity check must survive the fix: a fully scoped delegate
  // still cannot close over evidence it produced itself.
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const scopedDelegate = delegate('runner-1', ['A']);
  assert.deepEqual(
    close({ criterion, evaluator: scopedDelegate, admitted: [proof('typecheck', { producerId: 'runner-1' })] }),
    { ok: false, error: 'evaluator:producer_self_authority' },
  );
  // Casing must not defeat it either.
  assert.deepEqual(
    close({ criterion, evaluator: delegate('RUNNER-1', ['A']), admitted: [proof('typecheck')] }),
    { ok: false, error: 'evaluator:producer_self_authority' },
  );
});

// --- bounded proof-role metadata -----------------------------------------------

test('malformed proof roles fail closed on both the criterion and the proofs', () => {
  const evaluator = actor('eval-1');
  const withRequired = (roles: unknown[]) =>
    close({
      criterion: { criterionId: 'crit-1', requiredProofRoles: roles as string[] },
      evaluator,
      admitted: [proof('typecheck')],
    });
  assert.deepEqual(withRequired(['']), { ok: false, error: 'evaluator:invalid_proof_role' });
  assert.deepEqual(withRequired(['x'.repeat(200)]), { ok: false, error: 'evaluator:invalid_proof_role' });
  assert.deepEqual(withRequired(['has space']), { ok: false, error: 'evaluator:invalid_proof_role' });
  assert.deepEqual(withRequired([42]), { ok: false, error: 'evaluator:invalid_proof_role' });

  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const withAdmitted = (role: unknown) =>
    close({ criterion, evaluator, admitted: [proof(role as string)] });
  assert.deepEqual(withAdmitted(''), { ok: false, error: 'evaluator:invalid_proof_role' });
  assert.deepEqual(withAdmitted('x'.repeat(200)), { ok: false, error: 'evaluator:invalid_proof_role' });
  assert.deepEqual(withAdmitted(null), { ok: false, error: 'evaluator:invalid_proof_role' });
});

test('required roles and admitted proofs are bounded by the evidence ceiling', () => {
  const evaluator = actor('eval-1');
  const roles = (count: number) => Array.from({ length: count }, (_u, index) => `role-${index}`);

  // At the cap both sides are accepted.
  const atCap = close({
    criterion: { criterionId: 'crit-1', requiredProofRoles: roles(MAX_CRITERION_PROOFS) },
    evaluator,
    admitted: roles(MAX_CRITERION_PROOFS).map((role) => proof(role)),
  });
  assert.equal(atCap.ok, true);
  assert.equal(atCap.ok && atCap.closed, true);

  assert.deepEqual(
    close({
      criterion: { criterionId: 'crit-1', requiredProofRoles: roles(MAX_CRITERION_PROOFS + 1) },
      evaluator,
      admitted: [proof('role-0')],
    }),
    { ok: false, error: `evaluator:too_many_required_roles:${MAX_CRITERION_PROOFS}` },
  );
  assert.deepEqual(
    close({
      criterion: { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] },
      evaluator,
      admitted: roles(MAX_CRITERION_PROOFS + 1).map((role) => proof(role)),
    }),
    { ok: false, error: `evaluator:too_many_admitted_proofs:${MAX_CRITERION_PROOFS}` },
  );
});

test('the evidence proof ceiling does not exceed the shared dependency cap', () => {
  assert.ok(MAX_CRITERION_PROOFS <= MAX_TRANSITION_DEPENDENTS);
});

// --- cross-project acceptance ---------------------------------------------------

test('evidence from another project cannot close a local criterion', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  const foreign = close({
    criterion,
    evaluator: actor('eval-1'),
    admitted: [proof('typecheck', { projectId: 'proj-2' })],
  });
  assert.deepEqual(foreign, { ok: false, error: 'evaluator:proof_project_mismatch' });
});

test('a malformed or absent proof project fails closed', () => {
  const criterion = { criterionId: 'crit-1', requiredProofRoles: ['typecheck'] as const };
  assert.deepEqual(
    close({ criterion, evaluator: actor('eval-1'), admitted: [proof('typecheck', { projectId: '' })] }),
    { ok: false, error: 'evaluator:invalid_project_id' },
  );
  assert.equal(close({ criterion, evaluator: actor('eval-1'), projectId: '' , admitted: [] }).ok, false);
});
