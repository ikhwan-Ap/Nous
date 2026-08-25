/**
 * K3→K4 current published-version resolver — logic suite.
 *
 * Asserts the pure request gate, the frozen SQL text, and the interpretation of
 * every durable signal against fabricated rows. No database is opened here; the
 * sibling acceptance suite proves the same claims on a live server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  K3_RESOLUTION_CONTRACT,
  KNOWLEDGE_PUBLICATION_HISTORY_SQL,
  RESOLUTION_HISTORY_MAX,
  RESOLVED_KNOWLEDGE_KEYS,
  RESOLVE_CURRENT_KNOWLEDGE_SQL,
  listKnowledgePublicationHistory,
  resolveCurrentKnowledge,
  validateResolutionRequest,
  type KnowledgeResolutionRequest,
} from '../resolution.js';
import { deriveCanonicalKnowledgeIdentity } from '../canonical-identity.js';
import { USABLE_STATES } from '../freshness.js';

const PROJECT_ID = '11111111-2222-3333-4444-555555555555';
const PROJECT_SLUG = 'k3r-project';
const CONTEXT = 'procurement';
const LOCAL_KEY = 'Purchase Order';

const identity = deriveCanonicalKnowledgeIdentity({
  projectId: PROJECT_ID,
  contextId: CONTEXT,
  knowledgeKind: 'glossary_term',
  localKey: LOCAL_KEY,
});
assert.ok(identity.ok);
// Detached once at module scope: narrowing from the assertion above does not
// survive into the closures below, so the identity is read here and never again.
const IDENTITY = identity.value;
const KNOWLEDGE_ID = IDENTITY.knowledgeId;
const NORMALIZED_LOCAL_KEY = IDENTITY.normalizedLocalKey;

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

/** One fabricated result row shaped exactly like the resolver's final SELECT. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    normalized_local_key: NORMALIZED_LOCAL_KEY,
    publication_id: `kpub_${'a'.repeat(32)}`,
    version_no: 1,
    tier: 'B',
    reviewer_id: 'k3r-reviewer-1',
    reviewer_clearance: 'user',
    durable_authority: true,
    governing_decision_id: null,
    batch_id: 'k3r-batch-1',
    normalized_statement: 'A purchase order authorizes procurement.',
    display_label: 'Purchase Order',
    assertion_class: 'explicit_fact',
    statement_digest: 'd'.repeat(64),
    source_digest: 'e'.repeat(64),
    ...overrides,
  };
}

function clientOf(rows: unknown[], capture?: { sql?: string; params?: unknown[] }) {
  return {
    async query(sql: string, params?: unknown[]) {
      if (capture) {
        capture.sql = sql;
        capture.params = params;
      }
      return { rows };
    },
  };
}

async function resolveRow(overrides: Record<string, unknown> = {}) {
  const result = await resolveCurrentKnowledge(clientOf([row(overrides)]) as never, request());
  return result;
}

// ---------------------------------------------------------------------------
// Frozen contract surface
// ---------------------------------------------------------------------------

test('the resolution contract version and output key set are frozen', () => {
  assert.equal(K3_RESOLUTION_CONTRACT, 'knowledge_resolution/v1');
  assert.equal(RESOLUTION_HISTORY_MAX, 64);
  // The exact serialized surface. A new key cannot appear without failing here,
  // which is what keeps a raw body, prompt, transcript, or output from being
  // added to a resolver response by accident.
  assert.deepEqual([...RESOLVED_KNOWLEDGE_KEYS].sort(), [
    'assertionClass', 'authoritative', 'batchId', 'blocksAcceptance',
    'conflictRelationsDeclared', 'contextId', 'contractVersion', 'displayLabel',
    'durableAuthority', 'governingDecisionId', 'knowledgeId', 'knowledgeKind',
    'normalizedLocalKey', 'normalizedStatement', 'projectId', 'publicationId',
    'reason', 'reviewerClearance', 'reviewerId', 'sourceDigest',
    'statementDigest', 'tier', 'unpublishedVersionsAhead', 'usableState',
    'versionNo',
  ]);
});

test('every usable state the resolver can report belongs to the existing K3 vocabulary', async () => {
  const reported = new Set<string>();
  for (const overrides of [
    {},
    { tier: 'A', durable_authority: false },
    { assertion_class: 'unknown' },
    { conflict_relations: '2' },
    { governing_decision_id: 'DEC-1', edge_found: '1', edge_state: 'active', authority_found: '0' },
    { governing_decision_id: 'DEC-1', edge_found: '1', edge_state: 'stale_requires_revalidation', authority_found: '1', authority_state: 'active' },
    { governing_decision_id: 'DEC-1', edge_found: '1', edge_state: 'active', authority_found: '1', authority_state: 'superseded' },
  ]) {
    const result = await resolveRow(overrides);
    assert.ok(result.ok, JSON.stringify(result));
    reported.add(result.resolved.usableState);
  }
  for (const state of reported) {
    assert.ok((USABLE_STATES as readonly string[]).includes(state), state);
  }
});

// ---------------------------------------------------------------------------
// Request gate — exact, deterministic, no similarity
// ---------------------------------------------------------------------------

test('a valid request derives exactly the canonical identity, never a nearest match', () => {
  const validated = validateResolutionRequest(request());
  assert.ok(validated.ok);
  assert.equal(validated.value.knowledgeId, KNOWLEDGE_ID);
  assert.equal(validated.value.normalizedLocalKey, NORMALIZED_LOCAL_KEY);
});

test('lookup is deterministic under the existing normalization law only', () => {
  const a = validateResolutionRequest(request({ localKey: '  Purchase   Order ' }));
  const b = validateResolutionRequest(request({ localKey: 'purchase order' }));
  assert.ok(a.ok && b.ok);
  // Same normalized form for a case-folded kind: the SAME record.
  assert.equal(a.value.knowledgeId, KNOWLEDGE_ID);
  assert.equal(b.value.knowledgeId, KNOWLEDGE_ID);
});

test('a near-miss local key resolves to a DIFFERENT identity, never the nearest concept', () => {
  const near = validateResolutionRequest(request({ localKey: 'Purchase Orders' }));
  assert.ok(near.ok);
  assert.notEqual(near.value.knowledgeId, KNOWLEDGE_ID);
});

test('the same label in another context is a different identity', () => {
  const other = validateResolutionRequest(request({ contextId: 'billing' }));
  assert.ok(other.ok);
  assert.notEqual(other.value.knowledgeId, KNOWLEDGE_ID);
});

test('a malformed project, slug, context, kind, or local key is refused', () => {
  for (const override of [
    { projectId: 'not-a-uuid' },
    { projectSlug: 'has space' },
    { contextId: '' },
    { knowledgeKind: 'not_a_kind' as never },
    { localKey: '   ' },
  ]) {
    const validated = validateResolutionRequest(request(override));
    assert.equal(validated.ok, false, JSON.stringify(override));
  }
});

test('a non-record request is refused rather than coerced', () => {
  for (const value of [null, undefined, 'x', 42, [], Object.assign(Object.create({ evil: 1 }), request())]) {
    assert.equal(validateResolutionRequest(value).ok, false);
  }
});

test('forbidden raw or secret content in a lookup key is refused, not stripped', () => {
  for (const localKey of ['api_key: abcdefgh', 'raw transcript body', 'C:/Users/x/secret.md']) {
    assert.equal(validateResolutionRequest(request({ localKey })).ok, false, localKey);
  }
});

test('an invalid request never reaches the database', async () => {
  let queried = false;
  const client = {
    async query() {
      queried = true;
      return { rows: [] };
    },
  };
  const result = await resolveCurrentKnowledge(client as never, request({ projectId: 'nope' }));
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'invalid_resolution_request');
  assert.equal(queried, false);
});

// ---------------------------------------------------------------------------
// The frozen statement
// ---------------------------------------------------------------------------

test('the resolver statement is project-scoped at every durable hop', () => {
  const sql = RESOLVE_CURRENT_KNOWLEDGE_SQL;
  // The knowledge tables key by lifecycle UUID; the E5 tables key by slug.
  assert.match(sql, /knowledge_records[\s\S]*?project_id = \$2::uuid/);
  assert.match(sql, /knowledge_record_versions[\s\S]*?project_id = \$2::uuid/);
  assert.match(sql, /knowledge_publications[\s\S]*?project_id = \$2::uuid/);
  assert.match(sql, /knowledge_relations[\s\S]*?project_id = \$2::uuid/);
  assert.match(sql, /decision_dependency_edges[\s\S]*?project_id = \$4::text/);
  assert.match(sql, /decision_authority_store[\s\S]*?project_id = \$4::text/);
  assert.match(sql, /context_id = \$3::text/);
});

test('currency is decided by version order and a stable tiebreak, never by a wall clock', () => {
  const sql = RESOLVE_CURRENT_KNOWLEDGE_SQL;
  assert.match(sql, /ORDER BY publication_id/);
  // clock_timestamp() is not monotonic across sessions, so published_at can
  // never decide which publication is current.
  assert.doesNotMatch(sql, /ORDER BY[^\n]*published_at/);
  assert.match(sql, /max\(p\.version_no\)/);
});

test('the resolver reads the EXISTING E5 dependent kind rather than a second graph', () => {
  assert.match(RESOLVE_CURRENT_KNOWLEDGE_SQL, /dependent_kind = 'knowledge'/);
  // No parallel knowledge-only dependency table.
  assert.doesNotMatch(RESOLVE_CURRENT_KNOWLEDGE_SQL, /knowledge_dependency_edges/);
});

test('the resolver only ever reads: no durable write can hide in the statement', () => {
  for (const sql of [RESOLVE_CURRENT_KNOWLEDGE_SQL, KNOWLEDGE_PUBLICATION_HISTORY_SQL]) {
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP)\b/i);
  }
});

test('history is bounded, project-scoped, and ordered newest first', () => {
  const sql = KNOWLEDGE_PUBLICATION_HISTORY_SQL;
  assert.match(sql, /project_id = \$2::uuid/);
  assert.match(sql, /ORDER BY[\s\S]*version_no DESC/);
  assert.match(sql, /LIMIT \$4::int/);
});

// ---------------------------------------------------------------------------
// Authority-first resolution
// ---------------------------------------------------------------------------

test('a reviewed Tier B publication with no governing decision is current authority', async () => {
  const result = await resolveRow();
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'current');
  assert.equal(result.resolved.authoritative, true);
  assert.equal(result.resolved.durableAuthority, true);
  assert.equal(result.resolved.blocksAcceptance, false);
  assert.equal(result.resolved.reason, 'publication_authority_active');
  assert.equal(result.resolved.knowledgeId, KNOWLEDGE_ID);
  assert.equal(result.resolved.versionNo, 1);
});

test('an admitted but UNPUBLISHED record never resolves as authority', async () => {
  const result = await resolveCurrentKnowledge(
    clientOf([row({ publication_id: null, version_no: null, tier: null, max_admitted_version: 3 })]) as never,
    request(),
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'no_current_publication');
});

test('newer admitted-but-unpublished versions are surfaced but never become current', async () => {
  const result = await resolveRow({ max_admitted_version: 4, version_no: 2 });
  assert.ok(result.ok);
  assert.equal(result.resolved.versionNo, 2);
  assert.equal(result.resolved.unpublishedVersionsAhead, 2);
  // The published version is still the authority; the gap is disclosed, not hidden.
  assert.equal(result.resolved.usableState, 'current');
});

test('a record absent from this project and context is not found, and nothing leaks', async () => {
  const result = await resolveCurrentKnowledge(
    clientOf([row({ record_found: '0', publication_id: null })]) as never,
    request(),
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'not_found');
});

test('an empty result set fails closed rather than reading as absent authority', async () => {
  const result = await resolveCurrentKnowledge(clientOf([]) as never, request());
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'resolution_failed');
});

test('a query failure fails closed and discloses no database detail', async () => {
  const client = {
    async query() {
      throw new Error('relation "knowledge_publications" does not exist');
    },
  };
  const result = await resolveCurrentKnowledge(client as never, request());
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'resolution_failed');
});

// ---------------------------------------------------------------------------
// Ambiguity and conflict fail closed
// ---------------------------------------------------------------------------

test('two publications of the top version that disagree on authority fail closed', async () => {
  const result = await resolveCurrentKnowledge(
    clientOf([row({ authority_variants: '2' })]) as never,
    request(),
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'ambiguous_publication_authority');
});

test('two AGREEING publications of the top version resolve deterministically', async () => {
  const result = await resolveRow({ authority_variants: '1' });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'current');
});

test('the conflict gate counts conflicts_with in BOTH directions, project-scoped', () => {
  const sql = RESOLVE_CURRENT_KNOWLEDGE_SQL;
  const conflicts = sql.slice(sql.indexOf('conflicts AS'), sql.indexOf('SELECT\n    (SELECT count(*) FROM record)'));
  // A conflict is symmetric in MEANING, but the relation table stores one row
  // per ordered pair. Matching only the source would let the counterpart of a
  // declared conflict resolve as current.
  assert.match(conflicts, /source_knowledge_id = record\.knowledge_id/);
  assert.match(conflicts, /target_knowledge_id = record\.knowledge_id/);
  assert.match(conflicts, /\bOR\b/);
  // Project scoping is not sacrificed to reach the second direction.
  assert.match(conflicts, /kr\.project_id = \$2::uuid/);
  assert.match(conflicts, /relation_type = 'conflicts_with'/);
});

test('a declared conflict relation refuses current authority and is surfaced', async () => {
  const result = await resolveRow({ conflict_relations: '1' });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'conflict');
  assert.equal(result.resolved.authoritative, false);
  assert.equal(result.resolved.blocksAcceptance, true);
  assert.equal(result.resolved.conflictRelationsDeclared, 1);
  assert.equal(result.resolved.reason, 'conflicting_record_relation_declared');
});

test('conflict outranks every lesser degradation', async () => {
  const result = await resolveRow({
    conflict_relations: '1',
    tier: 'A',
    durable_authority: false,
    assertion_class: 'unknown',
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'stale_requires_revalidation',
    authority_found: '1',
    authority_state: 'superseded',
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'conflict');
});

// ---------------------------------------------------------------------------
// E5 governing authority and durable freshness state
// ---------------------------------------------------------------------------

test('a stale E5 dependency edge makes the record stale, never silently current', async () => {
  const result = await resolveRow({
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'stale_requires_revalidation',
    authority_found: '1',
    authority_state: 'active',
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'stale');
  assert.equal(result.resolved.authoritative, false);
  assert.equal(result.resolved.reason, 'governing_decision_stale_requires_revalidation');
});

test('a superseded governing decision makes the record stale', async () => {
  const result = await resolveRow({
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'active',
    authority_found: '1',
    authority_state: 'superseded',
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'stale');
  assert.equal(result.resolved.reason, 'required_authority_superseded');
});

test('any non-active governing state is treated as inactive by default', async () => {
  for (const state of ['superseded', 'revoked', 'expired']) {
    const result = await resolveRow({
      governing_decision_id: 'DEC-1',
      edge_found: '1',
      edge_state: 'active',
      authority_found: '1',
      authority_state: state,
    });
    assert.ok(result.ok, state);
    assert.equal(result.resolved.usableState, 'stale', state);
  }
});

test('an unverifiable governing authority is disclosed as qualified, never current', async () => {
  // The edge exists and is active, but E5 has not ingested the decision itself:
  // absence is not proof of supersession, and it is not proof of currency either.
  const result = await resolveRow({
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'active',
    authority_found: '0',
    authority_state: null,
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'qualified');
  assert.equal(result.resolved.authoritative, false);
  assert.equal(result.resolved.reason, 'governing_authority_unverified');
});

test('a governing decision with NO dependency edge fails closed', async () => {
  // Publication writes the edge in the same statement, so its absence means the
  // durable dependency state cannot be trusted at all.
  const result = await resolveCurrentKnowledge(
    clientOf([row({ governing_decision_id: 'DEC-1', edge_found: '0', edge_state: null })]) as never,
    request(),
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'dependency_state_missing');
});

test('an active governing decision with an active edge is current authority', async () => {
  const result = await resolveRow({
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'active',
    authority_found: '1',
    authority_state: 'active',
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'current');
  assert.equal(result.resolved.authoritative, true);
  assert.equal(result.resolved.governingDecisionId, 'DEC-1');
});

test('a stale edge outranks an unverifiable authority row', async () => {
  const result = await resolveRow({
    governing_decision_id: 'DEC-1',
    edge_found: '1',
    edge_state: 'stale_requires_revalidation',
    authority_found: '0',
    authority_state: null,
  });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'stale');
});

// ---------------------------------------------------------------------------
// Tier and assertion-class disclosure
// ---------------------------------------------------------------------------

test('a Tier A publication is reviewed but never durable current authority', async () => {
  const result = await resolveRow({ tier: 'A', durable_authority: false });
  assert.ok(result.ok);
  assert.equal(result.resolved.tier, 'A');
  assert.equal(result.resolved.durableAuthority, false);
  assert.equal(result.resolved.usableState, 'qualified');
  assert.equal(result.resolved.authoritative, false);
  assert.equal(result.resolved.reason, 'tier_a_not_durable_authority');
});

test('a published unknown assertion requires review rather than reading as fact', async () => {
  const result = await resolveRow({ assertion_class: 'unknown' });
  assert.ok(result.ok);
  assert.equal(result.resolved.usableState, 'review_required');
  assert.equal(result.resolved.authoritative, false);
  assert.equal(result.resolved.reason, 'unknown_assertion_requires_resolution');
});

test('a durable_authority flag disagreeing with its tier is corrupt, both ways', async () => {
  // publication.ts records durable_authority FROM the tier policy: Tier A is
  // never durable authority, Tier B and C always are. A stored row where the
  // two disagree cannot have been written by that policy, so it is corrupt
  // state rather than a publication with unusual authority — and reading it
  // either way would misreport what a reviewer actually ratified.
  const overClaim = await resolveCurrentKnowledge(
    clientOf([row({ tier: 'A', durable_authority: true })]) as never,
    request(),
  );
  assert.equal(overClaim.ok, false, 'Tier A claiming durable authority must fail closed');
  assert.ok(!overClaim.ok && overClaim.error === 'resolution_failed');

  for (const tier of ['B', 'C']) {
    const underClaim = await resolveCurrentKnowledge(
      clientOf([row({ tier, durable_authority: false })]) as never,
      request(),
    );
    assert.equal(underClaim.ok, false, `Tier ${tier} disclaiming durable authority must fail closed`);
    assert.ok(!underClaim.ok && underClaim.error === 'resolution_failed');
  }
});

test('a tier consistent with its durable_authority flag still resolves', async () => {
  const tierA = await resolveRow({ tier: 'A', durable_authority: false });
  assert.ok(tierA.ok);
  assert.equal(tierA.resolved.usableState, 'qualified');

  for (const tier of ['B', 'C'] as const) {
    const durable = await resolveRow({ tier, durable_authority: true });
    assert.ok(durable.ok, tier);
    assert.equal(durable.resolved.usableState, 'current', tier);
    assert.equal(durable.resolved.durableAuthority, true, tier);
  }
});

test('history rejects a publication row whose tier and durable_authority disagree', async () => {
  const entry = (overrides: Record<string, unknown>) => ({
    publication_id: `kpub_${'a'.repeat(32)}`,
    version_no: 1,
    tier: 'B',
    reviewer_id: 'r1',
    reviewer_clearance: 'user',
    durable_authority: true,
    governing_decision_id: null,
    batch_id: 'b1',
    ...overrides,
  });
  for (const overrides of [{ tier: 'A', durable_authority: true }, { tier: 'B', durable_authority: false }]) {
    const result = await listKnowledgePublicationHistory(
      clientOf([entry(overrides)]) as never,
      request(),
    );
    assert.equal(result.ok, false, JSON.stringify(overrides));
    assert.ok(!result.ok && result.error === 'resolution_failed');
  }
  // The consistent baseline still lists.
  const ok = await listKnowledgePublicationHistory(clientOf([entry({})]) as never, request());
  assert.ok(ok.ok);
  assert.equal(ok.publications.length, 1);
});

test('a corrupt durable row fails closed rather than resolving partial authority', async () => {
  for (const override of [
    { tier: 'Z' },
    { reviewer_clearance: 'root' },
    { publication_id: 'not-a-publication-id' },
    { assertion_class: 'freeform' },
    { statement_digest: 'short' },
    { version_no: 0 },
    { context_id: 'a-different-context' },
  ]) {
    const result = await resolveCurrentKnowledge(clientOf([row(override)]) as never, request());
    assert.equal(result.ok, false, JSON.stringify(override));
    assert.ok(!result.ok && result.error === 'resolution_failed', JSON.stringify(override));
  }
});

test('the resolved projection exposes exactly the frozen key set and no raw sink', async () => {
  const result = await resolveRow();
  assert.ok(result.ok);
  assert.deepEqual(Object.keys(result.resolved).sort(), [...RESOLVED_KNOWLEDGE_KEYS].sort());
  const serialized = JSON.stringify(result.resolved);
  assert.doesNotMatch(serialized, /prompt|transcript|stdout|stderr|model_(request|response)|api[_-]?key|secret/i);
});

// ---------------------------------------------------------------------------
// Immutable history stays queryable
// ---------------------------------------------------------------------------

test('historical publications remain queryable behind the current one', async () => {
  const capture: { sql?: string; params?: unknown[] } = {};
  const client = clientOf([
    { publication_id: `kpub_${'b'.repeat(32)}`, version_no: 2, tier: 'B', reviewer_id: 'r2', reviewer_clearance: 'user', durable_authority: true, governing_decision_id: null, batch_id: 'b2' },
    { publication_id: `kpub_${'a'.repeat(32)}`, version_no: 1, tier: 'B', reviewer_id: 'r1', reviewer_clearance: 'user', durable_authority: true, governing_decision_id: 'DEC-1', batch_id: 'b1' },
  ], capture);
  const result = await listKnowledgePublicationHistory(client as never, request());
  assert.ok(result.ok);
  assert.equal(result.publications.length, 2);
  assert.equal(result.publications[0].versionNo, 2);
  assert.equal(result.publications[1].versionNo, 1);
  assert.equal(result.publications[1].governingDecisionId, 'DEC-1');
  assert.deepEqual(capture.params, [KNOWLEDGE_ID, PROJECT_ID, CONTEXT, RESOLUTION_HISTORY_MAX]);
});

test('a history limit is clamped to the frozen ceiling and a floor of one', async () => {
  for (const [requested, expected] of [[0, 1], [-5, 1], [10, 10], [10_000, RESOLUTION_HISTORY_MAX]] as const) {
    const capture: { params?: unknown[] } = {};
    const result = await listKnowledgePublicationHistory(clientOf([], capture) as never, request(), requested);
    assert.ok(result.ok);
    assert.equal(capture.params?.[3], expected, `limit ${requested}`);
  }
});

test('history refuses an invalid request and a failed query without leaking detail', async () => {
  const invalid = await listKnowledgePublicationHistory(clientOf([]) as never, request({ projectId: 'x' }));
  assert.equal(invalid.ok, false);
  assert.ok(!invalid.ok && invalid.error === 'invalid_resolution_request');

  const broken = {
    async query() {
      throw new Error('connection terminated unexpectedly');
    },
  };
  const failed = await listKnowledgePublicationHistory(broken as never, request());
  assert.equal(failed.ok, false);
  assert.ok(!failed.ok && failed.error === 'resolution_failed');
});

test('a corrupt history row fails the whole listing closed', async () => {
  const result = await listKnowledgePublicationHistory(
    clientOf([{ publication_id: 'bogus', version_no: 1, tier: 'B', reviewer_id: 'r', reviewer_clearance: 'user', durable_authority: true, governing_decision_id: null, batch_id: 'b' }]) as never,
    request(),
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'resolution_failed');
});
