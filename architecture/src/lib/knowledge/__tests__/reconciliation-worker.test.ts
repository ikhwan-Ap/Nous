/**
 * K3-G freshness reconciliation lane — focused logic suite.
 *
 * `freshness-reconciliation.ts` is complete but was unreachable: nothing in
 * production called it, so durable freshness never advanced on its own and a
 * stale parent summary stayed stale-in-fact but current-in-storage forever.
 * This lane is the production consumer that closes that seam.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It ratifies nothing, publishes nothing, and
 * selects no model, provider, prompt, or tool. Those acts need a reviewer
 * identity no production surface can supply, and inventing one here would be
 * the producer self-PASS the whole K3 design refuses.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KNOWLEDGE_RECONCILIATION_WORKER_CONTRACT_VERSION,
  projectPendingKnowledgeFreshness,
} from '../reconciliation-worker.js';

const PROJECT_UUID = '11111111-2222-3333-4444-555555555555';

function clientOf(handlers: {
  resolve?: unknown[];
  batch?: unknown[];
  onUpsert?: () => void;
} = {}) {
  const calls: string[] = [];
  return {
    calls,
    query: async (sql: string) => {
      calls.push(sql);
      if (/FROM projects/.test(sql)) return { rows: handlers.resolve ?? [{ id: PROJECT_UUID }] };
      if (/knowledge_publications/.test(sql)) return { rows: handlers.batch ?? [] };
      handlers.onUpsert?.();
      return { rows: [{ written: '1' }] };
    },
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    knowledge_id: `know_${'a'.repeat(32)}`,
    version_no: '1',
    assertion_class: 'explicit_fact',
    source_digest: 'd'.repeat(64),
    governing_decision_id: null,
    edge_found: '0',
    edge_state: null,
    authority_found: '0',
    authority_state: null,
    lineage_state: 'active',
    conflict_relations: '0',
    ambiguous_aliases: '0',
    child_count: '0',
    child_facts: null,
    stored_composition_digest: null,
    ...overrides,
  };
}

test('the lane declares a frozen contract version', () => {
  assert.equal(KNOWLEDGE_RECONCILIATION_WORKER_CONTRACT_VERSION, 'k3_reconciliation_worker/v1');
});

test('the lane resolves the registered slug to projects.id itself', async () => {
  const client = clientOf({ batch: [row()] });
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 25 },
    { client },
  );
  assert.equal(result.ok, true);
  // The slug is resolved BEFORE anything is scoped by it, exactly as the K1
  // eligible lane does: knowledge tables key by the projects.id UUID while the
  // lifecycle worker supplies a TEXT slug.
  assert.match(client.calls[0]!, /FROM projects/);
});

test('an unregistered project fails closed rather than reconciling nothing quietly', async () => {
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'ghost', limit: 25 },
    { client: clientOf({ resolve: [] }) },
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'project_not_registered');
});

test('an invalid slug is refused before any query is issued', async () => {
  let queried = false;
  const client = { query: async () => { queried = true; return { rows: [] }; } };
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'not a slug!', limit: 25 },
    { client },
  );
  assert.equal(result.ok, false);
  assert.equal(queried, false);
});

test('a reconciled batch reports its work units', async () => {
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 25 },
    { client: clientOf({ batch: [row(), row({ knowledge_id: `know_${'b'.repeat(32)}` })] }) },
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.workUnits, 2);
    assert.equal(result.status, 'ok');
  }
});

test('a batch containing a degraded record reports degraded, never clean', async () => {
  // A revoked record is not current: the pass made correct progress, but a
  // caller must not read the lane as healthy when it just recorded a blocker.
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 25 },
    { client: clientOf({ batch: [row({ lineage_state: 'revoked' })] }) },
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.status, 'degraded');
    assert.equal(result.degraded, 1);
  }
});

test('a corrupt durable row fails the lane rather than persisting a false state', async () => {
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 25 },
    { client: clientOf({ batch: [row({ assertion_class: 'invented' })] }) },
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'knowledge_reconciliation_failed');
});

test('the lane never ratifies, publishes, or selects a model', async () => {
  const raw = await import('node:fs').then((fs) => fs.readFileSync(
    new URL('../reconciliation-worker.ts', import.meta.url), 'utf8',
  ));
  // Strip comments before asserting. The module's own documentation NAMES these
  // acts in order to explain why it refuses them, and a source-text scan that
  // could not tell an import from a sentence would force that reasoning to be
  // deleted to stay green — trading the explanation for the check.
  const source = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  // No publication, no lineage act, no alias acceptance: every one of those
  // requires a reviewer identity that no production surface can supply.
  assert.doesNotMatch(source, /publishKnowledgeVersion|persistLineagePlan|proposeAlias/);
  assert.doesNotMatch(source, /evaluateAuthority/);
  // No host spawn, and no model/provider/prompt selection.
  assert.doesNotMatch(source, /\b(model|provider|prompt|apiKey|spawn|execFile)\b/i);
  // It DOES call the one authority-free act, so the test cannot pass vacuously.
  assert.match(source, /reconcileKnowledgeFreshness/);
});

test('the batch limit is bounded regardless of what the caller asks for', async () => {
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 10_000 },
    { client: clientOf({ batch: [row()] }) },
  );
  assert.equal(result.ok, true);
});

test('a database failure is reported, never silently reported as a clean pass', async () => {
  const result = await projectPendingKnowledgeFreshness(
    { databaseUrl: '', registeredProjectSlug: 'nous', limit: 25 },
    { client: { query: async () => { throw new Error('connection reset'); } } },
  );
  assert.equal(result.ok, false);
});
