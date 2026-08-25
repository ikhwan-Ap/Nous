/**
 * K3-E project/context-scoped versioned aliases — focused logic suite.
 *
 * S2 freezes the matching law: "Edit distance, fuzzy hashes, embeddings, LLM
 * confidence, similar table names, and similar descriptions cannot deduplicate,
 * alias, merge, or establish authority." This suite pins that an alias is an
 * explicit scoped versioned RECORD with review state, and that ambiguity fails
 * closed rather than resolving to the nearest concept.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  K3_ALIAS_CONTRACT,
  KNOWLEDGE_ALIAS_COLUMNS,
  RESOLVE_ALIAS_SQL,
  UPSERT_ALIAS_SQL,
  deriveAliasId,
  proposeAlias,
  resolveAlias,
  validateAliasCandidate,
} from '../alias-persistence.js';
import { normalizeLookupKey } from '../canonical-identity.js';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const TARGET = `know_${'a'.repeat(32)}`;
const DIGEST = 'd'.repeat(64);
const POINTER = 'nous://project/checkpoint-1';

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT,
    contextId: 'billing',
    knowledgeKind: 'glossary_term',
    term: 'Net Revenue',
    targetKnowledgeId: TARGET,
    reviewState: 'accepted',
    aliasVersion: 1,
    sourcePointer: POINTER,
    sourceDigest: DIGEST,
    tier: 'B',
    reviewerId: 'reviewer-1',
    reviewerClearance: 'user',
    proposerId: 'proposer-1',
    operationId: 'op-alias-1',
    ...overrides,
  };
}

test('contract and column surface carry no similarity or raw sink', () => {
  assert.equal(K3_ALIAS_CONTRACT, 'knowledge_alias/v1');
  const forbidden = /(^|_)(content|body|prompt|transcript|stdout|stderr|response|path|secret|token)$/;
  const similarity = /(score|distance|similarity|embedding|confidence|vector)/;
  for (const column of KNOWLEDGE_ALIAS_COLUMNS) {
    assert.doesNotMatch(column, forbidden, `${column} is a raw sink`);
    assert.doesNotMatch(column, similarity, `${column} would enable similarity matching`);
  }
  // Scope, version, and review state are all durable.
  const persisted: readonly string[] = KNOWLEDGE_ALIAS_COLUMNS;
  for (const column of ['context_id', 'knowledge_kind', 'alias_version', 'review_state', 'normalized_term', 'display_term']) {
    assert.ok(persisted.includes(column), `${column} must be persisted`);
  }
});

test('alias normalization reuses the canonical lookup law rather than a second copy', () => {
  const result = validateAliasCandidate(candidate({ term: '  Net   Revenue  ' }));
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.value.normalizedTerm, normalizeLookupKey('glossary_term', '  Net   Revenue  '));
    // Original display text is retained, per S2.
    assert.equal(result.value.displayTerm, 'Net Revenue');
  }
});

test('alias identity is derived, scoped, and field-boundary safe', () => {
  const a = deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 1);
  assert.equal(a, deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 1));
  assert.match(a, /^kali_[0-9a-f]{32}$/);
  // The SAME term in a DIFFERENT context is a different alias: no global namespace.
  assert.notEqual(a, deriveAliasId(PROJECT, 'shipping', 'glossary_term', 'net revenue', 1));
  // A moved field boundary must not collide.
  assert.notEqual(
    deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 1),
    deriveAliasId(PROJECT, 'billingglossary_term', '', 'net revenue', 1),
  );
  // A new version is a new record.
  assert.notEqual(a, deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 2));
});

test('a proposer cannot ratify its own alias, but may propose one', () => {
  const selfAccepted = validateAliasCandidate(candidate({ reviewerId: 'same', proposerId: 'same' }));
  assert.equal(selfAccepted.ok, false);
  if (!selfAccepted.ok) assert.equal(selfAccepted.errors[0]?.code, 'K3_ALIAS_SELF_RATIFY');

  // A PROPOSAL is non-authoritative, so the same actor may raise it.
  const proposed = validateAliasCandidate(candidate({
    reviewState: 'proposed', reviewerId: 'same', proposerId: 'same',
  }));
  assert.ok(proposed.ok);
});

test('an LLM-backed reviewer cannot accept an alias', () => {
  const result = validateAliasCandidate(candidate({ reviewerLlmBacked: true }));
  assert.equal(result.ok, false);
});

test('a term that normalizes to nothing, or is out of bounds, fails closed', () => {
  assert.equal(validateAliasCandidate(candidate({ term: '   ' })).ok, false);
  assert.equal(validateAliasCandidate(candidate({ term: 'x'.repeat(1001) })).ok, false);
});

test('raw, secret, or path content is refused in an alias term', () => {
  assert.equal(validateAliasCandidate(candidate({ term: 'C:\\Users\\me\\secrets.txt' })).ok, false);
  assert.equal(validateAliasCandidate(candidate({ term: '/home/user/.ssh/id_rsa' })).ok, false);
});

test('resolution is exact and never similarity-ranked', () => {
  // No ranking, no distance, no LIKE-prefix scan.
  assert.doesNotMatch(RESOLVE_ALIAS_SQL, /similarity|levenshtein|ILIKE|LIKE|ORDER BY score/i);
  // It must resolve only ACCEPTED aliases: a proposal is not authority.
  assert.match(RESOLVE_ALIAS_SQL, /review_state = 'accepted'/);
  // Scoped by project AND context AND kind.
  assert.match(RESOLVE_ALIAS_SQL, /context_id/);
  assert.match(RESOLVE_ALIAS_SQL, /knowledge_kind/);
  assert.doesNotMatch(UPSERT_ALIAS_SQL, /\bBEGIN\b|\bCOMMIT\b/i);
});

test('an ambiguous alias fails closed rather than choosing the nearest concept', async () => {
  const client = {
    query: async () => ({
      rows: [
        { target_knowledge_id: TARGET, alias_id: `kali_${'1'.repeat(32)}`, alias_version: 1, match_count: '2' },
      ],
    }),
  };
  const result = await resolveAlias(client, {
    projectId: PROJECT, contextId: 'billing', knowledgeKind: 'glossary_term', term: 'Net Revenue',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'ambiguous_alias');
});

test('an unknown term is not_found rather than a nearest match', async () => {
  const client = { query: async () => ({ rows: [] }) };
  const result = await resolveAlias(client, {
    projectId: PROJECT, contextId: 'billing', knowledgeKind: 'glossary_term', term: 'Unknown Term',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'not_found');
});

test('an exact scoped alias resolves to its target', async () => {
  const client = {
    query: async () => ({
      rows: [{ target_knowledge_id: TARGET, alias_id: `kali_${'1'.repeat(32)}`, alias_version: 2, match_count: '1' }],
    }),
  };
  const result = await resolveAlias(client, {
    projectId: PROJECT, contextId: 'billing', knowledgeKind: 'glossary_term', term: 'Net Revenue',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.resolved.targetKnowledgeId, TARGET);
    assert.equal(result.resolved.aliasVersion, 2);
  }
});

test('a cross-scope alias does not leak: the same term resolves per context', async () => {
  const seen: unknown[][] = [];
  const client = {
    query: async (_sql: string, params?: unknown[]) => {
      seen.push(params ?? []);
      return { rows: [] };
    },
  };
  await resolveAlias(client, { projectId: PROJECT, contextId: 'billing', knowledgeKind: 'glossary_term', term: 'Margin' });
  await resolveAlias(client, { projectId: PROJECT, contextId: 'shipping', knowledgeKind: 'glossary_term', term: 'Margin' });
  assert.equal(seen.length, 2);
  assert.notDeepEqual(seen[0], seen[1], 'context must participate in the lookup');
  assert.ok(seen[0]!.includes('billing'));
  assert.ok(seen[1]!.includes('shipping'));
});

test('persisting an alias reports its durable outcome and is idempotent', async () => {
  const persisted = await proposeAlias(
    { query: async () => ({ rows: [{ alias_id: `kali_${'1'.repeat(32)}`, written: '1', target_missing: '0', conflict: '0' }] }) },
    candidate(),
  );
  assert.equal(persisted.ok, true);
  if (persisted.ok) assert.equal(persisted.status, 'persisted');

  const retry = await proposeAlias(
    { query: async () => ({ rows: [{ alias_id: null, written: '0', target_missing: '0', conflict: '0', prior_operation: '1' }] }) },
    candidate(),
  );
  assert.equal(retry.ok, true);
  if (retry.ok) assert.equal(retry.status, 'duplicate');
});

test('an accepted alias colliding with an existing accepted term fails closed', async () => {
  const result = await proposeAlias(
    { query: async () => ({ rows: [{ alias_id: null, written: '0', target_missing: '0', conflict: '1' }] }) },
    candidate(),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'ambiguous_alias');
});

test('an alias naming an absent target fails closed', async () => {
  const result = await proposeAlias(
    { query: async () => ({ rows: [{ alias_id: null, written: '0', target_missing: '1', conflict: '0' }] }) },
    candidate(),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'alias_target_missing');
});

test('an unexplained non-write never reads as success', async () => {
  const result = await proposeAlias(
    { query: async () => ({ rows: [{ alias_id: null, written: '0', target_missing: '0', conflict: '0' }] }) },
    candidate(),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'alias_persistence_failed');
});

// ---------------------------------------------------------------------------
// ALIAS RETIREMENT.
//
// The schema names `superseded` in review_state and carries `alias_version`,
// and its own comment promises "retiring an alias is a new row with review_state
// 'superseded' or 'rejected', never an UPDATE of the old one". But writing that
// row does not retire anything: `uq_knowledge_aliases_accepted` keys only on
// review_state = 'accepted', so the ORIGINAL accepted row stays accepted and the
// scoped term is locked to its first target permanently.
//
// That contradicts S2, which requires a wrong merge to be corrected by
// "re-evaluation of affected aliases ... not by restoring overwritten rows".
// Retirement must therefore be a real, reviewed, append-only act.
// ---------------------------------------------------------------------------

function retirement(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT,
    contextId: 'billing',
    knowledgeKind: 'glossary_term',
    term: 'Net Revenue',
    aliasVersion: 2,
    sourcePointer: POINTER,
    sourceDigest: DIGEST,
    tier: 'B',
    reviewerId: 'reviewer-1',
    reviewerClearance: 'user',
    proposerId: 'proposer-1',
    operationId: 'op-alias-retire-1',
    ...overrides,
  };
}

test('retirement appends the retiring act and never deletes the row it retires', async () => {
  const { RETIRE_ALIAS_SQL } = await import('../alias-persistence.js');
  // The retiring ACT is a new row: it records who retired the term, at what
  // version, against what provenance. None of that exists on the row being
  // retired, whose reviewer is the person who accepted it.
  assert.match(RETIRE_ALIAS_SQL, /INSERT INTO knowledge_aliases/);
  // Nothing is ever removed: S2 requires alias history to stay auditable so a
  // wrong alias can be reversed "without rewriting history".
  assert.doesNotMatch(RETIRE_ALIAS_SQL, /DELETE\s+FROM\s+knowledge_aliases/i);
  // One statement, like every sibling act, because the client may be pooled.
  assert.doesNotMatch(RETIRE_ALIAS_SQL, /\bBEGIN\b|\bCOMMIT\b/i);
  // The freeing transition is state-only and one-way. It may move an accepted
  // row to superseded — which changes no meaning, only whether the term is still
  // claimed — and must never touch the target, term, or version, which is what
  // would silently repoint the alias with no review.
  assert.match(RETIRE_ALIAS_SQL, /UPDATE knowledge_aliases[\s\S]*?SET review_state = 'superseded'/);
  assert.match(RETIRE_ALIAS_SQL, /review_state = 'accepted'/);
  assert.doesNotMatch(RETIRE_ALIAS_SQL, /SET[\s\S]*?target_knowledge_id\s*=/);
  assert.doesNotMatch(RETIRE_ALIAS_SQL, /SET[\s\S]*?normalized_term\s*=/);
});

test('a retirement cannot be self-ratified', async () => {
  const { retireAlias } = await import('../alias-persistence.js');
  const client = { query: async () => ({ rows: [{}] }) };
  const result = await retireAlias(client as never, retirement({
    reviewerId: 'same-actor', proposerId: 'same-actor',
  }));
  assert.equal(result.ok, false, 'a proposer must not retire its own alias');
  if (!result.ok) assert.equal(result.error, 'invalid_alias_candidate');
});

test('an LLM-backed reviewer cannot retire an alias', async () => {
  const { retireAlias } = await import('../alias-persistence.js');
  const client = { query: async () => ({ rows: [{}] }) };
  const result = await retireAlias(client as never, retirement({ reviewerLlmBacked: true }));
  assert.equal(result.ok, false, 'an LLM may propose, never ratify a retirement');
});

test('retiring a term that has no accepted alias is not_found, not a silent write', async () => {
  const { retireAlias } = await import('../alias-persistence.js');
  const client = { query: async () => ({ rows: [{ written: '0', retired: '0', prior_operation: '0' }] }) };
  const result = await retireAlias(client as never, retirement());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'not_found');
});

test('a retirement is idempotent on its bounded operation', async () => {
  const { retireAlias } = await import('../alias-persistence.js');
  const client = { query: async () => ({ rows: [{ written: '0', retired: '1', prior_operation: '1' }] }) };
  const result = await retireAlias(client as never, retirement());
  assert.ok(result.ok, `a replayed retirement must not fail: ${JSON.stringify(result)}`);
  if (result.ok) assert.equal(result.status, 'duplicate');
});

test('a malformed retirement request is refused before any SQL', async () => {
  const { retireAlias } = await import('../alias-persistence.js');
  let called = false;
  const client = { query: async () => { called = true; return { rows: [{}] }; } };
  for (const bad of [
    retirement({ projectId: 'not-a-uuid' }),
    retirement({ term: '' }),
    retirement({ aliasVersion: 0 }),
    retirement({ tier: 'Z' }),
    retirement({ sourceDigest: 'short' }),
  ]) {
    const result = await retireAlias(client as never, bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
  assert.equal(called, false, 'validation must precede I/O');
});

test('alias identity excludes review_state, so re-acceptance needs a FRESH version', () => {
  // `deriveAliasId` hashes project, context, kind, normalized term, and version
  // — deliberately NOT review_state, so one act keeps one identity across its
  // lifecycle. The consequence is load-bearing and easy to get wrong: a
  // re-acceptance that REUSES the retired row's version derives that row's
  // existing alias_id, gets swallowed by `ON CONFLICT (alias_id) DO NOTHING`,
  // and reports success while the term stays retired.
  const retiredVersion = deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 1);
  const reusedVersion = deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 1);
  assert.equal(reusedVersion, retiredVersion, 'identity is independent of review state');

  const freshVersion = deriveAliasId(PROJECT, 'billing', 'glossary_term', 'net revenue', 2);
  assert.notEqual(freshVersion, retiredVersion, 'a new version is a NEW act with its own identity');
});

test('a re-acceptance reusing a retired version is refused rather than silently swallowed', async () => {
  // The scoped term is free (no accepted row), but the caller replayed the
  // retired act's own version. The upsert's ON CONFLICT would absorb it, so the
  // gate must catch the collision instead of reporting a write that never
  // happened.
  const client = {
    query: async () => ({
      rows: [{ written: '0', target_missing: '0', conflict: '0', prior_operation: '0' }],
    }),
  };
  const result = await proposeAlias(client as never, candidate({
    aliasVersion: 1, operationId: 'op-realias-1',
  }));
  assert.equal(result.ok, false, 'an absorbed write must never read as success');
  if (!result.ok) assert.equal(result.error, 'alias_persistence_failed');
});
