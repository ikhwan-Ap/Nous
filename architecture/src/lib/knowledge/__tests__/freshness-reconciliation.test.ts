/**
 * K3-F durable freshness reconciliation — focused logic suite.
 *
 * `freshness.ts` is a PURE contract over caller-supplied facts and says it
 * "cannot authenticate caller-supplied decisions". This suite pins the durable
 * half: the pass that reads facts the caller cannot fabricate, derives the four
 * facets through the SAME `computeKnowledgeFreshness`, and persists them.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  K3_RECONCILIATION_CONTRACT,
  KNOWLEDGE_FRESHNESS_STATE_COLUMNS,
  RECONCILE_KNOWLEDGE_FRESHNESS_SQL,
  SELECT_RECONCILIATION_BATCH_SQL,
  RECONCILIATION_BATCH_MAX,
  deriveCompositionDigest,
  deriveFreshnessFacts,
  reconcileKnowledgeFreshness,
} from '../freshness-reconciliation.js';
import { computeKnowledgeFreshness } from '../freshness.js';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const PARENT = `know_${'a'.repeat(32)}`;
const CHILD = `know_${'b'.repeat(32)}`;
const OTHER = `know_${'c'.repeat(32)}`;

/** Read the derived terminology facts without widening the contract's input type. */
function termsOf(input: unknown): { conceptId: string; outcome: string }[] {
  return (input as { terminology: { conceptId: string; outcome: string }[] }).terminology;
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    knowledge_id: PARENT,
    version_no: '2',
    assertion_class: 'explicit_fact',
    source_digest: 'd'.repeat(64),
    governing_decision_id: null,
    edge_found: '0',
    edge_state: null,
    authority_found: '0',
    authority_state: null,
    lineage_state: 'active',
    conflict_relations: '0',
    accepted_aliases: '0',
    child_count: '0',
    composition_digest: null,
    stored_composition_digest: null,
    ...overrides,
  };
}

test('contract and durable column surface carry no raw sink', () => {
  assert.equal(K3_RECONCILIATION_CONTRACT, 'knowledge_reconciliation/v1');
  const forbidden = /(^|_)(content|body|prompt|transcript|stdout|stderr|response|path|secret|token)$/;
  for (const column of KNOWLEDGE_FRESHNESS_STATE_COLUMNS) {
    assert.doesNotMatch(column, forbidden, `${column} is a raw sink`);
  }
  // The four facets are persisted separately: the aggregate cannot hide one.
  const persisted: readonly string[] = KNOWLEDGE_FRESHNESS_STATE_COLUMNS;
  for (const facet of ['source_facet', 'authority_facet', 'implementation_facet', 'terminology_facet']) {
    assert.ok(persisted.includes(facet), `${facet} must be persisted`);
  }
  assert.ok(persisted.includes('dependency_digest'));
  assert.ok(persisted.includes('composition_digest'));
});

test('reconciliation reuses the existing graphs and adds no cursor table', () => {
  const sql = `${RECONCILE_KNOWLEDGE_FRESHNESS_SQL}\n${SELECT_RECONCILIATION_BATCH_SQL}`;
  // E5 remains the only dependency graph; relations remain the only composition graph.
  assert.match(sql, /decision_dependency_edges/);
  assert.match(sql, /knowledge_relations/);
  // No second dependency graph, and no private cursor table.
  assert.doesNotMatch(sql, /knowledge_dependency_edges|knowledge_reconciliation_cursor/);
  // Bounded, not an unbounded scan.
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /LIMIT/);
  assert.doesNotMatch(sql, /\bBEGIN\b|\bCOMMIT\b/i);
});

test('the composition digest changes when a child version changes, and only then', () => {
  const base = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'e'.repeat(64) },
  ]);
  const same = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'e'.repeat(64) },
  ]);
  assert.equal(base, same, 'idempotent for identical children');

  const bumped = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 2, statementDigest: 'e'.repeat(64) },
  ]);
  assert.notEqual(base, bumped, 'a new child version must change the digest');

  const restated = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'f'.repeat(64) },
  ]);
  assert.notEqual(base, restated, 'a changed child statement must change the digest');

  // Child ORDER must not matter: the digest is over a canonical ordering.
  const ab = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'e'.repeat(64) },
    { knowledgeId: OTHER, versionNo: 1, statementDigest: 'e'.repeat(64) },
  ]);
  const ba = deriveCompositionDigest([
    { knowledgeId: OTHER, versionNo: 1, statementDigest: 'e'.repeat(64) },
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'e'.repeat(64) },
  ]);
  assert.equal(ab, ba);
  // No children is null, distinct from a digest over an empty list.
  assert.equal(deriveCompositionDigest([]), null);
});

test('a parent whose stored composition digest no longer matches becomes stale', () => {
  const facts = deriveFreshnessFacts(row({
    child_count: '1',
    composition_digest: '1'.repeat(64),
    stored_composition_digest: '2'.repeat(64),
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    // A changed child stales the parent summary — never silently current.
    assert.equal(result.projection.facets.source.state, 'stale');
    assert.equal(result.projection.usableState, 'stale');
    assert.equal(result.projection.blocksAcceptance, true);
  }
});

test('a staled parent STAYS stale across passes: the baseline is not rebaselined', () => {
  // THE SELF-HEAL DEFECT. The pass that detects a changed child also wrote the
  // NEW digest as the stored baseline, so the very next pass compared the new
  // digest against itself, found them equal, and reported the parent current
  // again. A summary that goes stale for one pass and silently heals itself is
  // worse than one that never staled: a reader who polls sees `current`.
  //
  // The baseline may only move when the PARENT is regenerated — a new parent
  // version — because that is the act that actually re-establishes the summary
  // against its children. Until then the stale verdict must persist unchanged.
  const changed = row({
    version_no: '2',
    child_count: '1',
    composition_digest: '1'.repeat(64),
    stored_composition_digest: '2'.repeat(64),
    // The version the stored baseline was captured against — the SAME parent
    // version, so nothing has regenerated this summary.
    stored_cursor_version: '2',
  });
  const facts = deriveFreshnessFacts(changed, PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.projection.usableState, 'stale');
  // What gets PERSISTED as the baseline must remain the old one.
  assert.equal(
    facts.value.persistedCompositionDigest, '2'.repeat(64),
    'a detecting pass must preserve the baseline, not overwrite it',
  );
});

test('a republished parent rebaselines and returns to current', () => {
  // The parent was regenerated against its changed children: a NEW parent
  // version. That is the one act that legitimately re-establishes the baseline,
  // so the new digest is adopted and the summary is current again.
  const republished = row({
    version_no: '3',
    child_count: '1',
    composition_digest: '1'.repeat(64),
    stored_composition_digest: '2'.repeat(64),
    stored_cursor_version: '2',
  });
  const facts = deriveFreshnessFacts(republished, PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.projection.usableState, 'current');
  assert.equal(
    facts.value.persistedCompositionDigest, '1'.repeat(64),
    'a republished parent adopts the current composition as its new baseline',
  );
});

test('a parent whose children are unchanged stays current', () => {
  const facts = deriveFreshnessFacts(row({
    child_count: '1',
    composition_digest: '1'.repeat(64),
    stored_composition_digest: '1'.repeat(64),
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.projection.usableState, 'current');
});

test('a first-ever pass over a composing parent is not spuriously stale', () => {
  // No stored digest yet: this is the first reconciliation, not a change.
  const facts = deriveFreshnessFacts(row({
    child_count: '1',
    composition_digest: '1'.repeat(64),
    stored_composition_digest: null,
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.projection.usableState, 'current');
});

test('an empty projection rebuild derives the publication-time composition baseline', () => {
  const baselineDigest = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 1, statementDigest: 'e'.repeat(64) },
  ]);
  const currentDigest = deriveCompositionDigest([
    { knowledgeId: CHILD, versionNo: 2, statementDigest: 'f'.repeat(64) },
  ]);
  assert.ok(baselineDigest);
  assert.ok(currentDigest);
  assert.notEqual(currentDigest, baselineDigest);

  const facts = deriveFreshnessFacts(row({
    version_no: '1',
    child_count: '1',
    child_facts: [`${CHILD}:2:${'f'.repeat(64)}`],
    baseline_child_facts: [`${CHILD}:1:${'e'.repeat(64)}`],
    stored_composition_digest: null,
    stored_cursor_version: null,
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;

  assert.equal(
    facts.value.persistedCompositionDigest,
    baselineDigest,
    'projection absence must not rebaseline immutable publication history',
  );
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.projection.usableState, 'stale');
    assert.equal(result.projection.blocksAcceptance, true);
  }
});

test('an E5 stale edge stales the record through the shared graph', () => {
  const facts = deriveFreshnessFacts(row({
    governing_decision_id: 'dec-1',
    edge_found: '1',
    edge_state: 'stale_requires_revalidation',
    authority_found: '1',
    authority_state: 'active',
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.projection.facets.authority.state, 'stale');
    assert.equal(result.projection.usableState, 'stale');
  }
});

test('a governing decision E5 has not ingested is qualified, never current', () => {
  const facts = deriveFreshnessFacts(row({
    governing_decision_id: 'dec-1',
    edge_found: '1',
    edge_state: 'active',
    authority_found: '0',
    authority_state: null,
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) assert.notEqual(result.projection.usableState, 'current');
});

test('a missing E5 edge for a governing decision is reconciliation_pending, not current', () => {
  const facts = deriveFreshnessFacts(row({
    governing_decision_id: 'dec-1',
    edge_found: '0',
    edge_state: null,
  }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.projection.usableState, 'reconciliation_pending');
    assert.equal(result.projection.blocksAcceptance, true);
  }
});

test('two accepted synonyms for ONE record are valid and never a conflict', () => {
  // "Settlement Period" and "Settlement Window" both meaning this record is
  // ordinary vocabulary, not ambiguity. Ambiguity is one TERM meaning several
  // records — the opposite direction — and the partial unique index on
  // (project, context, kind, normalized_term) WHERE accepted already makes that
  // unrepresentable. Counting aliases-per-target and calling >1 a conflict
  // inverted the relation and made every well-documented record unusable.
  const facts = deriveFreshnessFacts(row({ accepted_aliases: '2' }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.projection.facets.terminology.state, 'current');
    assert.equal(result.projection.usableState, 'current');
    assert.equal(result.projection.blocksAcceptance, false);
  }
});

test('a single accepted alias is canonical, and none is not a terminology dependency', () => {
  const one = deriveFreshnessFacts(row({ accepted_aliases: '1' }), PROJECT);
  assert.ok(one.ok);
  if (!one.ok) return;
  // `input` is deliberately typed as the pure contract's opaque parameter, so
  // the terminology facts are read through a narrow local view.
  assert.deepEqual(termsOf(one.value.input).map((item) => item.outcome), ['canonical']);
  const oneResult = computeKnowledgeFreshness(one.value.input);
  assert.ok(oneResult.ok);
  if (oneResult.ok) assert.equal(oneResult.projection.facets.terminology.state, 'current');

  const none = deriveFreshnessFacts(row({ accepted_aliases: '0' }), PROJECT);
  assert.ok(none.ok);
  if (!none.ok) return;
  assert.deepEqual(termsOf(none.value.input), [], 'no alias is no terminology claim at all');
  const noneResult = computeKnowledgeFreshness(none.value.input);
  assert.ok(noneResult.ok);
  if (noneResult.ok) assert.equal(noneResult.projection.facets.terminology.state, 'not_applicable');
});

test('the batch derives both current and publication-time child facts from immutable rows', () => {
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /baseline_children AS/);
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /baseline_child_facts/);
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /p\.published_at, p\.publication_id/);
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /parent\.published_at, parent\.publication_id/);
  assert.match(
    SELECT_RECONCILIATION_BATCH_SQL,
    /ORDER BY p\.version_no DESC, p\.published_at DESC, p\.publication_id DESC/,
    'a later retry of an older version must not move the baseline backward',
  );
  assert.doesNotMatch(SELECT_RECONCILIATION_BATCH_SQL, /UPDATE\s+knowledge_publications/i);
});

test('the baseline anchor is the FIRST publication of a version, never a re-ratification', () => {
  // SELF-PASS BY THE BACK DOOR. `derivePublicationId` hashes
  // (project, knowledge, version, operation) and the publish statement only
  // refuses an EXACT identity retry, so the SAME version can be republished
  // under a new operation id and mint a second, LATER publication row.
  //
  // Anchoring `current_pub` on the newest such row would drag the baseline
  // window forward past a child that changed in between, making the derived
  // baseline equal the current composition and returning a stale parent to
  // `current` on a re-ratification that rewrote nothing. Ascending order pins
  // the anchor to when the version was first ratified, so it cannot move.
  assert.match(
    SELECT_RECONCILIATION_BATCH_SQL,
    /ORDER BY p\.knowledge_id, p\.published_at ASC, p\.publication_id ASC/,
    'republishing the SAME parent version must NOT move the composition baseline',
  );
  assert.doesNotMatch(
    SELECT_RECONCILIATION_BATCH_SQL,
    /ORDER BY p\.knowledge_id, p\.published_at DESC/,
    'anchoring on the newest publication of a version is the self-PASS defect',
  );
  // The reason travels WITH the statement. A future reader tuning this ORDER BY
  // for index shape must find the invariant here, not only in a review thread.
  assert.match(
    SELECT_RECONCILIATION_BATCH_SQL,
    /FIRST publication of the record's current version/,
    'the anchor invariant must be stated in the statement itself',
  );
});

test('a malformed publication-time baseline fails closed', () => {
  const facts = deriveFreshnessFacts(row({
    child_facts: [`${CHILD}:2:${'f'.repeat(64)}`],
    baseline_child_facts: ['not-a-child-fact'],
  }), PROJECT);
  assert.deepEqual(facts, { ok: false });
});

test('gaining or losing the whole composition is a stale change', () => {
  for (const [childFacts, baselineFacts] of [
    [[`${CHILD}:1:${'e'.repeat(64)}`], null],
    [null, [`${CHILD}:1:${'e'.repeat(64)}`]],
  ] as const) {
    const facts = deriveFreshnessFacts(row({
      child_count: childFacts?.length ?? 0,
      child_facts: childFacts,
      baseline_child_facts: baselineFacts,
      stored_composition_digest: null,
    }), PROJECT);
    assert.ok(facts.ok);
    if (!facts.ok) continue;
    const result = computeKnowledgeFreshness(facts.value.input);
    assert.ok(result.ok);
    if (result.ok) assert.equal(result.projection.usableState, 'stale');
  }
});

test('the batch counts ACCEPTED aliases per target and never calls that ambiguity', () => {
  // The structural guarantee this derivation now relies on must stay in the
  // schema: if the partial unique index were dropped, one term COULD resolve to
  // several records and reporting no ambiguity would become a false negative.
  assert.match(SELECT_RECONCILIATION_BATCH_SQL, /accepted_aliases/);
  assert.doesNotMatch(SELECT_RECONCILIATION_BATCH_SQL, /ambiguous_aliases/);
});

test('lineage state outranks every facet: a revoked record is never current', () => {
  const facts = deriveFreshnessFacts(row({ lineage_state: 'revoked' }), PROJECT);
  assert.ok(facts.ok);
  if (!facts.ok) return;
  const result = computeKnowledgeFreshness(facts.value.input);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.projection.usableState, 'revoked');
    assert.equal(result.projection.blocksAcceptance, true);
  }

  const superseded = deriveFreshnessFacts(row({ lineage_state: 'superseded' }), PROJECT);
  assert.ok(superseded.ok);
  if (!superseded.ok) return;
  const result2 = computeKnowledgeFreshness(superseded.value.input);
  assert.ok(result2.ok);
  if (result2.ok) assert.equal(result2.projection.usableState, 'superseded');
});

test('reconciliation never reactivates stale authority', () => {
  // The persisted state is derived from E5's verdict; the pass writes freshness
  // state only, and must not UPDATE the dependency edge back to active.
  assert.doesNotMatch(RECONCILE_KNOWLEDGE_FRESHNESS_SQL, /UPDATE\s+decision_dependency_edges/i);
  assert.doesNotMatch(RECONCILE_KNOWLEDGE_FRESHNESS_SQL, /INSERT\s+INTO\s+decision_dependency_edges/i);
  assert.doesNotMatch(RECONCILE_KNOWLEDGE_FRESHNESS_SQL, /state\s*=\s*'active'/i);
});

test('a corrupt durable row fails closed rather than reconciling to current', () => {
  assert.equal(deriveFreshnessFacts(row({ version_no: '0' }), PROJECT).ok, false);
  assert.equal(deriveFreshnessFacts(row({ assertion_class: 'invented' }), PROJECT).ok, false);
  assert.equal(deriveFreshnessFacts(row({ lineage_state: 'invented' }), PROJECT).ok, false);
  assert.equal(deriveFreshnessFacts(row({ source_digest: 'short' }), PROJECT).ok, false);
});

test('a bounded, restart-safe pass reports what it reconciled and is idempotent', async () => {
  const rows = [row({ child_count: '0' })];
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      if (sql === SELECT_RECONCILIATION_BATCH_SQL) return { rows };
      return { rows: [{ written: '1' }] };
    },
  };
  const first = await reconcileKnowledgeFreshness(client, { projectId: PROJECT, projectSlug: 'demo', limit: 10 });
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.reconciled, 1);
    assert.equal(first.truncated, false);
  }
  // An identical second pass derives the identical digest: no truth changed.
  const second = await reconcileKnowledgeFreshness(client, { projectId: PROJECT, projectSlug: 'demo', limit: 10 });
  assert.equal(second.ok, true);
  if (second.ok) assert.equal(second.reconciled, 1);
});

test('the batch is bounded and truncation is disclosed rather than hidden', async () => {
  const rows = Array.from({ length: 3 }, (_, index) => row({
    knowledge_id: `know_${String(index).padStart(32, '0')}`,
  }));
  const client = {
    query: async (sql: string) => {
      if (sql === SELECT_RECONCILIATION_BATCH_SQL) return { rows };
      return { rows: [{ written: '1' }] };
    },
  };
  const result = await reconcileKnowledgeFreshness(client, { projectId: PROJECT, projectSlug: 'demo', limit: 3 });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.reconciled, 3);
    // A full batch means there may be more work: disclosed, never assumed done.
    assert.equal(result.truncated, true);
  }
  // A caller cannot ask for an unbounded pass.
  const over = await reconcileKnowledgeFreshness(client, { projectId: PROJECT, projectSlug: 'demo', limit: 10_000 });
  assert.equal(over.ok, true);
  assert.ok(RECONCILIATION_BATCH_MAX <= 512);
});

test('one corrupt row halts the pass rather than writing a false current state', async () => {
  const client = {
    query: async (sql: string) => {
      if (sql === SELECT_RECONCILIATION_BATCH_SQL) return { rows: [row({ assertion_class: 'invented' })] };
      return { rows: [{ written: '1' }] };
    },
  };
  const result = await reconcileKnowledgeFreshness(client, { projectId: PROJECT, projectSlug: 'demo', limit: 10 });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'corrupt_durable_row');
});

test('a database error is opaque and never reads as a completed pass', async () => {
  const result = await reconcileKnowledgeFreshness(
    { query: async () => { throw new Error('connection reset'); } },
    { projectId: PROJECT, projectSlug: 'demo', limit: 10 },
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'reconciliation_failed');
});

test('an invalid request fails closed before any query', async () => {
  let queried = false;
  const client = { query: async () => { queried = true; return { rows: [] }; } };
  const result = await reconcileKnowledgeFreshness(client, { projectId: 'not-a-uuid', projectSlug: 'demo', limit: 10 });
  assert.equal(result.ok, false);
  assert.equal(queried, false);
});
