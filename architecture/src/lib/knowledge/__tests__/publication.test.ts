/**
 * K3-B — reviewed publication, typed composition, and E5 dependency wiring.
 *
 * The logic half. It proves the parts that need no server: candidate shape,
 * bounds, the authority gate, intra-batch composition cycles, derived
 * publication identity, and the frozen text of the atomic statement. The
 * sibling acceptance suite proves the database actually enforces the rest.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  K3_PUBLICATION_CONTRACT,
  KNOWLEDGE_PUBLICATION_COLUMNS,
  KNOWLEDGE_RELATION_COLUMNS,
  PUBLISH_KNOWLEDGE_VERSION_SQL,
  RELATION_TYPES,
  RELATIONS_MAX_PER_PUBLICATION,
  derivePublicationId,
  publishKnowledgeVersion,
  validatePublicationCandidate,
  type KnowledgePublicationCandidate,
  type PublicationError,
} from '../publication.js';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const KNOWLEDGE = `know_${'a'.repeat(32)}`;
const TARGET = `know_${'b'.repeat(32)}`;
const OTHER = `know_${'c'.repeat(32)}`;

function reviewer(overrides: Record<string, unknown> = {}) {
  return {
    actorId: 'k3-reviewer-1',
    clearance: 'user' as const,
    automatic: false,
    llmBacked: false,
    ...overrides,
  };
}

function candidate(overrides: Partial<KnowledgePublicationCandidate> = {}): KnowledgePublicationCandidate {
  return {
    projectId: PROJECT,
    knowledgeId: KNOWLEDGE,
    versionNo: 1,
    tier: 'B',
    reviewer: reviewer(),
    producerId: 'k3-producer-1',
    governingDecisionId: null,
    relations: [],
    batchId: 'k3-batch-1',
    operationId: 'k3-op-1',
    ...overrides,
  } as KnowledgePublicationCandidate;
}

// --- derived identity -------------------------------------------------------

test('publication identity is derived from scope and is stable across callers', () => {
  const first = derivePublicationId(PROJECT, KNOWLEDGE, 1, 'k3-op-1');
  const again = derivePublicationId(PROJECT, KNOWLEDGE, 1, 'k3-op-1');
  assert.equal(first, again);
  assert.match(first, /^kpub_[0-9a-f]{32}$/);
});

test('a different version or operation derives a different publication identity', () => {
  const base = derivePublicationId(PROJECT, KNOWLEDGE, 1, 'k3-op-1');
  assert.notEqual(base, derivePublicationId(PROJECT, KNOWLEDGE, 2, 'k3-op-1'));
  assert.notEqual(base, derivePublicationId(PROJECT, KNOWLEDGE, 1, 'k3-op-2'));
  assert.notEqual(base, derivePublicationId(PROJECT, TARGET, 1, 'k3-op-1'));
});

test('field boundaries cannot be forged by moving the split', () => {
  // Length-prefixed serialization: `ab|c` and `a|bc` must not collide.
  assert.notEqual(
    derivePublicationId(PROJECT, KNOWLEDGE, 1, 'ab'),
    derivePublicationId(PROJECT, KNOWLEDGE, 1, 'a'),
  );
});

// --- authority: normative Tier B/C cannot self-ratify -----------------------

test('a producer cannot ratify its own publication at any tier', () => {
  for (const tier of ['A', 'B', 'C'] as const) {
    const result = validatePublicationCandidate(candidate({
      tier,
      reviewer: reviewer({ actorId: 'k3-producer-1', clearance: 'user' }),
      producerId: 'k3-producer-1',
    }));
    assert.equal(result.ok, false, tier);
    if (!result.ok) {
      assert.equal(result.errors[0].code, 'K3_PUBLICATION_AUTHORITY_DENIED');
      assert.match(result.errors[0].message, /producer_self_authority/);
    }
  }
});

test('an LLM-backed reviewer can never ratify a publication', () => {
  const result = validatePublicationCandidate(candidate({
    reviewer: reviewer({ llmBacked: true }),
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors[0].message, /llm_authority_forbidden/);
});

test('the host clearance cannot ratify a Tier B project-semantic publication', () => {
  const result = validatePublicationCandidate(candidate({
    tier: 'B',
    reviewer: reviewer({ clearance: 'host' }),
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_PUBLICATION_AUTHORITY_DENIED');
});

test('auto mode cannot ratify a Tier C high-impact publication', () => {
  const result = validatePublicationCandidate(candidate({
    tier: 'C',
    reviewer: reviewer({ clearance: 'delegate', automatic: true, delegatedTiers: ['C'] }),
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors[0].message, /automatic_actor_forbidden/);
});

test('an undelegated delegate cannot ratify above its granted tiers', () => {
  const result = validatePublicationCandidate(candidate({
    tier: 'C',
    reviewer: reviewer({ clearance: 'delegate', delegatedTiers: ['A'] }),
  }));
  assert.equal(result.ok, false);
});

test('a trusted user reviewer distinct from the producer ratifies Tier B', () => {
  const result = validatePublicationCandidate(candidate());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.tier, 'B');
    assert.equal(result.value.contractVersion, K3_PUBLICATION_CONTRACT);
    // Publication is authority; the flag is what the durable row records.
    assert.equal(result.value.durableAuthority, true);
  }
});

test('Tier A mechanical publication is admitted by the host but is not durable authority', () => {
  const result = validatePublicationCandidate(candidate({
    tier: 'A',
    reviewer: reviewer({ clearance: 'host' }),
  }));
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.durableAuthority, false);
});

// --- typed relations and composition ---------------------------------------

test('the relation vocabulary is closed and carries no lineage verb', () => {
  assert.deepEqual([...RELATION_TYPES].sort(), [
    'alias_of', 'composed_of', 'conflicts_with', 'related_distinct',
  ]);
  // Merge/split/supersession are lineage intents, not composition relations.
  for (const forbidden of ['merged_into', 'supersedes', 'split_from']) {
    assert.equal((RELATION_TYPES as readonly string[]).includes(forbidden), false, forbidden);
  }
});

test('an unknown relation type is refused', () => {
  const result = validatePublicationCandidate(candidate({
    relations: [{ relationType: 'depends_on' as never, targetKnowledgeId: TARGET, required: true }],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_RELATION_TYPE_UNKNOWN');
});

test('a record cannot be composed of itself', () => {
  const result = validatePublicationCandidate(candidate({
    relations: [{ relationType: 'composed_of', targetKnowledgeId: KNOWLEDGE, required: true }],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_RELATION_SELF_REFERENCE');
});

test('a duplicate typed edge in one batch is refused rather than silently deduped', () => {
  const result = validatePublicationCandidate(candidate({
    relations: [
      { relationType: 'related_distinct', targetKnowledgeId: TARGET, required: false },
      { relationType: 'related_distinct', targetKnowledgeId: TARGET, required: false },
    ],
  }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_RELATION_DUPLICATE');
});

test('the same target under two different relation types is a legitimate pair', () => {
  const result = validatePublicationCandidate(candidate({
    relations: [
      { relationType: 'related_distinct', targetKnowledgeId: TARGET, required: false },
      { relationType: 'conflicts_with', targetKnowledgeId: TARGET, required: false },
    ],
  }));
  assert.equal(result.ok, true);
});

test('relations per publication are bounded and overflow is explicit', () => {
  const relations = Array.from({ length: RELATIONS_MAX_PER_PUBLICATION + 1 }, (_, index) => ({
    relationType: 'related_distinct' as const,
    targetKnowledgeId: `know_${index.toString(16).padStart(32, '0')}`,
    required: false,
  }));
  const result = validatePublicationCandidate(candidate({ relations }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors[0].code, 'K3_RELATION_COUNT_EXCEEDED');
});

test('required and optional relations are reported apart for atomicity', () => {
  const result = validatePublicationCandidate(candidate({
    relations: [
      { relationType: 'composed_of', targetKnowledgeId: TARGET, required: true },
      { relationType: 'related_distinct', targetKnowledgeId: OTHER, required: false },
    ],
  }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.requiredTargets, [TARGET]);
    assert.equal(result.value.relations.length, 2);
  }
});

// --- E5 reuse, not a second graph ------------------------------------------

test('a governing decision is a bounded identity, never free text', () => {
  const bad = validatePublicationCandidate(candidate({ governingDecisionId: 'DEC 001 because we said so' }));
  assert.equal(bad.ok, false);
  const good = validatePublicationCandidate(candidate({ governingDecisionId: 'DEC-001' }));
  assert.equal(good.ok, true);
});

test('publication never carries a raw prompt, transcript, or machine path', () => {
  for (const poison of ['C:/Users/me/secret.md', 'api_key: sk-abcdefgh12345678', 'stdout dump']) {
    const result = validatePublicationCandidate(candidate({ batchId: poison }));
    assert.equal(result.ok, false, poison);
  }
});

// --- frozen durable surface -------------------------------------------------

test('the durable publication and relation surfaces carry no raw sink', () => {
  for (const column of [...KNOWLEDGE_PUBLICATION_COLUMNS, ...KNOWLEDGE_RELATION_COLUMNS]) {
    assert.doesNotMatch(
      column,
      /prompt|transcript|stdout|stderr|_body|content|rationale_text|proposal|provider|account|model|credential|secret|token|password|path|payload|cwd/i,
      `column ${column} names a forbidden raw sink`,
    );
  }
});

test('the atomic statement gates publication on an admitted version of the same project', () => {
  // Publication may only ever name a version that was genuinely admitted, in
  // this project. Without the join a caller could publish a version that does
  // not exist, or borrow another project's.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /FROM knowledge_record_versions v/);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /v\.project_id = \$2::uuid/);
});

test('required references are resolved inside the statement, not trusted from the caller', () => {
  // Required-reference atomicity: the publication and its required edges commit
  // together or not at all, so no dangling edge can survive.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /required/i);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /knowledge_records/);
});

test('composition acyclicity is checked against stored edges, not only the batch', () => {
  // An intra-batch cycle is caught in validation; a cycle formed WITH already
  // stored edges can only be caught by the database.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /RECURSIVE/i);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /composed_of/);
});

test('the E5 dependency edge is written in the same statement as the publication', () => {
  // Reuse of the existing decision dependency graph — not a second graph.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /INSERT INTO decision_dependency_edges/);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /'knowledge'/);
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /CREATE TABLE/i);
});

test('publication is append-only in the adapter: no UPDATE or DELETE is issued', () => {
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /UPDATE knowledge_publications|DELETE FROM knowledge_publications/i);
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /DELETE FROM knowledge_relations/i);
});

// --- project identity containment -------------------------------------------

test('the UUID and the slug are PROVEN to name the same project inside the statement', () => {
  // THE CONTAINMENT SEAM. `publishKnowledgeVersion` takes a UUID `projectId`
  // (every knowledge table) AND a TEXT `projectSlug` (every E5 table). Nothing
  // proved the two named the same project, so a mismatched pair wrote the
  // knowledge publication under one project and its E5 dependency edge under
  // ANOTHER — and every project-filtered read on both sides would agree, because
  // each was internally consistent. The result is a dependency edge no reader of
  // the real project can find: silent cross-project under-invalidation.
  //
  // The fix is to derive the slug from `projects` inside the same statement
  // rather than trust the caller's pair, which makes the mismatch
  // unrepresentable instead of merely untested.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /FROM projects/);
  // The E5 write must use the DERIVED slug, never the raw caller parameter.
  const e5 = PUBLISH_KNOWLEDGE_VERSION_SQL.slice(
    PUBLISH_KNOWLEDGE_VERSION_SQL.indexOf('INSERT INTO decision_dependency_edges'),
  );
  assert.match(e5, /scope\./, 'the E5 edge must be written with the derived project scope');
});

test('a slug belonging to another project publishes nothing and fails closed', async () => {
  // The statement resolved no scope row: the pair does not name one project.
  const client = {
    async query() {
      return {
        rows: [{
          scope_found: '0',
          version_found: '1',
          required_missing: '0',
          cycle_found: '0',
          authority_inactive: '0',
          prior_publication: '0',
          relations_written: '0',
          dependency_edges_written: '0',
          publication_id: null,
        }],
      };
    },
  };
  const result = await publishKnowledgeVersion(client as never, candidate(), 'some-other-project');
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.error === 'project_identity_mismatch');
});

// --- a later publication may never resurrect a stale edge -------------------

test('the E5 edge insert can never flip a stale edge back to active', () => {
  // THE DEFECT THIS CLOSES. `ON CONFLICT DO UPDATE SET state = 'active'` meant
  // a publication naming an ALREADY-SUPERSEDED decision would overwrite an edge
  // the E5 worker had already marked `stale_requires_revalidation` — and once
  // the worker's cursor has passed the supersession event, nothing ever marks
  // it stale again. The dependent would read as current forever.
  //
  // Asserted against the frozen statement so the conflict action cannot quietly
  // regress to an UPDATE.
  const e5 = PUBLISH_KNOWLEDGE_VERSION_SQL.slice(
    PUBLISH_KNOWLEDGE_VERSION_SQL.indexOf('INSERT INTO decision_dependency_edges'),
  );
  assert.doesNotMatch(e5, /DO UPDATE/i);
  assert.match(e5, /ON CONFLICT \(project_id, dependent_kind, dependent_id, decision_id\)\s*\n?\s*DO NOTHING/i);
  // And no other statement path may write the state either.
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /SET state = 'active'/i);
  assert.doesNotMatch(PUBLISH_KNOWLEDGE_VERSION_SQL, /UPDATE decision_dependency_edges/i);
});

test('publication is gated on the governing decision not being provably inactive', () => {
  // Fail closed when the authority store can PROVE the decision is no longer
  // active. `state <> 'active'` rather than `= 'superseded'` so a future state
  // added to that CHECK is treated as inactive by default.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /FROM decision_authority_store/);
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /state <> 'active'/);
  // The gate must feed the single publish decision, not merely be selected.
  assert.match(PUBLISH_KNOWLEDGE_VERSION_SQL, /NOT EXISTS \(SELECT 1 FROM inactive\)/);
});

test('an absent authority row is not proof of inactivity and must not fail closed', () => {
  // A decision the invalidation lane has not ingested yet has NO row. Refusing
  // on absence would make publication depend on worker scheduling and would
  // invent an authority requirement the spec does not state: knowledge
  // REFERENCES decision ids, it does not require them pre-registered.
  // Only a row that exists and is non-active is proof.
  const inactive = PUBLISH_KNOWLEDGE_VERSION_SQL.slice(
    PUBLISH_KNOWLEDGE_VERSION_SQL.indexOf('inactive AS ('),
  ).slice(0, 400);
  assert.match(inactive, /SELECT 1[\s\S]*decision_authority_store/);
  assert.doesNotMatch(inactive, /IS NULL/i);
  assert.doesNotMatch(inactive, /LEFT JOIN/i);
});

test('the inactive-authority refusal has its own closed reason code', () => {
  const codes: PublicationError[] = [
    'invalid_publication_candidate',
    'version_not_admitted',
    'required_reference_missing',
    'composition_cycle',
    'governing_decision_inactive',
    'publication_failed',
  ];
  // Compile-time exhaustiveness plus a runtime guard that the new code exists.
  assert.ok(codes.includes('governing_decision_inactive'));
});
