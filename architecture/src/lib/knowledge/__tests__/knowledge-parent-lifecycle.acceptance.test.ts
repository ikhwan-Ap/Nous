/**
 * K3 parent lifecycle acceptance — lineage, aliases, and resolution.
 * Sibling freshness proofs live in knowledge-parent-lifecycle-freshness.acceptance.test.ts.
 */
import {
  POINTER,
  SOURCE_DIGEST,
  admitOne,
  aliasFor,
  binding,
  drainInvalidation,
  lineageRequest,
  newProject,
  publicationFor,
  requestFor,
} from './knowledge-parent-lifecycle.acceptance.fixtures.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { publishKnowledgeVersion } from '../publication.js';
import { resolveCurrentKnowledge } from '../resolution.js';
import { persistLineagePlan } from '../lineage-persistence.js';
import {
  proposeAlias,
  resolveAlias,
  retireAlias,
} from '../alias-persistence.js';
import {
  reconcileKnowledgeFreshness,
} from '../freshness-reconciliation.js';
import { projectPendingDecisionInvalidations } from '../../lifecycle/decision-invalidation-worker.js';
import { runLifecycleWorkerCli } from '../../../cli/lifecycle-worker.js';
import { closeNousEventPool } from '../../events/store.js';

/** Acceptance harness guard: pg client/pool construction must remain in this file. */
function acceptancePgClient(connectionString: string): pg.Client {
  return new pg.Client({ connectionString });
}
function acceptancePgPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 6 });
}
void acceptancePgClient;
void acceptancePgPool;

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

test('real PostgreSQL: durable lineage retires a record and freshness reports superseded', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'retire');
    const old = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'old', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const fresh = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'new', contextId: 'ordering-domain',
      localKey: 'settlement period', displayLabel: 'Settlement Period',
      statement: 'Settlement completes within the agreed period after dispatch.',
    });
    for (const [index, id] of [old.knowledgeId, fresh.knowledgeId].entries()) {
      const published = await publishKnowledgeVersion(
        pool as never, publicationFor(projectId, id, { operationId: `k3p-pub-${index}` }), projectSlug,
      );
      assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    }

    // BEFORE lineage: the old record is ordinary current authority.
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'settlement window',
    }));
    assert.ok(before.ok && before.resolved.usableState === 'current');

    // Persist the supersession.
    const persisted = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession',
      predecessorId: old.knowledgeId,
      successorId: fresh.knowledgeId,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(persisted.ok, `lineage failed: ${JSON.stringify(persisted)}`);
    assert.equal(persisted.stored.edgesWritten, 1);

    // AFTER: reconciliation reports the retirement. Not silently current.
    const pass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(pass.ok, `reconcile failed: ${JSON.stringify(pass)}`);

    const state = await observer.query(
      'SELECT usable_state, blocks_acceptance FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, old.knowledgeId],
    );
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].usable_state, 'superseded');
    assert.equal(state.rows[0].blocks_acceptance, true);

    // The successor is untouched by its predecessor's retirement.
    const successor = await observer.query(
      'SELECT usable_state FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, fresh.knowledgeId],
    );
    assert.equal(successor.rows[0].usable_state, 'current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: lineage is immutable and a committed retirement cannot be revived', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'immutable');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'a', contextId: 'ordering-domain',
      localKey: 'term a', displayLabel: 'Term A', statement: 'Term A means one thing.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'b', contextId: 'ordering-domain',
      localKey: 'term b', displayLabel: 'Term B', statement: 'Term B means another thing.',
    });
    const c = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'c', contextId: 'ordering-domain',
      localKey: 'term c', displayLabel: 'Term C', statement: 'Term C means a third thing.',
    });

    // A is retired into B by a first, committed plan.
    const first = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(first.ok);

    // IMMUTABILITY: the database refuses to rewrite or erase that act.
    await assert.rejects(
      observer.query('UPDATE knowledge_lineage_edges SET intent_kind = $1 WHERE project_id = $2', ['correction', projectId]),
      /append-only|restrict/i,
    );
    await assert.rejects(
      observer.query('DELETE FROM knowledge_lineage_edges WHERE project_id = $1', [projectId]),
      /cannot be deleted|restrict/i,
    );

    // REVIVAL: a SECOND plan naming A as a successor is refused. The pure
    // planner cannot see this — A was made historical by an earlier commit.
    const revive = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: c.knowledgeId, successorId: a.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }], { operationId: 'k3p-lineage-op-revive' }), projectSlug);
    assert.equal(revive.ok, false);
    assert.ok(!revive.ok && revive.error === 'historical_record_revival');

    // An exact retry of the FIRST plan is inert.
    const retry = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: a.knowledgeId, successorId: b.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(retry.ok && retry.status === 'duplicate');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a merge preserves every source record with one edge each', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'merge');
    const a = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'ma', contextId: 'ordering-domain',
      localKey: 'merge a', displayLabel: 'Merge A', statement: 'Merge A statement.',
    });
    const b = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'mb', contextId: 'ordering-domain',
      localKey: 'merge b', displayLabel: 'Merge B', statement: 'Merge B statement.',
    });
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'mt', contextId: 'ordering-domain',
      localKey: 'merge target', displayLabel: 'Merge Target', statement: 'Merge target statement.',
    });

    const merged = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'merge',
      predecessorIds: [a.knowledgeId, b.knowledgeId],
      successorId: target.knowledgeId,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
    }], { operationId: 'k3p-lineage-merge' }), projectSlug);
    assert.ok(merged.ok, `merge failed: ${JSON.stringify(merged)}`);
    assert.equal(merged.stored.edgesWritten, 2, 'one edge per source');

    // BOTH source records still EXIST. A merge never deletes them.
    const records = await observer.query(
      'SELECT count(*) AS n FROM knowledge_records WHERE project_id = $1 AND knowledge_id = ANY($2)',
      [projectId, [a.knowledgeId, b.knowledgeId]],
    );
    assert.equal(Number(records.rows[0].n), 2);

    // And each keeps its own immutable row naming what it became.
    const edges = await observer.query(
      'SELECT predecessor_id, successor_id FROM knowledge_lineage_edges WHERE project_id = $1 ORDER BY predecessor_id',
      [projectId],
    );
    assert.equal(edges.rows.length, 2);
    assert.ok(edges.rows.every((row) => row.successor_id === target.knowledgeId));
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a scoped alias resolves exactly and ambiguity is refused by the database', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'alias');
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'alias', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const other = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'other', contextId: 'ordering-domain',
      localKey: 'other concept', displayLabel: 'Other Concept', statement: 'A different concept entirely.',
    });

    const stored = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId));
    assert.ok(stored.ok, `alias failed: ${JSON.stringify(stored)}`);

    // EXACT resolution, including through normalization.
    const resolved = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: '  settlement   period ',
    });
    assert.ok(resolved.ok, `resolve failed: ${JSON.stringify(resolved)}`);
    assert.equal(resolved.resolved.targetKnowledgeId, target.knowledgeId);

    // AMBIGUITY: a second ACCEPTED alias for the same scoped term naming a
    // DIFFERENT target is refused.
    const conflicting = await proposeAlias(pool as never, aliasFor(projectId, other.knowledgeId, {
      aliasVersion: 2, operationId: 'k3p-alias-op-2',
    }));
    assert.equal(conflicting.ok, false);
    assert.ok(!conflicting.ok && conflicting.error === 'ambiguous_alias');

    // CROSS-SCOPE: the same term in another context does not resolve.
    const crossContext = await resolveAlias(pool as never, {
      projectId, contextId: 'shipping-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(crossContext.ok, false);
    assert.ok(!crossContext.ok && crossContext.error === 'not_found');

    // CROSS-PROJECT: another project cannot see this alias.
    const stranger = await newProject(observer, 'alias-stranger');
    const crossProject = await resolveAlias(pool as never, {
      projectId: stranger.projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(crossProject.ok, false);
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a parent staled by reconciliation stops resolving as current', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'resfresh');
    const child = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfchild', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule', statement: 'The child rule states the original thing.',
    });
    const parent = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfparent', contextId: 'ordering-domain',
      localKey: 'parent summary', displayLabel: 'Parent Summary', statement: 'The parent summarizes its children.',
    });
    const childPub = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, child.knowledgeId, { operationId: 'k3p-rf-child' }), projectSlug,
    );
    assert.ok(childPub.ok, `child publish failed: ${JSON.stringify(childPub)}`);
    const parentPub = await publishKnowledgeVersion(pool as never, publicationFor(projectId, parent.knowledgeId, {
      operationId: 'k3p-rf-parent',
      relations: [{ relationType: 'composed_of', targetKnowledgeId: child.knowledgeId, required: true }],
    }), projectSlug);
    assert.ok(parentPub.ok, `parent publish failed: ${JSON.stringify(parentPub)}`);

    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'parent summary',
    }));
    assert.ok(before.ok, `resolve failed: ${JSON.stringify(before)}`);
    assert.equal(before.resolved.usableState, 'current');

    // THE CHILD CHANGES and reconciliation records the parent as stale.
    const restated = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'rfchild2', contextId: 'ordering-domain',
      localKey: 'child rule', displayLabel: 'Child Rule',
      statement: 'The child rule now states something materially different.',
      operationKey: 'k3p-rf-op-child2',
    });
    assert.equal(restated.versionNo, 2);
    const childPub2 = await publishKnowledgeVersion(pool as never, publicationFor(projectId, child.knowledgeId, {
      versionNo: 2, operationId: 'k3p-rf-child-2',
    }), projectSlug);
    assert.ok(childPub2.ok, `child v2 publish failed: ${JSON.stringify(childPub2)}`);
    await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });

    const persisted = await observer.query(
      'SELECT usable_state FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, parent.knowledgeId],
    );
    assert.equal(persisted.rows[0].usable_state, 'stale', 'reconciliation recorded the parent stale');

    // THE RESOLVER MUST AGREE. Persisted freshness that the read path ignores is
    // not a safety property: a consumer reads the RESOLVER, so a parent recorded
    // stale in the projection and simultaneously served as `current` is exactly
    // the silent staleness the whole lane exists to prevent.
    const after = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'parent summary',
    }));
    assert.ok(after.ok, `a stale record must still resolve: ${JSON.stringify(after)}`);
    assert.equal(after.resolved.usableState, 'stale', 'the resolver must not contradict persisted freshness');
    assert.equal(after.resolved.authoritative, false);

    // The unchanged CHILD is unaffected: this is not a blanket degradation.
    const childRead = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'child rule',
    }));
    assert.ok(childRead.ok);
    assert.equal(childRead.resolved.usableState, 'current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: an accepted alias can be RETIRED and the term repointed under review', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'asup');
    const first = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'asup1', contextId: 'ordering-domain',
      localKey: 'first target', displayLabel: 'First Target', statement: 'The first meaning.',
    });
    const second = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'asup2', contextId: 'ordering-domain',
      localKey: 'second target', displayLabel: 'Second Target', statement: 'The corrected meaning.',
    });

    const accepted = await proposeAlias(pool as never, aliasFor(projectId, first.knowledgeId, {
      operationId: 'k3p-asup-op-1',
    }));
    assert.ok(accepted.ok, `first alias failed: ${JSON.stringify(accepted)}`);

    // S2 requires a wrong merge to be corrected by "re-evaluation of affected
    // aliases", and the schema comment promises "retiring an alias is a new row
    // with review_state 'superseded'". Writing that row must actually RETIRE the
    // accepted one — otherwise the vocabulary names a lifecycle the database
    // cannot perform, and a scoped term is locked to its first target forever
    // with no reviewed way to correct it.
    const retired = await retireAlias(pool as never, {
      projectId,
      contextId: 'ordering-domain',
      knowledgeKind: 'glossary_term',
      term: 'Settlement Period',
      aliasVersion: 2,
      sourcePointer: POINTER,
      sourceDigest: SOURCE_DIGEST,
      tier: 'B',
      reviewerId: 'k3p-alias-reviewer',
      reviewerClearance: 'user',
      proposerId: 'k3p-alias-proposer',
      operationId: 'k3p-asup-op-2',
    });
    assert.ok(retired.ok, `retirement failed: ${JSON.stringify(retired)}`);

    // The term now resolves to NOTHING: it was retired, not silently repointed.
    const afterRetire = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.equal(afterRetire.ok, false);
    assert.ok(!afterRetire.ok && afterRetire.error === 'not_found');

    // And the scoped term is now FREE for a newly reviewed acceptance.
    const repointed = await proposeAlias(pool as never, aliasFor(projectId, second.knowledgeId, {
      aliasVersion: 3, operationId: 'k3p-asup-op-3',
    }));
    assert.ok(repointed.ok, `repoint failed: ${JSON.stringify(repointed)}`);
    const resolved = await resolveAlias(pool as never, {
      projectId, contextId: 'ordering-domain', knowledgeKind: 'glossary_term', term: 'Settlement Period',
    });
    assert.ok(resolved.ok, `resolve failed: ${JSON.stringify(resolved)}`);
    assert.equal(resolved.resolved.targetKnowledgeId, second.knowledgeId);

    // HISTORY IS INTACT. Retirement appended; it never rewrote or deleted.
    const history = await observer.query(
      `SELECT alias_version, review_state, target_knowledge_id FROM knowledge_aliases
        WHERE project_id = $1 AND normalized_term = $2 ORDER BY alias_version`,
      [projectId, 'settlement period'],
    );
    assert.equal(history.rows.length, 3, 'every alias act remains auditable');
    assert.deepEqual(history.rows.map((r) => r.review_state), ['superseded', 'superseded', 'accepted']);
    assert.equal(history.rows[0].target_knowledge_id, first.knowledgeId, 'the original act is preserved verbatim');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: a record retired by lineage stops resolving as current', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'retres');
    const old = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'oldres', contextId: 'ordering-domain',
      localKey: 'retiring term', displayLabel: 'Retiring Term',
      statement: 'The original statement, later superseded.',
    });
    const next = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'newres', contextId: 'ordering-domain',
      localKey: 'replacement term', displayLabel: 'Replacement Term',
      statement: 'The replacement statement.',
    });
    for (const [id, op] of [[old.knowledgeId, 'k3p-pub-oldres'], [next.knowledgeId, 'k3p-pub-newres']] as const) {
      const published = await publishKnowledgeVersion(
        pool as never, publicationFor(projectId, id, { operationId: op }), projectSlug,
      );
      assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);
    }

    // BEFORE retirement it resolves as current.
    const before = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'retiring term',
    }));
    assert.ok(before.ok, `resolve failed: ${JSON.stringify(before)}`);
    assert.equal(before.resolved.usableState, 'current');

    // THE RETIREMENT, through the real durable lineage act.
    const retired = await persistLineagePlan(pool as never, lineageRequest(projectId, [{
      kind: 'supersession', predecessorId: old.knowledgeId, successorId: next.knowledgeId,
      sourcePointer: POINTER, sourceDigest: SOURCE_DIGEST,
    }]), projectSlug);
    assert.ok(retired.ok, `lineage failed: ${JSON.stringify(retired)}`);

    // AFTER retirement the resolver must not keep serving it as current. It is
    // still READABLE — history is the audit surface — but never authoritative.
    const after = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'retiring term',
    }));
    assert.ok(after.ok, `a retired record must still resolve: ${JSON.stringify(after)}`);
    assert.equal(after.resolved.usableState, 'superseded', 'a lineage-retired record is never current');
    assert.equal(after.resolved.reason, 'record_superseded_by_lineage');
    assert.equal(after.resolved.authoritative, false);

    // And the SUCCESSOR is untouched: retirement names the predecessor only.
    const successor = await resolveCurrentKnowledge(pool as never, requestFor({
      projectId, projectSlug, contextId: 'ordering-domain', localKey: 'replacement term',
    }));
    assert.ok(successor.ok);
    assert.equal(successor.resolved.usableState, 'current', 'the replacement stays current');
  } finally {
    await pool.end();
    await observer.end();
  }
});

test('real PostgreSQL: two accepted synonyms for one record stay current, never conflict', { skip }, async () => {
  assert.ok(databaseUrl);
  const observer = new pg.Client({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
  await observer.connect();
  try {
    const { projectId, projectSlug, suffix } = await newProject(observer, 'syn');
    const target = await admitOne(observer, pool, {
      projectId, projectSlug, suffix, label: 'syn', contextId: 'ordering-domain',
      localKey: 'settlement window', displayLabel: 'Settlement Window',
      statement: 'Settlement completes within the agreed window.',
    });
    const published = await publishKnowledgeVersion(
      pool as never, publicationFor(projectId, target.knowledgeId, { operationId: 'k3p-pub-syn' }), projectSlug,
    );
    assert.ok(published.ok, `publish failed: ${JSON.stringify(published)}`);

    // TWO DIFFERENT accepted terms naming the SAME record. This is ordinary
    // vocabulary — a record can legitimately be known by several names — and it
    // is NOT the ambiguity S2 requires to fail closed. Real ambiguity is one
    // TERM naming several records, which the partial unique index makes
    // unrepresentable (proven by the sibling alias case).
    const first = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId, {
      term: 'Settlement Period', operationId: 'k3p-syn-op-1',
    }));
    assert.ok(first.ok, `first synonym failed: ${JSON.stringify(first)}`);
    const second = await proposeAlias(pool as never, aliasFor(projectId, target.knowledgeId, {
      term: 'Netting Window', operationId: 'k3p-syn-op-2',
    }));
    assert.ok(second.ok, `a second synonym for the SAME target must be accepted: ${JSON.stringify(second)}`);

    const accepted = await observer.query(
      `SELECT count(*) AS n FROM knowledge_aliases
        WHERE project_id = $1 AND target_knowledge_id = $2 AND review_state = 'accepted'`,
      [projectId, target.knowledgeId],
    );
    assert.equal(Number(accepted.rows[0].n), 2, 'both synonyms are durably accepted');

    const pass = await reconcileKnowledgeFreshness(pool as never, { projectId, projectSlug, limit: 50 });
    assert.ok(pass.ok, `reconcile failed: ${JSON.stringify(pass)}`);
    const state = await observer.query(
      'SELECT usable_state, terminology_facet, blocks_acceptance FROM knowledge_freshness_state WHERE project_id = $1 AND knowledge_id = $2',
      [projectId, target.knowledgeId],
    );
    // A well-documented record must not be punished for having synonyms.
    assert.equal(state.rows[0].terminology_facet, 'current');
    assert.equal(state.rows[0].usable_state, 'current');
    assert.equal(state.rows[0].blocks_acceptance, false);
  } finally {
    await pool.end();
    await observer.end();
  }
});
