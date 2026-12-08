/**
 * K4 truth resolution — logic suite.
 *
 * Proves the bounded facade over the K3 resolver: the closed six-outcome
 * vocabulary ratified in `NOUS_MASTER_PLAN.md` 6.1 (historically 9.1), total and fail-closed
 * mapping from every K3 freshness state and every K3 refusal, preservation of
 * canonical target / provenance / version / freshness / next action, and the
 * absence of any PASS/usable verdict or authority broadening.
 *
 * No database is opened. The K3 resolver is driven through fabricated rows
 * shaped exactly like its own final SELECT, which is the same technique its
 * sibling logic suite uses.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  K4_TRUTH_RESOLUTION_CONTRACT,
  TRUTH_OUTCOMES,
  TRUTH_ANSWER_KEYS,
  TRUTH_TARGET_KEYS,
  TRUTH_PROVENANCE_KEYS,
  resolveProjectTruth,
  truthOutcomeForFreshness,
  truthOutcomeForRefusal,
  nextActionForFreshness,
  nextActionForRefusal,
  type TruthOutcome,
} from '../truth-resolution.js';
import { deriveCanonicalKnowledgeIdentity } from '../canonical-identity.js';
import {
  NEXT_ACTIONS,
  USABLE_STATES,
  computeKnowledgeFreshness,
  type UsableState,
} from '../freshness.js';
import { resolveCurrentKnowledge, type KnowledgeResolutionRequest } from '../resolution.js';

const PROJECT_ID = '11111111-2222-3333-4444-555555555555';
const PROJECT_SLUG = 'k4t-project';
const CONTEXT = 'procurement';
const LOCAL_KEY = 'Purchase Order';

const identity = deriveCanonicalKnowledgeIdentity({
  projectId: PROJECT_ID,
  contextId: CONTEXT,
  knowledgeKind: 'glossary_term',
  localKey: LOCAL_KEY,
});
assert.ok(identity.ok);
const IDENTITY = identity.value;

/** Every K3 refusal code, listed here so the mapping test is exhaustive. */
const RESOLUTION_ERRORS = [
  'invalid_resolution_request',
  'project_identity_mismatch',
  'not_found',
  'no_current_publication',
  'ambiguous_publication_authority',
  'dependency_state_missing',
  'resolution_failed',
] as const;

function request(overrides: Partial<KnowledgeResolutionRequest> = {}): KnowledgeResolutionRequest {
  return {
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    contextId: CONTEXT,
    knowledgeKind: 'glossary_term',
    localKey: LOCAL_KEY,
    ...overrides,
  };
}

/** One fabricated row shaped exactly like the K3 resolver's final SELECT. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scope_found: '1',
    record_found: '1',
    max_admitted_version: 1,
    authority_variants: '1',
    edge_found: '0',
    edge_state: null,
    authority_found: '0',
    authority_state: null,
    conflict_relations: '0',
    context_id: CONTEXT,
    knowledge_kind: 'glossary_term',
    normalized_local_key: IDENTITY.normalizedLocalKey,
    publication_id: `kpub_${'a'.repeat(32)}`,
    version_no: 1,
    tier: 'B',
    reviewer_id: 'k4t-reviewer-1',
    reviewer_clearance: 'user',
    durable_authority: true,
    contract_version: 'knowledge_publication/v1',
    governing_decision_id: null,
    batch_id: 'k4t-batch-1',
    normalized_statement: 'A purchase order authorizes procurement.',
    display_label: 'Purchase Order',
    assertion_class: 'explicit_fact',
    statement_digest: 'd'.repeat(64),
    source_digest: 'e'.repeat(64),
    ...overrides,
  };
}

function clientOf(rows: unknown[]) {
  return {
    async query() {
      return { rows };
    },
  };
}

async function answerFor(overrides: Record<string, unknown> = {}) {
  return resolveProjectTruth(clientOf([row(overrides)]) as never, request());
}

// ---------------------------------------------------------------------------
// Frozen contract surface
// ---------------------------------------------------------------------------

test('the truth-resolution contract and outcome vocabulary are frozen', () => {
  assert.equal(K4_TRUTH_RESOLUTION_CONTRACT, 'knowledge_truth_resolution/v1');
  // Exactly the six ratified outcomes, in the ratified order. A seventh outcome
  // — in particular a PASS-shaped one — cannot appear without failing here.
  assert.deepEqual([...TRUTH_OUTCOMES], [
    'answered', 'qualified', 'drift', 'conflict', 'unknown', 'unavailable',
  ]);
});

test('the serialized answer surface is frozen and carries no raw body', () => {
  assert.deepEqual([...TRUTH_ANSWER_KEYS].sort(), [
    'blocksAcceptance', 'contractVersion', 'freshnessState', 'nextAction',
    'outcome', 'provenance', 'refusal', 'resolverReason', 'target',
  ]);
  assert.deepEqual([...TRUTH_TARGET_KEYS].sort(), [
    'assertionClass', 'contextId', 'displayLabel', 'knowledgeId', 'knowledgeKind',
    'normalizedLocalKey', 'normalizedStatement', 'projectId',
  ]);
  assert.deepEqual([...TRUTH_PROVENANCE_KEYS].sort(), [
    'batchId', 'conflictRelationsDeclared', 'durableAuthority', 'governingDecisionId',
    'publicationId', 'reviewerClearance', 'reviewerId', 'sourceDigest',
    'statementDigest', 'tier', 'unpublishedVersionsAhead', 'versionNo',
  ]);
});

test('no PASS or usable verdict vocabulary is introduced', () => {
  // The K3 freshness STATE is preserved verbatim under a freshness-scoped field,
  // but this lane introduces no `usable` / `PASS` boolean of its own.
  const names = [...TRUTH_ANSWER_KEYS, ...TRUTH_TARGET_KEYS, ...TRUTH_PROVENANCE_KEYS];
  for (const name of names) {
    assert.ok(!/^usable$|usableState|pass/i.test(name), `${name} reintroduces PASS/usable vocabulary`);
  }
  for (const outcome of TRUTH_OUTCOMES) {
    assert.ok(!/pass|usable|ok|green/i.test(outcome), `${outcome} is a PASS-shaped outcome`);
  }
});

// ---------------------------------------------------------------------------
// Total, fail-closed mapping
// ---------------------------------------------------------------------------

test('every K3 freshness state maps to exactly one closed outcome', () => {
  for (const state of USABLE_STATES) {
    const outcome = truthOutcomeForFreshness(state);
    assert.ok(TRUTH_OUTCOMES.includes(outcome), `${state} produced a non-closed outcome`);
  }
});

test('only a current record can be answered — no authority broadening', () => {
  for (const state of USABLE_STATES) {
    const answered = truthOutcomeForFreshness(state) === 'answered';
    assert.equal(
      answered,
      state === 'current',
      `${state} must ${state === 'current' ? '' : 'not '}resolve as answered`,
    );
  }
});

test('degraded, retired, and unresolved states collapse honestly', () => {
  const expected: Record<UsableState, TruthOutcome> = {
    current: 'answered',
    qualified: 'qualified',
    implementation_drift: 'drift',
    conflict: 'conflict',
    unavailable: 'unavailable',
    // Not currently established. The exact reason survives in `freshnessState`
    // and `nextAction`, so collapsing loses no truth.
    stale: 'unknown',
    review_required: 'unknown',
    reconciliation_pending: 'unknown',
    superseded: 'unknown',
    revoked: 'unknown',
  };
  for (const state of USABLE_STATES) {
    assert.equal(truthOutcomeForFreshness(state), expected[state], `wrong outcome for ${state}`);
  }
});

test('inherited prototype keys never leak through the mapping helpers', () => {
  // These tables are object literals, so `table['constructor']` would return a
  // FUNCTION and `table['__proto__']` the Object prototype under a plain lookup.
  // Neither is in any closed vocabulary, and both must miss rather than escape
  // into an answer. The helpers are reachable from JavaScript callers and from
  // unvalidated durable strings, where the parameter type is not enforcement.
  const polluted = ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty'];

  for (const key of polluted) {
    const outcome = truthOutcomeForFreshness(key as never);
    assert.ok(TRUTH_OUTCOMES.includes(outcome), `${key} escaped truthOutcomeForFreshness`);
    assert.equal(outcome, 'unavailable', `${key} must fail closed`);
    assert.notEqual(outcome, 'answered');

    const refusalOutcome = truthOutcomeForRefusal(key as never);
    assert.ok(TRUTH_OUTCOMES.includes(refusalOutcome), `${key} escaped truthOutcomeForRefusal`);
    assert.notEqual(refusalOutcome, 'answered');

    const action = nextActionForFreshness(key as never);
    assert.ok(NEXT_ACTIONS.includes(action), `${key} escaped nextActionForFreshness`);
    assert.notEqual(action, 'none', `${key} must not report nothing-to-do`);

    const refusalAction = nextActionForRefusal(key as never);
    assert.ok(NEXT_ACTIONS.includes(refusalAction), `${key} escaped nextActionForRefusal`);
    assert.notEqual(refusalAction, 'none');
  }
});

test('arbitrary off-vocabulary and non-string input fails closed', () => {
  const junk = ['', 'CURRENT', 'current ', 'answered', 'definitely_fine', 42, null, undefined, {}, []];
  for (const value of junk) {
    const outcome = truthOutcomeForFreshness(value as never);
    assert.ok(TRUTH_OUTCOMES.includes(outcome), `${String(value)} escaped as an outcome`);
    assert.notEqual(outcome, 'answered', `${String(value)} must never answer`);
    const action = nextActionForFreshness(value as never);
    assert.ok(NEXT_ACTIONS.includes(action), `${String(value)} escaped as an action`);
    assert.notEqual(action, 'none');
  }
});

test('every K3 refusal fails closed and never answers', () => {
  for (const error of RESOLUTION_ERRORS) {
    const outcome = truthOutcomeForRefusal(error);
    assert.ok(TRUTH_OUTCOMES.includes(outcome), `${error} produced a non-closed outcome`);
    assert.notEqual(outcome, 'answered', `${error} must never resolve as answered`);
  }
});

test('refusals distinguish absence, contradiction, and unobtainable state', () => {
  // Nothing established yet — the question was well formed and the store replied.
  assert.equal(truthOutcomeForRefusal('not_found'), 'unknown');
  assert.equal(truthOutcomeForRefusal('no_current_publication'), 'unknown');
  // Two authority tuples that cannot be reconciled deterministically.
  assert.equal(truthOutcomeForRefusal('ambiguous_publication_authority'), 'conflict');
  // Trustworthy state could not be obtained at all.
  assert.equal(truthOutcomeForRefusal('dependency_state_missing'), 'unavailable');
  assert.equal(truthOutcomeForRefusal('resolution_failed'), 'unavailable');
  assert.equal(truthOutcomeForRefusal('invalid_resolution_request'), 'unavailable');
  assert.equal(truthOutcomeForRefusal('project_identity_mismatch'), 'unavailable');
});

test('every refusal carries a closed next action, exhaustively', () => {
  for (const error of RESOLUTION_ERRORS) {
    const action = nextActionForRefusal(error);
    assert.ok(NEXT_ACTIONS.includes(action), `${error} produced a non-closed next action`);
    // A refusal established nothing, so there is always something to do next.
    assert.notEqual(action, 'none', `${error} must not report 'none'`);
  }
});

test('refusal next actions name the real fault', () => {
  // Nothing established: the store answered and a reviewed record is what is missing.
  assert.equal(nextActionForRefusal('not_found'), 'schedule_review');
  assert.equal(nextActionForRefusal('no_current_publication'), 'schedule_review');
  // Irreconcilable authority — same action a conflict record carries.
  assert.equal(nextActionForRefusal('ambiguous_publication_authority'), 'resolve_conflict');
  // Genuinely absent durable state.
  assert.equal(nextActionForRefusal('dependency_state_missing'), 'restore_required_dependency');
  assert.equal(nextActionForRefusal('resolution_failed'), 'restore_required_dependency');

  // A malformed request and a cross-project question are CALLER faults: no
  // dependency is missing, so claiming one would send an operator to inspect
  // healthy infrastructure. NEXT_ACTIONS has no "correct the request" member
  // and this slice does not own that vocabulary, so the least-wrong in-vocabulary
  // action is used and the exact code stays available on `refusal`.
  assert.equal(nextActionForRefusal('invalid_resolution_request'), 'schedule_review');
  assert.equal(nextActionForRefusal('project_identity_mismatch'), 'schedule_review');
  assert.notEqual(nextActionForRefusal('invalid_resolution_request'), 'restore_required_dependency');
});

test('every freshness state carries a closed next revalidation action', () => {
  for (const state of USABLE_STATES) {
    const action = nextActionForFreshness(state);
    assert.ok(NEXT_ACTIONS.includes(action), `${state} produced a non-closed next action`);
    // Only a current record has nothing to do next.
    assert.equal(action === 'none', state === 'current', `wrong next action for ${state}`);
  }
});

test('the next-action table matches computeKnowledgeFreshness exactly', () => {
  // `freshness.ts` keeps its own NEXT_ACTION table module-private, so this lane
  // re-states it. Membership alone would not catch a SWAPPED entry, so each
  // state is reached through the real projection and the two tables compared.
  // A divergence — in either table — fails here.
  const base = {
    contractVersion: 'k3_freshness/v1' as const,
    projectId: 'k4t-project',
    recordId: 'k4t-record-1',
    recordVersion: 1,
    reviewDue: false,
    sourceDependencies: [] as unknown[],
    governingAuthorities: [] as unknown[],
    terminology: [] as unknown[],
    implementation: { observation: 'not_applicable', evidenceId: null },
  };
  const source = (outcome: string, role = 'required') => ({
    dependencyId: 'k4t-source-1', role, outcome, anchorDigest: 'a'.repeat(64),
  });
  const requiredActiveAuthority = {
    decisionId: 'k4t-decision-1', decisionVersion: 1, role: 'required', state: 'active',
  };

  // One fixture per usable state, each reaching it through the real severity law.
  const fixtures: Record<UsableState, Record<string, unknown>> = {
    current: { ...base, assertionClass: 'descriptive' },
    review_required: { ...base, assertionClass: 'descriptive', reviewDue: true },
    qualified: {
      ...base, assertionClass: 'descriptive',
      implementation: { observation: 'unverified', evidenceId: null },
    },
    implementation_drift: {
      ...base, assertionClass: 'normative',
      governingAuthorities: [requiredActiveAuthority],
      implementation: { observation: 'contradicts', evidenceId: 'k4t-evidence-1' },
    },
    reconciliation_pending: {
      ...base, assertionClass: 'descriptive',
      implementation: { observation: 'pending', evidenceId: null },
    },
    stale: { ...base, assertionClass: 'descriptive', sourceDependencies: [source('changed')] },
    unavailable: {
      ...base, assertionClass: 'descriptive', sourceDependencies: [source('unresolvable')],
    },
    conflict: {
      ...base, assertionClass: 'descriptive',
      terminology: [{ conceptId: 'k4t-concept-1', outcome: 'ambiguous' }],
    },
    superseded: { ...base, assertionClass: 'descriptive', lineageState: 'superseded' },
    revoked: { ...base, assertionClass: 'descriptive', lineageState: 'revoked' },
  };

  for (const state of USABLE_STATES) {
    const result = computeKnowledgeFreshness({ lineageState: 'active', ...fixtures[state] });
    assert.ok(result.ok, `fixture for ${state} was refused: ${result.ok ? '' : result.reason}`);
    // The fixture must actually reach the state it claims, or the comparison
    // below would silently test the wrong pair.
    assert.equal(result.projection.usableState, state, `fixture for ${state} reached the wrong state`);
    assert.equal(
      nextActionForFreshness(state),
      result.projection.nextAction,
      `next action for ${state} diverges from computeKnowledgeFreshness`,
    );
  }
});

// ---------------------------------------------------------------------------
// Facade behaviour over the real K3 resolver
// ---------------------------------------------------------------------------

test('a current authoritative publication is answered with full provenance', async () => {
  const answer = await answerFor();
  assert.equal(answer.contractVersion, 'knowledge_truth_resolution/v1');
  assert.equal(answer.outcome, 'answered');
  assert.equal(answer.freshnessState, 'current');
  assert.equal(answer.blocksAcceptance, false);
  assert.equal(answer.nextAction, 'none');
  assert.equal(answer.refusal, null);
  assert.equal(answer.resolverReason, 'publication_authority_active');

  // Canonical target preserved.
  assert.equal(answer.target?.knowledgeId, IDENTITY.knowledgeId);
  assert.equal(answer.target?.projectId, PROJECT_ID);
  assert.equal(answer.target?.contextId, CONTEXT);
  assert.equal(answer.target?.knowledgeKind, 'glossary_term');
  assert.equal(answer.target?.displayLabel, 'Purchase Order');
  assert.equal(answer.target?.normalizedStatement, 'A purchase order authorizes procurement.');
  assert.equal(answer.target?.assertionClass, 'explicit_fact');

  // Provenance and version preserved.
  assert.equal(answer.provenance?.publicationId, `kpub_${'a'.repeat(32)}`);
  assert.equal(answer.provenance?.versionNo, 1);
  assert.equal(answer.provenance?.tier, 'B');
  assert.equal(answer.provenance?.reviewerId, 'k4t-reviewer-1');
  assert.equal(answer.provenance?.reviewerClearance, 'user');
  assert.equal(answer.provenance?.durableAuthority, true);
  assert.equal(answer.provenance?.statementDigest, 'd'.repeat(64));
  assert.equal(answer.provenance?.sourceDigest, 'e'.repeat(64));
  assert.equal(answer.provenance?.unpublishedVersionsAhead, 0);

  // The serialized surface is exactly the frozen one.
  assert.deepEqual(Object.keys(answer).sort(), [...TRUTH_ANSWER_KEYS].sort());
  assert.deepEqual(Object.keys(answer.target ?? {}).sort(), [...TRUTH_TARGET_KEYS].sort());
  assert.deepEqual(Object.keys(answer.provenance ?? {}).sort(), [...TRUTH_PROVENANCE_KEYS].sort());
});

test('a Tier A mechanical record is qualified, never answered', async () => {
  const answer = await answerFor({ tier: 'A', durable_authority: false });
  assert.equal(answer.outcome, 'qualified');
  assert.equal(answer.freshnessState, 'qualified');
  assert.equal(answer.blocksAcceptance, true);
  assert.equal(answer.nextAction, 'confirm_qualified_scope');
  assert.equal(answer.resolverReason, 'tier_a_not_durable_authority');
  // Still a precise answer: the target survives even though it cannot be consumed.
  assert.equal(answer.target?.displayLabel, 'Purchase Order');
});

test('a declared conflict resolves as conflict and blocks acceptance', async () => {
  const answer = await answerFor({ conflict_relations: '1' });
  assert.equal(answer.outcome, 'conflict');
  assert.equal(answer.freshnessState, 'conflict');
  assert.equal(answer.blocksAcceptance, true);
  assert.equal(answer.nextAction, 'resolve_conflict');
  assert.equal(answer.provenance?.conflictRelationsDeclared, 1);
});

test('a superseded record is unknown but keeps its retirement detail', async () => {
  const answer = await answerFor({ lineage_state: 'superseded' });
  assert.equal(answer.outcome, 'unknown');
  // The exact retirement fact is preserved rather than flattened away.
  assert.equal(answer.freshnessState, 'superseded');
  assert.equal(answer.resolverReason, 'record_superseded_by_lineage');
  assert.equal(answer.nextAction, 'review_supersession');
});

test('a persisted drift projection resolves as drift', async () => {
  const answer = await answerFor({ freshness_usable_state: 'implementation_drift' });
  assert.equal(answer.outcome, 'drift');
  assert.equal(answer.freshnessState, 'implementation_drift');
  assert.equal(answer.nextAction, 'open_drift_reconciliation');
  assert.equal(answer.blocksAcceptance, true);
});

test('no current publication is unknown, not answered', async () => {
  const answer = await answerFor({ publication_id: null });
  assert.equal(answer.outcome, 'unknown');
  assert.equal(answer.refusal, 'no_current_publication');
  assert.equal(answer.target, null);
  assert.equal(answer.provenance, null);
  assert.equal(answer.blocksAcceptance, true);
  assert.equal(answer.nextAction, 'schedule_review');
});

test('an unexplained empty result set fails closed as unavailable', async () => {
  const answer = await resolveProjectTruth(clientOf([]) as never, request());
  assert.equal(answer.outcome, 'unavailable');
  assert.equal(answer.refusal, 'resolution_failed');
  assert.equal(answer.freshnessState, null);
  assert.equal(answer.blocksAcceptance, true);
});

test('a malformed request fails closed without touching the store', async () => {
  let queried = false;
  const client = {
    async query() {
      queried = true;
      return { rows: [] };
    },
  };
  const answer = await resolveProjectTruth(client as never, { projectId: 'not-a-uuid' });
  assert.equal(answer.outcome, 'unavailable');
  assert.equal(answer.refusal, 'invalid_resolution_request');
  assert.equal(queried, false);
});

test('a throwing client fails closed as unavailable rather than propagating', async () => {
  const client = {
    async query() {
      throw new Error('connection reset');
    },
  };
  const answer = await resolveProjectTruth(client as never, request());
  assert.equal(answer.outcome, 'unavailable');
  assert.equal(answer.blocksAcceptance, true);
  assert.equal(answer.target, null);
});

test('a rejected promise from the transport fails closed as unavailable', async () => {
  const client = { query: () => Promise.reject(new Error('pool drained')) };
  const answer = await resolveProjectTruth(client as never, request());
  assert.equal(answer.outcome, 'unavailable');
  assert.notEqual(answer.outcome, 'answered');
});

test('a request whose getter throws is caught by the facade, not propagated', async () => {
  // THE path the facade's own catch exists for. K3 calls
  // validateResolutionRequest OUTSIDE its try block, so a throwing accessor
  // escapes resolveCurrentKnowledge entirely. The three transport cases above
  // are caught by K3 itself; this one is not, and without the facade catch it
  // would surface as a crash instead of a deterministic fallback.
  const hostile: Record<string, unknown> = {
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    contextId: CONTEXT,
    knowledgeKind: 'glossary_term',
  };
  let getterReached = false;
  Object.defineProperty(hostile, 'localKey', {
    enumerable: true,
    get() {
      getterReached = true;
      throw new Error('getter boom');
    },
  });

  // Proven to escape the inner resolver: without the facade catch this rejects.
  await assert.rejects(() => resolveCurrentKnowledge(clientOf([]) as never, hostile));

  const answer = await resolveProjectTruth(clientOf([]) as never, hostile);
  assert.equal(getterReached, true, 'the throwing getter was never reached');
  assert.equal(answer.outcome, 'unavailable');
  assert.equal(answer.refusal, 'resolution_failed');
  assert.equal(answer.target, null);
  assert.equal(answer.blocksAcceptance, true);
});

// ---------------------------------------------------------------------------
// Boundaries
// ---------------------------------------------------------------------------

test('acceptance is blocked for every outcome except answered', async () => {
  const cases: Array<[Record<string, unknown>, TruthOutcome]> = [
    [{}, 'answered'],
    [{ tier: 'A', durable_authority: false }, 'qualified'],
    [{ conflict_relations: '1' }, 'conflict'],
    [{ lineage_state: 'revoked' }, 'unknown'],
    [{ freshness_usable_state: 'implementation_drift' }, 'drift'],
    [{ freshness_usable_state: 'unavailable' }, 'unavailable'],
  ];
  for (const [overrides, outcome] of cases) {
    const answer = await answerFor(overrides);
    assert.equal(answer.outcome, outcome);
    assert.equal(answer.blocksAcceptance, outcome !== 'answered', `blocksAcceptance wrong for ${outcome}`);
  }
});

test('answer_guard remains a separate surface', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../truth-resolution.ts', import.meta.url)),
    'utf8',
  );
  // This resolver is not answer_guard renamed, and does not import it.
  assert.ok(!/answer-guard|answerGuard|ANSWER_GUARD/.test(source));
  assert.ok(!/from '.*mcp\//.test(source));
  // Nor does it reach for search/critique heuristics.
  assert.ok(!/critique|searchSources/.test(source));
});

test('the facade holds no lifecycle write path', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../truth-resolution.ts', import.meta.url)),
    'utf8',
  );
  assert.ok(!/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(source));
});
